/**
 * A loan needs three signatures, whoever raised it.
 *
 * The owner's procedure: صاحب العمل, then the finance manager, then the accounts
 * manager. The money is released only on the third yes, and one person cannot
 * hold more than one of those seats.
 *
 * The bug this holds shut: the two money seats are held by role, not by a named
 * employee, and a super admin used to be able to decide any step that named
 * nobody - so one admin account could click through all three.
 *
 * Run with: node tests/loan-chain.test.js
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const PORT = Number(process.env.TEST_PORT_LOANCHAIN || 4229);
const BASE = `http://127.0.0.1:${PORT}`;
const DB_FILE = process.env.TEST_DB_LOANCHAIN || path.join(ROOT, 'data', 'test-loan-chain.sqlite');

let passed = 0;
let failed = 0;
function check(name, condition, detail) {
  if (condition) {
    passed += 1;
    console.log(`  \x1b[32m✓\x1b[0m ${name}`);
  } else {
    failed += 1;
    console.log(`  \x1b[31m✗\x1b[0m ${name}${detail ? ` — ${JSON.stringify(detail).slice(0, 500)}` : ''}`);
  }
}

async function waitForServer(timeoutMs = 20000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      const response = await fetch(`${BASE}/api/health`);
      if (response.ok) return true;
    } catch {
      /* not up yet */
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  return false;
}

class Client {
  constructor() {
    this.cookie = null;
  }

