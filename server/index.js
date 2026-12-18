import 'dotenv/config';
import express from 'express';
import crypto from 'node:crypto';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { findUniqueInstituteForGroup, getScheduleCatalog, importGroupSchedule, refreshScheduleCatalog } from './schedule.js';
import { getExamScheduleForGroup } from './exams.js';
pg.types.setTypeParser(1082, v => v); // DATE как строка YYYY-MM-DD

const { BOT_TOKEN, DATABASE_URL, PORT = 3000 } = process.env;
if (!BOT_TOKEN || !DATABASE_URL) { console.error('Задайте BOT_TOKEN и DATABASE_URL'); process.exit(1); }
const configuredPoolMax = Number.parseInt(process.env.PG_POOL_MAX || '10', 10);
const pool = new pg.Pool({
  connectionString: DATABASE_URL,
  max: Number.isInteger(configuredPoolMax) && configuredPoolMax >= 2 && configuredPoolMax <= 20 ? configuredPoolMax : 10,
  idleTimeoutMillis: 30_000,
  connectionTimeoutMillis: 5_000,
  ssl: process.env.PGSSL === 'true' ? { rejectUnauthorized: false } : false
});
const newCode = () => crypto.randomBytes(4).toString('hex').toUpperCase();
const wrap = fn => (req, res, next) => fn(req, res, next).catch(next);
const bad = msg => new z.ZodError([{ code: 'custom', path: [], message: msg }]);

// ---- Проверка подписи Telegram initData ----
function verifyInitData(raw, maxAgeSec = 86400) {
  const params = new URLSearchParams(raw);
  const hash = params.get('hash');
  const authDate = Number(params.get('auth_date'));
  const now = Math.floor(Date.now() / 1000);

  // Reject malformed signatures, missing timestamps, stale data and future timestamps.
  if (!hash || !/^[a-f0-9]{64}$/i.test(hash)) return null;
  if (!Number.isSafeInteger(authDate) || authDate <= 0) return null;
  if (authDate > now + 60 || now - authDate > maxAgeSec) return null;

  params.delete('hash');
  const check = [...params.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => `${k}=${v}`).join('\n');
  const secret = crypto.createHmac('sha256', 'WebAppData').update(BOT_TOKEN).digest();
  const calc = crypto.createHmac('sha256', secret).update(check).digest();
  const supplied = Buffer.from(hash, 'hex');
  if (calc.length !== supplied.length || !crypto.timingSafeEqual(calc, supplied)) return null;

  try {
    const user = JSON.parse(params.get('user') || 'null');
    if (!user || !Number.isSafeInteger(Number(user.id)) || Number(user.id) <= 0 || !user.first_name) return null;
    return user;
  } catch {
    return null;
  }
}

const auth = wrap(async (req, res, next) => {
  const m = /^tma (.+)$/.exec(req.headers.authorization || '');
  const tg = m && verifyInitData(m[1]);
  if (!tg) return res.status(401).json({ error: 'Не удалось подтвердить пользователя Telegram' });
  const { rows } = await pool.query(
    `INSERT INTO users (id, first_name, last_name, username) VALUES ($1,$2,$3,$4)
     ON CONFLICT (id) DO UPDATE SET first_name=$2, last_name=$3, username=$4 RETURNING *`,
    [tg.id, tg.first_name, tg.last_name ?? null, tg.username ?? null]);
  req.user = rows[0];
  next();
});

// Доступ к данным группы: роль берётся из базы, а не из запроса
const inGroup = wrap(async (req, res, next) => {
  const gid = Number(req.headers['x-group']) || 0;
  const { rows } = await pool.query('SELECT role FROM memberships WHERE group_id=$1 AND user_id=$2', [gid, req.user.id]);
  if (!rows[0]) return res.status(403).json({ error: 'Нет доступа к группе' });
  req.gid = gid; req.role = rows[0].role;
  next();
});
const adminOnly = (req, res, next) => req.role === 'admin' ? next() : res.status(403).json({ error: 'Нужны права администратора' });
const canEditAny = role => role === 'admin' || role === 'editor';

const hwSchema = z.object({
  subject_id: z.number().int().positive().optional(),
  subject_name: z.string().trim().min(1).max(80).optional(),
  due_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(value => {
    const [year, month, day] = value.split('-').map(Number);
    const date = new Date(Date.UTC(year, month - 1, day));
    return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
  }, 'Укажите существующую дату'),
  description: z.string().trim().min(1).max(4000),
  teacher: z.string().trim().max(120).nullish(),
  link: z.string().trim().url().max(500).refine(value => {
    try { return ['http:', 'https:'].includes(new URL(value).protocol); }
    catch { return false; }
  }, 'Ссылка должна начинаться с http:// или https://').nullish().or(z.literal('')),
  is_private: z.boolean().optional().default(false),
}).refine(d => d.subject_id || d.subject_name, { message: 'Укажите предмет' });

async function resolveSubject(d, req) {
  if (d.subject_id) {
    const { rows } = await pool.query('SELECT id FROM subjects WHERE id=$1 AND group_id=$2', [d.subject_id, req.gid]);
    if (!rows[0]) throw bad('Предмет не найден');
    return rows[0].id;
  }
  const { rows } = await pool.query(
    `INSERT INTO subjects (name, created_by, group_id) VALUES ($1,$2,$3)
     ON CONFLICT (group_id, name) DO UPDATE SET name=EXCLUDED.name RETURNING id`, [d.subject_name, req.user.id, req.gid]);
  return rows[0].id;
}

async function syncScheduleSubjects(client, groupId, userId, names) {
  const subjects = [...new Set((names ?? []).map(name => String(name ?? '').trim()).filter(Boolean))];
  await client.query(
    `DELETE FROM subjects s
     WHERE s.group_id=$1 AND s.source='schedule'
       AND NOT (s.name = ANY($2::text[]))
       AND NOT EXISTS (SELECT 1 FROM homework h WHERE h.subject_id=s.id)`,
    [groupId, subjects]
  );
  if (subjects.length) {
    await client.query(
      `INSERT INTO subjects (name, created_by, group_id, source)
       SELECT imported.subject_name, $2, $3, 'schedule' FROM unnest($1::text[]) AS imported(subject_name)
       ON CONFLICT (group_id, name) DO NOTHING`,
      [subjects, userId, groupId]
    );
  }
}

const app = express();
app.set('trust proxy', 1);
app.use(helmet({ contentSecurityPolicy: false, frameguard: false }));
app.use(express.json({ limit: '50kb' }));
// A shared classroom Wi-Fi should not make all students share one small API quota.
app.use('/api', rateLimit({ windowMs: 60_000, limit: 1000 }), auth,
  rateLimit({ windowMs: 60_000, limit: 120, keyGenerator: req => String(req.user.id) }));

// ---- Без группы: профиль, создание, вступление ----
app.get('/api/me', wrap(async (req, res) => {
  const { rows } = await pool.query(
    'SELECT g.id, g.name, m.role FROM memberships m JOIN groups g ON g.id=m.group_id WHERE m.user_id=$1 ORDER BY g.id', [req.user.id]);
  res.json({ user: req.user, groups: rows, bot: process.env.BOT_USERNAME || null });
}));
app.patch('/api/me/profile', wrap(async (req, res) => {
  const { display_name } = z.object({ display_name: z.string().trim().max(40).nullable() }).parse(req.body);
  const { rows } = await pool.query(
    'UPDATE users SET display_name=$1 WHERE id=$2 RETURNING id, first_name, last_name, username, display_name, role, is_active',
    [display_name || null, req.user.id]
  );
  res.json(rows[0]);
}));

