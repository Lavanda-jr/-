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

let refreshPromise = null;
const SIX_HOURS = 6 * 60 * 60 * 1000;

async function readCatalog(pool) {
  const { rows } = await pool.query(
    "SELECT i.institute_name AS name, i.source_url AS source, i.status, i.error, i.synced_at, i.updated_at, " +
    "COALESCE(json_agg(g.group_code ORDER BY g.group_code) FILTER (WHERE g.group_code IS NOT NULL), '[]'::json) AS groups " +
    "FROM schedule_catalog_institutes i LEFT JOIN schedule_catalog_groups g ON g.institute_name=i.institute_name " +
    "GROUP BY i.institute_name ORDER BY i.institute_name"
  );
  const byName = new Map(rows.map(item => [item.name, item]));
  return INSTITUTES.map(name => {
    const item = byName.get(name);
    return item ? { name, source: item.source, status: item.status, error: item.error, synced_at: item.synced_at, updated_at: item.updated_at, groups: item.groups }
      : { name, groups: [], status: 'pending', error: null, synced_at: null };
  });
}

export async function refreshScheduleCatalog(pool) {
  if (refreshPromise) return refreshPromise;
  refreshPromise = (async () => {
    const client = await pool.connect();
    let locked = false;
    try {
      const lock = await client.query("SELECT pg_try_advisory_lock(hashtext($1)) AS locked", ['misis-schedule-catalog-refresh']);
      locked = lock.rows[0]?.locked === true;
      if (!locked) return { skipped: true };
      let links;
      try { links = await officialLinks(); }
      catch (error) {
        await client.query(
          "INSERT INTO schedule_catalog_institutes (institute_name,status,error,updated_at) " +
          "SELECT name,'error',$2,now() FROM unnest($1::text[]) AS u(name) " +
          "ON CONFLICT (institute_name) DO UPDATE SET status='error',error=EXCLUDED.error,updated_at=now()",
          [INSTITUTES, error?.message || 'Официальная страница расписания недоступна']
        );
        return { refreshed: false, error: error?.message || 'Официальная страница расписания недоступна' };
      }
      const byName = new Map(links.map(item => [item.name, item]));
      for (const instituteName of INSTITUTES) {
        const item = byName.get(instituteName);
        if (!item) {
          await client.query(
            "INSERT INTO schedule_catalog_institutes (institute_name,status,error,updated_at) VALUES ($1,'error',$2,now()) " +
            "ON CONFLICT (institute_name) DO UPDATE SET status='error',error=EXCLUDED.error,updated_at=now()",
            [instituteName, 'На официальной странице не найдена ссылка на файл института']
          );
          continue;
        }
        try {
          const book = await loadWorkbook(item.url);
          const groups = extractGroups(book);
          if (!groups.length) throw new Error('В файле не найдены учебные группы');
          const parsedGroups = [];
          for (const group of groups) {
            const parsed = extractGroupSubjects(book, group);
            parsedGroups.push({ group, subjects: parsed.subjects, lessons: parsed.lessons });
          }
          if (!parsedGroups.some(group => group.subjects.length || group.lessons.length)) {
            throw new Error('Файл прочитан, но расписание групп не распознано');
          }
          await client.query('BEGIN');
          await client.query(
            "INSERT INTO schedule_catalog_institutes (institute_name,source_url,status,error,synced_at,group_count,updated_at) " +
            "VALUES ($1,$2,'ready',NULL,now(),$3,now()) ON CONFLICT (institute_name) DO UPDATE SET " +
            "source_url=EXCLUDED.source_url,status='ready',error=NULL,synced_at=now(),group_count=EXCLUDED.group_count,updated_at=now()",
            [instituteName, item.url, parsedGroups.length]
          );
          await client.query('DELETE FROM schedule_catalog_groups WHERE institute_name=$1', [instituteName]);
          for (const group of parsedGroups) {
            await client.query(
              "INSERT INTO schedule_catalog_groups (institute_name,group_code,subjects,lessons,updated_at) VALUES ($1,$2,$3::jsonb,$4::jsonb,now())",
              [instituteName, group.group, JSON.stringify(group.subjects), JSON.stringify(group.lessons)]
            );
          }
          await client.query('COMMIT');
          workbookCache.delete(item.url);
        } catch (error) {
          workbookCache.delete(item.url);
          await client.query('ROLLBACK').catch(() => {});
          await client.query(
            "INSERT INTO schedule_catalog_institutes (institute_name,source_url,status,error,updated_at) VALUES ($1,$2,'error',$3,now()) " +
            "ON CONFLICT (institute_name) DO UPDATE SET status='error',error=EXCLUDED.error,updated_at=now()",
            [instituteName, item.url, error?.message || 'Неизвестная ошибка чтения файла']
          );
        }
      }
      return { refreshed: true };
    } finally {
      if (locked) await client.query("SELECT pg_advisory_unlock(hashtext($1))", ['misis-schedule-catalog-refresh']).catch(() => {});
      client.release();
    }
  })().finally(() => { refreshPromise = null; });
  return refreshPromise;
}

