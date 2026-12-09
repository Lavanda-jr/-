import XLSX from 'xlsx';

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

let catalogCache = { at: 0, data: null };
const workbookCache = new Map();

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
        return context.includes(key) && /\\.xls[x]?([?#]|$)/i.test(a[2]);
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

async function loadWorkbook(url) {
  const cached = workbookCache.get(url);
  if (cached && Date.now() - cached.at < 10 * 60 * 1000) return cached.book;
  const response = await fetch(url, { signal: AbortSignal.timeout(25000) });
  if (!response.ok) throw new Error('Не удалось скачать файл расписания');
  const bytes = Buffer.from(await response.arrayBuffer());
  if (bytes.length > 30 * 1024 * 1024) throw new Error('Файл расписания слишком большой');
  const book = XLSX.read(bytes, { type: 'buffer', cellDates: false });
  workbookCache.set(url, { at: Date.now(), book });
  return book;
}

function sheetRows(book, sheetName) {
  return XLSX.utils.sheet_to_json(book.Sheets[sheetName], { header: 1, raw: false, defval: '' });
}

function extractGroups(book) {
  const found = new Set();
  for (const name of book.SheetNames) {
    if (isGroup(name)) [...name.matchAll(groupPattern)].forEach(m => found.add(canonicalGroup(m[0])));
    for (const row of sheetRows(book, name)) for (const cell of row) {
      if (isGroup(cell)) [...String(cell).matchAll(groupPattern)].forEach(m => found.add(canonicalGroup(m[0])));
    }
  }
  return [...found].sort((a,b) => a.localeCompare(b, 'ru'));
}

const DAY = /^(пн|понедельник|вт|вторник|ср|среда|чт|четверг|пт|пятница|сб|суббота|вс|воскресенье)$/i;
const TIME = /(?:\d{1,2}[:.]\d{2})\s*[-–—]\s*(?:\d{1,2}[:.]\d{2})/;
function extractGroupSubjects(book, group) {
  const target = canonicalGroup(group);
  const names = new Set();
  const lessons = [];
  for (const sheetName of book.SheetNames) {
    const rows = sheetRows(book, sheetName);
    let groupColumns = [];
    let groupRow = -1;
    rows.forEach((row, ri) => row.forEach((cell, ci) => {
      if (isGroup(cell) && [...String(cell).matchAll(groupPattern)].some(m => canonicalGroup(m[0]) === target)) {
        groupColumns.push(ci); groupRow = ri;
      }
    }));
    const sheetIsGroup = isGroup(sheetName) && [...sheetName.matchAll(groupPattern)].some(m => canonicalGroup(m[0]) === target);
    groupColumns = [...new Set(groupColumns)];
    if (!groupColumns.length && !sheetIsGroup) continue;
    if (sheetIsGroup) groupColumns = [...new Set(rows.flatMap(row => row.map((_, i) => i)))];
    for (let ri = Math.max(0, groupRow + 1); ri < rows.length; ri++) {
      const row = rows[ri] ?? [];
      for (const ci of groupColumns) {
        const cellLines = String(row[ci] ?? '').split(/\r?\n/).map(norm).filter(Boolean);
        const raw = cellLines[0] ?? norm(row[ci]);
        const teacherFromCell = cellLines[1] ?? '';
        if (!raw || isGroup(raw) || raw.length < 3 || raw.length > 180) continue;
        if (/^(понедельник|вторник|среда|четверг|пятница|суббота|воскресенье|день недели|дисциплина|предмет|преподаватель|аудитория|время|неделя)$/i.test(raw)) continue;
        if (TIME.test(raw) || /^\d{1,2}[.:]\d{2}$/.test(raw) || /^\d{1,2}\.\d{1,2}(?:\.\d{2,4})?$/.test(raw)) continue;
        const clean = raw.replace(/\s*[([]?(?:лекция|практика|семинар|лаб(?:ораторная)?)[)\]]?\s*/gi, ' ').replace(/\s+/g, ' ').trim();
        if (clean.length >= 3 && !DAY.test(clean)) names.add(clean);
        const day = row.find(x => DAY.test(norm(x))) ?? '';
        const time = row.find(x => TIME.test(norm(x))) ?? '';
        const room = row.find(x => /(?:ауд\.?|каб\.?|корп\.?|зал)\s*[-№\wА-ЯЁ]+/i.test(norm(x))) ?? '';
        if (clean.length >= 3 && (day || time)) lessons.push({
          day: norm(day), time: norm(time), subject: clean,
          teacher: teacherFromCell, room: norm(room), source_sheet: sheetName, source_row: ri + 1
        });
      }
    }
  }
  return { subjects: [...names].sort((a,b) => a.localeCompare(b, 'ru')), lessons };
}

export async function getScheduleCatalog() {
  if (catalogCache.data && Date.now() - catalogCache.at < 10 * 60 * 1000) return catalogCache.data;
  const links = await officialLinks();
  const institutes = [];
  for (const item of links) {
    try {
      const book = await loadWorkbook(item.url);
      institutes.push({ name: item.name, groups: extractGroups(book), source: item.url });
    } catch (error) {
      institutes.push({ name: item.name, groups: [], error: 'Файл пока не удалось прочитать' });
    }
  }
  catalogCache = { at: Date.now(), data: institutes };
  return institutes;
}

export async function importGroupSchedule(institute, group) {
  const catalog = await getScheduleCatalog();
  const item = catalog.find(x => x.name === institute);
  if (!item) throw new Error('Институт не найден в официальном каталоге');
  if (!item.groups.includes(canonicalGroup(group))) throw new Error('Группа не найдена в файле расписания института');
  const book = await loadWorkbook(item.source);
  const parsed = extractGroupSubjects(book, group);
  if (!parsed.subjects.length) throw new Error('Группа найдена, но формат её таблицы пока не удалось распознать. Расписание не изменено.');
  return { institute, group: canonicalGroup(group), source: item.source, subjects: parsed.subjects, lessons: parsed.lessons };
}