app.post('/api/groups', wrap(async (req, res) => {
  const { name } = z.object({ name: z.string().trim().min(2, 'Название слишком короткое').max(60) }).parse(req.body);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    // Serialize group creation per user so concurrent requests cannot bypass the five-group limit.
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`groups:${req.user.id}`]);
    const { rows: [c] } = await client.query('SELECT count(*)::int AS n FROM groups WHERE created_by=$1', [req.user.id]);
    if (c.n >= 5) {
      await client.query('ROLLBACK');
      return res.status(429).json({ error: 'Можно создать не более 5 групп' });
    }
    const { rows: [g] } = await client.query(
      'INSERT INTO groups (name, invite_code, created_by) VALUES ($1,$2,$3) RETURNING id, name',
      [name, newCode(), req.user.id]
    );
    await client.query("INSERT INTO memberships (group_id, user_id, role) VALUES ($1,$2,'admin')", [g.id, req.user.id]);
    await client.query('COMMIT');
    res.status(201).json({ ...g, role: 'admin' });
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}));

app.post('/api/join', rateLimit({ windowMs: 60_000, limit: 10, keyGenerator: req => String(req.user.id) }), wrap(async (req, res) => {
  const code = String(req.body?.code ?? '').trim().toUpperCase();
  const { rows: [g] } = await pool.query('SELECT id, name FROM groups WHERE invite_code=$1', [code]);
  if (!g) return res.status(400).json({ error: 'Неверный код приглашения' });
  await pool.query("INSERT INTO memberships VALUES ($1,$2,'member') ON CONFLICT DO NOTHING", [g.id, req.user.id]);
  const { rows: [m] } = await pool.query('SELECT role FROM memberships WHERE group_id=$1 AND user_id=$2', [g.id, req.user.id]);
  res.json({ ...g, role: m.role });
}));

// ---- Данные группы (заголовок X-Group) ----
app.use('/api', inGroup);


app.get('/api/notifications', wrap(async (req, res) => {
  const { rows } = await pool.query(
    `SELECT id, homework_id, type, title, body, created_at, scheduled_at, read_at, created_by, broadcast_id
     FROM notifications WHERE ((group_id=$2 AND user_id=$1) OR (type='custom_reminder' AND user_id=$1 AND created_by=user_id AND broadcast_id IS NULL))
       AND hidden_at IS NULL
       AND type <> 'homework_deleted'
       AND (type NOT IN ('homework_created', 'homework_updated') OR homework_id IS NOT NULL)
     ORDER BY CASE WHEN type='custom_reminder' AND scheduled_at > now() THEN 0 ELSE 1 END,
              COALESCE(scheduled_at, created_at) DESC LIMIT 200`,
    [req.user.id, req.gid]
  );
  // Future reminders remain visible, but do not count as unread until their time arrives.
  const unread = rows.reduce((n, item) => n + (!item.read_at && (item.type !== 'custom_reminder' || !item.scheduled_at || new Date(item.scheduled_at) <= new Date()) ? 1 : 0), 0);
  res.json({ items: rows, unread });
}));

app.post('/api/reminders', wrap(async (req, res) => {
  const data = z.object({
    title: z.string().trim().min(1).max(120),
    body: z.string().trim().max(1000).default(''),
    scheduled_at: z.string().datetime({ offset: true })
  }).parse(req.body);
  const scheduled = new Date(data.scheduled_at);
  if (!Number.isFinite(scheduled.getTime()) || scheduled <= new Date()) {
    return res.status(400).json({ error: 'Время напоминания должно быть в будущем' });
  }
  let rows;
  if (req.role === 'admin') {
    const broadcastId = crypto.randomUUID();
    ({ rows } = await pool.query(
      `INSERT INTO notifications (group_id, user_id, created_by, broadcast_id, type, title, body, scheduled_at)
       SELECT $1, m.user_id, $2, $3, 'custom_reminder', $4, $5, $6
       FROM memberships m WHERE m.group_id=$1
       RETURNING id, type, title, body, scheduled_at, created_at, read_at`,
      [req.gid, req.user.id, broadcastId, data.title, data.body, scheduled]
    ));
  } else {
    ({ rows } = await pool.query(
      `INSERT INTO notifications (group_id, user_id, created_by, type, title, body, scheduled_at)
       VALUES ($1,$2,$2,'custom_reminder',$3,$4,$5)
       RETURNING id, type, title, body, scheduled_at, created_at, read_at`,
      [req.gid, req.user.id, data.title, data.body, scheduled]
    ));
  }
  res.status(201).json(rows[0]);
}));
app.get('/api/events', wrap(async (req, res) => {
  const query = z.object({
    from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/)
  }).parse(req.query);
  const { rows } = await pool.query(
    `SELECT id, title, body, scheduled_at, created_at, read_at
     FROM notifications
     WHERE group_id=$1 AND user_id=$2 AND type='group_event'
       AND hidden_at IS NULL
       AND scheduled_at >= ($3::date - interval '1 day')
       AND scheduled_at < ($4::date + interval '2 day')
     ORDER BY scheduled_at, id`,
    [req.gid, req.user.id, query.from, query.to]
  );
  res.json(rows);
}));
app.post('/api/events', adminOnly, wrap(async (req, res) => {
  const data = z.object({
    title: z.string().trim().min(1).max(120),
    body: z.string().trim().max(2000).default(''),
    scheduled_at: z.string().datetime({ offset: true })
  }).parse(req.body);
  const scheduled = new Date(data.scheduled_at);
  if (!Number.isFinite(scheduled.getTime())) return res.status(400).json({ error: 'Укажи корректную дату и время события' });
  const broadcastId = crypto.randomUUID();
  const { rows } = await pool.query(
    `INSERT INTO notifications (group_id, user_id, created_by, broadcast_id, type, title, body, scheduled_at)
     SELECT $1, m.user_id, $2, $3, 'group_event', $4, $5, $6
     FROM memberships m WHERE m.group_id=$1
     RETURNING id, type, title, body, scheduled_at, created_at, read_at`,
    [req.gid, req.user.id, broadcastId, data.title, data.body, scheduled]
  );
  res.status(201).json({ created: rows.length, scheduled_at: scheduled.toISOString() });
}));

app.put('/api/events/:id', adminOnly, wrap(async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id <= 0) return res.status(400).json({ error: 'Некорректное событие' });
  const data = z.object({
    title: z.string().trim().min(1).max(120),
    body: z.string().trim().max(2000).default(''),
    scheduled_at: z.string().datetime({ offset: true })
  }).parse(req.body);
  const scheduled = new Date(data.scheduled_at);
  if (!Number.isFinite(scheduled.getTime())) return res.status(400).json({ error: 'Укажи корректную дату и время события' });
  const { rows } = await pool.query(
    `UPDATE notifications
     SET title=$3, body=$4, scheduled_at=$5
     WHERE group_id=$1 AND type='group_event'
       AND (id=$2 OR broadcast_id=(SELECT broadcast_id FROM notifications WHERE id=$2 AND group_id=$1 AND type='group_event'))
     RETURNING id`,
    [req.gid, id, data.title, data.body, scheduled]
  );
  if (!rows.length) return res.status(404).json({ error: 'Событие не найдено' });
  res.json({ ok: true, updated: rows.length, scheduled_at: scheduled.toISOString() });
}));

