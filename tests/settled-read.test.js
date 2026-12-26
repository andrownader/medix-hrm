/**
 * An approver keeps read access to what they signed.
 *
 * The loan chain holds its money steps by account role, so once the request is
 * settled there is no current step and the role holder could no longer open the
 * card. Kerolos approved the release and then got «مالكش صلاحية» on the very
 * request he had signed. Read access now follows any step the person holds;
 * deciding again is still refused, so it stays read-only.
 *
 * Run with: node tests/settled-read.test.js
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDatabase, run, all, get } from '../src/db.js';
import { openApproval, decideApproval, getApproval } from '../src/services/approvals.js';
import { holdsAccountStep } from '../src/api/approvals.js';
import { LOAN_CHAIN } from '../src/api/loans.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const DB_FILE = process.env.TEST_DB_SETTLED_READ || path.join(ROOT, 'data', 'test-settled-read.sqlite');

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
  [1, 'EMP-0001', 'موظف'],
  [2, 'EMP-0002', 'رامي'],
  [3, 'EMP-0003', 'طه'],
  [4, 'EMP-0004', 'كيرلس'],
  [5, 'EMP-0005', 'مدير'],
]) {
  run(
    db,
    `INSERT INTO employees (id, company_id, employee_code, first_name_ar, last_name_ar, first_name_en, last_name_en, email, branch_id, department_id, hire_date)
     VALUES (?, 1, ?, ?, 'اختبار', 'Test', 'Test', ?, 1, 1, '2026-01-01')`,
    [id, code, first, `emp${id}@example.test`],
  );
}
const roleIds = Object.fromEntries(all(db, 'SELECT id, key FROM roles').map((r) => [r.key, r.id]));
run(db, `INSERT INTO users (id, company_id, email, username, password_hash, role_id, employee_id, is_active) VALUES (10, 1, 'ramy@example.test', 'ramy', 'x', ?, 2, 1)`, [roleIds.super_admin]);
run(db, `INSERT INTO users (id, company_id, email, username, password_hash, role_id, employee_id, is_active) VALUES (11, 1, 'taha@example.test', 'taha', 'x', ?, 3, 1)`, [roleIds.finance_manager]);
run(db, `INSERT INTO users (id, company_id, email, username, password_hash, role_id, employee_id, is_active) VALUES (12, 1, 'kerolos@example.test', 'kerolos', 'x', ?, 4, 1)`, [roleIds.accountant]);
run(db, `INSERT INTO users (id, company_id, email, username, password_hash, role_id, employee_id, is_active) VALUES (13, 1, 'mgr@example.test', 'mgr', 'x', ?, 5, 1)`, [roleIds.department_manager]);

const requester = get(db, 'SELECT * FROM employees WHERE id = 1');
const approvalId = openApproval(db, {
  companyId: 1,
  requestType: 'loan',
  requestId: 1,
  requester,
  titleAr: 'طلب سلفة',
  titleEn: 'Loan request',
  levels: LOAN_CHAIN,
});
// The loan route leaves the money steps role-based: no named employee.
run(db, "UPDATE approval_steps SET approver_employee_id = NULL WHERE approval_request_id = ? AND approver_role <> 'owner'", [approvalId]);

const users = {
  ramy: { id: 10, role: 'super_admin', employeeId: 2 },
  taha: { id: 11, role: 'finance_manager', employeeId: 3 },
  kerolos: { id: 12, role: 'accountant', employeeId: 4 },
  manager: { id: 13, role: 'department_manager', employeeId: 5 },
};

check('before any decision the accounts seat holds the step', holdsAccountStep(getApproval(db, approvalId), users.kerolos));
for (const who of ['ramy', 'taha', 'kerolos']) {
  decideApproval(db, { approvalId, user: users[who], decision: 'approve', comment: 'موافق' });
}
const settled = getApproval(db, approvalId);
check('the chain settles after the third signature', settled.status === 'approved', settled.status);
check('the accounts seat can still open the card it signed', holdsAccountStep(settled, users.kerolos));
check('so can the finance seat and the owner', holdsAccountStep(settled, users.taha) && holdsAccountStep(settled, users.ramy));
check('a department manager holds no account step and stays out', holdsAccountStep(settled, users.manager) === false);

let refused = null;
try {
  decideApproval(db, { approvalId, user: users.kerolos, decision: 'approve', comment: null });
} catch (error) {
  refused = error;
}
check('but deciding again is refused: the card is read-only', Boolean(refused), refused?.message);
check('and the refusal is the settled-request one', /already been decided/i.test(refused?.message || ''), refused?.message);

console.log('');
console.log(`Result: ${passed} passed, ${failed} failed`);
if (failed) process.exitCode = 1;
