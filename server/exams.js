import XLSX from 'xlsx';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { canonicalGroup, groupCodesIn } from './schedule.js';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const EXAM_DIR = path.join(ROOT, 'data', 'exams');
const CATALOG_FILE = path.join(EXAM_DIR, 'catalog.json');
const norm = value => String(value ?? '').replace(/&nbsp;|&#160;/gi, ' ').replace(/<[^>]*>/g, ' ').replace(/[\u00ad\u200b]/g, '').replace(/\s+/g, ' ').trim();
const DATE_RE = /\b(\d{1,2})[./](\d{1,2})[./](\d{2,4})\b/;
const RANGE_RE = /(?:с\s*)?(\d{1,2}[:.]\d{2})(?::\d{2})?\s*(?:[-–—]|до)\s*(\d{1,2}[:.]\d{2})(?::\d{2})?/i;
const EMBEDDED_RANGE_RE = /с\s*(\d{1,2}[:.]\d{2})(?::\d{2})?\s*до\s*(\d{1,2}[:.]\d{2})(?::\d{2})?/i;
const WEEKDAY_RE = /^(пн\.?|понедельник|вт\.?|вторник|ср\.?|среда|чт\.?|четверг|пт\.?|пятница|сб\.?|суббота|вс\.?|воскресенье)$/i;
const HEADER_RE = /^(дата|день недели|номер|время|часы|предмет,?\s*фамилия преподавателя|предмет|дисциплина|ауд\.?|аудитория|кабинет)$/i;
const isTime = value => /^(?:с\s*)?\d{1,2}[:.]\d{2}(?::\d{2})?\s*(?:[-–—]|до)\s*\d{1,2}[:.]\d{2}(?::\d{2})?$/i.test(norm(value)) || /^\d{1,2}[:.]\d{2}(?::\d{2})?$/.test(norm(value));
const timeValue = value => {
  const clean = norm(value);
  const match = clean.match(RANGE_RE);
  if (match) return match[1].replace('.', ':') + ' - ' + match[2].replace('.', ':');
  const single = clean.match(/^(\d{1,2})[:.](\d{2})(?::\d{2})?$/);
  return single ? single[1] + ':' + single[2] : '';
};
const isoDate = value => {
  const match = norm(value).match(DATE_RE);
  if (!match) return '';
  const day = Number(match[1]), month = Number(match[2]);
  let year = Number(match[3]);
  if (year < 100) year += 2000;
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return '';
  return String(year) + '-' + String(month).padStart(2, '0') + '-' + String(day).padStart(2, '0');
};
const embeddedTime = value => {
  const match = norm(value).match(EMBEDDED_RANGE_RE);
  return match ? match[1].replace('.', ':') + ' - ' + match[2].replace('.', ':') : '';
};
const isLikelyTeacher = value => {
  const clean = norm(value);
  if (!clean || clean.length > 100 || /\d|экзамен|зачет|зачёт|лекц|практ/i.test(clean)) return false;
  return /^(?:[А-ЯЁA-Z][а-яёa-z-]+(?:\s*[А-ЯЁA-Z]\.){1,3})(?:\s+[А-ЯЁA-Z][а-яёa-z-]+(?:\s*[А-ЯЁA-Z]\.){1,3})*$/.test(clean) || /^(?:[А-ЯЁA-Z]\.\s*){1,3}[А-ЯЁA-Z][а-яёa-z-]+$/.test(clean);
};
const parseSubjectCell = rawValue => {
  let raw = norm(rawValue);
  const innerTime = embeddedTime(raw);
  if (innerTime) raw = raw.replace(EMBEDDED_RANGE_RE, '').trim();
  let subject = raw, teacher = '';
  const marker = raw.match(/^(.+?\((?:экзамен|зач[её]т|дифференцированный зач[её]т)\))\s+(.+)$/i);
  if (marker) { subject = marker[1]; teacher = marker[2].trim(); }
  else {
    const suffix = raw.match(/^(.+?)\s+(?:экзамен|зач[её]т)\s+(.+)$/i);
    if (suffix) { subject = suffix[1] + ' (Экзамен)'; teacher = suffix[2].trim(); }
  }
  return { subject: subject.replace(/\s+/g, ' ').trim(), teacher, time: innerTime };
};

function groupHeader(rows) {
  return rows.map((row, ri) => ({
    ri,
    groups: row.flatMap((cell, ci) => groupCodesIn(cell).map(code => ({ code, ci })))
  })).filter(item => item.groups.length).sort((a, b) => b.groups.length - a.groups.length || a.ri - b.ri)[0] ?? null;
}

function columnsForGroup(header, markerRow, nextGroupColumn) {
  const end = nextGroupColumn ?? Math.max(markerRow.length, header.ci + 1);
  const marked = [];
  for (let ci = header.ci; ci < end; ci++) {
    const marker = norm(markerRow[ci]);
    if (marker === '1' || marker === '2') marked.push({ ci, subgroup: marker });
  }
  return marked.length ? marked : [{ ci: header.ci, subgroup: 'both' }];
}

function detectGlobalTimeColumn(rows, headerRow) {
  for (let ri = Math.max(0, headerRow - 2); ri <= Math.min(rows.length - 1, headerRow + 1); ri++) {
    const row = rows[ri] ?? [];
    const ci = row.findIndex(cell => /^время$/i.test(norm(cell)));
    if (ci >= 0) return ci;
  }
  return -1;
}

function isHeaderOrMarkerRow(row) {
  const values = (row ?? []).map(norm).filter(Boolean);
  if (!values.length) return true;
  return values.every(value => HEADER_RE.test(value) || value === '1' || value === '2');
}

function findDataStart(rows, headerRow) {
  let start = headerRow + 1;
  while (start < rows.length && start <= headerRow + 3 && isHeaderOrMarkerRow(rows[start])) start++;
  return start;
}

export function parseExamScheduleWorkbook(buffer, source = '') {
  const book = XLSX.read(Buffer.from(buffer), { type: 'buffer', cellDates: false });
  const byGroup = new Map();
  for (const sheetName of book.SheetNames) {
    const rows = XLSX.utils.sheet_to_json(book.Sheets[sheetName], { header: 1, raw: false, defval: '' });
    const header = groupHeader(rows);
    if (!header) continue;
    const sortedHeaders = [...header.groups].sort((a, b) => a.ci - b.ci);
    const markerRow = rows[header.ri + 1] ?? [];
    const globalTimeColumn = detectGlobalTimeColumn(rows, header.ri);
    const dataStart = findDataStart(rows, header.ri);
    const groups = sortedHeaders.map((item, index) => {
      const next = sortedHeaders[index + 1]?.ci;
      return { code: canonicalGroup(item.code), columns: columnsForGroup(item, markerRow, next) };
    });
    for (const group of groups) if (!byGroup.has(group.code)) byGroup.set(group.code, []);
    let currentDate = '';
    for (let ri = dataStart; ri < rows.length; ri++) {
      const row = rows[ri] ?? [];
      const rowDate = isoDate(row[0]);
      if (rowDate) currentDate = rowDate;
      if (!currentDate) continue;
      for (const group of groups) {
        if (!group.code) continue;
        for (const column of group.columns) {
          const subjectColumn = column.ci;
          const raw = norm(row[subjectColumn]);
          if (!raw || HEADER_RE.test(raw) || raw === '1' || raw === '2' || isTime(raw) || WEEKDAY_RE.test(raw)) continue;
          const globalTime = globalTimeColumn >= 0 ? timeValue(row[globalTimeColumn]) : '';
          const localTime = globalTimeColumn < 0 ? timeValue(row[subjectColumn - 1]) : '';
          if (isLikelyTeacher(raw) && !globalTime && !localTime) continue;
          const parsed = parseSubjectCell(raw);
          const time = parsed.time || globalTime || localTime;
          if (!parsed.subject || !time) continue;
          let room = norm(row[subjectColumn + 1]);
          let teacher = parsed.teacher;
          const nextRow = rows[ri + 1] ?? [];
          const nextDate = isoDate(nextRow[0]);
          const nextTime = globalTimeColumn >= 0 ? timeValue(nextRow[globalTimeColumn]) : timeValue(nextRow[subjectColumn - 1]);
          const nextTeacher = norm(nextRow[subjectColumn]);
          if (!teacher && !nextDate && !nextTime && isLikelyTeacher(nextTeacher)) {
            teacher = nextTeacher;
            room = room || norm(nextRow[subjectColumn + 1]);
          }
          if (/^(предмет|дисциплина|ауд\.?|аудитория)$/i.test(room)) room = '';
          const event = {
            date: currentDate, time, subject: parsed.subject, teacher, room,
            subgroup: column.subgroup, source_sheet: sheetName, source_row: ri + 1
          };
          const list = byGroup.get(group.code) ?? [];
          list.push(event);
          byGroup.set(group.code, list);
        }
      }
    }
  }
  const groups = [...byGroup.entries()].map(([code, events]) => {
    const unique = new Map();
    for (const event of events) {
      const key = [event.date, event.time, event.subject, event.teacher, event.room].join('|');
      const existing = unique.get(key);
      if (!existing) unique.set(key, { ...event });
      else if (existing.subgroup !== event.subgroup) existing.subgroup = 'both';
    }
    return { code, exams: [...unique.values()].sort((a, b) => a.date.localeCompare(b.date) || a.time.localeCompare(b.time, 'ru', { numeric: true }) || a.subject.localeCompare(b.subject, 'ru')) };
  }).sort((a, b) => a.code.localeCompare(b.code, 'ru'));
  return { source, groups };
}

export function expandExamGroupsToScheduleGroups(groups, scheduleGroupCodes) {
  const scheduleCodes = [...new Set(scheduleGroupCodes.map(canonicalGroup).filter(Boolean))];
  const scheduleSet = new Set(scheduleCodes);
  const expanded = [];
  for (const group of groups) {
    const code = canonicalGroup(group.code);
    if (!scheduleSet.has(code)) {
      const children = scheduleCodes
        .filter(candidate => candidate.startsWith(code + '-') && /^[12]$/.test(candidate.slice(code.length + 1)))
        .sort((a, b) => a.localeCompare(b, 'ru'));
      if (children.length === 2 && children.includes(code + '-1') && children.includes(code + '-2')) {
        for (const child of children) {
          expanded.push({
            ...group,
            code: child,
            source_group_code: code,
            exams: (group.exams ?? []).map(exam => ({ ...exam, subgroup: 'both' }))
          });
        }
        continue;
      }
    }
    expanded.push(group);
  }
  return expanded;
}

async function readExamCatalog() {
  try {
    const raw = await fs.readFile(CATALOG_FILE, 'utf8');
    const data = JSON.parse(raw);
    return Array.isArray(data.institutes) ? data : { generated_at: null, source_updated_at: null, institutes: [] };
  } catch (error) {
    if (error?.code !== 'ENOENT') console.error('[exams] Cannot read bundled exam catalog:', error?.message || error);
    return { generated_at: null, source_updated_at: null, institutes: [] };
  }
}

export async function getExamScheduleForGroup(institute, group) {
  const catalog = await readExamCatalog();
  const item = catalog.institutes.find(entry => entry.name === institute);
  if (!item) return { status: 'institute_missing', exams: [], source_updated_at: catalog.source_updated_at ?? null };
  const code = canonicalGroup(group);
  const found = item.groups.find(entry => canonicalGroup(entry.code) === code);
  if (!found) return { status: 'group_missing', exams: [], source_updated_at: catalog.source_updated_at ?? null };
  return {
    status: found.exams?.length ? 'ready' : 'no_exams',
    exams: Array.isArray(found.exams) ? found.exams : [],
    source: item.source,
    source_updated_at: catalog.source_updated_at ?? null
  };
}

export async function getExamCatalogAudit() {
  const catalog = await readExamCatalog();
  return {
    generated_at: catalog.generated_at,
    source_updated_at: catalog.source_updated_at,
    institutes: catalog.institutes.map(item => ({
      name: item.name, status: item.error ? 'error' : 'ready', error: item.error ?? null,
      groups: item.groups?.length ?? 0,
      groups_with_exams: (item.groups ?? []).filter(group => group.exams?.length).length,
      groups_without_exams: (item.groups ?? []).filter(group => !group.exams?.length).map(group => group.code),
      exams: (item.groups ?? []).reduce((count, group) => count + (group.exams?.length ?? 0), 0)
    }))
  };
}
