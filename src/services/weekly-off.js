/**
 * The fixed weekly day off: the days of the week a person never works, kept on his
 * file as [5]. 0 is Sunday. Somebody with none follows his shift and the company.
 *
 * Somebody who has one works every other day of the week, also a day the company is
 * closed: off on Tuesday means he works on Friday. Coming in on his day off is a
 * normal day. It has nothing to do with the free leave days of `leave-rules.js`.
 */
import { get } from '../db.js';
import { badRequest } from '../http.js';
import { weekdayOf } from '../time.js';

/** As a day is written in a sheet, in both languages, and the other ways it is typed. */
const DAYS = [
  ['الأحد', 'sunday', 'الاحد', 'sun'],
  ['الاثنين', 'monday', 'الإثنين', 'الاتنين', 'الأثنين', 'mon'],
  ['الثلاثاء', 'tuesday', 'التلات', 'الثلاثا', 'tue'],
  ['الأربعاء', 'wednesday', 'الاربعاء', 'الأربع', 'الاربع', 'wed'],
  ['الخميس', 'thursday', 'thu'],
  ['الجمعة', 'friday', 'الجمعه', 'fri'],
  ['السبت', 'saturday', 'sat'],
];

/** The days in words, in both languages; empty when none is fixed. */
export const weeklyOffNames = (days) => ({
  ar: (days || []).map((day) => DAYS[day][0]).join('، '),
  en: (days || []).map((day) => DAYS[day][1][0].toUpperCase() + DAYS[day][1].slice(1)).join(', '),
});

/** The days kept on a file, or null when none is fixed. */
export function parseWeeklyOff(stored) {
  if (!stored) return null;
  try {
    const days = JSON.parse(stored);
    return Array.isArray(days) && days.length ? days.map(Number) : null;
  } catch {
    return null;
  }
}

/** The days of the week this person never works, or null. */
export const weeklyOff = (db, employeeId) =>
  parseWeeklyOff(get(db, 'SELECT weekly_off_days FROM employees WHERE id = ?', [Number(employeeId || 0)])?.weekly_off_days);

/** The days a form sent, checked, in the shape the file keeps. None ticked is null. */
export function readWeeklyOff(value) {
  if (value === null || value === '') return null;
  const days = Array.isArray(value) ? [...new Set(value.map((day) => (day === '' || day === null ? NaN : Number(day))))] : [NaN];
  if (days.some((day) => !Number.isInteger(day) || day < 0 || day > 6)) {
    throw badRequest('اختار أيام الإجازة الأسبوعية من أيام الأسبوع', { field: 'weekly_off_days' });
  }
  if (days.length === 7) throw badRequest('لازم يفضل يوم شغل واحد على الأقل في الأسبوع', { field: 'weekly_off_days' });
  return days.length ? JSON.stringify(days.sort((a, b) => a - b)) : null;
}

/** «الجمعة، السبت» from a cell of a sheet, as a list of days. What is not a day comes back in `unknown`. */
export function daysFromText(text) {
  const words = String(text || '').split(/[،,;+/\n]+|\s+و\s*(?=ال)/).map((word) => word.trim()).filter(Boolean);
  const found = words.map((word) => DAYS.findIndex((names) => names.includes(word.toLowerCase())));
  return { days: [...new Set(found.filter((day) => day >= 0))], unknown: words.filter((_, i) => found[i] < 0) };
}

/** Whether a date is a working day for somebody: his own days off when he has any, else the days given. */
export const worksOn = (off, date, otherwise) => (off ? !off.includes(weekdayOf(date)) : otherwise.includes(weekdayOf(date)));

/** SQL that is true when a date is the fixed day off of `employees e`. `date` is a column, or '?' for a bound value. */
export const isHisDayOff = (date, employee = 'e') =>
  `EXISTS (SELECT 1 FROM json_each(${employee}.weekly_off_days) WHERE value = CAST(strftime('%w', ${date}) AS INTEGER))`;
