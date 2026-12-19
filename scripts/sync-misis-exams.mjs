import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expandExamGroupsToScheduleGroups, parseExamScheduleWorkbook } from '../server/exams.js';
import { canonicalGroup } from '../server/schedule.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'server', 'data', 'exams');
const PAGE_URL = 'https://misis.ru/students/session/';
const INSTITUTES = [
  { name: 'Институт базового образования', slug: 'ibo' },
  { name: 'Институт биомедицинской инженерии', slug: 'bio' },
  { name: 'Горный институт', slug: 'gi' },
  { name: 'Институт компьютерных наук', slug: 'ikn' },
  { name: 'Институт новых материалов', slug: 'inm' },
  { name: 'ПИШ МАСТ', slug: 'mast' },
  { name: 'Институт технологий', slug: 'it' },
  { name: 'Институт экономики и управления', slug: 'ieu' },
  { name: 'Институт физики и квантовой инженерии', slug: 'ifqi' }
];
const clean = value => String(value ?? '')
  .replace(/[\u00ad\u200b]/g, '')
  .replace(/<[^>]*>/g, ' ')
  .replace(/&nbsp;|&#160;/gi, ' ')
  .replace(/&amp;/gi, '&')
  .replace(/\s+/g, ' ')
  .trim()
  .toLowerCase()
  .replace(/ё/g, 'е');

async function fetchWithTimeout(url, timeout = 45000) {
  const response = await fetch(url, {
    redirect: 'follow',
    headers: { 'User-Agent': 'Mozilla/5.0 (compatible; MISISStudentExams/1.0)' },
    signal: AbortSignal.timeout(timeout)
  });
  if (!response.ok) throw new Error(String(response.status) + ' ' + response.statusText + ' for ' + url);
  return response;
}

const html = await (await fetchWithTimeout(PAGE_URL, 30000)).text();
const sourceUpdatedAt = html.match(/Обновление\s*:\s*([0-9]{2}\.[0-9]{2}\.[0-9]{4})/i)?.[1] ?? null;
const anchors = [...html.matchAll(/<a\b([^>]*href=["']([^"']+)["'][^>]*)>([\s\S]*?)<\/a>/gi)];
const temp = OUT + '.tmp';
await fs.rm(temp, { recursive: true, force: true });
await fs.mkdir(path.join(temp, 'files'), { recursive: true });
const scheduleCatalog = JSON.parse(await fs.readFile(path.join(ROOT, 'server', 'data', 'schedule', 'catalog.json'), 'utf8'));
const catalog = { generated_at: new Date().toISOString(), source_updated_at: sourceUpdatedAt, institutes: [], audit: [] };
let successful = 0;

for (const institute of INSTITUTES) {
  const match = anchors.find(anchor => clean(anchor[3]).includes(clean(institute.name)) && /\.xls[x]?([?#]|$)/i.test(anchor[2]));
  if (!match) {
    catalog.institutes.push({ name: institute.name, slug: institute.slug, error: 'Официальная ссылка на файл не найдена на странице сессии', groups: [] });
    console.error(institute.name + ': official file link not found');
    continue;
  }
  const sourceUrl = new URL(match[2], PAGE_URL).toString();
  try {
    const response = await fetchWithTimeout(sourceUrl);
    const bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.length < 2048) throw new Error('Suspiciously small workbook (' + bytes.length + ' bytes)');
    if (bytes.length > 35 * 1024 * 1024) throw new Error('Workbook too large (' + bytes.length + ' bytes)');
    const ext = new URL(sourceUrl).pathname.toLowerCase().endsWith('.xlsx') ? 'xlsx' : 'xls';
    const file = institute.slug + '.' + ext;
    const parsed = parseExamScheduleWorkbook(bytes, sourceUrl);
    if (!parsed.groups.length) throw new Error('Parser did not recognize any group headers');
    await fs.writeFile(path.join(temp, 'files', file), bytes);
    const scheduleInstitute = scheduleCatalog.institutes.find(item => item.name === institute.name);
    const scheduleGroups = (scheduleInstitute?.groups ?? []).map(group => canonicalGroup(typeof group === 'string' ? group : group.code));
    const normalizedGroups = expandExamGroupsToScheduleGroups(parsed.groups, scheduleGroups);
    const groupsWithExams = normalizedGroups.filter(group => group.exams.length);
    const examGroups = normalizedGroups.map(group => canonicalGroup(group.code));
    const examSet = new Set(examGroups);
    const scheduleSet = new Set(scheduleGroups);
    const missingFromExam = scheduleGroups.filter(code => !examSet.has(code));
    const examOnly = examGroups.filter(code => !scheduleSet.has(code));
    const audit = {
      name: institute.name,
      schedule_groups: scheduleGroups.length,
      exam_groups: examGroups.length,
      groups_with_exams: groupsWithExams.length,
      groups_without_exams: normalizedGroups.filter(group => !group.exams.length).map(group => group.code),
      schedule_groups_missing_from_exam_file: missingFromExam,
      exam_groups_not_in_schedule_catalog: examOnly,
      exams: groupsWithExams.reduce((count, group) => count + group.exams.length, 0)
    };
    catalog.institutes.push({
      name: institute.name, slug: institute.slug, source: sourceUrl,
      file: 'files/' + file, bytes: bytes.length, groups: normalizedGroups
    });
    catalog.audit.push(audit);
    successful++;
    console.log(institute.name + ': ' + normalizedGroups.length + ' exam groups; ' + groupsWithExams.length + ' with exams; ' + audit.exams + ' exam entries; schedule-only=' + missingFromExam.length + '; exam-only=' + examOnly.length);
  } catch (error) {
    catalog.institutes.push({ name: institute.name, slug: institute.slug, source: sourceUrl, error: error.message, groups: [] });
    console.error(institute.name + ': ' + error.message);
  }
}

if (!successful) {
  await fs.rm(temp, { recursive: true, force: true });
  throw new Error('No official exam schedule files were downloaded and parsed. Existing exam catalog was not changed.');
}
await fs.writeFile(path.join(temp, 'catalog.json'), JSON.stringify(catalog) + '\n');
await fs.rm(OUT, { recursive: true, force: true });
await fs.rename(temp, OUT);
console.log('Saved ' + successful + '/' + INSTITUTES.length + ' official exam workbooks; page update=' + (sourceUpdatedAt ?? 'unknown'));
for (const item of catalog.audit) {
  console.log('AUDIT ' + item.name + ': missing exam groups=[' + item.schedule_groups_missing_from_exam_file.join(', ') + ']; exam-only=[' + item.exam_groups_not_in_schedule_catalog.join(', ') + ']; no exams=[' + item.groups_without_exams.join(', ') + ']');
}
