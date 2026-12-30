import { all, get } from '../db.js';

/**
 * Does a leave balance agree with the leaves that were approved against it?
 *
 * A balance is a running number: approving a leave adds the days charged to it, cancelling it
 * takes them back. If any path ever forgets one of the two, the balance keeps
 * giving away days nobody granted and no screen shows it. This recomputes the
 * used days from the approved requests themselves and reports every row where
 * the stored number and the recomputed one disagree.
 *
 * It reads only: nothing here changes a balance. A difference is something a
 * person has to look at, because only a person knows whether the balance or the
 * request is the wrong one.
 */

/** Used days per employee, type, shift and year, straight from approved requests. */
export function approvedLeaveUsage(db, companyId) {
  const rows = all(
    db,
    `SELECT lr.employee_id AS employee_id,
            lr.leave_type_id AS leave_type_id,
            lrs.shift_id AS shift_id,
            CAST(substr(lr.start_date, 1, 4) AS INTEGER) AS year,
            SUM(CASE
              WHEN EXISTS (SELECT 1 FROM leave_request_days d WHERE d.leave_request_id = lr.id)
              THEN (SELECT COUNT(*) FROM leave_request_days d
                    WHERE d.leave_request_id = lr.id AND d.charge = 'balance' AND d.shift_id IS lrs.shift_id)
              ELSE COALESCE(lrs.days, lr.days)
            END) AS days
     FROM leave_requests lr
     JOIN employees e ON e.id = lr.employee_id
     LEFT JOIN leave_request_shifts lrs ON lrs.leave_request_id = lr.id
     WHERE lr.status = 'approved' AND e.company_id = ?
     GROUP BY 1, 2, 3, 4`,
    [companyId],
  );
  const map = new Map();
  for (const row of rows) {
    const key = `${row.employee_id}|${row.leave_type_id}|${row.shift_id ?? 'none'}|${row.year}`;
    map.set(key, (map.get(key) || 0) + Number(row.days || 0));
  }
  return map;
}

/**
 * The drift report.
 *
 * `missing_balance`  approved days with no balance row at all: the deduction was
 *                    never recorded, so the employee still holds those days.
 * `over_used`        the stored used days are higher than the approved leaves
 *                    explain: days were taken and never given back.
 * `under_used`       the stored used days are lower than the approved leaves
 *                    explain: a deduction landed short.
 */
export function leaveBalanceDrift(db, { companyId, year = null } = {}) {
  const company = companyId ?? get(db, 'SELECT id FROM companies ORDER BY id LIMIT 1')?.id;
  if (!company) return { checked: 0, ok: true, rows: [] };

  const expected = approvedLeaveUsage(db, company);
  const seen = new Set();
  const rows = [];

  const balances = all(
    db,
    `SELECT lb.*, lt.key AS type_key, lt.name_ar AS type_ar, lt.name_en AS type_en,
            e.employee_code, e.first_name_ar, e.last_name_ar, e.first_name_en, e.last_name_en,
            sh.name_ar AS shift_ar, sh.name_en AS shift_en
     FROM leave_balances lb
     JOIN leave_types lt ON lt.id = lb.leave_type_id
     JOIN employees e ON e.id = lb.employee_id
     LEFT JOIN shifts sh ON sh.id = lb.shift_id
     WHERE e.company_id = ? AND lt.deducts_balance = 1`,
    [company],
  );

  for (const balance of balances) {
    const key = `${balance.employee_id}|${balance.leave_type_id}|${balance.shift_id ?? 'none'}|${balance.year}`;
    const want = expected.get(key) || 0;
    const have = Number(balance.used_days || 0);
    seen.add(key);
    if (Math.abs(want - have) < 0.001) continue;
    rows.push({
      kind: have > want ? 'over_used' : 'under_used',
      employeeId: balance.employee_id,
      employeeCode: balance.employee_code,
      nameAr: `${balance.first_name_ar} ${balance.last_name_ar}`,
      nameEn: `${balance.first_name_en} ${balance.last_name_en}`,
      leaveTypeId: balance.leave_type_id,
      typeAr: balance.type_ar,
      typeEn: balance.type_en,
      shiftId: balance.shift_id,
      shiftAr: balance.shift_ar,
      shiftEn: balance.shift_en,
      year: balance.year,
      storedUsedDays: have,
      approvedUsedDays: want,
      difference: Number((have - want).toFixed(2)),
    });
  }

  // Approved days with no balance row to hold them: the leave exists, the
  // deduction does not.
  for (const [key, days] of expected) {
    if (seen.has(key) || days <= 0) continue;
    const [employeeId, leaveTypeId, shiftKey, rowYear] = key.split('|');
    if (year && Number(rowYear) !== Number(year)) continue;
    const employee = get(
      db,
      'SELECT employee_code, first_name_ar, last_name_ar, first_name_en, last_name_en FROM employees WHERE id = ?',
      [Number(employeeId)],
    );
    const type = get(db, 'SELECT name_ar, name_en FROM leave_types WHERE id = ?', [Number(leaveTypeId)]);
    const shiftId = shiftKey === 'none' ? null : Number(shiftKey);
    const shift = shiftId ? get(db, 'SELECT name_ar, name_en FROM shifts WHERE id = ?', [shiftId]) : null;
    rows.push({
      kind: 'missing_balance',
      employeeId: Number(employeeId),
      employeeCode: employee?.employee_code || null,
      nameAr: employee ? `${employee.first_name_ar} ${employee.last_name_ar}` : null,
      nameEn: employee ? `${employee.first_name_en} ${employee.last_name_en}` : null,
      leaveTypeId: Number(leaveTypeId),
      typeAr: type?.name_ar || null,
      typeEn: type?.name_en || null,
      shiftId,
      shiftAr: shift?.name_ar || null,
      shiftEn: shift?.name_en || null,
      year: Number(rowYear),
      storedUsedDays: 0,
      approvedUsedDays: Number(days.toFixed(2)),
      difference: Number((-days).toFixed(2)),
    });
  }

  const filtered = year ? rows.filter((row) => Number(row.year) === Number(year)) : rows;
  return { checked: balances.length, ok: filtered.length === 0, rows: filtered };
}