export async function getScheduleCatalog(pool) {
  const institutes = await readCatalog(pool);
  const lastAttempt = institutes.reduce((max, item) => Math.max(max, item.updated_at ? new Date(item.updated_at).getTime() : 0), 0);
  const stale = !lastAttempt || Date.now() - lastAttempt > SIX_HOURS || institutes.some(item => item.status === 'pending');
  if (stale) void refreshScheduleCatalog(pool).catch(error => console.error('Schedule catalog refresh failed:', error));
  return { institutes, refreshing: Boolean(refreshPromise), stale };
}

export async function importGroupSchedule(pool, institute, group) {
  const canonical = canonicalGroup(group);
  const { rows } = await pool.query(
    "SELECT i.source_url AS source,g.subjects,g.lessons FROM schedule_catalog_groups g " +
    "JOIN schedule_catalog_institutes i USING (institute_name) " +
    "WHERE g.institute_name=$1 AND g.group_code=$2",
    [institute, canonical]
  );
  if (!rows.length) throw new Error('Группа не найдена в сохранённом каталоге. Возможно, обновление ещё не завершилось.');
  const subjects = Array.isArray(rows[0].subjects) ? rows[0].subjects : [];
  const lessons = Array.isArray(rows[0].lessons) ? rows[0].lessons : [];
  if (!subjects.length || !lessons.length) throw new Error('Группа найдена, но занятия в её листе не распознаны. Старое расписание не изменено.');
  return { institute, group: canonical, source: rows[0].source, subjects, lessons };
}
 + (i * 2 + 1) + ",'error'," + ' +
          " ON CONFLICT (institute_name) DO UPDATE SET status='error',error=EXCLUDED.error,updated_at=now()",
          INSTITUTES.flatMap(name => [name, error?.message || 'Официальная страница расписания недоступна'])
        );
        return { refreshed: false, error: error?.message || 'Официальная страница расписания недоступна' };
      }
      const byName = new Map(links.map(item => [item.name, item]));
      for (const instituteName of INSTITUTES) {
        const item = byName.get(instituteName);
        if (!item) {
          await client.query(
            "INSERT INTO schedule_catalog_institutes (institute_name,status,error,updated_at) VALUES ($1,'error',$2,now()) " +
            "ON CONFLICT (institute_name) DO UPDATE SET status='error',error=EXCLUDED.error,updated_at=now()",
            [instituteName, 'На официальной странице не найдена ссылка на файл института']
          );
          continue;
        }
        try {
          const book = await loadWorkbook(item.url);
          const groups = extractGroups(book);
          if (!groups.length) throw new Error('В файле не найдены учебные группы');
          const parsedGroups = [];
          for (const group of groups) {
            const parsed = extractGroupSubjects(book, group);
            parsedGroups.push({ group, subjects: parsed.subjects, lessons: parsed.lessons });
          }
          if (!parsedGroups.some(group => group.subjects.length || group.lessons.length)) {
            throw new Error('Файл прочитан, но расписание групп не распознано');
          }
          await client.query('BEGIN');
          await client.query(
            "INSERT INTO schedule_catalog_institutes (institute_name,source_url,status,error,synced_at,group_count,updated_at) " +
            "VALUES ($1,$2,'ready',NULL,now(),$3,now()) ON CONFLICT (institute_name) DO UPDATE SET " +
            "source_url=EXCLUDED.source_url,status='ready',error=NULL,synced_at=now(),group_count=EXCLUDED.group_count,updated_at=now()",
            [instituteName, item.url, parsedGroups.length]
          );
          await client.query('DELETE FROM schedule_catalog_groups WHERE institute_name=$1', [instituteName]);
          for (const group of parsedGroups) {
            await client.query(
              "INSERT INTO schedule_catalog_groups (institute_name,group_code,subjects,lessons,updated_at) VALUES ($1,$2,$3::jsonb,$4::jsonb,now())",
              [instituteName, group.group, JSON.stringify(group.subjects), JSON.stringify(group.lessons)]
            );
          }
          await client.query('COMMIT');
          workbookCache.delete(item.url);
        } catch (error) {
          workbookCache.delete(item.url);
          await client.query('ROLLBACK').catch(() => {});
          await client.query(
            "INSERT INTO schedule_catalog_institutes (institute_name,source_url,status,error,updated_at) VALUES ($1,$2,'error',$3,now()) " +
            "ON CONFLICT (institute_name) DO UPDATE SET status='error',error=EXCLUDED.error,updated_at=now()",
            [instituteName, item.url, error?.message || 'Неизвестная ошибка чтения файла']
          );
        }
      }
      return { refreshed: true };
    } finally {
      if (locked) await client.query("SELECT pg_advisory_unlock(hashtext($1))", ['misis-schedule-catalog-refresh']).catch(() => {});
      client.release();
    }
  })().finally(() => { refreshPromise = null; });
  return refreshPromise;
}

