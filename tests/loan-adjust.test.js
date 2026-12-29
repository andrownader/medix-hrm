/**
 * The owner can change a loan at his own step.
 *
 * The owner agreed with the employee that he may change the amount or the months when
 * the request reaches him. The correction is written to the audit log, and the
 * figure the employee asked for stays on the request, so the finance manager and
 * the accounts manager see both numbers when they sign.
 *
 * Run with: node tests/loan-adjust.test.js
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const PORT = Number(process.env.TEST_PORT_LOADJUST || 4271);
const BASE = `http://127.0.0.1:${PORT}`;
const DB_FILE = process.env.TEST_DB_LOADJUST || path.join(ROOT, 'data', 'test-loan-adjust.sqlite');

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
    console.log('\n\x1b[1mThe owner changes a loan at his own step\x1b[0m');
    const owner = new Client();
    check('the owner signs in', (await owner.post('/api/auth/login', { email: 'admin@smarthrm.local', password: 'Admin@12345' })).status === 200);

    // The money seats: a finance manager and an accounts manager with accounts.
    const users = (await owner.get('/api/users')).body.items || [];
    const employeeRow = users.find((user) => user.role === 'employee');
    const withAccounts = new Set(users.map((user) => Number(user.employeeId)).filter(Boolean));
    const colleagues = (await owner.get('/api/employees?limit=50')).body.items || [];
    const free = colleagues.filter((row) => !withAccounts.has(Number(row.id)));

    check('a finance manager is created', (await owner.post('/api/users', {
      email: 'finance.adjust@smarthrm.local',
      password: 'Finance@12345',
      role: 'finance_manager',
      employee_id: free[0].id,
      first_name_ar: 'مالي',
      last_name_ar: 'اختبار',
    })).status === 200);
    check('an accounts manager is created', (await owner.post('/api/users', {
      email: 'accounts.adjust@smarthrm.local',
      password: 'Accounts@12345',
      role: 'accountant',
      employee_id: free[1].id,
      first_name_ar: 'حسابات',
      last_name_ar: 'اختبار',
    })).status === 200);

    const finance = new Client();
    const accountant = new Client();
    await finance.post('/api/auth/login', { email: 'finance.adjust@smarthrm.local', password: 'Finance@12345' });
    await accountant.post('/api/auth/login', { email: 'accounts.adjust@smarthrm.local', password: 'Accounts@12345' });
    const employee = new Client();
    await owner.patch(`/api/users/${employeeRow.id}`, { password: 'EmpAdjust@12345' });
    check('the employee signs in', (await employee.post('/api/auth/login', { email: employeeRow.email, password: 'EmpAdjust@12345' })).status === 200);

    const raised = await employee.post('/api/loans', { amount: 10000, months: 10, reason: 'ظروف' });
    check('he asks for 10,000 on 10 months', raised.status === 200 && raised.body.loan.amount === 10000, raised.body);
    const approvalId = raised.body.approvalId;
    const loanId = raised.body.loan.id;

    const atOwner = await owner.get(`/api/approvals/${approvalId}`);
    const detail = atOwner.body.detail;
    check('the request is on the owner step', atOwner.body.approval?.currentLevel === 1, atOwner.body.approval?.currentLevel);
    check('and the owner is offered the edit', detail?.canAdjust === true, detail && { canAdjust: detail.canAdjust });
    check('nothing is marked as corrected yet', detail?.adjusted === false && detail?.originalAmount === 10000, detail && {
      adjusted: detail.adjusted,
      originalAmount: detail.originalAmount,
    });

    const adjusted = await owner.post(`/api/loans/${loanId}/adjust`, { amount: 8000, months: 8 });
    check('he changes it to 8,000 on 8 months', adjusted.status === 200 && adjusted.body.loan.amount === 8000, adjusted.body);
    check('the installment follows the new numbers', adjusted.body.loan?.installment === 1000, adjusted.body.loan?.installment);

    const afterAdjust = await owner.get(`/api/approvals/${approvalId}`);
    check('the request now carries both figures', afterAdjust.body.detail?.amount === 8000 && afterAdjust.body.detail?.originalAmount === 10000, {
      amount: afterAdjust.body.detail?.amount,
      originalAmount: afterAdjust.body.detail?.originalAmount,
    });
    check('and says it was corrected', afterAdjust.body.detail?.adjusted === true);
    check('with who corrected it and when', Boolean(afterAdjust.body.detail?.corrections?.[0]?.by), afterAdjust.body.detail?.corrections);
    check('the title the approvers read shows the new value',
      String(afterAdjust.body.approval?.titleAr || '').includes('8000'), afterAdjust.body.approval?.titleAr);

    const audit = (await owner.get('/api/audit?limit=50')).body;
    const rows = audit.items || audit.rows || [];
    const entry = rows.find((row) => row.action === 'loan.adjust' && String(row.entityId ?? row.entity_id) === String(loanId));
    check('the change is in the audit log with both values', Boolean(entry) && String(entry.beforeJson ?? entry.before_json ?? '').includes('10000'), entry);

    // The money seats may not touch the numbers.
    check('the finance manager cannot change it', (await finance.post(`/api/loans/${loanId}/adjust`, { amount: 1 })).status === 403);

    // Once the owner signs, the numbers are the ones the next step saw.
    check('the owner signs', (await owner.post(`/api/approvals/${approvalId}/decide`, { decision: 'approve' })).status === 200);
    const atFinance = await finance.get(`/api/approvals/${approvalId}`);
    check('the finance step sees the corrected value', atFinance.body.detail?.amount === 8000, atFinance.body.detail?.amount);
    check('and still sees what the employee asked for', atFinance.body.detail?.originalAmount === 10000, atFinance.body.detail?.originalAmount);
    check('and is not offered the edit', atFinance.body.detail?.canAdjust === false);
    check('the owner cannot change it after his step',
      (await owner.post(`/api/loans/${loanId}/adjust`, { amount: 5000 })).status === 409);

    check('the finance manager signs', (await finance.post(`/api/approvals/${approvalId}/decide`, { decision: 'approve' })).status === 200);
    const atAccounts = await accountant.get(`/api/approvals/${approvalId}`);
    check('the accounts step sees both figures too',
      atAccounts.body.detail?.amount === 8000 && atAccounts.body.detail?.originalAmount === 10000, {
        amount: atAccounts.body.detail?.amount,
        originalAmount: atAccounts.body.detail?.originalAmount,
      });
    check('the accounts manager signs', (await accountant.post(`/api/approvals/${approvalId}/decide`, { decision: 'approve' })).status === 200);
    const settled = await owner.get(`/api/loans/${loanId}`);
    check('the released loan is the corrected one', settled.body.loan?.amount === 8000 && settled.body.loan?.status === 'approved', settled.body.loan);
  } finally {
    server.kill();
    await new Promise((resolve) => server.once('exit', resolve));
  }

  console.log(`\nResult: ${passed} passed, ${failed} failed\n`);
  process.exit(failed ? 1 : 0);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
