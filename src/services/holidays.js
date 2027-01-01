/**
 * The calendar of official holidays: what it holds, what a year is still missing, and
 * who is reminded before an expected day.
 *
 * Two holidays may share a date when they belong to two different groups: in 2027 Palm
 * Sunday falls on Sinai Liberation Day. Payroll and the reports count dates, not rows.
 */
import { all, get, run } from '../db.js';
import { MOON, holidaysOfYear } from '../holiday-calendar.js';
import { normalizeScope, scopeMatches } from '../holiday-scope.js';
import { addDays } from '../time.js';
import { tellOnce } from './notify.js';

/** How long before an expected day its date is asked about. */
export const REMIND_DAYS = 14;

export const shapeHoliday = (row) => ({
  id: row.id,
  nameAr: row.name_ar,
  nameEn: row.name_en,
  date: row.holiday_date,
  isRecurring: Boolean(row.is_recurring),
  // Who the day belongs to: all / muslim / christian.
  scope: normalizeScope(row.scope),
  // The date is a good guess until somebody confirms it.
  isExpected: Boolean(row.is_expected),
});

export function holidaysBetween(db, from, to) {
  return all(db, 'SELECT * FROM holidays WHERE holiday_date BETWEEN ? AND ? ORDER BY holiday_date, id', [from, to]).map(shapeHoliday);
}

/** Asks whether a date is closed for a person of this religion. A date may belong to two groups. */
export function closedDays(db, from, to) {
  const scopes = new Map();
  for (const { date, scope } of holidaysBetween(db, from, to)) scopes.set(date, [...(scopes.get(date) || []), scope]);
  return (religion, date) => (scopes.get(date) || []).some((scope) => scopeMatches(scope, religion));
}

/**
 * The year as the law has it, beside what the calendar already holds. A day is held when
 * its name is there on any date, because somebody may have moved it, or when its people
 * already have that date off.
 */
export function yearPlan(db, year) {
  const held = holidaysBetween(db, `${year}-01-01`, `${year}-12-31`);
  const covers = (row, day) => row.date === day.date && (row.scope === day.scope || (day.scope === 'all' && row.scope === 'muslim'));
  return {
    year,
    moonKnown: Boolean(MOON[year]),
    days: holidaysOfYear(year).map((day) => {
      const row = held.find((item) => item.nameAr === day.nameAr) || held.find((item) => covers(item, day));
      return { ...day, held: row ? { id: row.id, date: row.date, nameAr: row.nameAr, nameEn: row.nameEn } : null };
    }),
  };
}

export function addHoliday(db, companyId, { date, nameAr, nameEn, scope, isExpected = false, isRecurring = false }) {
  const id = run(
    db,
    `INSERT INTO holidays (company_id, name_ar, name_en, holiday_date, is_recurring, scope, is_expected)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [companyId, nameAr, nameEn || nameAr, date, isRecurring ? 1 : 0, scope, isExpected ? 1 : 0],
  ).lastInsertRowid;
  return shapeHoliday(get(db, 'SELECT * FROM holidays WHERE id = ?', [id]));
}

/**
 * People at work with no religion on their card: they get the days that are everybody's
 * and no others. A representative keeps no attendance, so nothing is missing on his card.
 */
export function withoutReligion(db) {
  return all(
    db,
    `SELECT e.id, e.employee_code, e.first_name_ar, e.last_name_ar, e.first_name_en, e.last_name_en
     FROM employees e
     WHERE e.archived_at IS NULL AND e.employment_status <> 'terminated'
       AND COALESCE(e.religion, '') NOT IN ('muslim', 'christian')
       AND NOT EXISTS (SELECT 1 FROM users u JOIN roles r ON r.id = u.role_id WHERE u.employee_id = e.id AND r.key = 'representative')
     ORDER BY e.employee_code`,
  ).map((row) => ({
    id: row.id,
    code: row.employee_code,
    nameAr: `${row.first_name_ar} ${row.last_name_ar}`.trim(),
    nameEn: `${row.first_name_en || ''} ${row.last_name_en || ''}`.trim(),
  }));
}

/** The active accounts that may change the calendar. */
const keepers = (db) =>
  all(
    db,
    `SELECT DISTINCT u.id, u.company_id FROM users u
     JOIN role_permissions rp ON rp.role_id = u.role_id JOIN permissions p ON p.id = rp.permission_id
     WHERE p.key = 'holidays.manage' AND u.is_active = 1 ORDER BY u.id`,
  );

const spoken = (date) => `${Number(date.slice(8))}/${Number(date.slice(5, 7))}/${date.slice(0, 4)}`;

/**
 * Two weeks before a day that is still expected, whoever keeps the calendar is asked to
 * confirm it. Days in a row are one feast and one message; a date that is moved is asked
 * about again. Safe to run as often as the timer likes.
 */
export function remindExpectedHolidays(db, today) {
  const rows = all(
    db,
    'SELECT * FROM holidays WHERE is_expected = 1 AND holiday_date >= ? AND holiday_date <= ? ORDER BY holiday_date, id',
    [addDays(today, -7), addDays(today, REMIND_DAYS + 7)],
  );
  const feasts = [];
  for (const row of rows) {
    const last = feasts.at(-1)?.at(-1);
    if (last && row.holiday_date <= addDays(last.holiday_date, 1)) feasts.at(-1).push(row);
    else feasts.push([row]);
  }
  const people = keepers(db);
  let told = 0;
  for (const days of feasts) {
    const first = days[0];
    if (first.holiday_date < today || first.holiday_date > addDays(today, REMIND_DAYS) || !people.length) continue;
    const until = days.at(-1).holiday_date;
    const when = until === first.holiday_date ? spoken(until) : `${spoken(first.holiday_date)} - ${spoken(until)}`;
    told += tellOnce(db, people[0].company_id, `holiday:${first.id}:${first.holiday_date}`, people.map((row) => row.id), {
      type: 'holiday_expected',
      titleAr: `أكّد تاريخ العطلة: ${first.name_ar}`,
      titleEn: `Confirm the holiday: ${first.name_en}`,
      bodyAr: `التاريخ المتوقع ${when}. أكّده أو غيّره من تقويم العطلات، عشان الحضور والمرتبات تتحسب صح.`,
      bodyEn: `Expected on ${when}. Confirm or change it in the holiday calendar, so attendance and pay come out right.`,
      link: '#/holidays',
    });
  }
  return told;
}
