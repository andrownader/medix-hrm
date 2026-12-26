/**
 * A unit of one person still has to be able to take leave.
 *
 * The substitute step exists so a colleague covers the work. When the unit has
 * nobody else in it there is no colleague to name, so the step is dropped and
 * the chain starts at the manager - the same way a shift with an empty manager
 * seat leaves no dead step.
 *
 * Run with: node tests/substitute-chain.test.js
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDatabase, run } from '../src/db.js';
import { leaveApprovalLevels } from '../src/services/approvals.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const DB_FILE = process.env.TEST_DB_SUBSTITUTE || path.join(ROOT, 'data', 'test-substitute.sqlite');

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

if (fs.existsSync(DB_FILE)) fs.rmSync(DB_FILE, { force: true });
const db = openDatabase(DB_FILE);

run(db, "INSERT INTO companies (id, name_ar, name_en, timezone, currency) VALUES (1, 'شركة', 'Co', 'Africa/Cairo', 'EGP')");
run(db, "INSERT INTO branches (id, company_id, code, name_ar, name_en) VALUES (1, 1, 'MAIN', 'الرئيسي', 'Main')");
run(db, "INSERT INTO departments (id, company_id, code, name_ar, name_en, manager_scope) VALUES (10, 1, 'ONE', 'وحدة شخص واحد', 'One person unit', 'department')");
run(db, "INSERT INTO departments (id, company_id, code, name_ar, name_en, manager_scope) VALUES (11, 1, 'TWO', 'وحدة شخصين', 'Two person unit', 'shift')");
run(db, "INSERT INTO shifts (id, company_id, code, name_ar, name_en, start_time, end_time, is_active) VALUES (1, 1, 'A', 'شفت A', 'Shift A', '09:00', '17:00', 1)");
run(db, "INSERT INTO employees (id, company_id, employee_code, first_name_ar, last_name_ar, first_name_en, last_name_en, email, branch_id, department_id, hire_date) VALUES (100, 1, 'EMP-0100', 'مدير', 'الوحدة', 'Unit', 'Manager', 'unit.manager@example.test', 1, 10, '2026-01-01')");
run(db, "INSERT INTO employees (id, company_id, employee_code, first_name_ar, last_name_ar, first_name_en, last_name_en, email, branch_id, department_id, hire_date) VALUES (101, 1, 'EMP-0101', 'الموظف', 'الوحيد', 'Only', 'Employee', 'only@example.test', 1, 10, '2026-01-01')");
run(db, "UPDATE departments SET manager_employee_id = 100 WHERE id = 10");
run(db, "UPDATE shifts SET manager_employee_id = 100 WHERE id = 1");

const singleManagerNoSubstitute = leaveApprovalLevels(db, [1], { departmentId: 10, hasSubstitute: false });
check(
  'a one-person unit with one manager starts at the manager, not the substitute',
  singleManagerNoSubstitute.length === 2 &&
    singleManagerNoSubstitute[0].role === 'department_manager' &&
    singleManagerNoSubstitute[1].role === 'owner',
  singleManagerNoSubstitute,
);
check(
  'the steps are numbered from one without a gap',
  singleManagerNoSubstitute.map((level) => level.level).join(',') === '1,2',
  singleManagerNoSubstitute,
);

const perShiftNoSubstitute = leaveApprovalLevels(db, [1], { departmentId: 11, hasSubstitute: false });
check(
  'a one-person unit on per-shift managers starts at the shift manager',
  perShiftNoSubstitute.length === 2 &&
    perShiftNoSubstitute[0].role === 'shift_manager' &&
    perShiftNoSubstitute[1].role === 'owner',
  perShiftNoSubstitute,
);
check(
  'the per-shift chain is numbered from one as well',
  perShiftNoSubstitute.map((level) => level.level).join(',') === '1,2',
  perShiftNoSubstitute,
);

const withSubstitute = leaveApprovalLevels(db, [1], { departmentId: 10, hasSubstitute: true });
check(
  'a unit with colleagues still opens with the substitute step',
  withSubstitute[0].role === 'substitute' && withSubstitute.length === 3,
  withSubstitute,
);
check(
  'and its numbering still runs 1,2,3',
  withSubstitute.map((level) => level.level).join(',') === '1,2,3',
  withSubstitute,
);

const defaultShape = leaveApprovalLevels(db, [1], { departmentId: 10 });
check('the default keeps the substitute step when the caller says nothing', defaultShape[0].role === 'substitute', defaultShape);

console.log('');
console.log(`Result: ${passed} passed, ${failed} failed`);
if (failed) process.exitCode = 1;