app.patch('/api/notifications/:id/hide', wrap(async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id <= 0) return res.status(400).json({ error: 'Некорректное уведомление' });
  const result = await pool.query(
    "UPDATE notifications SET hidden_at=now(), read_at=COALESCE(read_at,now()) WHERE id=$1 AND user_id=$2 AND (group_id=$3 OR (type='custom_reminder' AND created_by=$2 AND broadcast_id IS NULL))",
    [id, req.user.id, req.gid]
  );
  if (!result.rowCount) return res.status(404).json({ error: 'Уведомление не найдено' });
  res.json({ ok: true });
}));
// Keep the old event-only route for clients that have not refreshed yet.
app.patch('/api/events/:id/hide', wrap(async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id <= 0) return res.status(400).json({ error: 'Некорректное событие' });
  const result = await pool.query(
    "UPDATE notifications SET hidden_at=now(), read_at=COALESCE(read_at,now()) WHERE id=$1 AND group_id=$2 AND user_id=$3 AND type='group_event'",
    [id, req.gid, req.user.id]
  );
  if (!result.rowCount) return res.status(404).json({ error: 'Событие не найдено' });
  res.json({ ok: true });
}));
app.delete('/api/events/:id', adminOnly, wrap(async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id <= 0) return res.status(400).json({ error: 'Некорректное событие' });
  const result = await pool.query(
    `DELETE FROM notifications
     WHERE group_id=$1 AND type='group_event'
       AND (id=$2 OR broadcast_id=(SELECT broadcast_id FROM notifications WHERE id=$2 AND group_id=$1 AND type='group_event'))`,
    [req.gid, id]
  );
  if (!result.rowCount) return res.status(404).json({ error: 'Событие не найдено' });
  res.status(204).end();
}));

app.patch('/api/notifications/read-all', wrap(async (req, res) => {
  await pool.query(`UPDATE notifications SET read_at=now() WHERE user_id=$1 AND (group_id=$2 OR (type='custom_reminder' AND created_by=user_id AND broadcast_id IS NULL)) AND read_at IS NULL AND (type <> 'custom_reminder' OR scheduled_at IS NULL OR scheduled_at <= now())`, [req.user.id, req.gid]);
  res.json({ ok: true });
}));
app.put('/api/reminders/:id', wrap(async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id <= 0) return res.status(400).json({ error: 'Некорректное напоминание' });
  const data = z.object({
    title: z.string().trim().min(1).max(120),
    body: z.string().trim().max(1000).default(''),
    scheduled_at: z.string().datetime({ offset: true })
  }).parse(req.body);
  const scheduled = new Date(data.scheduled_at);
  if (!Number.isFinite(scheduled.getTime())) return res.status(400).json({ error: 'Некорректное время' });
  const { rows } = await pool.query(
    `UPDATE notifications SET title=$1, body=$2, scheduled_at=$3, read_at=CASE WHEN $3 > now() THEN NULL ELSE read_at END
     WHERE type='custom_reminder' AND (id=$4 AND user_id=$5 OR broadcast_id=(SELECT broadcast_id FROM notifications WHERE id=$4 AND created_by=$5 AND broadcast_id IS NOT NULL))
     RETURNING id, type, title, body, scheduled_at, created_at, read_at`,
    [data.title, data.body, scheduled, id, req.user.id]
  );
  if (!rows.length) return res.status(404).json({ error: 'Напоминание не найдено' });
  res.json(rows[0]);
}));
app.delete('/api/reminders/:id', wrap(async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id <= 0) return res.status(400).json({ error: 'Некорректное напоминание' });
  const result = await pool.query(
    `DELETE FROM notifications WHERE type='custom_reminder' AND (id=$1 AND user_id=$2 OR broadcast_id=(SELECT broadcast_id FROM notifications WHERE id=$1 AND created_by=$2 AND broadcast_id IS NOT NULL))`,
    [id, req.user.id]
  );
  if (!result.rowCount) return res.status(404).json({ error: 'Напоминание не найдено' });
  res.status(204).end();
}));
app.patch('/api/notifications/:id/read', wrap(async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id <= 0) return res.status(400).json({ error: 'Некорректное уведомление' });
  const result = await pool.query(`UPDATE notifications SET read_at=now() WHERE id=$1 AND user_id=$2 AND (group_id=$3 OR (type='custom_reminder' AND created_by=$2 AND broadcast_id IS NULL)) AND read_at IS NULL AND (type <> 'custom_reminder' OR scheduled_at IS NULL OR scheduled_at <= now())`, [id, req.user.id, req.gid]);
  res.json({ ok: true, changed: result.rowCount > 0 });
}));
async function notifyGroup({ groupId, actorId, homeworkId, type, title, body }) {
  await pool.query(
    `INSERT INTO notifications (group_id, user_id, homework_id, type, title, body)
     SELECT $1, m.user_id, $3, $4, $5, $6 FROM memberships m
     WHERE m.group_id=$1 AND m.user_id<>$2`,
    [groupId, actorId, homeworkId, type, title, body]
  );
}

app.get('/api/subjects', wrap(async (req, res) =>
  res.json((await pool.query('SELECT id, name, source, created_by FROM subjects WHERE group_id=$1 ORDER BY name', [req.gid])).rows)));

app.delete('/api/subjects/:id', wrap(async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id <= 0) return res.status(400).json({ error: 'Некорректный предмет' });
  const { rows } = await pool.query(
    'SELECT id, name, source, created_by FROM subjects WHERE id=$1 AND group_id=$2',
    [id, req.gid]
  );
  const subject = rows[0];
  if (!subject) return res.status(404).json({ error: 'Предмет не найден в этой группе' });
  if (subject.source === 'schedule') return res.status(403).json({ error: 'Предмет из расписания нельзя удалить вручную' });
  if (!canEditAny(req.role) && String(subject.created_by) !== String(req.user.id)) {
    return res.status(403).json({ error: 'Можно удалить только предмет, который добавил ты' });
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    // Keep existing homework: detach it from the catalog entry but preserve the subject label.
    await client.query(
      'UPDATE homework SET subject_label=COALESCE(subject_label, $1), subject_id=NULL WHERE subject_id=$2 AND group_id=$3',
      [subject.name, id, req.gid]
    );
    await client.query('DELETE FROM subjects WHERE id=$1 AND group_id=$2', [id, req.gid]);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
  res.status(204).end();
}));

const SELECT = `SELECT h.*, COALESCE(s.name, h.subject_label, 'Без предмета') AS subject_name, COALESCE(u.display_name, u.first_name) AS author
  FROM homework h LEFT JOIN subjects s ON s.id=h.subject_id JOIN users u ON u.id=h.created_by`;

app.get('/api/homework', wrap(async (req, res) => {
  const { from, to, subject, q, progress, hide_done } = req.query;
  const p = [req.gid], where = ['h.group_id=$1'];
  if (from) { p.push(from); where.push('h.due_date >= $' + p.length); }
  if (to) { p.push(to); where.push('h.due_date <= $' + p.length); }
  if (subject) {
    const subjectId = Number(subject);
    if (!Number.isSafeInteger(subjectId) || subjectId <= 0) return res.status(400).json({ error: 'Некорректный предмет' });
    p.push(subjectId); where.push('h.subject_id = $' + p.length);
  }
  if (q) {
    p.push('%' + String(q).trim().slice(0, 100) + '%');
    const param = '$' + p.length;
    where.push('(h.description ILIKE ' + param + ' OR COALESCE(s.name, h.subject_label, \'\') ILIKE ' + param + ' OR COALESCE(h.teacher, \'\') ILIKE ' + param + ')');
  }
  const validProgress = ['not_started', 'in_progress', 'done'];
  if (progress && progress !== 'all') {
    if (!validProgress.includes(String(progress))) return res.status(400).json({ error: 'Некорректный статус задания' });
    if (progress === 'not_started') where.push('hp.status IS NULL');
    else { p.push(progress); where.push('hp.status = $' + p.length); }
  }
  if (hide_done === '1') where.push("hp.status IS DISTINCT FROM 'done'");
  const userParam = p.length + 1;
  p.push(req.user.id);
  where.push('(h.is_private = FALSE OR h.created_by = $' + userParam + ')');
  const listSelect = `SELECT h.*, COALESCE(s.name, h.subject_label, 'Без предмета') AS subject_name, COALESCE(u.display_name, u.first_name) AS author, hp.status AS progress_status FROM homework h LEFT JOIN subjects s ON s.id=h.subject_id JOIN users u ON u.id=h.created_by LEFT JOIN homework_progress hp ON hp.homework_id=h.id AND hp.user_id=$${userParam}`;
  res.json((await pool.query(`${listSelect} WHERE ${where.join(' AND ')} ORDER BY h.due_date, h.id LIMIT 500`, p)).rows);
}));

