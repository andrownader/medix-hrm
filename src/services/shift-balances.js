import { all, get, run, getSetting } from '../db.js';
import { LEAVE_TYPES } from '../leave-types.js';

/**
 * What a shift entitles one of its employees to, falling back to the company
 * setting for a shift that has no row yet.
 */
export function entitlementForShift(db, shiftId, type, year) {
  const definition = LEAVE_TYPES.find((candidate) => candidate.key === type.key);
  if (shiftId != null) {
    const row = get(
      db,
      'SELECT entitled_days FROM shift_leave_entitlements WHERE shift_id = ? AND leave_type_id = ? AND year = ?',
      [shiftId, type.id, year],
    );
    if (row) return Number(row.entitled_days);
  }
  return definition
    ? Number(getSetting(db, definition.entitlementSetting, definition.defaultEntitlement))
    : 0;
}

/**
 * Per-shift leave balances.
 *
 * An employee on two shifts holds two separate balances for each leave type.
 * Whenever memberships change, or a balance is asked for, this fills in any row
 * that is missing so nothing is silently unbounded.
 */
export function ensureBalancesForEmployee(db, employeeId, year = new Date().getFullYear()) {
  const memberships = all(db, 'SELECT shift_id FROM employee_shifts WHERE employee_id = ?', [employeeId]);
  if (!memberships.length) return 0;
  // Uncapped types (مرضي) hold no balance at all.
  const types = all(db, 'SELECT * FROM leave_types WHERE is_active = 1').filter((type) => {
    const definition = LEAVE_TYPES.find((candidate) => candidate.key === type.key);
    return !definition || definition.capped !== false;
  });
  let added = 0;
  for (const membership of memberships) {
    for (const type of types) {
      const exists = get(
        db,
        `SELECT id FROM leave_balances
         WHERE employee_id = ? AND leave_type_id = ? AND shift_id = ? AND year = ?`,
        [employeeId, type.id, membership.shift_id, year],
      );
      if (exists) continue;
      const entitled = entitlementForShift(db, membership.shift_id, type, year);
      run(
        db,
        `INSERT INTO leave_balances (employee_id, leave_type_id, shift_id, year, entitled_days)
         VALUES (?, ?, ?, ?, ?)`,
        [employeeId, type.id, membership.shift_id, year, entitled],
      );
      added += 1;
    }
  }
  return added;
}
