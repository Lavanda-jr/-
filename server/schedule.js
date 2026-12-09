import XLSX from 'xlsx';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SOURCE = 'https://misis.ru/students/schedule/';
const INSTITUTES = [
  'Институт базового образования',
  'Институт биомедицинской инженерии',
  'Горный институт',
  'Институт компьютерных наук',
  'Институт новых материалов',
  'ПИШ МАСТ',
  'Институт технологий',
  'Институт экономики и управления',
  'Институт физики и квантовой инженерии'
];
const norm = value => String(value ?? '').replace(/&nbsp;|&#160;/g, ' ').replace(/<[^>]*>/g, ' ').replace(/&amp;/g, '&').replace(/[\u00ad\u200b]/g, '').replace(/\s+/g, ' ').trim();
const groupPattern = /[А-ЯЁA-Z]{1,8}\d{0,2}\s*[-–—]\s*\d{1,2}\s*[-–—]\s*\d(?:\s*[-–—]\s*\d{1,2})?/gu;
const isGroup = value => [...String(value ?? '').matchAll(groupPattern)].length > 0;
const canonicalGroup = value => String(value).toUpperCase().replace(/\s*[-–—]\s*/g, '-').replace(/\s+/g, ' ').trim();

const DATA_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'data', 'schedule');
const CATALOG_FILE = path.join(DATA_DIR, 'catalog.json');