export async function getScheduleCatalog(pool) {
  const institutes = await readCatalog(pool);
  const lastAttempt = institutes.reduce((max, item) => Math.max(max, item.updated_at ? new Date(item.updated_at).getTime() : 0), 0);
  const stale = !lastAttempt || Date.now() - lastAttempt > SIX_HOURS || institutes.some(item => item.status === 'pending');
  if (stale) void refreshScheduleCatalog(pool).catch(error => console.error('Schedule catalog refresh failed:', error));
  return { institutes, refreshing: Boolean(refreshPromise), stale };
}

export async function importGroupSchedule(pool, institute, group) {
  const canonical = canonicalGroup(group);
  const { rows } = await pool.query(
    "SELECT i.source_url AS source,g.subjects,g.lessons FROM schedule_catalog_groups g " +
    "JOIN schedule_catalog_institutes i USING (institute_name) " +
    "WHERE g.institute_name=$1 AND g.group_code=$2",
    [institute, canonical]
  );
  if (!rows.length) throw new Error('Группа не найдена в сохранённом каталоге. Возможно, обновление ещё не завершилось.');
  const subjects = Array.isArray(rows[0].subjects) ? rows[0].subjects : [];
  const lessons = Array.isArray(rows[0].lessons) ? rows[0].lessons : [];
  if (!subjects.length || !lessons.length) throw new Error('Группа найдена, но занятия в её листе не распознаны. Старое расписание не изменено.');
  return { institute, group: canonical, source: rows[0].source, subjects, lessons };
}
 + (i * 2 + 2) + ',now())').join(',') +
          " ON CONFLICT (institute_name) DO UPDATE SET status='error',error=EXCLUDED.error,updated_at=now()",
          INSTITUTES.flatMap(name => [name, error?.message || 'Официальная страница расписания недоступна'])
        );
        return { refreshed: false, error: error?.message || 'Официальная страница расписания недоступна' };
      }
      const byName = new Map(links.map(item => [item.name, item]));
      for (const instituteName of INSTITUTES) {
        const item = byName.get(instituteName);
        if (!item) {
          await client.query(
            "INSERT INTO schedule_catalog_institutes (institute_name,status,error,updated_at) VALUES ($1,'error',$2,now()) " +
            "ON CONFLICT (institute_name) DO UPDATE SET status='error',error=EXCLUDED.error,updated_at=now()",
            [instituteName, 'На официальной странице не найдена ссылка на файл института']
          );
          continue;
        }
        try {
          const book = await loadWorkbook(item.url);
          const groups = extractGroups(book);
          if (!groups.length) throw new Error('В файле не найдены учебные группы');
          const parsedGroups = [];
          for (const group of groups) {
            const parsed = extractGroupSubjects(book, group);
            parsedGroups.push({ group, subjects: parsed.subjects, lessons: parsed.lessons });
          }
          if (!parsedGroups.some(group => group.subjects.length || group.lessons.length)) {
            throw new Error('Файл прочитан, но расписание групп не распознано');
          }
          await client.query('BEGIN');
          await client.query(
            "INSERT INTO schedule_catalog_institutes (institute_name,source_url,status,error,synced_at,group_count,updated_at) " +
            "VALUES ($1,$2,'ready',NULL,now(),$3,now()) ON CONFLICT (institute_name) DO UPDATE SET " +
            "source_url=EXCLUDED.source_url,status='ready',error=NULL,synced_at=now(),group_count=EXCLUDED.group_count,updated_at=now()",
            [instituteName, item.url, parsedGroups.length]
          );
          await client.query('DELETE FROM schedule_catalog_groups WHERE institute_name=$1', [instituteName]);
          for (const group of parsedGroups) {
            await client.query(
              "INSERT INTO schedule_catalog_groups (institute_name,group_code,subjects,lessons,updated_at) VALUES ($1,$2,$3::jsonb,$4::jsonb,now())",
              [instituteName, group.group, JSON.stringify(group.subjects), JSON.stringify(group.lessons)]
            );
          }
          await client.query('COMMIT');
          workbookCache.delete(item.url);
        } catch (error) {
          workbookCache.delete(item.url);
          await client.query('ROLLBACK').catch(() => {});
          await client.query(
            "INSERT INTO schedule_catalog_institutes (institute_name,source_url,status,error,updated_at) VALUES ($1,$2,'error',$3,now()) " +
            "ON CONFLICT (institute_name) DO UPDATE SET status='error',error=EXCLUDED.error,updated_at=now()",
            [instituteName, item.url, error?.message || 'Неизвестная ошибка чтения файла']
          );
        }
      }
      return { refreshed: true };
    } finally {
      if (locked) await client.query("SELECT pg_advisory_unlock(hashtext($1))", ['misis-schedule-catalog-refresh']).catch(() => {});
      client.release();
    }
  })().finally(() => { refreshPromise = null; });
  return refreshPromise;
}

