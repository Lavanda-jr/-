import 'dotenv/config';
import fs from 'node:fs';
import crypto from 'node:crypto';
import pg from 'pg';
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, ssl: process.env.PGSSL === 'true' ? { rejectUnauthorized: false } : false });
await pool.query(fs.readFileSync(new URL('./schema.sql', import.meta.url), 'utf8'));
// Перенос старых данных (одна группа) в первую группу
const legacy = await pool.query('SELECT 1 FROM subjects WHERE group_id IS NULL UNION ALL SELECT 1 FROM homework WHERE group_id IS NULL LIMIT 1');
if (legacy.rows.length) {
  const old = (await pool.query("SELECT value FROM settings WHERE key='invite_code'")).rows[0]?.value;
  const { rows: [g] } = await pool.query(
    "INSERT INTO groups (name, invite_code, created_by) VALUES ($1,$2,(SELECT id FROM users WHERE role='admin' ORDER BY created_at LIMIT 1)) RETURNING id",
    [process.env.GROUP_NAME || 'Моя группа', old || crypto.randomBytes(4).toString('hex').toUpperCase()]);
  await pool.query('UPDATE subjects SET group_id=$1 WHERE group_id IS NULL', [g.id]);
  await pool.query('UPDATE homework SET group_id=$1 WHERE group_id IS NULL', [g.id]);
  await pool.query("INSERT INTO memberships SELECT $1, id, CASE WHEN role='admin' THEN 'admin' ELSE 'member' END FROM users WHERE is_active ON CONFLICT DO NOTHING", [g.id]);
  console.log('Старые данные перенесены в группу', g.id);
}
console.log('Миграция выполнена'); await pool.end();