async function officialLinks() {
  const response = await fetch(SOURCE, { headers: { 'User-Agent': 'StudentDiary/1.0' }, signal: AbortSignal.timeout(15000) });
  if (!response.ok) throw new Error('Официальная страница расписания временно недоступна');
  const html = await response.text();
  const anchors = [...html.matchAll(/<a\b([^>]*href=["']([^"']+)["'][^>]*)>([\s\S]*?)<\/a>/gi)];
  const links = [];
  for (const institute of INSTITUTES) {
    const key = institute.toLowerCase().replace(/ё/g, 'е');
    let match = anchors.find(a => norm(a[3]).toLowerCase().replace(/ё/g, 'е').includes(key));
    if (!match) {
      match = anchors.find(a => {
        const pos = a.index ?? 0;
        const context = norm(html.slice(Math.max(0, pos - 500), pos + 500)).toLowerCase().replace(/ё/g, 'е');
        return context.includes(key) && /\.xls[x]?([?#]|$)/i.test(a[2]);
      });
    }
    if (match) links.push({ name: institute, url: new URL(match[2], SOURCE).toString() });
  }
  // The IEU link is a stable official direct file when the page markup hides its download anchor.
  if (!links.some(x => x.name === 'Институт экономики и управления')) {
    links.push({ name: 'Институт экономики и управления', url: 'https://misis.ru/files/-/781e043213238aa63fceba3efb670432/eupp-031226.xls' });
  }
  return links;
}


function sheetRows(book, sheetName) {
  return XLSX.utils.sheet_to_json(book.Sheets[sheetName], { header: 1, raw: false, defval: '' });
}

export function extractGroups(book) {
  const found = new Set();
  for (const name of book.SheetNames) {
    if (isGroup(name)) [...name.matchAll(groupPattern)].forEach(m => found.add(canonicalGroup(m[0])));
    for (const row of sheetRows(book, name)) for (const cell of row) {
      if (isGroup(cell)) [...String(cell).matchAll(groupPattern)].forEach(m => found.add(canonicalGroup(m[0])));
    }
  }
  return [...found].sort((a,b) => a.localeCompare(b, 'ru'));
}

const DAY = /^(пн\.?|понедельник|вт\.?|вторник|ср\.?|среда|чт\.?|четверг|пт\.?|пятница|сб\.?|суббота|вс\.?|воскресенье)$/i;
const TIME = /(?:\d{1,2}[:.]\d{2})\s*[-–—]\s*(?:\d{1,2}[:.]\d{2})/;
export function extractGroupSubjects(book, group) {
  const target = canonicalGroup(group);
  const names = new Set();
  const lessons = [];
  const addSubject = value => {
    const clean = norm(value).replace(/\s*[([]?\s*(?:лекционн(?:ые|ая|ое)|лекция|практическ(?:ие|ая|ое)|практика|семинар(?:ы|ские)?|лабораторн(?:ые|ая|ое)|лабораторная работа)\s*[)\]]?\s*/gi, ' ').replace(/\s+/g, ' ').trim();
    if (clean.length >= 3 && clean.length <= 180 && !DAY.test(clean) && !TIME.test(clean) && !isGroup(clean)) names.add(clean);
    return clean;
  };
  for (const sheetName of book.SheetNames) {
    const rows = sheetRows(book, sheetName);
    // Prefer explicit column headers whenever the workbook provides them.
    const headerRow = rows.findIndex(row => row.some(cell => /^(предмет|дисциплина|наименование дисциплины)$/i.test(norm(cell))));
    if (headerRow >= 0) {
      const header = rows[headerRow].map(norm);
      const subjectCol = header.findIndex(x => /^(предмет|дисциплина|наименование дисциплины)$/i.test(x));
      const dayCol = header.findIndex(x => /^(день|день недели)$/i.test(x));
      const timeCol = header.findIndex(x => /^(время|время занятий|пара)$/i.test(x));
      const teacherCol = header.findIndex(x => /^(преподаватель|фио преподавателя)$/i.test(x));
      const roomCol = header.findIndex(x => /^(аудитория|ауд\.?|кабинет|корпус)$/i.test(x));
      let carriedDay = '';
      for (let ri = headerRow + 1; ri < rows.length; ri++) {
        const row = rows[ri] ?? [];
        const dayCell = dayCol >= 0 ? norm(row[dayCol]) : norm(row.find(x => DAY.test(norm(x))) ?? '');
        if (DAY.test(dayCell)) carriedDay = dayCell;
        const subject = addSubject(row[subjectCol]);
        if (subject.length < 3) continue;
        const day = carriedDay;
        const time = timeCol >= 0 ? norm(row[timeCol]) : norm(row.find(x => TIME.test(norm(x))) ?? '');
        const teacher = teacherCol >= 0 ? norm(row[teacherCol]) : '';
        const room = roomCol >= 0 ? norm(row[roomCol]) : norm(row.find(x => /(?:ауд\.?|каб\.?|корп\.?|зал)\s*[-№\wА-ЯЁ]+/i.test(norm(x))) ?? '');
        if (day || time) lessons.push({ day, time, subject, teacher, room, source_sheet: sheetName, source_row: ri + 1 });
      }
      continue;
    }

    let groupColumns = [];
    let groupRow = -1;
    rows.forEach((row, ri) => row.forEach((cell, ci) => {
      if (isGroup(cell) && [...String(cell).matchAll(groupPattern)].some(m => canonicalGroup(m[0]) === target)) {
        groupColumns.push(ci);
        if (groupRow < 0) groupRow = ri;
      }
    }));
    const sheetIsGroup = isGroup(sheetName) && [...sheetName.matchAll(groupPattern)].some(m => canonicalGroup(m[0]) === target);
    groupColumns = [...new Set(groupColumns)];
    if (!groupColumns.length && !sheetIsGroup) continue;
    if (sheetIsGroup && !groupColumns.length) {
      // Group-specific sheets often have no group header; inspect rows but avoid obvious metadata cells.
      let carriedDay = '';
      for (let ri = 0; ri < rows.length; ri++) {
        const row = rows[ri] ?? [];
        const dayCell = norm(row.find(x => DAY.test(norm(x))) ?? '');
        if (DAY.test(dayCell)) carriedDay = dayCell;
        const day = carriedDay;
        const time = norm(row.find(x => TIME.test(norm(x))) ?? '');
        const room = norm(row.find(x => /(?:ауд\.?|каб\.?|корп\.?|зал)\s*[-№\wА-ЯЁ]+/i.test(norm(x))) ?? '');
        const candidates = row.map((value, ci) => ({ value: norm(value), ci })).filter(x =>
          x.value.length >= 3 && x.value.length <= 180 && !DAY.test(x.value) && !TIME.test(x.value) &&
          !isGroup(x.value) && !/^(лекция|практика|семинар|лабораторная|преподаватель|аудитория|время)$/i.test(x.value) &&
          x.value !== room
        );
        const subject = candidates[0]?.value;
        if (!subject) continue;
        const clean = addSubject(subject);
        if (clean && (day || time)) lessons.push({ day, time, subject: clean, teacher: '', room, source_sheet: sheetName, source_row: ri + 1 });
      }
      continue;
    }
    let carriedDay = '';
    for (let ri = groupRow + 1; ri < rows.length; ri++) {
      const row = rows[ri] ?? [];
      const dayCell = norm(row.find(x => DAY.test(norm(x))) ?? '');
      if (DAY.test(dayCell)) carriedDay = dayCell;
      for (const ci of groupColumns) {
        const cellLines = String(row[ci] ?? '').split(/\r?\n/).map(norm).filter(Boolean);
        const raw = cellLines[0] ?? norm(row[ci]);
        if (!raw || isGroup(raw) || raw.length < 3 || raw.length > 180) continue;
        if (/^(понедельник|вторник|среда|четверг|пятница|суббота|воскресенье|день недели|дисциплина|предмет|преподаватель|аудитория|время|неделя)$/i.test(raw)) continue;
        if (TIME.test(raw) || /^\d{1,2}[.:]\d{2}$/.test(raw) || /^\d{1,2}\.\d{1,2}(?:\.\d{2,4})?$/.test(raw)) continue;
        const subject = addSubject(raw);
        if (subject.length < 3) continue;
        const day = carriedDay;
        const time = norm(row.find(x => TIME.test(norm(x))) ?? '');
        const room = norm(row.find(x => /(?:ауд\.?|каб\.?|корп\.?|зал)\s*[-№\wА-ЯЁ]+/i.test(norm(x))) ?? '');
        if (day || time) lessons.push({
          day, time, subject, teacher: cellLines[1] ?? '', room,
          source_sheet: sheetName, source_row: ri + 1
        });
      }
    }
  }
  const unique = new Map();
  for (const lesson of lessons) {
    const key = [lesson.day, lesson.time, lesson.subject, lesson.teacher, lesson.room].join('|');
    if (!unique.has(key)) unique.set(key, lesson);
  }
  const allLessons = [...unique.values()];
  const deduplicated = allLessons.filter(lesson => {
    if (lesson.time) return true;
    return !allLessons.some(other =>
      other !== lesson && other.day === lesson.day && other.subject === lesson.subject &&
      other.teacher === lesson.teacher && Boolean(other.time)
    );
  });
  return { subjects: [...names].sort((a,b) => a.localeCompare(b, 'ru')), lessons: deduplicated };
}


export function parseScheduleWorkbook(buffer, source = '') {
  const book = XLSX.read(Buffer.from(buffer), { type: 'buffer', cellDates: false });
  const groups = extractGroups(book);
  return {
    source,
    groups: groups.map(code => {
      const parsed = extractGroupSubjects(book, code);
      return { code, subjects: parsed.subjects, lessons: parsed.lessons };
    })
  };
}

async function readStaticCatalog() {
  try {
    const raw = await fs.readFile(CATALOG_FILE, 'utf8');
    const data = JSON.parse(raw);
    if (!Array.isArray(data.institutes)) throw new Error('Invalid static schedule catalog');
    return data;
  } catch (error) {
    if (error?.code !== 'ENOENT') console.error('[schedule] Cannot read bundled catalog:', error?.message || error);
    return { generated_at: null, source_updated_at: null, institutes: [] };
  }
}

export async function refreshScheduleCatalog() {
  // Schedule files are downloaded by GitHub Actions and bundled with the deployment.
  // The Render runtime must never contact misis.ru.
  const data = await readStaticCatalog();
  return { refreshed: false, bundled: true, institutes: data.institutes.length };
}

export async function getScheduleCatalog() {
  const data = await readStaticCatalog();
  const byName = new Map(data.institutes.map(item => [item.name, item]));
  const institutes = INSTITUTES.map(name => {
    const item = byName.get(name);
    return item
      ? { name, groups: item.groups.map(group => group.code), status: item.error ? 'error' : 'ready', error: item.error || null, synced_at: data.generated_at, group_count: item.groups.length }
      : { name, groups: [], status: 'pending', error: 'Файл этого института ещё не включён в сборку', synced_at: data.generated_at };
  });
  const generated = data.generated_at ? new Date(data.generated_at).getTime() : 0;
  return {
    institutes,
    refreshing: false,
    stale: !generated || Date.now() - generated > 7 * 24 * 60 * 60 * 1000,
    generated_at: data.generated_at,
    source_updated_at: data.source_updated_at
  };
}

export async function importGroupSchedule(_pool, institute, group) {
  const data = await readStaticCatalog();
  const item = data.institutes.find(x => x.name === institute);
  if (!item) throw new Error('Для этого института пока нет локально сохранённого файла расписания.');
  const canonical = canonicalGroup(group);
  const found = item.groups.find(x => canonicalGroup(x.code) === canonical);
  if (!found) throw new Error('Группа не найдена в локальном каталоге этого института.');
  const subjects = Array.isArray(found.subjects) ? found.subjects : [];
  const lessons = Array.isArray(found.lessons) ? found.lessons : [];
  if (!subjects.length || !lessons.length) throw new Error('В файле найдена группа, но расписание занятий не распознано. Старые данные не изменены.');
  return { institute, group: found.code, source: item.source, catalog_generated_at: data.generated_at, subjects, lessons };
}
