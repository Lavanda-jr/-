import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
const require = createRequire(new URL('../server/package.json', import.meta.url));
const XLSX = require('xlsx');
const file = 'server/data/schedule/files/ibo.xlsx';
const bytes = await fs.readFile(file);
const book = XLSX.read(bytes, { type: 'buffer', cellDates: false });
const groupRe = /(?<![А-ЯЁA-Z0-9])[А-ЯЁA-Z]{2,8}\s*[-–—]\s*\d{2}[А-ЯЁA-Z]?\s*[-–—]\s*[А-ЯЁA-Z0-9]{1,8}(?:\s*[-–—]\s*[А-ЯЁA-Z0-9]{1,8}){0,2}(?![А-ЯЁA-Z0-9])/gu;
const clean = value => String(value ?? '').replace(/\s+/g,' ').trim();
for (const name of book.SheetNames) {
  const rows = XLSX.utils.sheet_to_json(book.Sheets[name], { header: 1, raw: false, defval: '' });
  const candidates = rows.map((row, ri) => ({ri, groups: row.flatMap((cell, ci) => [...clean(cell).matchAll(new RegExp(groupRe.source,'gu'))].map(m => ({ci,code:m[0]})))})).filter(x=>x.groups.length).sort((a,b)=>b.groups.length-a.groups.length);
  const header = candidates[0];
  console.log('\n=== SHEET ' + name + ' rows=' + rows.length + ' header=' + (header?.ri ?? 'none') + ' groups=' + (header?.groups.length ?? 0) + ' ===');
  const start = header ? Math.max(0, header.ri - 2) : 0;
  const end = header ? Math.min(rows.length, header.ri + 24) : Math.min(rows.length, 24);
  for (let ri=start; ri<end; ri++) {
    const cells = (rows[ri] ?? []).map((value,ci)=>({ci,v:clean(value)})).filter(x=>x.v);
    if (cells.length) console.log('ROW ' + ri + ' ' + JSON.stringify(cells).slice(0,5000));
  }
}
