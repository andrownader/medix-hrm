import { all, get } from './db.js';
import { assignedShiftId } from './payroll.js';

/** Days added to or taken from one person's balance by hand, for a type, a shift and a year. */
export function leaveAdjustmentDays(db, { employeeId, leaveTypeId, shiftId, year }) {
  return Number(
    get(
      db,
      `SELECT COALESCE(SUM(days), 0) AS days FROM leave_adjustments
       WHERE employee_id = ? AND leave_type_id = ? AND year = ? AND (shift_id IS NULL OR shift_id = ?)`,
      [employeeId, leaveTypeId, year, shiftId ?? null],
    )?.days || 0,
  );
}

/**
 * One leave balance line per leave type, for the screens that summarise a person.
 *
 * Capped leave types (اعتيادي، عارضة) carry a balance per shift plus a general
 * row, so reading the table straight through lists the same type two or three
 * times with the numbers of different shifts side by side — which reads as a
 * contradiction on a profile. This picks the row that applies to the shift the
 * employee is on (falling back to the general row) and names the shift, so the
 * number is never taken for another shift's.
 *
 * The per-shift detail stays on the leave screen, which is where a request is
 * checked against each shift's own balance.
 */
export function leaveBalancesFor(db, employeeId, employee = null, year = new Date().getFullYear()) {
  const assigned = employee ? assignedShiftId(db, employee) : null;
  const rows = all(
    db,
    `SELECT lb.*, lt.name_ar, lt.name_en, lt.key,
            sh.name_ar AS shift_ar, sh.name_en AS shift_en
     FROM leave_balances lb
     JOIN leave_types lt ON lt.id = lb.leave_type_id
     LEFT JOIN shifts sh ON sh.id = lb.shift_id
     WHERE lb.employee_id = ? AND lb.year = ?
     ORDER BY lt.id, lb.shift_id IS NULL, lb.id`,
    [employeeId, year],
  );
  const rank = (balance) => {
    if (balance.shift_id == null) return 1;
    return Number(balance.shift_id) === Number(assigned) ? 0 : 2;
  };
  const chosen = new Map();
  for (const balance of rows) {
    const current = chosen.get(balance.leave_type_id);
    if (!current || rank(balance) < rank(current)) chosen.set(balance.leave_type_id, balance);
  }
  return [...chosen.values()]
    .sort((a, b) => Number(a.leave_type_id) - Number(b.leave_type_id))
    .map((balance) => ({
      ...balance,
      entitled_days: Number(balance.entitled_days) + leaveAdjustmentDays(db, {
        employeeId, leaveTypeId: balance.leave_type_id, shiftId: balance.shift_id, year,
      }),
      nameAr: balance.name_ar,
      nameEn: balance.name_en,
      shiftAr: balance.shift_ar,
      shiftEn: balance.shift_en,
    }));
}

export default { leaveBalancesFor };
