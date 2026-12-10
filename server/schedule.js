import XLSX from 'xlsx';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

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
const TIME = /(?:с\s*)?\d{1,2}[:.]\d{2}(?::\d{2})?\s*(?:[-–—]|до)\s*\d{1,2}[:.]\d{2}(?::\d{2})?/i;
const TIME_ONLY = /^(?:с\s*)?\d{1,2}[:.]\d{2}(?::\d{2})?\s*(?:[-–—]|до)\s*\d{1,2}[:.]\d{2}(?::\d{2})?$/i;
const extractTime = value => {
  const match = norm(value).match(/(?:с\s*)?(\d{1,2}[:.]\d{2})(?::\d{2})?\s*(?:[-–—]|до)\s*(\d{1,2}[:.]\d{2})(?::\d{2})?/i);
  return match ? match[1].replace('.', ':') + ' - ' + match[2].replace('.', ':') : '';
};
const detectWeek = value => {
  const text = norm(value).toLowerCase().replace(/ё/g, 'е');
  const upper = /верхн|числител|нечетн|odd|1\s*[-яй]?\s*недел/.test(text);
  const lower = /нижн|знаменател|четн|even|2\s*[-яй]?\s*недел/.test(text);
  return upper === lower ? null : upper ? 'upper' : 'lower';
};
const detectLessonType = value => {
  const text = norm(value).toLowerCase().replace(/ё/g, 'е');
  if (/лекц/.test(text)) return 'Лекция';
  if (/практ|семинар/.test(text)) return 'Практика';
  if (/лаборатор|лаб\./.test(text)) return 'Лабораторная';
  return '';
};
export function extractGroupSubjects(book, group) {
  const target = canonicalGroup(group);
  const names = new Set();
  const lessons = [];
  const addSubject = value => {
    const clean = norm(value).replace(/^\s*(?:с\s*)?\d{1,2}[:.]\d{2}(?::\d{2})?\s*(?:[-–—]|до)\s*\d{1,2}[:.]\d{2}(?::\d{2})?\s*/i, '').replace(/^\s*(?:(?:1\s*,\s*2)|[12])\s*п\.?\s*г\.?\s*/i, '').replace(/\s*[([]?\s*(?:лекционн(?:ые|ая|ое)|лекция|практическ(?:ие|ая|ое)|практика|семинар(?:ы|ские)?|лабораторн(?:ые|ая|ое)|лабораторная работа)\s*[)\]]?\s*/gi, ' ').replace(/\s+/g, ' ').trim();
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
      const weekCol = header.findIndex(x => /^(неделя|тип недели)$/i.test(x));
      const lessonTypeCol = header.findIndex(x => /^(тип занятия|вид занятия)$/i.test(x));
      const roomCol = header.findIndex(x => /^(аудитория|ауд\.?|кабинет|корпус)$/i.test(x));
      let carriedDay = '', carriedWeek = null;
      for (let ri = headerRow + 1; ri < rows.length; ri++) {
        const row = rows[ri] ?? [];
        const dayCell = dayCol >= 0 ? norm(row[dayCol]) : norm(row.find(x => DAY.test(norm(x))) ?? '');
        if (DAY.test(dayCell)) carriedDay = dayCell;
        if (detectWeek(row.join(' '))) carriedWeek = detectWeek(row.join(' '));
        const weekCell = weekCol >= 0 ? row[weekCol] : '';
        const subjectRaw = norm(row[subjectCol]);
        const subject = addSubject(subjectRaw);
        if (subject.length < 3) continue;
        const day = carriedDay;
        const time = extractTime(timeCol >= 0 ? row[timeCol] : row.find(x => TIME.test(norm(x))) ?? '') || (timeCol >= 0 ? norm(row[timeCol]) : '');
        const teacher = teacherCol >= 0 ? norm(row[teacherCol]) : '';
        const room = roomCol >= 0 ? norm(row[roomCol]) : norm(row.find(x => /(?:ауд\.?|каб\.?|корп\.?|зал)\s*[-№\wА-ЯЁ]+/i.test(norm(x))) ?? '');
        if (day || time) lessons.push({ day, time, subject, teacher, room, week_type: detectWeek(weekCell) || carriedWeek || 'both', lesson_type: detectLessonType(lessonTypeCol >= 0 ? row[lessonTypeCol] : subjectRaw), source_sheet: sheetName, source_row: ri + 1 });
      }
      continue;
    }

    // Find the first header row for this group, then read columns only from that row.
    // Collecting matching columns from every later row mixes repeated timetable blocks
    // and can create several unrelated lessons at the same time.
    const groupRow = rows.findIndex(row => row.some(cell =>
      isGroup(cell) && [...String(cell).matchAll(groupPattern)].some(m => canonicalGroup(m[0]) === target)
    ));
    let groupColumns = groupRow >= 0
      ? (rows[groupRow] ?? []).map((cell, ci) => ({ cell, ci }))
          .filter(x => isGroup(x.cell) && [...String(x.cell).matchAll(groupPattern)].some(m => canonicalGroup(m[0]) === target))
          .map(x => x.ci)
      : [];
    const sheetIsGroup = isGroup(sheetName) && [...sheetName.matchAll(groupPattern)].some(m => canonicalGroup(m[0]) === target);
    // MISIS group headers are merged across two subgroup columns. The next row marks
    // subgroup 1 and 2; include both subject columns, not only the left one.
    if (groupRow >= 0) {
      const header = rows[groupRow] ?? [];
      const subgroupHeader = rows[groupRow + 1] ?? [];
      const expanded = new Set(groupColumns);
      for (const ci of groupColumns) {
        let end = header.length;
        for (let next = ci + 1; next < header.length; next++) {
          if (isGroup(header[next])) { end = next; break; }
        }
        for (let col = ci; col < end; col++) {
          if (/^[12]$/.test(norm(subgroupHeader[col]))) expanded.add(col);
        }
      }
      groupColumns = [...expanded].sort((a, b) => a - b);
    }
    if (!groupColumns.length && !sheetIsGroup) continue;
    if (sheetIsGroup && !groupColumns.length) {
      // Group-specific sheets often have no group header; inspect rows but avoid obvious metadata cells.
      let carriedDay = '', carriedWeek = null;
      for (let ri = 0; ri < rows.length; ri++) {
        const row = rows[ri] ?? [];
        const dayCell = norm(row.find(x => DAY.test(norm(x))) ?? '');
        if (DAY.test(dayCell)) carriedDay = dayCell;
        if (detectWeek(row.join(' '))) carriedWeek = detectWeek(row.join(' '));
        const day = carriedDay;
        const time = extractTime(row.find(x => TIME.test(norm(x))) ?? '');
        const room = norm(row.find(x => /(?:ауд\.?|каб\.?|корп\.?|зал)\s*[-№\wА-ЯЁ]+/i.test(norm(x))) ?? '');
        const candidates = row.map((value, ci) => ({ value: norm(value), ci })).filter(x =>
          x.value.length >= 3 && x.value.length <= 180 && !DAY.test(x.value) && !TIME_ONLY.test(x.value) &&
          !isGroup(x.value) && !/^(лекция|практика|семинар|лабораторная|преподаватель|аудитория|время)$/i.test(x.value) &&
          x.value !== room
        );
        const subject = candidates[0]?.value;
        if (!subject) continue;
        const clean = addSubject(subject);
        if (clean && (day || time)) lessons.push({ day, time, subject: clean, teacher: '', room, week_type: detectWeek(row.join(' ')) || carriedWeek || 'both', lesson_type: detectLessonType(row.join(' ')), source_sheet: sheetName, source_row: ri + 1 });
      }
      continue;
    }
    let carriedDay = '', carriedWeek = null;
    const columnWeeks = new Map(groupColumns.map(ci => [ci, detectWeek(rows.slice(0, groupRow + 1).map(row => row[ci]).join(' '))]));
    // Time column: the header "Время" if present, otherwise the column with most time ranges.
    // Only this column is trusted for lesson time. Taking any time from the same row
    // gave lower-week rows the time of an unrelated lesson (bug seen in БЭК-26-6-7).
    const timeCol = (() => {
      const header = (rows[groupRow] ?? []).findIndex(cell => /^(время|время занятий|пара)$/i.test(norm(cell)));
      if (header >= 0) return header;
      const counts = new Map();
      rows.forEach(row => row.forEach((cell, ci) => { if (TIME.test(norm(cell))) counts.set(ci, (counts.get(ci) || 0) + 1); }));
      return [...counts].sort((a, b) => b[1] - a[1])[0]?.[0] ?? -1;
    })();
    const rowTimeOf = row => (timeCol >= 0 ? extractTime(row[timeCol] ?? '') : '');
    // MISIS layout: a slot is two rows, upper week then lower week. The time is written only on the first row.
    const hasPairedWeekRows = rows.some((row, ri) => Boolean(rowTimeOf(row)) && !rowTimeOf(rows[ri + 1] ?? []) &&
      groupColumns.some(ci => Boolean(norm((rows[ri + 1] ?? [])[ci]))));
    let slotTime = '', slotRow = -Infinity;
    let upperOfSlot = new Map(); // column -> { lesson, text } for the upper row of the current slot
    for (let ri = groupRow + 1; ri < rows.length; ri++) {
      const row = rows[ri] ?? [];
      const dayCell = norm(row.find(x => DAY.test(norm(x))) ?? '');
      if (DAY.test(dayCell)) carriedDay = dayCell;
      if (detectWeek(row.join(' '))) carriedWeek = detectWeek(row.join(' '));
      const ownTime = rowTimeOf(row);
      if (ownTime) { slotTime = ownTime; slotRow = ri; upperOfSlot = new Map(); }
      const isLowerRow = hasPairedWeekRows && !ownTime && ri - slotRow === 1;
      const slotForRow = ri - slotRow <= 1 ? slotTime : '';
      for (const ci of groupColumns) {
        const cellLines = String(row[ci] ?? '').split(/\r?\n/).map(norm).filter(Boolean);
        const raw = cellLines[0] ?? norm(row[ci]);
        if (!raw || isGroup(raw) || raw.length < 3 || raw.length > 180) continue;
        if (/^(понедельник|вторник|среда|четверг|пятница|суббота|воскресенье|день недели|дисциплина|предмет|преподаватель|аудитория|время|неделя)$/i.test(raw)) continue;
        if (TIME_ONLY.test(raw) || /^\d{1,2}[.:]\d{2}$/.test(raw) || /^\d{1,2}\.\d{1,2}(?:\.\d{2,4})?$/.test(raw)) continue;
        const subject = addSubject(raw);
        if (subject.length < 3) continue;
        const cellText = cellLines.join(' | ');
        // Same lesson in both weeks: one entry with week_type "both" instead of two copies.
        const upper = upperOfSlot.get(ci);
        if (isLowerRow && upper && upper.text === cellText) { upper.lesson.week_type = 'both'; continue; }
        const time = extractTime(raw) || ownTime || (isLowerRow ? slotForRow : '');
        const explicitWeek = detectWeek(row[ci]) || detectWeek(cellLines.join(' ')) || columnWeeks.get(ci);
        const week_type = explicitWeek || (hasPairedWeekRows
          ? ownTime ? 'upper' : isLowerRow ? 'lower' : 'both'
          : carriedWeek || 'both');
        const lesson_type = detectLessonType([row[ci], ...cellLines.slice(1)].join(' '));
        const subgroupHeader = norm((rows[groupRow + 1] ?? [])[ci]);
        const subgroup = /^[12]$/.test(subgroupHeader) ? subgroupHeader : 'both';
        const room = norm(row[ci + 1] ?? '') || norm(row.find(x => /(?:ауд\.?|каб\.?|корп\.?|зал)\s*[-№\wА-ЯЁ]+/i.test(norm(x))) ?? '');
        const lesson = {
          day: carriedDay, time, subject, teacher: cellLines[1] ?? '', room, week_type, lesson_type, subgroup,
          source_sheet: sheetName, source_row: ri + 1
        };
        if (lesson.day || lesson.time) lessons.push(lesson);
        if (ownTime) upperOfSlot.set(ci, { lesson, text: cellText });
      }
    }
  }
  const unique = new Map();
  for (const lesson of lessons) {
    const key = [lesson.day, lesson.time, lesson.subject, lesson.teacher, lesson.room, lesson.week_type, lesson.lesson_type].join('|');
    const existing = unique.get(key);
    if (!existing) unique.set(key, { ...lesson });
    else if (existing.subgroup !== lesson.subgroup) existing.subgroup = 'both';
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




// Temporary source-layout inspector used by the schedule sync workflow while auditing
// ambiguous workbook layouts. It returns only the target group's sheet rows and columns.
export function inspectGroupScheduleLayout(buffer, group) {
  const book = XLSX.read(Buffer.from(buffer), { type: 'buffer', cellDates: false });
  const target = canonicalGroup(group);
  const reports = [];
  for (const sheetName of book.SheetNames) {
    const rows = sheetRows(book, sheetName);
    const groupRow = rows.findIndex(row => row.some(cell =>
      isGroup(cell) && [...String(cell).matchAll(groupPattern)].some(m => canonicalGroup(m[0]) === target)
    ));
    if (groupRow < 0) continue;
    const matchCols = (rows[groupRow] ?? []).map((cell, ci) => ({ cell, ci }))
      .filter(x => isGroup(x.cell) && [...String(x.cell).matchAll(groupPattern)].some(m => canonicalGroup(m[0]) === target))
      .map(x => x.ci);
    const merges = book.Sheets[sheetName]?.['!merges'] ?? [];
    const selected = new Set();
    for (const ci of matchCols) {
      for (let col = Math.max(0, ci - 3); col <= ci + 7; col++) selected.add(col);
      for (const range of merges) {
        if (range.s.r <= groupRow && range.e.r >= groupRow && ci >= range.s.c && ci <= range.e.c) {
          for (let col = range.s.c; col <= range.e.c; col++) selected.add(col);
        }
      }
    }
    const start = Math.max(0, groupRow - 3);
    const end = Math.min(rows.length, groupRow + 80);
    const rowsOut = [];
    for (let ri = start; ri < end; ri++) {
      const row = rows[ri] ?? [];
      const values = row.map((cell, ci) => ({ col: ci, value: norm(cell) }))
        .filter(x => x.value && (selected.has(x.col) || DAY.test(x.value) || TIME.test(x.value) || /недел|верхн|нижн|четн|нечетн/i.test(x.value)));
      if (values.length) rowsOut.push({ row: ri + 1, values });
    }
    reports.push({
      sheet: sheetName,
      range: book.Sheets[sheetName]?.['!ref'] ?? null,
      groupRow: groupRow + 1,
      matchCols,
      parserGroupColumns: (() => {
        const expanded = new Set(matchCols);
        const subgroupHeader = rows[groupRow + 1] ?? [];
        const header = rows[groupRow] ?? [];
        for (const ci of matchCols) {
          let stop = header.length;
          for (let next = ci + 1; next < header.length; next++) if (isGroup(header[next])) { stop = next; break; }
          for (let col = ci; col < stop; col++) if (/^[12]$/.test(norm(subgroupHeader[col]))) expanded.add(col);
        }
        return [...expanded].sort((a,b) => a-b);
      })(),
      header: (rows[groupRow] ?? []).map((v, col) => ({ col, value: norm(v) })).filter(x => x.value),
      subgroupHeader: (rows[groupRow + 1] ?? []).map((v, col) => ({ col, value: norm(v) })).filter(x => x.value),
      merges: merges.filter(range => range.s.r <= groupRow + 1 && range.e.r >= groupRow - 1 &&
        matchCols.some(ci => ci >= range.s.c && ci <= range.e.c)).map(range => XLSX.utils.encode_range(range)),
      rows: rowsOut
    });
  }
  return reports;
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
