export type RussianHoliday = { name: string; kind: 'public' | 'transferred' };

// Federal non-working public holidays and officially transferred days off.
// Weekend days are deliberately not included: universities may have Saturday classes.
const HOLIDAYS: Record<string, RussianHoliday> = {
  // 2026
  '2026-01-01': { name: 'Новогодние каникулы', kind: 'public' },
  '2026-01-02': { name: 'Новогодние каникулы', kind: 'public' },
  '2026-01-03': { name: 'Новогодние каникулы', kind: 'public' },
  '2026-01-04': { name: 'Новогодние каникулы', kind: 'public' },
  '2026-01-05': { name: 'Новогодние каникулы', kind: 'public' },
  '2026-01-06': { name: 'Новогодние каникулы', kind: 'public' },
  '2026-01-07': { name: 'Рождество Христово', kind: 'public' },
  '2026-01-08': { name: 'Новогодние каникулы', kind: 'public' },
  '2026-01-09': { name: 'Новогодние каникулы — перенос выходного', kind: 'transferred' },
  '2026-02-23': { name: 'День защитника Отечества', kind: 'public' },
  '2026-03-08': { name: 'Международный женский день', kind: 'public' },
  '2026-03-09': { name: 'Выходной — перенос с 8 марта', kind: 'transferred' },
  '2026-05-01': { name: 'Праздник Весны и Труда', kind: 'public' },
  '2026-05-09': { name: 'День Победы', kind: 'public' },
  '2026-05-11': { name: 'Выходной — перенос с 9 мая', kind: 'transferred' },
  '2026-06-12': { name: 'День России', kind: 'public' },
  '2026-11-04': { name: 'День народного единства', kind: 'public' },
  '2026-12-31': { name: 'Выходной — перенос с 4 января', kind: 'transferred' },

  // 2027
  '2027-01-01': { name: 'Новогодние каникулы', kind: 'public' },
  '2027-01-02': { name: 'Новогодние каникулы', kind: 'public' },
  '2027-01-03': { name: 'Новогодние каникулы', kind: 'public' },
  '2027-01-04': { name: 'Новогодние каникулы', kind: 'public' },
  '2027-01-05': { name: 'Новогодние каникулы', kind: 'public' },
  '2027-01-06': { name: 'Новогодние каникулы', kind: 'public' },
  '2027-01-07': { name: 'Рождество Христово', kind: 'public' },
  '2027-01-08': { name: 'Новогодние каникулы', kind: 'public' },
  '2027-02-22': { name: 'Выходной — перенос с 20 февраля', kind: 'transferred' },
  '2027-02-23': { name: 'День защитника Отечества', kind: 'public' },
  '2027-03-08': { name: 'Международный женский день', kind: 'public' },
  '2027-05-01': { name: 'Праздник Весны и Труда', kind: 'public' },
  '2027-05-03': { name: 'Выходной — перенос с 1 января', kind: 'transferred' },
  '2027-05-09': { name: 'День Победы', kind: 'public' },
  '2027-05-10': { name: 'Выходной — перенос с 9 мая', kind: 'transferred' },
  '2027-06-12': { name: 'День России', kind: 'public' },
  '2027-06-14': { name: 'Выходной — перенос с 12 июня', kind: 'transferred' },
  '2027-11-04': { name: 'День народного единства', kind: 'public' },
  '2027-11-05': { name: 'Выходной — перенос с 2 января', kind: 'transferred' },
  '2027-12-31': { name: 'Выходной — перенос с 3 января', kind: 'transferred' },
};

export function getRussianHoliday(date: string): RussianHoliday | null {
  return HOLIDAYS[date] ?? null;
}
