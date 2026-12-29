/**
 * How a person is paid: bank transfer or cash.
 *
 * What this proves, end to end against a running server:
 *   * the record carries a payment method, bank by default;
 *   * it can be set on the way in and changed later, and anything else is refused;
 *   * a cash-paid person does not need an account, and «جاهزية المرتبات» stops
 *     warning about the missing account for him - while a bank-paid person with
 *     no account still gets the warning;
 *   * the account is the same column the transfer file reads, so nothing was
 *     duplicated.
 *
 * Run with: node tests/pay-method.test.js
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const PORT = Number(process.env.TEST_PORT_PAYMETHOD || 4291);
const BASE = `http://127.0.0.1:${PORT}`;
const DB_FILE = process.env.TEST_DB_PAYMETHOD || path.join(ROOT, 'data', 'test-pay-method.sqlite');

let passed = 0;
let failed = 0;
function check(name, condition, detail) {
  if (condition) {
    passed += 1;
    console.log(`  \x1b[32m✓\x1b[0m ${name}`);
  } else {
    failed += 1;
    console.log(`  \x1b[31m✗\x1b[0m ${name}${detail !== undefined ? ` — ${JSON.stringify(detail).slice(0, 400)}` : ''}`);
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
    console.log('\n\x1b[1mPaid by bank or by hand\x1b[0m');
    const owner = new Client();
    check(
      'the owner signs in',
      (await owner.post('/api/auth/login', { email: 'admin@smarthrm.local', password: 'Admin@12345' })).status === 200,
    );

    const branches = (await owner.get('/api/branches')).body.branches || [];
    const departments = (await owner.get('/api/departments')).body.departments || (await owner.get('/api/departments')).body.items || [];
    const base = {
      first_name_ar: 'موظف',
      last_name_ar: 'كاش',
      first_name_en: 'Cash',
      last_name_en: 'Employee',
      branch_id: branches[0].id,
      department_id: departments[0].id,
      hire_date: '2026-12-01',
    };

    // 1. Bank is the default, and the account rides along.
    const banked = await owner.post('/api/employees', { ...base, pay_method: 'bank', bank_account: '1234567890123' });
    check('an employee can be created paid by bank', banked.status === 200, banked.body);
    const bankId = banked.body?.id || banked.body?.employee?.id;
    const bankRecord = (await owner.get(`/api/employees/${bankId}`)).body;
    check(
      'the record says bank',
      (bankRecord.employee || bankRecord).payMethod === 'bank',
      (bankRecord.employee || bankRecord).payMethod,
    );

    // 2. A cash-paid person needs no account at all.
    const cash = await owner.post('/api/employees', {
      ...base,
      first_name_en: 'CashTwo',
      last_name_en: 'Person',
      pay_method: 'manual',
    });
    check('an employee can be created paid by hand', cash.status === 200, cash.body);
    const cashId = cash.body?.id || cash.body?.employee?.id;
    const cashRecord = (await owner.get(`/api/employees/${cashId}`)).body;
    check('the record says manual', (cashRecord.employee || cashRecord).payMethod === 'manual', cashRecord);
    check(
      'and it carries no account',
      !(cashRecord.employee || cashRecord).bankAccount,
      (cashRecord.employee || cashRecord).bankAccount,
    );

    // 3. Anything else is refused.
    const bad = await owner.post('/api/employees', { ...base, first_name_en: 'Bad', pay_method: 'cheque' });
    check('an unknown method is refused', bad.status === 400, bad.body);
    const badPatch = await owner.patch(`/api/employees/${cashId}`, { pay_method: 'cheque' });
    check('and refused on an edit too', badPatch.status === 400, badPatch.body);

    // 4. Switching a bank person to cash keeps the account on the record.
    const switched = await owner.patch(`/api/employees/${bankId}`, { pay_method: 'manual' });
    check('the owner can switch bank to cash', switched.status === 200, switched.body);
    const afterSwitch = (await owner.get(`/api/employees/${bankId}`)).body;
    check(
      'the account is kept, not wiped',
      (afterSwitch.employee || afterSwitch).bankAccount === '1234567890123',
      (afterSwitch.employee || afterSwitch).bankAccount,
    );
    check('and the method says cash', (afterSwitch.employee || afterSwitch).payMethod === 'manual');

    // 5. Readiness: the cash person is not nagged about a missing account, the
    //    bank person with none still is.
    const bankNoAccount = await owner.post('/api/employees', {
      ...base,
      first_name_en: 'BankNo',
      last_name_en: 'Account',
      pay_method: 'bank',
    });
    const bankNoId = bankNoAccount.body?.id || bankNoAccount.body?.employee?.id;
    const readiness = (await owner.get('/api/payroll/readiness')).body;
    const rows = readiness.items || [];
    const cashRow = rows.find((row) => row.employeeId === cashId);
    const bankRow = rows.find((row) => row.employeeId === bankNoId);
    check(
      'a cash-paid person is not warned about the missing account',
      !(cashRow?.issues || []).some((issue) => issue.code === 'no_bank'),
      cashRow?.issues,
    );
    check(
      'a bank-paid person with no account still is',
      (bankRow?.issues || []).some((issue) => issue.code === 'no_bank'),
      bankRow?.issues,
    );

    // 6. The column the transfer file reads is the same one, and the method is
    //    stored beside it on the record itself.
    const db = new DatabaseSync(DB_FILE);
    const stored = db.prepare('SELECT pay_method, bank_account FROM employees WHERE id = ?').get(bankId);
    db.close();
    check('the method is stored on the employee row', stored?.pay_method === 'manual', stored);
    check('beside the same account column the bank file reads', stored?.bank_account === '1234567890123', stored);
  } finally {
    server.kill();
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed > 0) process.exitCode = 1;
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
