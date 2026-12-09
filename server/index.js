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
pg.types.setTypeParser(1082, v => v); // DATE как строка YYYY-MM-DD, без сдвига часовых поясов

const { BOT_TOKEN, DATABASE_URL, PORT = 3000, GROUP_NAME = 'Моя группа' } = process.env;
if (!BOT_TOKEN || !DATABASE_URL) { console.error('Задайте BOT_TOKEN и DATABASE_URL в .env'); process.exit(1); }
const ADMINS = new Set((process.env.ADMIN_TG_IDS || '').split(',').map(s => s.trim()).filter(Boolean));
const AUTO_APPROVE = process.env.AUTO_APPROVE === 'true';
const pool = new pg.Pool({ connectionString: DATABASE_URL, ssl: process.env.PGSSL === 'true' ? { rejectUnauthorized: false } : false });

// ---- Код приглашения ----
await pool.query('CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
const newCode = () => crypto.randomBytes(4).toString('hex').toUpperCase();
await pool.query("INSERT INTO settings VALUES ('invite_code', $1) ON CONFLICT DO NOTHING", [newCode()]);
const getCode = async () => (await pool.query("SELECT value FROM settings WHERE key='invite_code'")).rows[0].value;

// ---- Проверка подписи Telegram initData ----
function verifyInitData(raw, maxAgeSec = 86400) {
  const params = new URLSearchParams(raw);
  const hash = params.get('hash');
  if (!hash) return null;
  params.delete('hash');
  const check = [...params.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => `${k}=${v}`).join('\n');
  const secret = crypto.createHmac('sha256', 'WebAppData').update(BOT_TOKEN).digest();
  const calc = crypto.createHmac('sha256', secret).update(check).digest('hex');
  const a = Buffer.from(calc), b = Buffer.from(hash);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  if (Date.now() / 1000 - Number(params.get('auth_date')) > maxAgeSec) return null;
  try { return JSON.parse(params.get('user')); } catch { return null; }
}

const wrap = fn => (req, res, next) => fn(req, res, next).catch(next);

const auth = wrap(async (req, res, next) => {
  const m = /^tma (.+)$/.exec(req.headers.authorization || '');
  const tg = m && verifyInitData(m[1]);
  if (!tg) return res.status(401).json({ error: 'Не удалось подтвердить пользователя Telegram' });
  const isAdmin = ADMINS.has(String(tg.id));
  const { rows } = await pool.query(
    `INSERT INTO users (id, first_name, last_name, username, role, is_active)
     VALUES ($1,$2,$3,$4,$5,$6)
     ON CONFLICT (id) DO UPDATE SET first_name=$2, last_name=$3, username=$4,
       role = CASE WHEN $5='admin' THEN 'admin' ELSE users.role END,
       is_active = CASE WHEN $5='admin' THEN TRUE ELSE users.is_active END
     RETURNING *`,
    [tg.id, tg.first_name, tg.last_name ?? null, tg.username ?? null, isAdmin ? 'admin' : 'user', isAdmin || AUTO_APPROVE]);
  req.user = rows[0];
  next();
});
const active = (req, res, next) => req.user.is_active ? next() : res.status(403).json({ error: 'Доступ ещё не одобрен администратором' });
const adminOnly = (req, res, next) => req.user.role === 'admin' ? next() : res.status(403).json({ error: 'Нужны права администратора' });

// ---- Валидация ----
const hwSchema = z.object({
  subject_id: z.number().int().positive().optional(),
  subject_name: z.string().trim().min(1).max(80).optional(),
  due_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  description: z.string().trim().min(1).max(4000),
  teacher: z.string().trim().max(120).nullish(),
  link: z.string().trim().url().max(500).nullish().or(z.literal('')),
}).refine(d => d.subject_id || d.subject_name, { message: 'Укажите предмет' });

async function resolveSubject(d, userId) {
  if (d.subject_id) return d.subject_id;
  const { rows } = await pool.query(
    `INSERT INTO subjects (name, created_by) VALUES ($1,$2)
     ON CONFLICT (name) DO UPDATE SET name=EXCLUDED.name RETURNING id`, [d.subject_name, userId]);
  return rows[0].id;
}

const app = express();
app.set('trust proxy', 1);
app.use(helmet({ contentSecurityPolicy: false, frameguard: false })); // Telegram встраивает страницу во frame
app.use(express.json({ limit: '50kb' }));
app.use('/api', rateLimit({ windowMs: 60_000, limit: 120 }), auth);

app.get('/api/me', (req, res) => res.json({ user: req.user, group: GROUP_NAME, bot: process.env.BOT_USERNAME || null }));

app.post('/api/join', rateLimit({ windowMs: 60_000, limit: 10 }), wrap(async (req, res) => {
  const code = String(req.body?.code ?? '').trim().toUpperCase();
  if (!code || code !== await getCode()) return res.status(400).json({ error: 'Неверный код приглашения' });
  const { rows } = await pool.query('UPDATE users SET is_active=TRUE WHERE id=$1 RETURNING *', [req.user.id]);
  res.json({ user: rows[0] });
}));

app.use('/api', active);

app.get('/api/subjects', wrap(async (_q, res) => res.json((await pool.query('SELECT * FROM subjects ORDER BY name')).rows)));

const SELECT = `SELECT h.*, s.name AS subject_name, u.first_name AS author
  FROM homework h JOIN subjects s ON s.id=h.subject_id JOIN users u ON u.id=h.created_by`;

app.get('/api/homework', wrap(async (req, res) => {
  const { from, to, subject, q } = req.query, where = [], p = [];
  if (from) { p.push(from); where.push(`h.due_date >= $${p.length}`); }
  if (to) { p.push(to); where.push(`h.due_date <= $${p.length}`); }
  if (subject) { p.push(Number(subject)); where.push(`h.subject_id = $${p.length}`); }
  if (q) { p.push(`%${String(q).slice(0, 100)}%`); where.push(`h.description ILIKE $${p.length}`); }
  const sql = `${SELECT} ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY h.due_date, h.id LIMIT 500`;
  res.json((await pool.query(sql, p)).rows);
}));

app.get('/api/homework/:id', wrap(async (req, res) => {
  const { rows } = await pool.query(`${SELECT} WHERE h.id=$1`, [Number(req.params.id)]);
  rows[0] ? res.json(rows[0]) : res.status(404).json({ error: 'Не найдено' });
}));

app.post('/api/homework', wrap(async (req, res) => {
  const d = hwSchema.parse(req.body);
  const sid = await resolveSubject(d, req.user.id);
  const { rows } = await pool.query(
    `INSERT INTO homework (subject_id, due_date, description, teacher, link, created_by)
     VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
    [sid, d.due_date, d.description, d.teacher || null, d.link || null, req.user.id]);
  res.status(201).json((await pool.query(`${SELECT} WHERE h.id=$1`, [rows[0].id])).rows[0]);
}));

// Редактировать/удалять: админ — любые, обычный пользователь — только свои
async function canModify(req) {
  const { rows } = await pool.query('SELECT created_by FROM homework WHERE id=$1', [Number(req.params.id)]);
  if (!rows[0]) return 'missing';
  return req.user.role === 'admin' || String(rows[0].created_by) === String(req.user.id);
}

app.put('/api/homework/:id', wrap(async (req, res) => {
  const ok = await canModify(req);
  if (ok === 'missing') return res.status(404).json({ error: 'Не найдено' });
  if (!ok) return res.status(403).json({ error: 'Нет прав на редактирование' });
  const d = hwSchema.parse(req.body);
  const sid = await resolveSubject(d, req.user.id);
  await pool.query(
    `UPDATE homework SET subject_id=$1, due_date=$2, description=$3, teacher=$4, link=$5,
     updated_by=$6, updated_at=now() WHERE id=$7`,
    [sid, d.due_date, d.description, d.teacher || null, d.link || null, req.user.id, Number(req.params.id)]);
  res.json((await pool.query(`${SELECT} WHERE h.id=$1`, [Number(req.params.id)])).rows[0]);
}));

app.delete('/api/homework/:id', wrap(async (req, res) => {
  const ok = await canModify(req);
  if (ok === 'missing') return res.status(404).json({ error: 'Не найдено' });
  if (!ok) return res.status(403).json({ error: 'Нет прав на удаление' });
  await pool.query('DELETE FROM homework WHERE id=$1', [Number(req.params.id)]);
  res.status(204).end();
}));

app.get('/api/invite', adminOnly, wrap(async (_q, res) => res.json({ code: await getCode() })));
app.post('/api/invite', adminOnly, wrap(async (_q, res) => {
  const c = newCode(); await pool.query("UPDATE settings SET value=$1 WHERE key='invite_code'", [c]); res.json({ code: c });
}));

// ---- Управление участниками (только админ) ----
app.get('/api/users', adminOnly, wrap(async (_q, res) => res.json((await pool.query('SELECT * FROM users ORDER BY created_at')).rows)));
app.patch('/api/users/:id', adminOnly, wrap(async (req, res) => {
  const d = z.object({ role: z.enum(['admin', 'user']).optional(), is_active: z.boolean().optional() }).parse(req.body);
  const { rows } = await pool.query('UPDATE users SET role=COALESCE($1,role), is_active=COALESCE($2,is_active) WHERE id=$3 RETURNING *',
    [d.role ?? null, d.is_active ?? null, req.params.id]);
  rows[0] ? res.json(rows[0]) : res.status(404).json({ error: 'Не найдено' });
}));

// ---- Обработка ошибок ----
app.use('/api', (err, _req, res, _next) => {
  if (err instanceof z.ZodError) return res.status(400).json({ error: err.issues.map(i => i.message).join('; ') });
  console.error(err); res.status(500).json({ error: 'Ошибка сервера' });
});

// ---- Раздача собранного фронтенда ----
const dist = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../client/dist');
if (fs.existsSync(dist)) { app.use(express.static(dist)); app.get('*', (_q, r) => r.sendFile(path.join(dist, 'index.html'))); }

app.listen(PORT, () => console.log(`Сервер: http://localhost:${PORT}`));