export async function getScheduleCatalog(pool) {
  const institutes = await readCatalog(pool);
  const lastAttempt = institutes.reduce((max, item) => Math.max(max, item.updated_at ? new Date(item.updated_at).getTime() : 0), 0);
  const stale = !lastAttempt || Date.now() - lastAttempt > SIX_HOURS || institutes.some(item => item.status === 'pending');
  if (stale) void refreshScheduleCatalog(pool).catch(error => console.error('Schedule catalog refresh failed:', error));
  return { institutes, refreshing: Boolean(refreshPromise), stale };
}

export async function importGroupSchedule(pool, institute, group) {
  const canonical = canonicalGroup(group);
  const { rows } = await pool.query(
    "SELECT i.source_url AS source,g.subjects,g.lessons FROM schedule_catalog_groups g " +
    "JOIN schedule_catalog_institutes i USING (institute_name) " +
    "WHERE g.institute_name=$1 AND g.group_code=$2",
    [institute, canonical]
  );
  if (!rows.length) throw new Error('Группа не найдена в сохранённом каталоге. Возможно, обновление ещё не завершилось.');
  const subjects = Array.isArray(rows[0].subjects) ? rows[0].subjects : [];
  const lessons = Array.isArray(rows[0].lessons) ? rows[0].lessons : [];
  if (!subjects.length || !lessons.length) throw new Error('Группа найдена, но занятия в её листе не распознаны. Старое расписание не изменено.');
  return { institute, group: canonical, source: rows[0].source, subjects, lessons };
}
