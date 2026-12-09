import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseScheduleWorkbook } from '../server/schedule.js';
import { createRequire } from 'node:module';
const require = createRequire(new URL('../server/package.json', import.meta.url));
const XLSX = require('xlsx');

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'server', 'data', 'schedule');
const PAGE_URLS = ['https://1ctask.msk.misis.ru/students/schedule/', 'https://misis.ru/students/schedule/'];
const INSTITUTES = [
  { name: 'Институт базового образования', slug: 'ibo', fallback: 'https://misis.ru/files/-/499a7889e6b8f137c67a4e5992699486/ibo-250926.xlsx' },
  { name: 'Институт биомедицинской инженерии', slug: 'bio', fallback: 'https://misis.ru/files/-/7934ccd745ffb2e245da6cc5453df67a/bio-091126.xls' },
  { name: 'Горный институт', slug: 'gi', fallback: 'https://misis.ru/files/-/14aba0bea358c46bef49900eb8e5d28e/gi-051126.xls' },
  { name: 'Институт компьютерных наук', slug: 'ikn', fallback: 'https://misis.ru/files/-/c1a343a1a4efa021c4ad46dda5279ed2/ikn-251126.xls' },
  { name: 'Институт новых материалов', slug: 'inm', fallback: 'https://misis.ru/files/-/b98f4feb306db46699392b752e9d614b/inm-251126.xls' },
  { name: 'ПИШ МАСТ', slug: 'mast', fallback: 'https://misis.ru/files/-/c4fa4eb91814b8f9afde14c13bf1e6b1/pish-131026.xls' },
  { name: 'Институт технологий', slug: 'it', fallback: 'https://misis.ru/files/-/e43da77fca4b1cd0ddcfb213f374004b/it-271126.xls' },
  { name: 'Институт экономики и управления', slug: 'ieu', fallback: 'https://misis.ru/files/-/781e043213238aa63fceba3efb670432/eupp-031226.xls' },
  { name: 'Институт физики и квантовой инженерии', slug: 'ifqi', fallback: 'https://misis.ru/files/-/c82a167593f78e57d6bdec85427fc4e7/ifkt-091126.xls' }
];

const clean = value => String(value ?? '')
  .replace(/<[^>]*>/g, ' ')
  .replace(/&nbsp;|&#160;/gi, ' ')
  .replace(/&amp;/gi, '&')
  .replace(/&quot;/gi, '"')
  .replace(/&#39;/gi, "'")
  .replace(/[\u00ad\u200b]/g, '')
  .replace(/\s+/g, ' ')
  .trim()
  .toLowerCase()
  .replace(/ё/g, 'е');

async function fetchWithTimeout(url, timeout = 45000) {
  const response = await fetch(url, {
    redirect: 'follow',
    headers: { 'User-Agent': 'Mozilla/5.0 (compatible; MISISStudentSchedule/1.0)' },
    signal: AbortSignal.timeout(timeout)
  });
  if (!response.ok) throw new Error(String(response.status) + ' ' + response.statusText + ' for ' + url);
  return response;
}

async function findOfficialLinks() {
  for (const pageUrl of PAGE_URLS) {
    try {
      const html = await (await fetchWithTimeout(pageUrl, 20000)).text();
      const anchors = [...html.matchAll(/<a\b([^>]*href=["']([^"']+)["'][^>]*)>([\s\S]*?)<\/a>/gi)];
      const result = new Map();
      for (const institute of INSTITUTES) {
        const key = clean(institute.name);
        const match = anchors.find(a => clean(a[3]).includes(key) && /\.xls[x]?([?#]|$)/i.test(a[2]));
        if (match) result.set(institute.slug, new URL(match[2], pageUrl).toString());
      }
      const updated = html.match(/Обновление\s*:\s*([0-9]{2}\.[0-9]{2}\.[0-9]{4})/i)?.[1] ?? null;
      console.log('Official page ' + pageUrl + ': ' + result.size + '/' + INSTITUTES.length + ' links; update=' + (updated ?? 'unknown'));
      return { result, updated };
    } catch (error) {
      console.warn('Could not read ' + pageUrl + ': ' + error.message);
    }
  }
  return { result: new Map(), updated: null };
}

const { result: links, updated } = await findOfficialLinks();
const temp = OUT + '.tmp';
await fs.rm(temp, { recursive: true, force: true });
await fs.mkdir(path.join(temp, 'files'), { recursive: true });
const catalog = { generated_at: new Date().toISOString(), source_updated_at: updated, institutes: [] };
let successful = 0;

for (const institute of INSTITUTES) {
  const source = links.get(institute.slug) ?? institute.fallback;
  try {
    const response = await fetchWithTimeout(source);
    const bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.length < 2048) throw new Error('Suspiciously small workbook (' + bytes.length + ' bytes)');
    if (bytes.length > 35 * 1024 * 1024) throw new Error('Workbook too large (' + bytes.length + ' bytes)');
    const ext = new URL(source).pathname.toLowerCase().endsWith('.xlsx') ? 'xlsx' : 'xls';
    const file = institute.slug + '.' + ext;
    if (institute.slug === 'ieu') {
      const workbook = XLSX.read(bytes, { type: 'buffer', cellDates: false });
      const sheet = workbook.Sheets['1 курс'];
      const rows = XLSX.utils.sheet_to_json(sheet, { header: 1, raw: false, defval: '' });
      const headerIndex = rows.findIndex(row => row.some(cell => String(cell).includes('БЭК-26-6-7')));
      console.log('[DEBUG-IEU] header row', headerIndex, 'columns', JSON.stringify((rows[headerIndex] || []).map((v,i)=>v?[i,v]:null).filter(Boolean)));
      console.log('[DEBUG-IEU] rows 30-42', JSON.stringify(rows.slice(29,42).map((row,i)=>({r:i+30,cells:row.map((v,j)=>v?[j,v]:null).filter(Boolean)}))));
    }
    const parsed = parseScheduleWorkbook(bytes, source);
    const usable = parsed.groups.filter(group => group.subjects.length > 0 && group.lessons.length > 0);
    if (!parsed.groups.length || !usable.length) {
      throw new Error('Parser found ' + parsed.groups.length + ' groups, ' + usable.length + ' with subjects and lessons');
    }
    await fs.writeFile(path.join(temp, 'files', file), bytes);
    catalog.institutes.push({
      name: institute.name,
      slug: institute.slug,
      source,
      file: 'files/' + file,
      bytes: bytes.length,
      groups: parsed.groups
    });
    successful++;
    console.log(institute.name + ': ' + parsed.groups.length + ' groups; ' + usable.length + ' with lessons; ' + (bytes.length / 1024 / 1024).toFixed(2) + ' MB');
  } catch (error) {
    console.error(institute.name + ': ' + error.message);
    catalog.institutes.push({ name: institute.name, slug: institute.slug, source, error: error.message, groups: [] });
  }
}

if (!successful) {
  await fs.rm(temp, { recursive: true, force: true });
  throw new Error('No institute schedule files were downloaded and parsed. Existing catalog was not changed.');
}

await fs.writeFile(path.join(temp, 'catalog.json'), JSON.stringify(catalog) + '\n');
await fs.rm(OUT, { recursive: true, force: true });
await fs.rename(temp, OUT);
console.log('Saved ' + successful + '/' + INSTITUTES.length + ' institute workbooks to ' + OUT);
