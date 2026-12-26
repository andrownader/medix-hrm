/**
 * Cancelling an approved leave gives the days back.
 *
 * The bug this guards: cancelling only changed the status. The days an approval
 * had already taken off the balance stayed spent, and the leave days the approval
 * had written onto the attendance calendar stayed on it. The employee silently
 * lost the days, and no screen showed why.
 *
 * The second half of the file proves the balance check catches a drift: a stored
 * used count that no approved leave explains, and an approved leave that never
 * reached a balance at all.
 *
 * Run with: node tests/leave-cancel.test.js
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabase, all, get, run } from '../src/db.js';
import { applyOutcome } from '../src/api/approvals.js';
import { cancelLeave } from '../src/services/leave-cancel.js';
import { leaveBalanceDrift } from '../src/services/leave-reconcile.js';

let passed = 0;
let failed = 0;
function check(name, condition, detail) {
  if (condition) {
    passed += 1;
    console.log(`  \x1b[32m✓\x1b[0m ${name}`);
  } else {
    failed += 1;
    console.log(`  \x1b[31m✗\x1b[0m ${name}${detail ? ` — ${JSON.stringify(detail)}` : ''}`);
  }
}

const file = path.join(os.tmpdir(), `leave-cancel-${process.pid}.sqlite`);
for (const suffix of ['', '-wal', '-shm']) fs.rmSync(file + suffix, { force: true });
const db = openDatabase(file);

run(db, "INSERT INTO companies (id, name_ar, name_en, timezone, currency) VALUES (1, 'معامل', 'Lab', 'Africa/Cairo', 'EGP')");
run(db, "INSERT INTO branches (id, company_id, code, name_ar, name_en) VALUES (1, 1, 'MAIN', 'الرئيسي', 'Main')");
run(
  db,
  `INSERT INTO shifts (id, company_id, code, name_ar, name_en, start_time, end_time, break_minutes, grace_minutes, working_days)
   VALUES (1, 1, 'A', 'شفت A', 'Shift A', '09:00', '17:00', 60, 10, '[0,1,2,3,4]')`,
);
run(db, "INSERT INTO departments (id, company_id, code, name_ar, name_en, shift_id) VALUES (1, 1, 'ADMIN', 'الإدارة', 'Admin', 1)");
run(
  db,
  `INSERT INTO employees (id, company_id, employee_code, first_name_ar, last_name_ar, first_name_en, last_name_en,
     branch_id, department_id, shift_id, hire_date, annual_leave_balance, sick_leave_balance)
   VALUES (1, 1, 'EMP-0001', 'سارة', 'محمود', 'Sara', 'Mahmoud', 1, 1, 1, '2026-01-01', 15, 0)`,
);
run(db, 'INSERT INTO employee_shifts (employee_id, shift_id) VALUES (1, 1)');
run(
  db,
  `INSERT INTO leave_types (id, company_id, key, name_ar, name_en, is_paid, deducts_balance, color)
   VALUES (1, 1, 'regular', 'إجازة اعتيادية', 'Regular', 1, 1, '#2F5BFF')`,
);
run(
  db,
  `INSERT INTO leave_balances (id, employee_id, leave_type_id, shift_id, year, entitled_days, used_days, carried_over)
   VALUES (1, 1, 1, 1, 2027, 15, 0, 0)`,
);

const roleRow = get(db, "SELECT id FROM roles WHERE key = 'super_admin'");
const roleId = roleRow ? Number(roleRow.id) : 1;
if (!roleRow) {
  run(db, "INSERT INTO roles (id, key, name_ar, name_en, rank) VALUES (1, 'super_admin', 'صاحب العمل', 'Owner', 1)");
}
run(
  db,
  `INSERT INTO users (id, company_id, email, username, password_hash, role_id, employee_id, is_active, locale)
   VALUES (1, 1, 'owner@example.test', 'owner', 'x', ?, 1, 1, 'ar')`,
  [roleId],
);
const user = { id: 1, companyId: 1, employeeId: 1, role: 'super_admin' };
const ctx = { db, user, ip: '127.0.0.1' };
const DAYS = 3;
run(
  db,
  `INSERT INTO leave_requests (id, employee_id, leave_type_id, start_date, end_date, days, reason, status)
   VALUES (1, 1, 1, '2027-03-09', '2027-03-11', ?, 'سفر', 'pending')`,
  [DAYS],
);
run(db, 'INSERT INTO leave_request_shifts (leave_request_id, shift_id, days) VALUES (1, 1, ?)', [DAYS]);

/* ---- the approval takes the days ---- */
applyOutcome(ctx, { request_type: 'leave', request_id: 1, steps: [] }, true);
const afterApprove = get(db, 'SELECT used_days FROM leave_balances WHERE id = 1');
const employeeAfterApprove = get(db, 'SELECT annual_leave_balance FROM employees WHERE id = 1');
const leaveRowsAfterApprove = all(
  db,
  "SELECT * FROM attendance_records WHERE employee_id = 1 AND status = 'on_leave'",
);
check('approving the leave marks it approved', get(db, 'SELECT status FROM leave_requests WHERE id = 1').status === 'approved');
check('and takes its days off the per-shift balance', Number(afterApprove.used_days) === DAYS, afterApprove);
check('and off the employee balance', Number(employeeAfterApprove.annual_leave_balance) === 15 - DAYS, employeeAfterApprove);
check('and writes the leave days onto the calendar', leaveRowsAfterApprove.length === DAYS, leaveRowsAfterApprove.length);
check(
  'a balance that agrees with its approved leaves passes the check',
  leaveBalanceDrift(db, { companyId: 1 }).ok === true,
  leaveBalanceDrift(db, { companyId: 1 }).rows,
);

