/**
 * The yearly leave grant.
 *
 * The owner's rule: nobody presses anything in January. Every employee starts the
 * year with that year's entitlement, taken from the shift. Nothing moves over from
 * the year before: the owner does not want a balance carried.
 *
 * Run with: node tests/leave-year-grant.test.js
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabase, all, get, run } from '../src/db.js';
import { grantLeaveYear } from '../src/services/leave-grant.js';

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

const file = path.join(os.tmpdir(), `leave-grant-${process.pid}.sqlite`);
for (const suffix of ['', '-wal', '-shm']) {
  if (fs.existsSync(file + suffix)) fs.unlinkSync(file + suffix);
}
const db = openDatabase(file);

const YEAR = 2027;
let company = get(db, 'SELECT id FROM companies ORDER BY id LIMIT 1');
if (!company) {
  run(db, "INSERT INTO companies (name_ar, name_en) VALUES ('معامل تجربة', 'Test Lab')");
  company = get(db, 'SELECT id FROM companies ORDER BY id LIMIT 1');
}
if (!get(db, "SELECT id FROM leave_types WHERE key = 'regular'")) {
  run(db, `INSERT INTO leave_types (company_id, key, name_ar, name_en, is_paid, deducts_balance, max_days_per_request, color)
           VALUES (?, 'regular', 'إجازة اعتيادية', 'Regular', 1, 1, NULL, '#2F5BFF')`, [company.id]);
  run(db, `INSERT INTO leave_types (company_id, key, name_ar, name_en, is_paid, deducts_balance, max_days_per_request, color)
           VALUES (?, 'casual', 'إجازة عارضة', 'Casual', 1, 1, 3, '#F59E0B')`, [company.id]);
  run(db, `INSERT INTO leave_types (company_id, key, name_ar, name_en, is_paid, deducts_balance, max_days_per_request, color)
           VALUES (?, 'sick', 'إجازة مرضية', 'Sick', 1, 0, NULL, '#EF4444')`, [company.id]);
}
run(
  db,
  "INSERT INTO branches (company_id, code, name_ar, name_en) VALUES (?, 'BR-T', 'فرع تجربة', 'Test branch')",
  [company.id],
);
const branchId = get(db, 'SELECT id FROM branches ORDER BY id DESC LIMIT 1').id;
run(
  db,
  `INSERT INTO shifts (company_id, code, name_ar, name_en, start_time, end_time)
   VALUES (?, 'SH-T', 'شفت تجربة', 'Test shift', '08:00', '16:00')`,
  [company.id],
);
run(
  db,
  "INSERT INTO departments (company_id, code, name_ar, name_en, shift_id) VALUES (?, 'DP-T', 'قسم تجربة', 'Test unit', ?)",
  [company.id, get(db, 'SELECT id FROM shifts ORDER BY id DESC LIMIT 1').id],
);
const departmentId = get(db, 'SELECT id FROM departments ORDER BY id DESC LIMIT 1').id;
const shiftId = get(db, 'SELECT id FROM shifts ORDER BY id DESC LIMIT 1').id;
run(
  db,
  `INSERT INTO employees (company_id, employee_code, first_name_ar, last_name_ar, first_name_en, last_name_en,
     branch_id, department_id, hire_date, employment_status)
   VALUES (?, 'EMP-T1', 'موظف', 'تجربة', 'Test', 'Employee', ?, ?, '2025-01-01', 'active')`,
  [company.id, branchId, departmentId],
);
const employeeId = get(db, "SELECT id FROM employees WHERE employee_code = 'EMP-T1'").id;
run(db, 'INSERT INTO employee_shifts (employee_id, shift_id) VALUES (?, ?)', [employeeId, shiftId]);

const regular = get(db, "SELECT * FROM leave_types WHERE key = 'regular'");
const casual = get(db, "SELECT * FROM leave_types WHERE key = 'casual'");

// Last year: 15 entitled, 5 taken, so 10 should move on.
run(
  db,
  `INSERT INTO leave_balances (employee_id, leave_type_id, shift_id, year, entitled_days, used_days, carried_over)
   VALUES (?, ?, ?, ?, 15, 5, 0)`,
  [employeeId, regular.id, shiftId, YEAR - 1],
);
// Casual was fully used: nothing to carry.
run(
  db,
  `INSERT INTO leave_balances (employee_id, leave_type_id, shift_id, year, entitled_days, used_days, carried_over)
   VALUES (?, ?, ?, ?, 6, 6, 0)`,
  [employeeId, casual.id, shiftId, YEAR - 1],
);

const first = grantLeaveYear(db, YEAR);
const regularRow = get(
  db,
  'SELECT * FROM leave_balances WHERE employee_id = ? AND leave_type_id = ? AND shift_id = ? AND year = ?',
  [employeeId, regular.id, shiftId, YEAR],
);
const casualRow = get(
  db,
  'SELECT * FROM leave_balances WHERE employee_id = ? AND leave_type_id = ? AND shift_id = ? AND year = ?',
  [employeeId, casual.id, shiftId, YEAR],
);

console.log('\n\x1b[1mThe grant creates this year\x1b[0m');
check('a balance row is created for the new year', Boolean(regularRow), regularRow);
check('the entitlement is the one the system already uses', Number(regularRow?.entitled_days) === 15, regularRow?.entitled_days);
check('nothing is carried over from last year', Number(regularRow?.carried_over) === 0, regularRow?.carried_over);
check('last year\'s unused days do not add to this year', Number(regularRow?.entitled_days) === 15, regularRow?.entitled_days);
check('nothing is marked used in the new year', Number(regularRow?.used_days) === 0, regularRow?.used_days);
check('the casual balance starts at its own entitlement only', Number(casualRow?.entitled_days) === 6, casualRow?.entitled_days);
check('two balances are created for the two capped types', first.created === 2, first);

console.log('\n\x1b[1mRunning it again changes nothing\x1b[0m');
const second = grantLeaveYear(db, YEAR);
const again = get(db, 'SELECT * FROM leave_balances WHERE id = ?', [regularRow.id]);
check('a second run creates no rows', second.created === 0, second);
check('the entitlement is not doubled', Number(again.entitled_days) === 15, again.entitled_days);
check('no carryover appears on a second run', Number(again.carried_over) === 0, again.carried_over);

console.log('\n\x1b[1mIt is written in the audit log\x1b[0m');
const audit = get(db, "SELECT * FROM audit_logs WHERE action = 'leave.year.grant' ORDER BY id DESC LIMIT 1");
check('the grant leaves a log line', Boolean(audit), audit);
check('the log names the year', audit?.entity_id === String(YEAR), audit?.entity_id);
const payload = JSON.parse(audit?.after_json || '{}');
check('the log counts what was granted', payload.rows === 2, payload);

console.log('\n\x1b[1mAn over-used year does not leak into the next one\x1b[0m');
// Take more than the year allowed: the next year must start clean, not negative.
run(
  db,
  'UPDATE leave_balances SET used_days = 9 WHERE employee_id = ? AND leave_type_id = ? AND shift_id = ? AND year = ?',
  [employeeId, casual.id, shiftId, YEAR],
);
const overUsed = grantLeaveYear(db, YEAR + 1);
const casualNext = get(
  db,
  'SELECT * FROM leave_balances WHERE employee_id = ? AND leave_type_id = ? AND shift_id = ? AND year = ?',
  [employeeId, casual.id, shiftId, YEAR + 1],
);
check('an over-used year carries nothing forward', Number(casualNext?.carried_over) === 0, casualNext?.carried_over);
check('the next year still gets its own entitlement', Number(casualNext?.entitled_days) === 6, casualNext?.entitled_days);
check('the run reports what it created', overUsed.created > 0, overUsed);

db.close();
for (const suffix of ['', '-wal', '-shm']) {
  if (fs.existsSync(file + suffix)) fs.unlinkSync(file + suffix);
}

console.log(`\n\x1b[1mResult:\x1b[0m ${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
