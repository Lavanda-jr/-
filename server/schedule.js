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

const DAY = /^(пн\.?|понедельник|вт\.?|вторник|ср\.?|среда|чт\.?|четверг|пт\.?|пятница|сб\.?|суббота|вс\.?|воскресенье)$/i;
const TIME = /(?:\d{1,2}[:.]\d{2})\s*[-–—]\s*(?:\d{1,2}[:.]\d{2})/;
function extractGroupSubjects(book, group) {
  const target = canonicalGroup(group);
  const names = new Set();
  const lessons = [];
  const addSubject = value => {
    const clean = norm(value).replace(/\s*[([]?(?:лекция|практика|семинар|лаб(?:ораторная)?)[)\]]?\s*/gi, ' ').replace(/\s+/g, ' ').trim();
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
      for (let ri = headerRow + 1; ri < rows.length; ri++) {
        const row = rows[ri] ?? [];
        const subject = addSubject(row[subjectCol]);
        if (subject.length < 3) continue;
        const day = dayCol >= 0 ? norm(row[dayCol]) : norm(row.find(x => DAY.test(norm(x))) ?? '');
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
      for (let ri = 0; ri < rows.length; ri++) {
        const row = rows[ri] ?? [];
        const day = norm(row.find(x => DAY.test(norm(x))) ?? '');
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
    for (let ri = groupRow + 1; ri < rows.length; ri++) {
      const row = rows[ri] ?? [];
      for (const ci of groupColumns) {
        const cellLines = String(row[ci] ?? '').split(/\r?\n/).map(norm).filter(Boolean);
        const raw = cellLines[0] ?? norm(row[ci]);
        if (!raw || isGroup(raw) || raw.length < 3 || raw.length > 180) continue;
        if (/^(понедельник|вторник|среда|четверг|пятница|суббота|воскресенье|день недели|дисциплина|предмет|преподаватель|аудитория|время|неделя)$/i.test(raw)) continue;
        if (TIME.test(raw) || /^\d{1,2}[.:]\d{2}$/.test(raw) || /^\d{1,2}\.\d{1,2}(?:\.\d{2,4})?$/.test(raw)) continue;
        const subject = addSubject(raw);
        if (subject.length < 3) continue;
        const day = norm(row.find(x => DAY.test(norm(x))) ?? '');
        const time = norm(row.find(x => TIME.test(norm(x))) ?? '');
        const room = norm(row.find(x => /(?:ауд\.?|каб\.?|корп\.?|зал)\s*[-№\wА-ЯЁ]+/i.test(norm(x))) ?? '');
        if (day || time) lessons.push({
          day, time, subject, teacher: cellLines[1] ?? '', room,
          source_sheet: sheetName, source_row: ri + 1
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
  // Parse at most two workbooks concurrently: Excel files can be memory-heavy on a small instance.
  for (let i = 0; i < links.length; i += 2) {
    const batch = await Promise.all(links.slice(i, i + 2).map(async item => {
      try {
        const book = await loadWorkbook(item.url);
        return { name: item.name, groups: extractGroups(book), source: item.url };
      } catch (error) {
        return { name: item.name, groups: [], error: error?.message || 'Неизвестная ошибка чтения файла' };
      }
    }));
    institutes.push(...batch);
    workbookCache.clear();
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
