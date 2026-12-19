import test from 'node:test';
import assert from 'node:assert/strict';
import XLSX from 'xlsx';
import { extractGroups, extractGroupSubjects, findUniqueInstituteForGroup } from './schedule.js';

function workbookFrom(rows, sheetName = 'Расписание') {
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(rows), sheetName);
  return book;
}

test('group extraction keeps codes with shared prefixes separate', () => {
  const book = workbookFrom([
    ['ММТ-25-10А (24)', '', 'ММТ-25-11', '', 'ММТ-25-15', '', 'ММТ-25-16'],
    ['БИВТ-26-6-10', '', 'БИВТ-26-6-11', '', 'МТМО-25-1-ИИ', '', 'ММТ-25-1'],
    ['ББИ-24-RPA-1', '', 'БЭЭ-24-4-УР-1', '', 'ММТМ-26А-1', '', 'ММТМ-26А-2', '', 'Г-512-УВЦ', '', 'Л-810-УВЦ']
  ]);

  assert.deepEqual(extractGroups(book), [
    'ББИ-24-RPA-1',
    'БИВТ-26-6-10',
    'БИВТ-26-6-11',
    'БЭЭ-24-4-УР-1',
    'ММТ-25-1',
    'ММТ-25-10А',
    'ММТ-25-11',
    'ММТ-25-15',
    'ММТ-25-16',
    'ММТМ-26А-1',
    'ММТМ-26А-2',
    'МТМО-25-1-ИИ'
  ]);
});

test('parsing ММТ-25-1 does not merge neighbouring ММТ groups', () => {
  const book = workbookFrom([
    ['Дата', 'Номер', 'Время', 'ММТ-25-10А', '', 'ММТ-25-11', '', 'ММТ-25-15', '', 'ММТ-25-16'],
    ['Понедельник', '1', '09:00 - 10:35', 'Группа 10А', '', 'Группа 11', '', 'Группа 15', '', 'Группа 16']
  ]);

  const nonexistent = extractGroupSubjects(book, 'ММТ-25-1');
  assert.equal(nonexistent.lessons.length, 0);

  const actual = extractGroupSubjects(book, 'ММТ-25-10А');
  assert.equal(actual.lessons.length, 1);
  assert.equal(actual.lessons[0].subject, 'Группа 10А');
  assert.equal(actual.lessons[0].day, 'Понедельник');
});

test('group-specific multi-part codes remain extractable', () => {
  const book = workbookFrom([
    ['Понедельник', '09:00 - 10:35', 'Технология']
  ], 'МТМО-25-1-ИИ');
  assert.deepEqual(extractGroups(book), ['МТМО-25-1-ИИ']);
  assert.equal(extractGroupSubjects(book, 'МТМО-25-1-ИИ').lessons.length, 1);
});

test('a removed group is remapped only when its exact code is unique', () => {
  const catalog = {
    institutes: [
      { name: 'Горный институт', groups: ['ММТ-25-1', 'ММТ-25-19'] },
      { name: 'Институт технологий', groups: ['ММТ-25-10А', 'ММТ-25-11'] }
    ]
  };

  assert.equal(findUniqueInstituteForGroup(catalog, 'ММТ-25-1'), 'Горный институт');
  assert.equal(findUniqueInstituteForGroup(catalog, 'ММТ-25-10А'), 'Институт технологий');
  assert.equal(findUniqueInstituteForGroup(catalog, 'ММТ-25-1 '), 'Горный институт');

  catalog.institutes.push({ name: 'Другой институт', groups: ['ММТ-25-1'] });
  assert.equal(findUniqueInstituteForGroup(catalog, 'ММТ-25-1'), null);
});


test('recognizes spaced Russian and vertically written English weekdays in IBO sheets', () => {
  const russian = workbookFrom([
    [''],
    ['ГРУППЫ', '', 'БЛГ-23-10'],
    ['ДАТА', 'Часы', 'Предмет, фамилия преподавателя', 'ауд.'],
    ['П О Н Е Д Е Л Ь Н И К', '9.00-9.45', 'История России', 'Г474'],
    ['', '9.50-10.35'],
    ['К', '10.50-11.35'],
    ['И', '11.40-12.25'],
    ['Н', '12.40-13.25'],
    ['Р', '13.30-14.15'],
    ['О', '14.30-15.15'],
    ['Т', '15.20-16.05'],
    ['В', '16.20-17.05', 'Математика', 'Г475']
  ]);
  const russianLessons = extractGroupSubjects(russian, 'БЛГ-23-10').lessons;
  assert.equal(russianLessons.find(item => item.subject === 'История России')?.day, 'Понедельник');
  assert.equal(russianLessons.find(item => item.subject === 'Математика')?.day, 'Вторник');

  const english = workbookFrom([
    ['', '', 'МЛГ-26-1А CIPR'],
    ['DATE', 'Hours', 'Subject, teacher full name', 'room'],
    ['', '9.00-9.45'],
    ['', '9.50-10.35'],
    ['', '10.50-11.35'],
    ['Y', '11.40-12.25'],
    ['A', '12.40-13.25'],
    ['D', '13.30-14.15'],
    ['N', '14.30-15.15'],
    ['O', '15.20-16.05'],
    ['M', '16.20-17.05', 'Project Management / Управление проектами', 'Б1023']
  ]);
  const englishLessons = extractGroupSubjects(english, 'МЛГ-26-1А').lessons;
  assert.equal(englishLessons.find(item => item.subject.includes('Project Management'))?.day, 'Понедельник');
});
