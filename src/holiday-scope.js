/**
 * Who a holiday belongs to.
 *
 * A holiday is a closed day for the people whose holiday it is, and a normal
 * working day for everybody else. The scope lives on the holiday, the religion on
 * the employee, and every reader of the calendar - payroll, the absence counts,
 * the reports and the leave day count - asks this module instead of reading the
 * table on its own.
 *
 * A person with no religion keeps the «all» holidays only: the seven national
 * ones and anything else the owner marks for everyone. The owner chose that on
 * Dec 28, 2026, and «جاهزية المرتبات» warns about it so nobody is underpaid
 * without being told.
 */

export const HOLIDAY_SCOPES = ['all', 'muslim', 'christian'];
export const RELIGIONS = ['muslim', 'christian'];

export function normalizeScope(value) {
  const scope = String(value || '').trim().toLowerCase();
  return HOLIDAY_SCOPES.includes(scope) ? scope : 'all';
}

export function normalizeReligion(value) {
  const religion = String(value || '').trim().toLowerCase();
  return RELIGIONS.includes(religion) ? religion : null;
}

/** Does this holiday count for an employee of this religion? */
export function scopeMatches(scope, religion) {
  const normalized = normalizeScope(scope);
  if (normalized === 'all') return true;
  return normalized === normalizeReligion(religion);
}

/**
 * SQL: the holidays that count for the employee whose religion column is
 * `religionExpr`. Use it inside a sub-select on holiday_date.
 */
export function holidayScopeSql(religionExpr) {
  return `(scope = 'all' OR scope = COALESCE(${religionExpr}, ''))`;
}