const progressSchema = z.object({ status: z.enum(['not_started', 'in_progress', 'done']) });

app.get('/api/homework/:id/progress', wrap(async (req, res) => {
  const { rows } = await pool.query(
    `SELECT p.status
     FROM homework h
     LEFT JOIN homework_progress p ON p.homework_id=h.id AND p.user_id=$3
     WHERE h.id=$1 AND h.group_id=$2 AND (h.is_private=FALSE OR h.created_by=$3)`,
    [Number(req.params.id), req.gid, req.user.id]
  );
  if (!rows.length) return res.status(404).json({ error: 'Не найдено' });
  res.json({ status: rows[0].status || 'not_started' });
}));

app.put('/api/homework/:id/progress', wrap(async (req, res) => {
  const { status } = progressSchema.parse(req.body);
  const { rows } = await pool.query(
    'SELECT id FROM homework WHERE id=$1 AND group_id=$2 AND (is_private=FALSE OR created_by=$3)',
    [Number(req.params.id), req.gid, req.user.id]
  );
  if (!rows.length) return res.status(404).json({ error: 'Не найдено' });
  if (status === 'not_started') {
    await pool.query('DELETE FROM homework_progress WHERE homework_id=$1 AND user_id=$2', [Number(req.params.id), req.user.id]);
  } else {
    await pool.query(
      `INSERT INTO homework_progress (homework_id, user_id, status)
       VALUES ($1,$2,$3)
       ON CONFLICT (homework_id, user_id)
       DO UPDATE SET status=EXCLUDED.status, updated_at=now()`,
      [Number(req.params.id), req.user.id, status]
    );
  }
  res.json({ status });
}));

app.get('/api/homework/:id', wrap(async (req, res) => {
  const { rows } = await pool.query(`${SELECT} WHERE h.id=$1 AND h.group_id=$2 AND (h.is_private=FALSE OR h.created_by=$3)`, [Number(req.params.id), req.gid, req.user.id]);
  rows[0] ? res.json(rows[0]) : res.status(404).json({ error: 'Не найдено' });
}));

app.post('/api/homework', wrap(async (req, res) => {
  const d = hwSchema.parse(req.body);
  const sid = await resolveSubject(d, req);
  const { rows } = await pool.query(
    `INSERT INTO homework (subject_id, due_date, description, teacher, link, created_by, group_id, is_private)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
    [sid, d.due_date, d.description, d.teacher || null, d.link || null, req.user.id, req.gid, d.is_private]);
  const created = (await pool.query(`${SELECT} WHERE h.id=$1`, [rows[0].id])).rows[0];
  if (!created.is_private) await notifyGroup({ groupId: req.gid, actorId: req.user.id, homeworkId: rows[0].id, type: 'homework_created', title: 'Новое задание', body: `${created.subject_name}: ${created.description.slice(0, 180)}` });
  res.status(201).json(created);
}));

// Править и удалять: админ и редактор — любые, участник — только свои
async function canModify(req) {
  const { rows } = await pool.query('SELECT created_by, is_private FROM homework WHERE id=$1 AND group_id=$2', [Number(req.params.id), req.gid]);
  if (!rows[0]) return 'missing';
  const owner = String(rows[0].created_by) === String(req.user.id);
  if (rows[0].is_private) return owner;
  return canEditAny(req.role) || owner;
}

const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;
const ALLOWED_ATTACHMENT_TYPES = new Map([
  ['.pdf', ['application/pdf']],
  ['.doc', ['application/msword', 'application/octet-stream']],
  ['.docx', ['application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'application/octet-stream']],
  ['.xls', ['application/vnd.ms-excel', 'application/octet-stream']],
  ['.xlsx', ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'application/octet-stream']],
  ['.ppt', ['application/vnd.ms-powerpoint', 'application/octet-stream']],
  ['.pptx', ['application/vnd.openxmlformats-officedocument.presentationml.presentation', 'application/octet-stream']],
  ['.txt', ['text/plain', 'application/octet-stream']],
  ['.csv', ['text/csv', 'application/csv', 'application/octet-stream']],
  ['.jpg', ['image/jpeg', 'application/octet-stream']],
  ['.jpeg', ['image/jpeg', 'application/octet-stream']],
  ['.png', ['image/png', 'application/octet-stream']],
  ['.webp', ['image/webp', 'application/octet-stream']],
  ['.zip', ['application/zip', 'application/x-zip-compressed', 'application/octet-stream']]
]);
const safeAttachmentName = value => {
  const name = path.basename(String(value || '').replace(/[\\/]/g, '_')).replace(/[\x00-\x1f\x7f]/g, '').trim();
  return name.slice(0, 180) || 'file';
};
const attachmentSelect = `SELECT a.id, a.homework_id, a.name, a.mime_type, a.size_bytes, a.uploaded_by, a.created_at,
  COALESCE(u.display_name, u.first_name, 'Участник') AS uploader
  FROM attachments a LEFT JOIN users u ON u.id=a.uploaded_by`;

app.get('/api/homework/:id/attachments', wrap(async (req, res) => {
  const homeworkId = Number(req.params.id);
  if (!Number.isSafeInteger(homeworkId) || homeworkId <= 0) return res.status(400).json({ error: 'Некорректное задание' });
  const { rows: [homework] } = await pool.query(
    'SELECT id FROM homework WHERE id=$1 AND group_id=$2 AND (is_private=FALSE OR created_by=$3)',
    [homeworkId, req.gid, req.user.id]
  );
  if (!homework) return res.status(404).json({ error: 'Задание не найдено' });
  const { rows } = await pool.query(`${attachmentSelect}
    WHERE a.homework_id=$1 AND a.storage_data IS NOT NULL ORDER BY a.created_at, a.id`, [homeworkId]);
  res.json(rows);
}));

app.post('/api/homework/:id/attachments', express.raw({ type: 'application/octet-stream', limit: MAX_ATTACHMENT_BYTES }), wrap(async (req, res) => {
  const homeworkId = Number(req.params.id);
  if (!Number.isSafeInteger(homeworkId) || homeworkId <= 0) return res.status(400).json({ error: 'Некорректное задание' });
  const allowed = await canModify(req);
  if (allowed === 'missing') return res.status(404).json({ error: 'Задание не найдено' });
  if (!canEditAny(req.role) || !allowed) return res.status(403).json({ error: 'Добавлять файлы могут только администраторы и редакторы' });
  if (!Buffer.isBuffer(req.body) || req.body.length === 0) return res.status(400).json({ error: 'Выберите файл для загрузки' });
  if (req.body.length > MAX_ATTACHMENT_BYTES) return res.status(413).json({ error: 'Максимальный размер файла — 10 МБ' });

  let originalName;
  try { originalName = safeAttachmentName(decodeURIComponent(req.headers['x-file-name'] || '')); }
  catch { return res.status(400).json({ error: 'Некорректное имя файла' }); }
  const extension = path.extname(originalName).toLowerCase();
  const mimeType = String(req.headers['x-file-mime'] || 'application/octet-stream').split(';')[0].trim().toLowerCase();
  const acceptedTypes = ALLOWED_ATTACHMENT_TYPES.get(extension);
  if (!acceptedTypes || !acceptedTypes.includes(mimeType)) {
    return res.status(415).json({ error: 'Формат не поддерживается. Можно прикрепить PDF, Office, TXT, CSV, изображения или ZIP.' });
  }

  const { rows: [homework] } = await pool.query('SELECT group_id FROM homework WHERE id=$1 AND group_id=$2', [homeworkId, req.gid]);
  if (!homework) return res.status(404).json({ error: 'Задание не найдено' });
  const { rows: [fileCount] } = await pool.query(
    'SELECT count(*)::int AS count FROM attachments WHERE homework_id=$1 AND storage_data IS NOT NULL',
    [homeworkId]
  );
  if (fileCount.count >= 20) return res.status(413).json({ error: 'К одному заданию можно прикрепить не более 20 файлов' });
  const { rows: [attachment] } = await pool.query(
    `INSERT INTO attachments (homework_id, kind, file_id, name, storage_data, mime_type, size_bytes, uploaded_by)
     VALUES ($1,$2,$3,$4,$5,$2,$6,$7)
     RETURNING id, homework_id, name, mime_type, size_bytes, uploaded_by, created_at`,
    [homeworkId, mimeType, crypto.randomUUID(), originalName, req.body, req.body.length, req.user.id]
  );
  res.status(201).json(attachment);
}));

app.get('/api/homework/:homeworkId/attachments/:attachmentId', wrap(async (req, res) => {
  const homeworkId = Number(req.params.homeworkId), attachmentId = Number(req.params.attachmentId);
  if (!Number.isSafeInteger(homeworkId) || !Number.isSafeInteger(attachmentId) || homeworkId <= 0 || attachmentId <= 0) {
    return res.status(400).json({ error: 'Некорректный файл' });
  }
  const { rows: [file] } = await pool.query(
    `SELECT a.name, a.mime_type, a.storage_data
     FROM attachments a JOIN homework h ON h.id=a.homework_id
     WHERE a.id=$1 AND a.homework_id=$2 AND h.group_id=$3
       AND (h.is_private=FALSE OR h.created_by=$4) AND a.storage_data IS NOT NULL`,
    [attachmentId, homeworkId, req.gid, req.user.id]
  );
  if (!file) return res.status(404).json({ error: 'Файл не найден' });
  res.set({
    'Content-Type': file.mime_type || 'application/octet-stream',
    'Content-Length': String(file.storage_data.length),
    'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(file.name || 'file')}`,
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'private, no-store'
  });
  res.send(file.storage_data);
}));

