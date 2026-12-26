/**
 * One person in two money seats is asked once.
 *
 * The owner's decision: Taha runs both the finance and the accounts seat. The
 * loan chain is owner -> finance manager -> accountant, so without collapsing it
 * would ask the same man to approve the same request twice. Two consecutive
 * steps that resolve to the same person become one step; two different people
 * in those seats stay two steps.
 *
 * Run with: node tests/approval-collapse.test.js
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDatabase, run, all, get } from '../src/db.js';
import { collapseConsecutiveSameApprover, openApproval, resolveApproverEmployeeId } from '../src/services/approvals.js';
import { LOAN_CHAIN } from '../src/api/loans.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const DB_FILE = process.env.TEST_DB_COLLAPSE || path.join(ROOT, 'data', 'test-collapse.sqlite');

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

/* ---- the pure rule ---- */
const step = (id, role, status = 'pending') => ({ role, approverEmployeeId: id, status });

const same = collapseConsecutiveSameApprover([step(1, 'owner'), step(9, 'finance_manager'), step(9, 'accountant')]);
check('the same person in two consecutive seats becomes one step', same.length === 2, same);
check('and the collapsed step remembers both seats', same[1].alsoRoles?.join(',') === 'accountant', same[1]);

const different = collapseConsecutiveSameApprover([step(1, 'owner'), step(9, 'finance_manager'), step(7, 'accountant')]);
check('two different people stay two steps', different.length === 3, different);

const nonConsecutive = collapseConsecutiveSameApprover([step(9, 'owner'), step(7, 'finance_manager'), step(9, 'accountant')]);
check('the same person separated by someone else is not collapsed', nonConsecutive.length === 3, nonConsecutive);

const empty = collapseConsecutiveSameApprover([step(null, 'owner'), step(null, 'accountant')]);
check('two empty seats are not collapsed into one', empty.length === 2, empty);

/* ---- the seats, against a real database ---- */
if (fs.existsSync(DB_FILE)) fs.rmSync(DB_FILE, { force: true });
const db = openDatabase(DB_FILE);
run(db, "INSERT INTO companies (id, name_ar, name_en, timezone, currency) VALUES (1, 'شركة', 'Co', 'Africa/Cairo', 'EGP')");
run(db, "INSERT INTO branches (id, company_id, code, name_ar, name_en) VALUES (1, 1, 'MAIN', 'الرئيسي', 'Main')");
run(db, "INSERT INTO departments (id, company_id, code, name_ar, name_en) VALUES (1, 1, 'FIN', 'الحسابات', 'Accounts')");
for (const [id, code, first] of [[1, 'EMP-0001', 'المالك'], [2, 'EMP-0002', 'موظف'], [3, 'EMP-0003', 'طه']]) {
  run(db, `INSERT INTO employees (id, company_id, employee_code, first_name_ar, last_name_ar, first_name_en, last_name_en, email, branch_id, department_id, hire_date)
           VALUES (?, 1, ?, ?, 'اختبار', 'Test', 'Test', ?, 1, 1, '2026-01-01')`, [id, code, first, `emp${id}@example.test`]);
}
const roleIds = Object.fromEntries(all(db, 'SELECT id, key FROM roles').map((r) => [r.key, r.id]));
check('the schema already carries the roles this chain needs', Boolean(roleIds.super_admin && roleIds.finance_manager && roleIds.accountant), roleIds);

run(db, `INSERT INTO users (id, company_id, email, username, password_hash, role_id, employee_id, is_active) VALUES (10, 1, 'owner@example.test', 'owner', 'x', ?, 1, 1)`, [roleIds.super_admin]);
run(db, `INSERT INTO users (id, company_id, email, username, password_hash, role_id, employee_id, is_active) VALUES (11, 1, 'taha@example.test', 'taha', 'x', ?, 3, 1)`, [roleIds.finance_manager]);

const requester = get(db, 'SELECT * FROM employees WHERE id = 2');
check(
  'the accounts seat falls to the finance manager when nobody holds it',
  resolveApproverEmployeeId(db, 'accountant', requester, {}) === 3,
  resolveApproverEmployeeId(db, 'accountant', requester, {}),
);

const approvalId = openApproval(db, {
  companyId: 1,
  requestType: 'loan',
  requestId: 1,
  requester,
  titleAr: 'طلب سلفة',
  titleEn: 'Loan request',
  levels: LOAN_CHAIN,
});
const steps = all(db, 'SELECT level, approver_role, approver_employee_id, status FROM approval_steps WHERE approval_request_id = ? ORDER BY level', [approvalId]);
check('the loan chain opens with two steps, not three', steps.length === 2, steps);
check('the owner approves first', steps[0]?.approver_role === 'owner' && steps[0]?.approver_employee_id === 1, steps[0]);
check('then Taha once, for both money seats', steps[1]?.approver_employee_id === 3, steps[1]);
const request = get(db, 'SELECT total_levels, status FROM approval_requests WHERE id = ?', [approvalId]);
check('and the request counts two levels', request.total_levels === 2 && request.status === 'pending', request);

/* ---- two different people in the two seats stay two steps ---- */
run(db, `INSERT INTO users (id, company_id, email, username, password_hash, role_id, employee_id, is_active) VALUES (12, 1, 'acc@example.test', 'acc', 'x', ?, NULL, 1)`, [roleIds.accountant]);
run(db, "UPDATE users SET employee_id = 1 WHERE id = 12");
const secondApproval = openApproval(db, {
  companyId: 1,
  requestType: 'loan',
  requestId: 2,
  requester,
  titleAr: 'طلب سلفة',
  titleEn: 'Loan request',
  levels: LOAN_CHAIN,
});
const secondSteps = all(db, 'SELECT level, approver_role, approver_employee_id FROM approval_steps WHERE approval_request_id = ? ORDER BY level', [secondApproval]);
check('a real accountant holding the seat keeps the chain at three steps', secondSteps.length === 3, secondSteps);

console.log('');
console.log(`Result: ${passed} passed, ${failed} failed`);
if (failed) process.exitCode = 1;
