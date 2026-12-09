import 'dotenv/config';
import fs from 'node:fs';
import pg from 'pg';
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, ssl: process.env.PGSSL === 'true' ? { rejectUnauthorized: false } : false });
await pool.query(fs.readFileSync(new URL('./schema.sql', import.meta.url), 'utf8'));
console.log('Миграция выполнена'); await pool.end();
