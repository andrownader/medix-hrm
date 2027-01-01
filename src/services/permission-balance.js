import { all, getSetting } from '../db.js';

/**
 * The permission allowance: four hours a month, renewed every month.
 *
 * The owner's rule: every employee has four hours of أذونات in a month, and the
 * balance starts again on the first of the next one - nothing carries over. The
 * balance is read from the month's own requests, so the renewal is a property of
 * the calendar, not a job that has to run: a request dated in a new month simply
 * finds nothing counted against it.
 *
 * Only a request that is still alive counts: pending ones because they may be
 * approved, approved ones because they were. A rejected or cancelled request
 * gives its minutes back.
 */

const COUNTED = "status IN ('pending','approved')";

/** The minutes one request asks for: what it declared, or its own window. */
export function requestMinutes(row) {
  const declared = Number(row?.minutes);
  if (Number.isFinite(declared) && declared > 0) return declared;
  const toMinutes = (value) => {
    const match = /^(\d{1,2}):(\d{2})/.exec(String(value || ''));
    return match ? Number(match[1]) * 60 + Number(match[2]) : null;
  };
  const start = toMinutes(row?.start_time);
  const end = toMinutes(row?.end_time);
  if (start != null && end != null && end > start) return end - start;
  return 0;
}

export function permissionMonth(dateStr) {
  return String(dateStr || '').slice(0, 7);
}

/** How much of the month's allowance one employee has used, and what is left. */
export function permissionBalanceFor(db, employeeId, dateStr, { excludeRequestId = null } = {}) {
  const month = permissionMonth(dateStr);
  const limitMinutes = Number(getSetting(db, 'permissions.monthly_minutes', 240));
  const rows = all(
    db,
    `SELECT id, minutes, covered_minutes, start_time, end_time FROM permission_requests
     WHERE employee_id = ? AND substr(request_date, 1, 7) = ? AND ${COUNTED}`,
    [Number(employeeId), month],
  );
  const others = rows.filter((row) => !excludeRequestId || Number(row.id) !== Number(excludeRequestId));
  const usedMinutes = others.reduce((sum, row) => sum + requestMinutes(row), 0);
  // What the others really cover: one that came after the allowance ran out took
  // less than it asked for, and must not take the rest from the ones before it.
  const coveredMinutes = others.reduce((sum, row) => sum + Number(row.covered_minutes ?? requestMinutes(row)), 0);
  return {
    month,
    limitMinutes,
    usedMinutes,
    remainingMinutes: Math.max(0, limitMinutes - usedMinutes),
    coverLeft: Math.max(0, limitMinutes - coveredMinutes),
  };
}

/** What happens once the four hours are gone: refuse, or accept and deduct. */
export function overAllowanceMode(db) {
  const value = String(getSetting(db, 'permissions.over_allowance', 'deduct') || '').toLowerCase();
  return value === 'block' ? 'block' : 'deduct';
}

export default { requestMinutes, permissionBalanceFor, overAllowanceMode, permissionMonth };
