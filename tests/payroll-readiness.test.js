/**
 * Payroll readiness: what would stop a correct run, per employee.
 *
 * The board has to agree with the run, not with an opinion. A person whose shift
 * has no price is a block, because the run refuses to be approved; a person
 * without a bank account is a warning, because the run works and only the bank
 * file is refused. This test pins both, and the "everyone is fine" case.
 *
 * Run with: node tests/payroll-readiness.test.js
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabase, get, run } from '../src/db.js';
import { payrollReadiness } from '../src/api/payroll-readiness.js';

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

const file = path.join(os.tmpdir(), `readiness-${process.pid}.sqlite`);
for (const suffix of ['', '-wal', '-shm']) fs.rmSync(file + suffix, { force: true });
const db = openDatabase(file);

run(db, "INSERT INTO companies (id, name_ar, name_en, timezone, currency) VALUES (1, 'معامل', 'Lab', 'Africa/Cairo', 'EGP')");
run(db, "INSERT INTO branches (id, company_id, code, name_ar, name_en, latitude, longitude) VALUES (1, 1, 'MAIN', 'الرئيسي', 'Main', 30.04, 31.23)");
run(db, "INSERT INTO shifts (id, company_id, code, name_ar, name_en, start_time, end_time) VALUES (1, 1, 'A', 'شفت A', 'Shift A', '09:00', '17:00')");
run(db, "INSERT INTO shifts (id, company_id, code, name_ar, name_en, start_time, end_time) VALUES (2, 1, 'B', 'شفت B', 'Shift B', '17:00', '01:00')");
run(db, "INSERT INTO departments (id, company_id, code, name_ar, name_en) VALUES (1, 1, 'LAB', 'المعمل', 'Lab')");

const addEmployee = (id, code, extra = {}) => {
  run(
    db,
    `INSERT INTO employees (id, company_id, employee_code, first_name_ar, last_name_ar, first_name_en, last_name_en,
       branch_id, department_id, hire_date, employment_status, pay_basis, shift_id, bank_name, bank_account,
       monthly_salary, hourly_rate, religion)
     VALUES (?, 1, ?, ?, ?, ?, ?, 1, ?, ?, 'active', ?, ?, ?, ?, ?, ?, ?)`,
    [
      id,
      code,
      `موظف${id}`,
      'تجربة',
      `Emp${id}`,
      'Test',
      extra.department_id ?? 1,
      extra.hire_date === undefined ? '2026-01-01' : extra.hire_date,
      extra.pay_basis ?? 'per_shift',
      extra.shift_id === undefined ? 1 : extra.shift_id,
      extra.bank_name === undefined ? 'Alex Bank' : extra.bank_name,
      extra.bank_account === undefined ? `1520070${id}` : extra.bank_account,
      extra.monthly_salary === undefined ? null : extra.monthly_salary,
      extra.hourly_rate === undefined ? null : extra.hourly_rate,
      // The calendar is read per religion, so a set-up record carries one.
      extra.religion === undefined ? 'muslim' : extra.religion,
    ],
  );
  for (const shiftId of extra.shifts ?? [1]) {
    run(db, 'INSERT INTO employee_shifts (employee_id, shift_id) VALUES (?, ?)', [id, shiftId]);
  }
  if (extra.rates) {
    for (const [shiftId, rate] of Object.entries(extra.rates)) {
      run(db, 'INSERT INTO employee_shift_rates (employee_id, shift_id, rate) VALUES (?, ?, ?)', [
        id,
        Number(shiftId),
        rate,
      ]);
    }
  }
};

// 1: per shift, priced on both shifts, everything present → ready
addEmployee(1, 'EMP-0001', { shifts: [1, 2], rates: { 1: 400, 2: 500 } });
// 2: per shift with no price at all → block
addEmployee(2, 'EMP-0002', { shifts: [1] });
// 3: per shift priced on A only but enabled on B too → block
addEmployee(3, 'EMP-0003', { shifts: [1, 2], rates: { 1: 300 } });
// 4: monthly with a salary → ready even with no shift price
addEmployee(4, 'EMP-0004', { pay_basis: 'monthly', monthly_salary: 9000, shift_id: 1 });
// 5: monthly with no salary and no priced shift → block
addEmployee(5, 'EMP-0005', { pay_basis: 'monthly', monthly_salary: null });
// 6: hourly with no hourly rate → block
addEmployee(6, 'EMP-0006', { pay_basis: 'hourly', hourly_rate: null });
// 7: no shift at all → block
addEmployee(7, 'EMP-0007', { shift_id: null, shifts: [] });
// 8: ready except the bank account and the religion → warnings only
addEmployee(8, 'EMP-0008', { shifts: [1], rates: { 1: 250 }, bank_account: null, bank_name: null, religion: null });

const board = payrollReadiness(db, { companyId: 1 });
const byCode = new Map(board.items.map((item) => [item.code, item]));
const codes = (code) => (byCode.get(code)?.issues || []).map((row) => row.code);

check('the board lists every active employee', board.total === 8, board.total);
check('a fully set up employee is ready', codes('EMP-0001').length === 0, codes('EMP-0001'));
check('a shift with no price is a block', codes('EMP-0002').includes('no_shift_price') && byCode.get('EMP-0002').blocked, codes('EMP-0002'));
check(
  'a second shift with no price is caught too',
  codes('EMP-0003').includes('no_shift_price'),
  codes('EMP-0003'),
);
check(
  'and the block names the shift that is missing its price',
  String(byCode.get('EMP-0003').issues.find((row) => row.code === 'no_shift_price').detail).includes('شفت B'),
  byCode.get('EMP-0003').issues,
);
check('a monthly employee with a salary is ready', codes('EMP-0004').length === 0, codes('EMP-0004'));
check(
  'a monthly employee with neither salary nor price is a block',
  codes('EMP-0005').includes('no_monthly'),
  codes('EMP-0005'),
);
check('an hourly employee with no rate is a block', codes('EMP-0006').includes('no_hourly_rate'), codes('EMP-0006'));
check('an employee with no shift is a block', codes('EMP-0007').includes('no_shift'), codes('EMP-0007'));
check(
  'a missing bank account is only a warning',
  codes('EMP-0008').includes('no_bank') && byCode.get('EMP-0008').blocked === false,
  byCode.get('EMP-0008'),
);
check(
  'an employee with no religion is warned, not blocked',
  codes('EMP-0008').includes('no_religion') && byCode.get('EMP-0008').blocked === false,
  byCode.get('EMP-0008'),
);

check('the blocked count is the people the run would refuse', board.blocked === 5, board.blocked);
check('the ready count is the people with nothing missing', board.ready === 2, board.ready);
check('the warned count is the people with only warnings', board.warned === 1, board.warned);
const priceIssue = board.issues.find((row) => row.code === 'no_shift_price');
check('the summary counts everyone missing a price', priceIssue.count === 2, priceIssue);
check('blocks are listed before warnings', board.issues[0].severity === 'block', board.issues.map((row) => row.code));

// Fixing the values clears the block, which is the whole point of the screen.
run(db, 'INSERT INTO employee_shift_rates (employee_id, shift_id, rate) VALUES (2, 1, 700)');
const after = payrollReadiness(db, { companyId: 1 });
check(
  'pricing the shift clears that employee from the blocked list',
  !after.items.find((item) => item.code === 'EMP-0002').issues.length,
  after.items.find((item) => item.code === 'EMP-0002'),
);
check('and the blocked count drops by one', after.blocked === 4, after.blocked);

console.log('');
console.log(`Result: ${passed} passed, ${failed} failed`);
if (failed) process.exitCode = 1;