/* ---- cancelling it gives them back ---- */
const cancelled = cancelLeave(db, { leaveId: 1, user, ip: '127.0.0.1' });
const afterCancel = get(db, 'SELECT used_days FROM leave_balances WHERE id = 1');
const employeeAfterCancel = get(db, 'SELECT annual_leave_balance FROM employees WHERE id = 1');
const leaveRowsAfterCancel = all(
  db,
  "SELECT * FROM attendance_records WHERE employee_id = 1 AND status = 'on_leave'",
);
check('the request reads cancelled', get(db, 'SELECT status FROM leave_requests WHERE id = 1').status === 'cancelled');
check('the days are back on the per-shift balance', Number(afterCancel.used_days) === 0, afterCancel);
check(
  'and back on the employee balance',
  Number(employeeAfterCancel.annual_leave_balance) === 15,
  employeeAfterCancel,
);
check('and the leave days are off the calendar', leaveRowsAfterCancel.length === 0, leaveRowsAfterCancel.length);
check('the cancellation reports what it gave back', cancelled.daysReturned.length === 1 && cancelled.daysReturned[0].days === DAYS, cancelled);
const cancelAudit = get(db, "SELECT * FROM audit_logs WHERE action = 'leave.cancel' AND entity_id = '1'");
check('and it is in the log', Boolean(cancelAudit), cancelAudit);
check('cancelling twice is refused', (() => {
  try {
    cancelLeave(db, { leaveId: 1, user, ip: null });
    return false;
  } catch {
    return true;
  }
})());
check(
  'after the refund the balance still agrees',
  leaveBalanceDrift(db, { companyId: 1 }).ok === true,
  leaveBalanceDrift(db, { companyId: 1 }).rows,
);

/* ---- a pending leave is cancelled without touching anything ---- */
run(
  db,
  `INSERT INTO leave_requests (id, employee_id, leave_type_id, start_date, end_date, days, status)
   VALUES (2, 1, 1, '2027-04-06', '2027-04-07', 2, 'pending')`,
);
run(db, 'INSERT INTO leave_request_shifts (leave_request_id, shift_id, days) VALUES (2, 1, 2)');
cancelLeave(db, { leaveId: 2, user, ip: null });
check(
  'cancelling a pending leave does not touch the balance',
  Number(get(db, 'SELECT used_days FROM leave_balances WHERE id = 1').used_days) === 0,
);
check(
  'and it never goes below zero',
  leaveBalanceDrift(db, { companyId: 1 }).ok === true,
  leaveBalanceDrift(db, { companyId: 1 }).rows,
);

/* ---- the check catches a drift ---- */
run(db, 'UPDATE leave_balances SET used_days = 2 WHERE id = 1');
const overUsed = leaveBalanceDrift(db, { companyId: 1 });
check('days taken with no approved leave are reported', overUsed.ok === false && overUsed.rows[0]?.kind === 'over_used', overUsed.rows);
check('and the report says the size of the gap', overUsed.rows[0]?.difference === 2, overUsed.rows[0]);

run(db, 'UPDATE leave_balances SET used_days = 0 WHERE id = 1');
run(
  db,
  `INSERT INTO leave_requests (id, employee_id, leave_type_id, start_date, end_date, days, status)
   VALUES (3, 1, 1, '2027-05-04', '2027-05-05', 2, 'approved')`,
);
run(db, 'INSERT INTO leave_request_shifts (leave_request_id, shift_id, days) VALUES (3, 1, 2)');
const short = leaveBalanceDrift(db, { companyId: 1 });
check(
  'an approved leave whose deduction never landed is reported',
  short.ok === false && short.rows[0]?.kind === 'under_used',
  short.rows,
);
check('and it names the days the balance is missing', short.rows[0]?.approvedUsedDays === 2, short.rows[0]);

run(db, 'UPDATE leave_balances SET used_days = 2 WHERE id = 1');
check(
  'a balance that matches again passes',
  leaveBalanceDrift(db, { companyId: 1 }).ok === true,
  leaveBalanceDrift(db, { companyId: 1 }).rows,
);

// The other shape: approved days with no balance row to hold them at all.
run(db, 'DELETE FROM leave_balances WHERE id = 1');
const missing = leaveBalanceDrift(db, { companyId: 1 });
check(
  'approved days with no balance row at all are reported',
  missing.ok === false && missing.rows.every((row) => row.kind === 'missing_balance'),
  missing.rows,
);

run(
  db,
  `INSERT INTO leave_balances (id, employee_id, leave_type_id, shift_id, year, entitled_days, used_days, carried_over)
   VALUES (1, 1, 1, 1, 2027, 15, 2, 0)`,
);
check(
  'a balance that matches again passes',
  leaveBalanceDrift(db, { companyId: 1 }).ok === true,
  leaveBalanceDrift(db, { companyId: 1 }).rows,
);

console.log('');
console.log(`Result: ${passed} passed, ${failed} failed`);
if (failed) process.exitCode = 1;