app.delete('/api/homework/:homeworkId/attachments/:attachmentId', wrap(async (req, res) => {
  const homeworkId = Number(req.params.homeworkId), attachmentId = Number(req.params.attachmentId);
  if (!Number.isSafeInteger(homeworkId) || !Number.isSafeInteger(attachmentId) || homeworkId <= 0 || attachmentId <= 0) {
    return res.status(400).json({ error: 'Некорректный файл' });
  }
  const { rows: [homework] } = await pool.query(
    'SELECT id, created_by, is_private FROM homework WHERE id=$1 AND group_id=$2',
    [homeworkId, req.gid]
  );
  if (!homework) return res.status(404).json({ error: 'Задание не найдено' });
  const owner = String(homework.created_by) === String(req.user.id);
  if (!canEditAny(req.role) || (homework.is_private && !owner)) {
    return res.status(403).json({ error: 'Удалять файлы могут только администраторы и редакторы' });
  }
  const result = await pool.query('DELETE FROM attachments WHERE id=$1 AND homework_id=$2 AND storage_data IS NOT NULL', [attachmentId, homeworkId]);
  if (!result.rowCount) return res.status(404).json({ error: 'Файл не найден' });
  res.status(204).end();
}));

app.put('/api/homework/:id', wrap(async (req, res) => {
  const ok = await canModify(req);
  if (ok === 'missing') return res.status(404).json({ error: 'Не найдено' });
  if (!ok) return res.status(403).json({ error: 'Нет прав на редактирование' });
  const d = hwSchema.parse(req.body);
  const sid = await resolveSubject(d, req);
  await pool.query(
    `UPDATE homework SET subject_id=$1, due_date=$2, description=$3, teacher=$4, link=$5, updated_by=$6, is_private=$7, updated_at=now()
     WHERE id=$8 AND group_id=$9`,
    [sid, d.due_date, d.description, d.teacher || null, d.link || null, req.user.id, d.is_private, Number(req.params.id), req.gid]);
  const updated = (await pool.query(`${SELECT} WHERE h.id=$1`, [Number(req.params.id)])).rows[0];
  if (!updated.is_private) await notifyGroup({ groupId: req.gid, actorId: req.user.id, homeworkId: Number(req.params.id), type: 'homework_updated', title: 'Задание изменено', body: `${updated.subject_name}: ${updated.description.slice(0, 180)}` });
  res.json(updated);
}));

app.delete('/api/homework/:id', wrap(async (req, res) => {
  const ok = await canModify(req);
  if (ok === 'missing') return res.status(404).json({ error: 'Не найдено' });
  if (!ok) return res.status(403).json({ error: 'Нет прав на удаление' });
  const homeworkId = Number(req.params.id);
  const deleted = (await pool.query(`${SELECT} WHERE h.id=$1 AND h.group_id=$2`, [homeworkId, req.gid])).rows[0];
  if (!deleted) return res.status(404).json({ error: 'Не найдено' });
  // Remove related feed entries instead of leaving notifications for homework that no longer exists.
  await pool.query('DELETE FROM notifications WHERE group_id=$1 AND homework_id=$2', [req.gid, homeworkId]);
  await pool.query('DELETE FROM homework WHERE id=$1 AND group_id=$2', [homeworkId, req.gid]);
  res.status(204).end();
}));

// ---- Управление группой (только админ группы) ----
app.patch('/api/groups/current', adminOnly, wrap(async (req, res) => {
  const { name } = z.object({ name: z.string().trim().min(2, 'Название слишком короткое').max(60) }).parse(req.body);
  const { rows } = await pool.query('UPDATE groups SET name=$1 WHERE id=$2 RETURNING id, name', [name, req.gid]);
  res.json(rows[0]);
}));
app.delete('/api/groups/current', adminOnly, wrap(async (req, res) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    // Delete dependent records in a safe order before removing the group itself.
    await client.query('DELETE FROM homework_history WHERE homework_id IN (SELECT id FROM homework WHERE group_id=$1)', [req.gid]);
    await client.query('DELETE FROM notifications WHERE group_id=$1', [req.gid]);
    await client.query('DELETE FROM schedule_lessons WHERE group_id=$1', [req.gid]);
    await client.query('DELETE FROM homework WHERE group_id=$1', [req.gid]);
    await client.query('DELETE FROM subjects WHERE group_id=$1', [req.gid]);
    await client.query('DELETE FROM memberships WHERE group_id=$1', [req.gid]);
    const deleted = await client.query('DELETE FROM groups WHERE id=$1', [req.gid]);
    if (!deleted.rowCount) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Группа не найдена' });
    }
    await client.query('COMMIT');
    res.status(204).end();
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}));

