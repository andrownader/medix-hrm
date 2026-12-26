/**
 * The owner's seat is pinned by an explicit setting.
 *
 * The owner described the first step of the loan chain as himself by name. Until
 * now that seat resolved to whichever active super_admin happened to have an
 * employee file first, which is a fragile way to say "رامي". The setting names
 * the person; the fallback keeps a chain from stalling when that person has no
 * active account.
 *
 * Run with: node tests/owner-pin.test.js
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDatabase, run, all, get, setSetting } from '../src/db.js';
import { openApproval, resolveApproverEmployeeId } from '../src/services/approvals.js';
import { LOAN_CHAIN } from '../src/api/loans.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const DB_FILE = process.env.TEST_DB_OWNER_PIN || path.join(ROOT, 'data', 'test-owner-pin.sqlite');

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
run(db, "INSERT INTO departments (id, company_id, code, name_ar, name_en) VALUES (1, 1, 'FIN', 'الحسابات', 'Accounts')");
for (const [id, code, first] of [
  [1, 'EMP-0001', 'أندرو'],
  [2, 'EMP-0002', 'رامي'],
  [3, 'EMP-0003', 'طه'],
  [4, 'EMP-0004', 'كيرلس'],
]) {
  run(
    db,
    `INSERT INTO employees (id, company_id, employee_code, first_name_ar, last_name_ar, first_name_en, last_name_en, email, branch_id, department_id, hire_date)
     VALUES (?, 1, ?, ?, 'اختبار', 'Test', 'Test', ?, 1, 1, '2026-01-01')`,
    [id, code, first, `emp${id}@example.test`],
  );
}
const roleIds = Object.fromEntries(all(db, 'SELECT id, key FROM roles').map((r) => [r.key, r.id]));
// Two super_admin accounts with employee files: the older one is Androw, the
// owner is Rami. Without the setting the seat lands on the older account.
run(db, `INSERT INTO users (id, company_id, email, username, password_hash, role_id, employee_id, is_active) VALUES (10, 1, 'androw@example.test', 'androw', 'x', ?, 1, 1)`, [roleIds.super_admin]);
run(db, `INSERT INTO users (id, company_id, email, username, password_hash, role_id, employee_id, is_active) VALUES (11, 1, 'ramy@example.test', 'ramy', 'x', ?, 2, 1)`, [roleIds.super_admin]);
run(db, `INSERT INTO users (id, company_id, email, username, password_hash, role_id, employee_id, is_active) VALUES (12, 1, 'taha@example.test', 'taha', 'x', ?, 3, 1)`, [roleIds.finance_manager]);
run(db, `INSERT INTO users (id, company_id, email, username, password_hash, role_id, employee_id, is_active) VALUES (13, 1, 'kerolos@example.test', 'kerolos', 'x', ?, 4, 1)`, [roleIds.accountant]);
const requester = get(db, 'SELECT * FROM employees WHERE id = 1');

/* ---- no setting: the old behaviour, kept as the fallback ---- */
check(
  'with no setting the owner seat falls to the first admin account',
  resolveApproverEmployeeId(db, 'owner', requester, {}) === 1,
  resolveApproverEmployeeId(db, 'owner', requester, {}),
);

/* ---- the setting names the owner ---- */
setSetting(db, 'approvals.owner_employee_id', 2);
check(
  'the setting pins the owner seat to the person it names',
  resolveApproverEmployeeId(db, 'owner', requester, {}) === 2,
  resolveApproverEmployeeId(db, 'owner', requester, {}),
);

/* ---- the pinned person with no active account does not stall the chain ---- */
setSetting(db, 'approvals.owner_employee_id', 3);
run(db, 'UPDATE users SET is_active = 0 WHERE employee_id = 3');
check(
  'a pinned person with no active account falls back instead of stalling',
  resolveApproverEmployeeId(db, 'owner', requester, {}) === 1,
  resolveApproverEmployeeId(db, 'owner', requester, {}),
);
run(db, 'UPDATE users SET is_active = 1 WHERE employee_id = 3');

/* ---- a loan opened now shows the pinned owner first, and the rest as named ---- */
setSetting(db, 'approvals.owner_employee_id', 2);
const approvalId = openApproval(db, {
  companyId: 1,
  requestType: 'loan',
  requestId: 1,
  requester,
  titleAr: 'طلب سلفة',
  titleEn: 'Loan request',
  levels: LOAN_CHAIN,
});
const steps = all(
  db,
  `SELECT s.level, s.approver_role, s.approver_employee_id, e.first_name_ar
   FROM approval_steps s LEFT JOIN employees e ON e.id = s.approver_employee_id
   WHERE s.approval_request_id = ? ORDER BY s.level`,
  [approvalId],
);
check('a loan opened now starts with the owner step', steps[0]?.approver_role === 'owner', steps[0]);
check('and that step is رامي, not the first admin account', steps[0]?.approver_employee_id === 2 && steps[0]?.first_name_ar === 'رامي', steps[0]);
check('the middle step is طه', steps[1]?.approver_employee_id === 3 && steps[1]?.first_name_ar === 'طه', steps[1]);
check('the last step is كيرلس', steps[2]?.approver_employee_id === 4 && steps[2]?.first_name_ar === 'كيرلس', steps[2]);
check('so the chain is three different people, in that order', steps.length === 3, steps.length);

/* ---- the accounts seat keeps its own permission, separate from payroll ---- */
const { ROLE_PERMISSIONS } = await import('../src/permissions.js');
check(
  'the accounts seat approves loans',
  ROLE_PERMISSIONS.accountant.includes('loans.approve') && ROLE_PERMISSIONS.accountant.includes('loans.view_all'),
  ROLE_PERMISSIONS.accountant,
);
check(
  'and holds no payroll permission at all',
  !ROLE_PERMISSIONS.accountant.some((key) => key.startsWith('payroll.')),
  ROLE_PERMISSIONS.accountant,
);

console.log('');
console.log(`Result: ${passed} passed, ${failed} failed`);
if (failed) process.exitCode = 1;