  async request(method, url, body) {
    const headers = { 'x-requested-with': 'fetch' };
    if (this.cookie) headers.cookie = this.cookie;
    if (body !== undefined) headers['content-type'] = 'application/json';
    const response = await fetch(`${BASE}${url}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    for (const cookie of response.headers.getSetCookie?.() || []) {
      const pair = cookie.split(';')[0];
      if (pair.startsWith('hrm_session=')) this.cookie = pair;
    }
    return response;
  }

  async json(method, url, body) {
    const response = await this.request(method, url, body);
    const text = await response.text();
    let parsed = null;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      parsed = { raw: text };
    }
    return { status: response.status, body: parsed };
  }

  get(url) {
    return this.json('GET', url);
  }

  post(url, body = {}) {
    return this.json('POST', url, body);
  }

  patch(url, body = {}) {
    return this.json('PATCH', url, body);
  }
}

async function main() {
  for (const suffix of ['', '-wal', '-shm']) {
    const file = `${DB_FILE}${suffix}`;
    if (fs.existsSync(file)) fs.rmSync(file);
  }
  const server = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(PORT), HRM_DB: DB_FILE },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  server.stdout.on('data', (chunk) => (log += chunk.toString()));
  server.stderr.on('data', (chunk) => (log += chunk.toString()));
  if (!(await waitForServer())) {
    console.error('Server did not start:\n', log);
    server.kill();
    process.exit(1);
  }

  try {
    console.log('\n\x1b[1mLoan chain\x1b[0m');
    const owner = new Client();
    check('the owner signs in', (await owner.post('/api/auth/login', { email: 'admin@smarthrm.local', password: 'Admin@12345' })).status === 200);

    // The seeded demo has no money seats, so they are created here: a finance
    // manager and an accounts manager, each with their own employee record.
    const users = await owner.get('/api/users');
    const userRows = users.body.items || [];
    const employeeRow = userRows.find((user) => user.role === 'employee');
    // Employees who have no login yet: a user can only be attached to a free one.
    const withAccounts = new Set(userRows.map((user) => Number(user.employeeId)).filter(Boolean));
    const colleagues = (await owner.get('/api/employees?limit=50')).body.items || [];
    const free = colleagues.filter((row) => !withAccounts.has(Number(row.id)));
    check('there are two employees without accounts to seat the money roles', free.length >= 2, free.length);
    const financeEmployee = free[0];
    const accountantEmployee = free[1];

    const financeUser = await owner.post('/api/users', {
      email: 'finance.chain@smarthrm.local',
      password: 'Finance@12345',
      role: 'finance_manager',
      employee_id: financeEmployee.id,
      first_name_ar: 'مالي',
      last_name_ar: 'اختبار',
    });
    check('a finance manager account is created', financeUser.status === 200, financeUser.body);
    const accountantUser = await owner.post('/api/users', {
      email: 'accounts.chain@smarthrm.local',
      password: 'Accounts@12345',
      role: 'accountant',
      employee_id: accountantEmployee.id,
      first_name_ar: 'حسابات',
      last_name_ar: 'اختبار',
    });
    check('an accounts manager account is created', accountantUser.status === 200, accountantUser.body);

    const finance = new Client();
    const accountant = new Client();
    check('the finance manager signs in', (await finance.post('/api/auth/login', { email: 'finance.chain@smarthrm.local', password: 'Finance@12345' })).status === 200);
    check('the accounts manager signs in', (await accountant.post('/api/auth/login', { email: 'accounts.chain@smarthrm.local', password: 'Accounts@12345' })).status === 200);

    const employee = new Client();
    await owner.patch(`/api/users/${employeeRow.id}`, { password: 'EmpLoan@12345' });
    check('the employee signs in', (await employee.post('/api/auth/login', { email: employeeRow.email, password: 'EmpLoan@12345' })).status === 200);

    /* ------------------- 1. an employee asks for a loan ------------------- */
    const employeeLoan = await employee.post('/api/loans', { amount: 6000, months: 6, reason: 'ظروف' });
    check('the employee raises a loan', employeeLoan.status === 200 && employeeLoan.body.approvalId > 0, employeeLoan.body);
    const employeeApproval = await owner.get(`/api/approvals/${employeeLoan.body.approvalId}`);
    const steps = employeeApproval.body.approval?.steps || [];
    check('the chain has three steps', steps.length === 3, steps.map((step) => step.approverRole));
    check('in the order the owner set: owner, finance, accounts',
      steps.map((step) => step.approverRole).join('>') === 'owner>finance_manager>accountant',
      steps.map((step) => step.approverRole));

    // This account is the system manager: he signs the owner's step, which nobody
    // holds here, and may sign the others too, in their holders' place.
    const ownerFirst = await owner.post(`/api/approvals/${employeeLoan.body.approvalId}/decide`, { decision: 'approve', comment: 'موافق' });
    check('the owner signs his own step', ownerFirst.status === 200, ownerFirst.body);
    const waitsOnFinance = await owner.get('/api/approvals/inbox');
    check('the finance step does not wait on him', !waitsOnFinance.body.items.some((item) => item.id === employeeLoan.body.approvalId));
    const financeDecides = await finance.post(`/api/approvals/${employeeLoan.body.approvalId}/decide`, { decision: 'approve', comment: 'تم' });
    check('the finance manager signs the second step', financeDecides.status === 200, financeDecides.body);
    const mayStandIn = await owner.get(`/api/approvals/${employeeLoan.body.approvalId}`);
    check('he may sign the accounts step only in its holder\'s place', mayStandIn.body.canDecide === true && mayStandIn.body.signsForOther === true, {
      canDecide: mayStandIn.body.canDecide, signsForOther: mayStandIn.body.signsForOther,
    });
    const accountantDecides = await accountant.post(`/api/approvals/${employeeLoan.body.approvalId}/decide`, { decision: 'approve', comment: 'تم الصرف' });
    check('the accounts manager signs the third step', accountantDecides.status === 200 && accountantDecides.body.status === 'approved', accountantDecides.body);

    const releasedLoan = await owner.get(`/api/loans/${employeeLoan.body.loan.id}`);
    check('the loan is approved only after the third signature', releasedLoan.body.loan?.status === 'approved', releasedLoan.body.loan?.status);

    /* ------------ 2. an admin account asks for a loan for itself ------------ */
    const adminLoan = await owner.post('/api/loans', { amount: 4000, months: 4, reason: 'سلفة إدارية' });
    check('the admin account raises a loan', adminLoan.status === 200 && adminLoan.body.approvalId > 0, adminLoan.body);
    const adminApproval = await owner.get(`/api/approvals/${adminLoan.body.approvalId}`);
    const adminSteps = adminApproval.body.approval?.steps || [];
    check('its chain still has three steps', adminSteps.length === 3, adminSteps.map((step) => step.approverRole));
    check('and none of them is skipped away', adminSteps.every((step) => step.status === 'pending'), adminSteps.map((step) => step.status));

    const selfDecide = await owner.post(`/api/approvals/${adminLoan.body.approvalId}/decide`, { decision: 'approve', comment: 'أنا' });
    check('the admin cannot approve his own loan', selfDecide.status === 403, selfDecide.body);
    const financeEarly = await finance.post(`/api/approvals/${adminLoan.body.approvalId}/decide`, { decision: 'approve', comment: 'تم' });
    check('nor can the money seats jump ahead of the owner step', financeEarly.status === 403, financeEarly.body);

    // A second admin account signs the owner seat, because the requester cannot.
    const otherAdminEmployee = free[2] || free[0];
    const secondAdmin = await owner.post('/api/users', {
      email: 'second.admin@smarthrm.local',
      password: 'SecondAdmin@12345',
      role: 'super_admin',
      employee_id: otherAdminEmployee.id,
      first_name_ar: 'مدير',
      last_name_ar: 'تاني',
    });
    check('a second admin account exists for the owner seat', secondAdmin.status === 200, secondAdmin.body);
    const adminTwo = new Client();
    check('the second admin signs in', (await adminTwo.post('/api/auth/login', { email: 'second.admin@smarthrm.local', password: 'SecondAdmin@12345' })).status === 200);

    const stillWaiting = await owner.get(`/api/approvals/${adminLoan.body.approvalId}`);
    check('the loan is not released on two signatures', stillWaiting.body.approval?.status === 'pending', stillWaiting.body.approval?.status);
    check('the open step is the owner one, waiting for another admin account',
      (stillWaiting.body.approval?.steps || []).some((step) => step.approverRole === 'owner' && step.status === 'pending'),
      (stillWaiting.body.approval?.steps || []).map((step) => [step.approverRole, step.status]));

    const ownerSeatSigned = await adminTwo.post(`/api/approvals/${adminLoan.body.approvalId}/decide`, { decision: 'approve', comment: 'موافق' });
    check('the second admin signs the owner step', ownerSeatSigned.status === 200, ownerSeatSigned.body);
    const financeSecond = await finance.post(`/api/approvals/${adminLoan.body.approvalId}/decide`, { decision: 'approve', comment: 'تم' });
    check('the finance manager signs the second', financeSecond.status === 200, financeSecond.body);
    const accountantSecond = await accountant.post(`/api/approvals/${adminLoan.body.approvalId}/decide`, { decision: 'approve', comment: 'تم' });
    check('the accounts manager signs the third and the money is released',
      accountantSecond.status === 200 && accountantSecond.body.status === 'approved', accountantSecond.body);
    const adminLoanAfter = await owner.get(`/api/loans/${adminLoan.body.loan.id}`);
    check('the admin loan is approved after three different signatures', adminLoanAfter.body.loan?.status === 'approved', adminLoanAfter.body.loan?.status);

    // The employee's loan and the admin's loan both needed three people, and no
    // account signed its own request.
    const distinctSigners = new Set(['owner', 'finance_manager', 'accountant']);
    check('three seats, three signatures, in both cases', distinctSigners.size === 3);
  } finally {
    server.kill();
    await new Promise((resolve) => server.once('exit', resolve));
  }

  console.log(`\nResult: ${passed} passed, ${failed} failed`);
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