app.get('/api/schedule/catalog', wrap(async (_req, res) => {
  res.json(await getScheduleCatalog());
}));
app.post('/api/schedule/refresh', adminOnly, wrap(async (_req, res) => {
  const result = await refreshScheduleCatalog();
  res.status(200).json({ ok: true, ...result, message: 'Используется сохранённый в сборке каталог. Файлы обновляются GitHub Actions.' });
}));
app.get('/api/schedule/current', wrap(async (req, res) => {
  const { rows: [group] } = await pool.query(
    'SELECT schedule_institute, schedule_group, schedule_source, schedule_synced_at FROM groups WHERE id=$1',
    [req.gid]
  );
  // Update already-linked groups when a newer bundled MISIS file ships with the deployment.
  if (group?.schedule_institute && group?.schedule_group) {
    try {
      let resolvedInstitute = group.schedule_institute;
      let parsed;
      try {
        parsed = await importGroupSchedule(pool, resolvedInstitute, group.schedule_group);
      } catch (error) {
        // Old catalog versions could expose a group under a neighbouring prefix.
        // Remap only when the exact code now belongs to one institute unambiguously.
        if (!String(error?.message || '').includes('Группа не найдена в локальном каталоге этого института.')) throw error;
        const catalog = await getScheduleCatalog();
        const uniqueInstitute = findUniqueInstituteForGroup(catalog, group.schedule_group);
        if (!uniqueInstitute || uniqueInstitute === resolvedInstitute) throw error;
        resolvedInstitute = uniqueInstitute;
        parsed = await importGroupSchedule(pool, resolvedInstitute, group.schedule_group);
      }
      const catalogVersion = parsed.catalog_generated_at ? new Date(parsed.catalog_generated_at).getTime() : 0;
      const savedVersion = group.schedule_synced_at ? new Date(group.schedule_synced_at).getTime() : 0;
      const instituteChanged = resolvedInstitute !== group.schedule_institute;
      const scheduleChanged = instituteChanged || catalogVersion > savedVersion;
      const { rows: [subjectState] } = await pool.query(
        `SELECT
           EXISTS (
             SELECT 1 FROM unnest($1::text[]) AS expected(subject_name)
             WHERE NOT EXISTS (
               SELECT 1 FROM subjects s WHERE s.group_id=$2 AND s.name=expected.subject_name
             )
           ) AS missing,
           EXISTS (
             SELECT 1 FROM subjects s
             WHERE s.group_id=$2 AND s.source='schedule'
               AND NOT (s.name = ANY($1::text[]))
               AND NOT EXISTS (SELECT 1 FROM homework h WHERE h.subject_id=s.id)
           ) AS stale`,
        [parsed.subjects, req.gid]
      );
      // Repair subject lists for groups imported before schedule subjects were persisted.
      if (scheduleChanged || subjectState.missing || subjectState.stale) {
        const client = await pool.connect();
        try {
          await client.query('BEGIN');
          await syncScheduleSubjects(client, req.gid, req.user.id, parsed.subjects);
          if (scheduleChanged) {
            await client.query('DELETE FROM schedule_lessons WHERE group_id=$1', [req.gid]);
            for (const lesson of parsed.lessons) {
              await client.query(
                'INSERT INTO schedule_lessons (group_id, weekday, time_label, subject, teacher, room, week_type, lesson_type, subgroup, source_sheet, source_row) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)',
                [req.gid, lesson.day, lesson.time, lesson.subject, lesson.teacher, lesson.room, lesson.week_type || 'both', lesson.lesson_type || '', lesson.subgroup || 'both', lesson.source_sheet, lesson.source_row]
              );
            }
            await client.query(
              'UPDATE groups SET schedule_institute=$1,schedule_source=$2,schedule_synced_at=$3 WHERE id=$4',
              [resolvedInstitute, parsed.source, parsed.catalog_generated_at, req.gid]
            );
          }
          await client.query('COMMIT');
          if (scheduleChanged) {
            group.schedule_institute = resolvedInstitute;
            group.schedule_synced_at = parsed.catalog_generated_at;
          }
        } catch (error) {
          await client.query('ROLLBACK');
          throw error;
        } finally { client.release(); }
      }
    } catch (error) {
      console.error('[schedule] Could not refresh linked group ' + group.schedule_group + ':', error?.message || error);
    }
  }
  const { rows: lessons } = await pool.query(
    'SELECT id, weekday, time_label, subject, teacher, room, week_type, lesson_type, subgroup FROM schedule_lessons WHERE group_id=$1 ORDER BY weekday, time_label, subject',
    [req.gid]
  );
  res.json({ ...group, lessons });
}));
app.get('/api/exams/current', wrap(async (req, res) => {
  const { rows: [group] } = await pool.query(
    'SELECT schedule_institute, schedule_group FROM groups WHERE id=$1',
    [req.gid]
  );
  if (!group?.schedule_institute || !group?.schedule_group) {
    return res.json({ status: 'group_not_linked', exams: [], source_updated_at: null });
  }
  const result = await getExamScheduleForGroup(group.schedule_institute, group.schedule_group);
  res.json(result);
}));
app.post('/api/schedule/import', adminOnly, wrap(async (req, res) => {
  const data = z.object({
    institute: z.string().trim().min(2).max(120),
    group: z.string().trim().min(3).max(40)
  }).parse(req.body);
  let parsed;
  try {
    parsed = await importGroupSchedule(pool, data.institute, data.group);
  } catch (error) {
    return res.status(422).json({ error: error.message || 'Не удалось разобрать расписание' });
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await syncScheduleSubjects(client, req.gid, req.user.id, parsed.subjects);
    await client.query('DELETE FROM schedule_lessons WHERE group_id=$1', [req.gid]);
    for (const lesson of parsed.lessons) {
      await client.query(
        `INSERT INTO schedule_lessons (group_id, weekday, time_label, subject, teacher, room, week_type, lesson_type, subgroup, source_sheet, source_row)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
        [req.gid, lesson.day, lesson.time, lesson.subject, lesson.teacher, lesson.room, lesson.week_type || 'both', lesson.lesson_type || '', lesson.subgroup || 'both', lesson.source_sheet, lesson.source_row]
      );
    }
    await client.query(
      'UPDATE groups SET schedule_institute=$1, schedule_group=$2, schedule_source=$3, schedule_synced_at=$4 WHERE id=$5',
      [parsed.institute, parsed.group, parsed.source, parsed.catalog_generated_at || new Date().toISOString(), req.gid]
    );
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
  res.json({ institute: parsed.institute, group: parsed.group, subjects_imported: parsed.subjects.length, lessons_imported: parsed.lessons.length, synced_at: new Date().toISOString() });
}));
app.get('/api/invite', adminOnly, wrap(async (req, res) =>
  res.json({ code: (await pool.query('SELECT invite_code FROM groups WHERE id=$1', [req.gid])).rows[0].invite_code })));
app.post('/api/invite', adminOnly, wrap(async (req, res) => {
  const { rows } = await pool.query('UPDATE groups SET invite_code=$1 WHERE id=$2 RETURNING invite_code', [newCode(), req.gid]);
  res.json({ code: rows[0].invite_code });
}));
app.get('/api/members', adminOnly, wrap(async (req, res) => res.json((await pool.query(
  `SELECT u.id AS user_id, COALESCE(u.display_name, u.first_name) AS first_name, u.username, m.role FROM memberships m JOIN users u ON u.id=m.user_id
   WHERE m.group_id=$1 ORDER BY m.role, u.first_name`, [req.gid])).rows)));
app.patch('/api/members/:uid', adminOnly, wrap(async (req, res) => {
  const { role } = z.object({ role: z.enum(['admin', 'editor', 'member']) }).parse(req.body);
  if (String(req.params.uid) === String(req.user.id)) return res.status(400).json({ error: 'Нельзя менять свою роль' });
  await pool.query('UPDATE memberships SET role=$1 WHERE group_id=$2 AND user_id=$3', [role, req.gid, req.params.uid]);
  res.json({ ok: true });
}));
app.delete('/api/members/:uid', adminOnly, wrap(async (req, res) => {
  if (String(req.params.uid) === String(req.user.id)) return res.status(400).json({ error: 'Нельзя убрать себя' });
  await pool.query('DELETE FROM memberships WHERE group_id=$1 AND user_id=$2', [req.gid, req.params.uid]);
  res.status(204).end();
}));

app.use('/api', (err, _req, res, _next) => {
  if (err instanceof z.ZodError) return res.status(400).json({ error: err.issues.map(i => i.message).join('; ') });
  console.error(err); res.status(500).json({ error: 'Ошибка сервера' });
});


// ---- Доставка общих напоминаний в Telegram ----
// Каждый участник должен предварительно открыть личный чат с ботом и нажать Start.
async function deliverDueReminders() {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const lock = await client.query('SELECT pg_try_advisory_xact_lock(7281946301) AS locked');
    if (!lock.rows[0]?.locked) { await client.query('ROLLBACK'); return; }
    const { rows } = await client.query(
      `SELECT n.id, n.user_id, n.title, n.body, n.telegram_attempts, g.name AS group_name
       FROM notifications n
       JOIN groups g ON g.id=n.group_id
       WHERE n.type='custom_reminder' AND n.broadcast_id IS NOT NULL
         AND n.telegram_sent_at IS NULL AND n.telegram_attempts < 8
         AND n.scheduled_at <= now()
       ORDER BY n.scheduled_at, n.id
       LIMIT 40
       FOR UPDATE OF n SKIP LOCKED`
    );
    for (const reminder of rows) {
      let sent = false;
      let errorText = '';
      try {
        const response = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/sendMessage`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            chat_id: String(reminder.user_id),
            text: `🔔 Напоминание группы «${reminder.group_name}»\n\n${reminder.title}${reminder.body ? '\n\n' + reminder.body : ''}`
          })
        });
        const payload = await response.json().catch(() => ({}));
        sent = response.ok && payload.ok === true;
        if (!sent) errorText = payload.description || `Telegram API: HTTP ${response.status}`;
      } catch (error) {
        errorText = error?.message || 'Не удалось связаться с Telegram';
      }
      const attempts = reminder.telegram_attempts + 1;
      // 403 means the user has not started the bot or has blocked it; retrying cannot fix this.
      const terminal = /blocked|bot can't initiate conversation|user is deactivated|chat not found/i.test(errorText);
      await client.query(
        `UPDATE notifications
         SET telegram_sent_at=CASE WHEN $2 THEN now() ELSE telegram_sent_at END,
             telegram_attempts=$3,
             telegram_last_error=$4
         WHERE id=$1`,
        [reminder.id, sent, terminal ? 8 : attempts, sent ? null : errorText.slice(0, 500)]
      );
    }
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('[reminders] Telegram delivery failed:', error?.message || error);
  } finally {
    client.release();
  }
}
setInterval(() => { deliverDueReminders().catch(error => console.error('[reminders] worker error:', error)); }, 15_000);
setTimeout(() => { deliverDueReminders().catch(error => console.error('[reminders] worker error:', error)); }, 2_000);


