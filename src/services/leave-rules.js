/**
 * Leave days without a deduction. Each person has a number of his own, set by HR
 * on his card; somebody with none set follows his kind: a chemist, whose weekly day
 * off is not fixed, or anybody else. Days above the number are deducted from the
 * leave balance or from the pay, whichever the setting says.
 */
import { get, getSetting } from '../db.js';

export const LEAVE_RULE_DEFAULTS = {
  'leave.free_period': 'week', // week | month
  'leave.free_days_chemist': 1,
  'leave.free_days_other': 0,
  'leave.excess_from': 'balance', // balance | pay
};

export function leaveRules(db) {
  const read = (key) => getSetting(db, key, LEAVE_RULE_DEFAULTS[key]);
  return {
    period: read('leave.free_period') === 'month' ? 'month' : 'week',
    chemistDays: Number(read('leave.free_days_chemist')) || 0,
    otherDays: Number(read('leave.free_days_other')) || 0,
    excessFrom: read('leave.excess_from') === 'pay' ? 'pay' : 'balance',
  };
}

/** How many days this person may take in a period without a deduction. */
export function freeLeaveDays(db, employeeId, rules = leaveRules(db)) {
  const row = get(
    db,
    `SELECT e.free_leave_days, d.is_chemists FROM employees e JOIN departments d ON d.id = e.department_id WHERE e.id = ?`,
    [Number(employeeId)],
  );
  if (!row) return 0;
  if (row.free_leave_days != null) return Number(row.free_leave_days);
  return Number(row.is_chemists) === 1 ? rules.chemistDays : rules.otherDays;
}
