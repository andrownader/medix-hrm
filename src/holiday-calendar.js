/**
 * The official holidays of Egypt for a private employer: which days, when, and whose.
 *
 * Whose day it is, as read on 1 January 2027:
 *   Decree 294 of 2025 of the Minister of Labour (Labour Law 14 of 2025, article 129)
 *   lists twelve occasions as paid days of EVERY worker, the Muslim feasts among them:
 *   two days of Eid al-Fitr, Arafat and two days of Eid al-Adha, one day for the rest.
 *   https://lawhub.info/eg?p=17019 and the State Information Service, sis.gov.eg.
 *   Decree 346 of 2025 adds days for Christian workers only. Coptic Orthodox: Epiphany,
 *   Palm Sunday, Covenant Thursday and Easter. Catholics and Protestants: New Year's Day
 *   and Easter. Christmas is already everybody's.
 *   https://www.maspero.eg/egypt/2025/12/30/917075/ (National Media Authority).
 *   So the law gives no day to Muslims alone. The screen can still mark one as theirs.
 *
 * When:
 *   National days have a fixed date, and article 1 of decree 294 lets the minister move
 *   one to the start or the end of a working week, which happens most years. They are
 *   marked expected, unless they fall on a Thursday already. Coptic Christmas is not moved.
 *   Coptic Easter is computed (Julian calendar, checked against copticchurch.net for 2022
 *   to 2033), and the days around it with it. Epiphany is 11 Tobah: 19 January, and the
 *   20th in a leap year (copticchurch.net for 2024, 2027 and 2028).
 *   The Muslim feasts follow the moon and are always expected: see MOON.
 *
 * This module touches no database: the migrations import it.
 */

/** The national days, on the same date every year. `moves`: a yearly decision may move it. */
const FIXED_HOLIDAYS = [
  { date: '01-07', nameAr: 'عيد الميلاد المجيد', nameEn: 'Coptic Christmas' },
  { date: '01-25', nameAr: 'عيد الشرطة', nameEn: 'Police Day', moves: true },
  { date: '04-25', nameAr: 'عيد تحرير سيناء', nameEn: 'Sinai Liberation Day', moves: true },
  { date: '05-01', nameAr: 'عيد العمال', nameEn: 'Labour Day', moves: true },
  { date: '06-30', nameAr: 'ثورة ٣٠ يونيو', nameEn: 'June 30 Revolution', moves: true },
  { date: '07-23', nameAr: 'ثورة ٢٣ يوليو', nameEn: 'July 23 Revolution', moves: true },
  { date: '10-06', nameAr: 'عيد القوات المسلحة', nameEn: 'Armed Forces Day', moves: true },
];

/**
 * The first day of each Muslim feast, by year. A year that is not here is not guessed.
 *
 * 2027: Eid al-Fitr, Arafat and Eid al-Adha from the astronomical guide for 1448 of
 * Egypt's National Research Institute of Astronomy and Geophysics
 * (nriag.sci.eg, arabic2026-Final-WEB.pdf). New year 1449 and the Prophet's birthday from
 * the Umm al-Qura calendar. timeanddate.com is a day later on all of them.
 * 2028: all from the Umm al-Qura calendar; timeanddate.com is a day later on Eid al-Fitr.
 */
export const MOON = {
  2027: { fitr: '2027-03-09', arafat: '2027-05-15', hijriYear: '2027-06-06', mawlid: '2027-08-14' },
  2028: { fitr: '2028-02-26', arafat: '2028-05-04', hijriYear: '2028-05-25', mawlid: '2028-08-03' },
};

/** The years the sums below hold for. */
export const FIRST_YEAR = 2000;
export const LAST_YEAR = 2099;

const DAY = 86400000;
const shift = (date, days) => new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY).toISOString().slice(0, 10);
const isThursday = (date) => new Date(`${date}T00:00:00Z`).getUTCDay() === 4;
const isLeap = (year) => (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;

/** Coptic Orthodox Easter: the Julian sum (Meeus), thirteen days on in this century. */
export function copticEaster(year) {
  const d = (19 * (year % 19) + 15) % 30;
  const e = (2 * (year % 4) + 4 * (year % 7) - d + 34) % 7;
  const n = d + e + 114;
  return shift(`${year}-0${Math.floor(n / 31)}-${String((n % 31) + 1).padStart(2, '0')}`, 13);
}

/** The national days of a year, everybody's. The only ones a new year is given by itself. */
export const nationalDays = (year) =>
  FIXED_HOLIDAYS.map(({ date, nameAr, nameEn, moves }) => ({
    date: `${year}-${date}`,
    nameAr,
    nameEn,
    scope: 'all',
    expected: moves && !isThursday(`${year}-${date}`) ? 'moved' : null,
  }));

/**
 * The days of one year, in order. `expected` says why a date may still change: 'moon' or
 * 'moved'. `apart` marks a day that only some of its group take, so it is offered unticked.
 */
export function holidaysOfYear(year) {
  const easter = copticEaster(year);
  const days = nationalDays(year);
  const add = (date, nameAr, nameEn, scope = 'all', more = {}) => days.push({ date, nameAr, nameEn, scope, expected: null, ...more });

  add(shift(easter, 1), 'شم النسيم', 'Sham el-Nessim');
  add(`${year}-01-01`, 'رأس السنة الميلادية', "New Year's Day", 'christian', { apart: true });
  add(`${year}-01-${isLeap(year) ? 20 : 19}`, 'عيد الغطاس', 'Epiphany', 'christian');
  add(shift(easter, -7), 'أحد الزعف', 'Palm Sunday', 'christian');
  add(shift(easter, -3), 'خميس العهد', 'Covenant Thursday', 'christian');
  add(easter, 'عيد القيامة', 'Easter', 'christian');

  const moon = MOON[year];
  if (moon) {
    const expected = { expected: 'moon' };
    add(moon.fitr, 'عيد الفطر: أول يوم', 'Eid al-Fitr, first day', 'all', expected);
    add(shift(moon.fitr, 1), 'عيد الفطر: تاني يوم', 'Eid al-Fitr, second day', 'all', expected);
    add(moon.arafat, 'وقفة عرفات', 'Arafat Day', 'all', expected);
    add(shift(moon.arafat, 1), 'عيد الأضحى: أول يوم', 'Eid al-Adha, first day', 'all', expected);
    add(shift(moon.arafat, 2), 'عيد الأضحى: تاني يوم', 'Eid al-Adha, second day', 'all', expected);
    add(moon.hijriYear, 'رأس السنة الهجرية', 'Islamic New Year', 'all', expected);
    add(moon.mawlid, 'المولد النبوي الشريف', "The Prophet's Birthday", 'all', expected);
  }
  return days.sort((a, b) => a.date.localeCompare(b.date));
}