// ---- Telegram commands: schedule and homework ----
const BOT_TIME_ZONE = 'Europe/Moscow';
const BOT_DAYS = ['воскресенье', 'понедельник', 'вторник', 'среда', 'четверг', 'пятница', 'суббота'];
const BOT_DAY_INDEX = value => {
  const v = String(value ?? '').toLowerCase().replace(/ё/g, 'е').replace(/\./g, '').trim();
  const names = [['вс','воскресенье'],['пн','понедельник'],['вт','вторник'],['ср','среда'],['чт','четверг'],['пт','пятница'],['сб','суббота']];
  return names.findIndex(parts => parts.some(part => v === part || v.startsWith(part)));
};
function botTodayParts() {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: BOT_TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date());
  const get = type => Number(parts.find(part => part.type === type)?.value);
  return { year: get('year'), month: get('month'), day: get('day') };
}
function botDateAtOffset(offset = 0) {
  const p = botTodayParts();
  const date = new Date(Date.UTC(p.year, p.month - 1, p.day + offset));
  return { date, iso: date.toISOString().slice(0, 10), weekday: date.getUTCDay() };
}
function botAcademicWeekType(date) {
  // Та же формула, что и в календаре приложения. Не меняем расчёт учебной недели.
  const startYear = date.getUTCMonth() >= 8 ? date.getUTCFullYear() : date.getUTCFullYear() - 1;
  const sep1 = new Date(Date.UTC(startYear, 8, 1));
  const monday = new Date(sep1);
  monday.setUTCDate(sep1.getUTCDate() - ((sep1.getUTCDay() + 6) % 7));
  const current = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
  const weekNumber = Math.max(1, Math.floor((current - monday.getTime()) / 604800000) + 1);
  return weekNumber % 2 ? 'upper' : 'lower';
}
const botDateLabel = date => new Intl.DateTimeFormat('ru-RU', { timeZone: 'UTC', day: 'numeric', month: 'long' }).format(date);
const botTime = value => String(value || '').replace(/\s*-\s*/, '–');
async function telegramCall(method, payload) {
  const response = await fetch('https://api.telegram.org/bot' + BOT_TOKEN + '/' + method, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload)
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok || result.ok !== true) throw new Error(result.description || ('Telegram API HTTP ' + response.status));
  return result.result;
}
async function telegramReply(chatId, text, parseMode = undefined) {
  let remaining = String(text || '');
  while (remaining.length) {
    let split = remaining.length > 3900 ? remaining.lastIndexOf('\n', 3900) : remaining.length;
    if (split < 1000) split = Math.min(3900, remaining.length);
    const chunk = remaining.slice(0, split);
    remaining = remaining.slice(split).trimStart();
    await telegramCall('sendMessage', {
      chat_id: chatId, text: chunk, disable_web_page_preview: true,
      ...(parseMode ? { parse_mode: parseMode } : {})
    });
  }
}
const botHtml = value => String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
async function botResolveGroup(userId, requestedId, chatId) {
  const { rows } = await pool.query(
    'SELECT g.id, g.name, g.schedule_group, m.role FROM memberships m JOIN groups g ON g.id=m.group_id WHERE m.user_id=$1 ORDER BY g.name, g.id',
    [userId]
  );
  if (!rows.length) {
    await telegramReply(chatId, 'У тебя пока нет группы в дневнике. Сначала открой приложение и вступи в группу по приглашению.');
    return null;
  }
  if (requestedId) {
    const group = rows.find(item => String(item.id) === String(requestedId));
    if (!group) {
      await telegramReply(chatId, 'Не нашла такую группу среди твоих. Проверь выбранные группы в приложении и номер группы в команде.');
      return null;
    }
    return group;
  }
  if (rows.length > 1) {
    await telegramReply(chatId, 'У тебя несколько групп. Добавь номер группы к команде, например: /today ' + rows[0].id + '.\nПроверь номер группы в приложении.');
    return null;
  }
  return rows[0];
}
function botScheduleStatus(date) {
  if (date.getUTCFullYear() < 2027) return 'available';
  return date.getUTCFullYear() === 2027 && date.getUTCMonth() === 0 ? 'exam_period' : 'unknown';
}
async function botLessonsForDate(groupId, date) {
  if (botScheduleStatus(date) !== 'available') return [];
  const weekType = botAcademicWeekType(date);
  const { rows } = await pool.query(
    'SELECT weekday, time_label, subject, teacher, room, week_type, lesson_type, subgroup FROM schedule_lessons WHERE group_id=$1 ORDER BY time_label, subject',
    [groupId]
  );
  return rows.filter(lesson =>
    BOT_DAY_INDEX(lesson.weekday) === date.getUTCDay() &&
    (!lesson.week_type || lesson.week_type === 'both' || lesson.week_type === weekType)
  ).sort((a, b) => String(a.time_label).localeCompare(String(b.time_label), 'ru', { numeric: true }));
}
function botFormatLessons(lessons) {
  if (!lessons.length) return '<i>Пар нет.</i>';
  return lessons.map((lesson, index) => {
    const details = [
      lesson.lesson_type ? botHtml(lesson.lesson_type) : '',
      lesson.subgroup && lesson.subgroup !== 'both' ? 'Подгруппа: ' + botHtml(lesson.subgroup) : '',
      lesson.room ? 'Аудитория: ' + botHtml(lesson.room) : '',
      lesson.teacher ? 'Преподаватель: ' + botHtml(lesson.teacher) : ''
    ].filter(Boolean);
    return '<b>' + (index + 1) + '. ' + botHtml(botTime(lesson.time_label)) + ' · ' + botHtml(lesson.subject) + '</b>' +
      (details.length ? '\n' + details.join(' · ') : '');
  }).join('\n\n────────────────────\n\n');
}
async function botHandleCommand(message) {
  const chatId = message.chat?.id;
  const userId = message.from?.id;
  if (!chatId || !userId || message.from?.is_bot) return;
  const match = String(message.text || '').trim().match(/^\/([a-z_]+)(?:@[a-z0-9_]+)?(?:\s+(\d+))?/i);
  if (!match) return;
  const command = match[1].toLowerCase();
  const requestedGroup = match[2];
  const startPayload = String(message.text || '').trim().split(/\s+/, 2)[1] || '';
  try {
    if (command === 'start') {
      const inviteCode = startPayload.match(/^join_([a-f0-9]{8})$/i)?.[1]?.toUpperCase();
      const webAppUrl = 'https://bro67.onrender.com' + (inviteCode ? '?join=' + encodeURIComponent(inviteCode) : '');
      await telegramCall('sendMessage', {
        chat_id: chatId,
        text: inviteCode
          ? 'Тебя пригласили в группу Дневника ДЗ. Нажми кнопку ниже — приложение автоматически добавит тебя в группу.'
          : 'Привет! Я бот Дневника ДЗ — твой помощник по учёбе.\\n\\nЗдесь можно быстро посмотреть расписание на сегодня и завтра, посмотреть домашние задания.\\n\\nЧтобы начать, открой дневник кнопкой ниже. Войди в приложение и выбери свою учебную группу. А команды бота всегда можно посмотреть через /help.',
        reply_markup: {
          inline_keyboard: [[{
            text: 'Использовать дневник',
            web_app: { url: webAppUrl }
          }]]
        },
        disable_web_page_preview: true
      });
      return;
    }
    if (command === 'help') {
      await telegramReply(chatId, 'Команды дневника\n\n/today — расписание на сегодня\n/tomorrow — расписание на завтра\n/homework — задания на ближайшие 7 дней\n\nЕсли групп несколько, укажи номер после команды: /today 12.\nЧтобы получать личные сообщения от бота, сначала нажми Start в этом чате.');
      return;
    }
    if (!['today', 'tomorrow', 'homework'].includes(command)) {
      await telegramReply(chatId, 'Не знаю такую команду. Посмотри доступные: /help');
      return;
    }
    const group = await botResolveGroup(userId, requestedGroup, chatId);
    if (!group) return;
    if (command === 'homework') {
      const today = botDateAtOffset(0), until = botDateAtOffset(7);
      const { rows } = await pool.query(
        "SELECT h.due_date::text AS due_date, COALESCE(s.name, h.subject_label, 'Без предмета') AS subject_name, h.description, h.link FROM homework h LEFT JOIN subjects s ON s.id=h.subject_id WHERE h.group_id=$1 AND h.is_private=FALSE AND h.due_date >= $2::date AND h.due_date <= $3::date ORDER BY h.due_date, subject_name, h.id LIMIT 30",
        [group.id, today.iso, until.iso]
      );
      await telegramReply(chatId, rows.length
        ? '<b>Задания на ближайшие 7 дней</b>\nГруппа: ' + botHtml(group.name) + '\n\n' +
          rows.map((item, index) =>
            '<b>' + (index + 1) + '. ' + botDateLabel(new Date(item.due_date + 'T00:00:00Z')) + ' · ' + botHtml(item.subject_name) + '</b>\n' +
            botHtml(String(item.description || '').slice(0, 700)) + (item.link ? '\n🔗 ' + botHtml(item.link) : '')
          ).join('\n\n──────────────\n\n')
        : 'На ближайшие 7 дней заданий нет.',
        rows.length ? 'HTML' : undefined
      );
      return;
    }
    if (!group.schedule_group) {
      await telegramReply(chatId, 'Для группы «' + group.name + '» ещё не подключено расписание. Его может импортировать администратор в приложении.');
      return;
    }
    if (command === 'today' || command === 'tomorrow') {
      const offset = command === 'today' ? 0 : 1;
      const target = botDateAtOffset(offset);
      const status = botScheduleStatus(target.date);
      const label = offset ? 'Завтра' : 'Сегодня';
      if (status !== 'available') {
        const note = status === 'exam_period'
          ? 'Январь — экзаменационный период. Даты экзаменов пока не внесены в дневник.'
          : 'Расписание второго семестра пока не опубликовано. Обычные пары не показываю, чтобы не вводить тебя в заблуждение.';
        await telegramReply(chatId, '<b>' + label + ', ' + botDateLabel(target.date) + '</b>\nГруппа: ' + botHtml(group.name) + '\n\n' + note, 'HTML');
        return;
      }
      const lessons = await botLessonsForDate(group.id, target.date);
      await telegramReply(chatId,
        '<b>' + label + ', ' + botDateLabel(target.date) + '</b>\n' +
        'Группа: ' + botHtml(group.name) + '  ·  ' +
        (botAcademicWeekType(target.date) === 'upper' ? 'Верхняя' : 'Нижняя') + ' неделя\n\n' +
        botFormatLessons(lessons),
        'HTML'
      );
      return;
    }
  } catch (error) {
    console.error('[telegram commands] Failed:', error?.message || error);
    await telegramReply(chatId, 'Не получилось получить данные. Попробуй ещё раз чуть позже.').catch(() => {});
  }
}
async function startTelegramCommands() {
  try {
    const webhook = await telegramCall('getWebhookInfo', {});
    if (webhook?.url) {
      console.warn('[telegram commands] Long polling disabled: this bot already has a webhook configured.');
      return;
    }
    await telegramCall('setMyCommands', { commands: [
      { command: 'today', description: 'Расписание на сегодня' },
      { command: 'tomorrow', description: 'Расписание на завтра' },
      { command: 'homework', description: 'Задания на 7 дней' },
      { command: 'help', description: 'Все команды бота' }
    ] });
    let offset = 0;
    while (true) {
      try {
        const updates = await telegramCall('getUpdates', { offset, timeout: 25, allowed_updates: ['message'] });
        for (const update of updates || []) {
          offset = Math.max(offset, update.update_id + 1);
          if (update.message?.text) await botHandleCommand(update.message);
        }
      } catch (error) {
        console.error('[telegram commands] Polling error:', error?.message || error);
        await new Promise(resolve => setTimeout(resolve, 3000));
      }
    }
  } catch (error) {
    console.error('[telegram commands] Could not start:', error?.message || error);
  }
}
setTimeout(() => { startTelegramCommands().catch(error => console.error('[telegram commands] Startup failed:', error)); }, 3000);


const dist = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../client/dist');
if (fs.existsSync(dist)) { app.use(express.static(dist)); app.get('*', (_q, r) => r.sendFile(path.join(dist, 'index.html'))); }
app.listen(PORT, () => console.log(`Сервер: http://localhost:${PORT}`));
