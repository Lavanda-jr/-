import test from 'node:test';
import assert from 'node:assert/strict';
import XLSX from 'xlsx';
import { expandExamGroupsToScheduleGroups, parseExamScheduleWorkbook } from './exams.js';

function workbookFrom(rows, sheetName = 'Расписание') {
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(rows), sheetName);
  return XLSX.write(book, { type: 'buffer', bookType: 'xlsx' });
}

test('parses date/time and two subgroups from a standard institute workbook', () => {
  const bytes = workbookFrom([
    ['Дата', 'Номер', 'Время', 'ББИ-26-6-1', '', '', '', 'БИВТ-26-6-1'],
    ['', '', '', '1', '', '2'],
    ['11.01.2027 Понедельник', '1', '10:00:00 - 14:00:00', 'Математика (Экзамен) Иванов И. И.', 'Б-4', 'Математика (Экзамен) Иванов И. И.', 'Б-4'],
    ['', '2', '15:00:00 - 19:00:00']
  ]);
  const parsed = parseExamScheduleWorkbook(bytes);
  const group = parsed.groups.find(item => item.code === 'ББИ-26-6-1');
  assert.ok(group);
  assert.equal(group.exams.length, 1);
  assert.equal(group.exams[0].date, '2027-01-11');
  assert.equal(group.exams[0].time, '10:00 - 14:00');
  assert.equal(group.exams[0].subject, 'Математика (Экзамен)');
  assert.equal(group.exams[0].teacher, 'Иванов И. И.');
  assert.equal(group.exams[0].room, 'Б-4');
  assert.equal(group.exams[0].subgroup, 'both');
});

test('parses the basic-education layout with date and teacher on adjacent rows', () => {
  const bytes = workbookFrom([
    [''],
    ['Группы', '', 'БЛГ-26-1'],
    ['Дата', 'Часы', 'Предмет, фамилия преподавателя', 'ауд.'],
    ['11.01.2027'],
    ['понедельник'],
    ['12.01.2027', '10:00', 'Практическая грамматика'],
    ['вторник', '', 'Генделев И.Д.', 'Б1022А']
  ]);
  const parsed = parseExamScheduleWorkbook(bytes);
  const group = parsed.groups.find(item => item.code === 'БЛГ-26-1');
  assert.ok(group);
  assert.equal(group.exams.length, 1);
  assert.equal(group.exams[0].date, '2027-01-12');
  assert.equal(group.exams[0].time, '10:00');
  assert.equal(group.exams[0].subject, 'Практическая грамматика');
  assert.equal(group.exams[0].teacher, 'Генделев И.Д.');
  assert.equal(group.exams[0].room, 'Б1022А');
});

test('parses date and time in a mining institute timetable', () => {
  const bytes = workbookFrom([
    ['Расписание экзаменов'],
    ['День недели', 'Время', 'БЭЭ-26-6-1', ''],
    ['', '', 'Предмет, фамилия преподавателя', 'ауд'],
    ['11.01.27 ПН', '10:00:00 - 14:00:00', 'Информатика (Экзамен) Оганесян А. С.', 'Л-529-УВЦ']
  ]);
  const parsed = parseExamScheduleWorkbook(bytes);
  const group = parsed.groups.find(item => item.code === 'БЭЭ-26-6-1');
  assert.ok(group);
  assert.equal(group.exams.length, 1);
  assert.equal(group.exams[0].date, '2027-01-11');
  assert.equal(group.exams[0].time, '10:00 - 14:00');
  assert.equal(group.exams[0].teacher, 'Оганесян А. С.');
  assert.equal(group.exams[0].room, 'Л-529-УВЦ');
});

test('keeps recognized groups with no exams so missing data is auditable', () => {
  const bytes = workbookFrom([
    ['Дата', 'Номер', 'Время', 'ББИ-26-6-1', 'БИВТ-26-6-1'],
    ['', '', '', '1', ''],
    ['11.01.2027 Понедельник', '1', '10:00 - 14:00', '', '']
  ]);
  const parsed = parseExamScheduleWorkbook(bytes);
  assert.deepEqual(parsed.groups.map(group => group.code).sort(), ['ББИ-26-6-1', 'БИВТ-26-6-1']);
  assert.equal(parsed.groups.find(group => group.code === 'БИВТ-26-6-1').exams.length, 0);
});


test('maps an official parent-group exam schedule to its two timetable subgroups', () => {
  const parent = [{
    code: 'ММТ-26-21-ПИШ',
    exams: [{ date: '2027-01-09', time: '10:00 - 12:00', subject: 'Аддитивные технологии', subgroup: 'both' }]
  }];
  const expanded = expandExamGroupsToScheduleGroups(parent, ['ММТ-26-21-ПИШ-1', 'ММТ-26-21-ПИШ-2']);
  assert.deepEqual(expanded.map(group => group.code).sort(), ['ММТ-26-21-ПИШ-1', 'ММТ-26-21-ПИШ-2']);
  assert.ok(expanded.every(group => group.source_group_code === 'ММТ-26-21-ПИШ'));
  assert.ok(expanded.every(group => group.exams[0].subgroup === 'both'));
});
