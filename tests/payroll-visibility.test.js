/**
 * Who can touch payroll.
 *
 * Payroll is for the owner, the system manager and the finance manager. HR runs
 * people, not money, so an HR account must be refused — clearly, on every payroll
 * surface. Each step is a permission the owner can give or take back.
 *
 * Run with: node tests/payroll-visibility.test.js
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const PORT = Number(process.env.TEST_PORT_PAYVIS || 4215);
const BASE = `http://127.0.0.1:${PORT}`;
const DB_FILE = process.env.TEST_DB_PAYVIS || path.join(ROOT, 'data', 'test-payroll-visibility.sqlite');

let passed = 0;
let failed = 0;
function check(name, condition, detail) {
  if (condition) {
    passed += 1;
    console.log(`  \x1b[32m✓\x1b[0m ${name}`);
  } else {
    failed += 1;
    console.log(`  \x1b[31m✗\x1b[0m ${name}${detail ? ` — ${JSON.stringify(detail).slice(0, 400)}` : ''}`);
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

  put(url, body = {}) {
    return this.json('PUT', url, body);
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
    console.log('\n\x1b[1mPayroll visibility\x1b[0m');
    const owner = new Client();
    check('owner signs in', (await owner.post('/api/auth/login', {
      email: 'admin@smarthrm.local',
      password: 'Admin@12345',
    })).status === 200);

    const run = await owner.post('/api/payroll/runs', { year: 2026, month: 12 });
    check('the owner prepares a run', run.status === 200, run.body);
    const runId = run.body.run.id;

    // An HR account: manual attendance, not payroll.
    const users = await owner.get('/api/users');
    const hrRow = users.body.items.find((user) => user.role === 'hr_manager');
    check('the HR account exists', Boolean(hrRow));
    await owner.patch(`/api/users/${hrRow.id}`, { password: 'HrUser@12345' });
    const hr = new Client();
    check('HR signs in', (await hr.post('/api/auth/login', { email: hrRow.email, password: 'HrUser@12345' })).status === 200);

    check('HR cannot list the payroll runs', (await hr.get('/api/payroll/runs')).status === 403);
    check('HR cannot open a run', (await hr.get(`/api/payroll/runs/${runId}`)).status === 403);
    check('HR cannot read the incentives sheet', (await hr.get('/api/payroll/incentives?year=2026&month=12')).status === 403);
    check('HR cannot prepare a run', (await hr.post('/api/payroll/runs', { year: 2026, month: 11 })).status === 403);
    check('HR cannot approve a run', (await hr.post(`/api/payroll/runs/${runId}/approve`, {})).status === 403);
    check('HR cannot add an incentive', (await hr.post('/api/payroll/incentives', {
      employee_id: 1, amount: 100, reason_ar: 'اختبار', year: 2026, month: 12,
    })).status === 403);
    const hrNav = await hr.get('/api/auth/me');
    check('and payroll is not in HR\'s permissions', !(hrNav.body.user.permissions || []).includes('payroll.view'), hrNav.body.user.permissions);

    // HR still does its own job on the employee card, with no money on it.
    const employeeId = hrRow.employeeId;
    const card = await hr.get(`/api/employees/${employeeId}`);
    check('HR still reads the employee card', card.status === 200, card.body);
    check('with no pay on it at all', !Object.keys(card.body.employee || {}).some((key) => /rate|salary|bank|payBasis|payMethod/i.test(key)), Object.keys(card.body.employee || {}));

    // The finance manager prepares a run and does not approve it. The seed has none,
    // so create one on an employee who has no account yet.
    let financeRow = users.body.items.find((user) => user.role === 'finance_manager');
    if (!financeRow) {
      const withAccount = new Set(users.body.items.map((user) => Number(user.employeeId)).filter(Boolean));
      const employees = (await owner.get('/api/employees?limit=200')).body.items;
      const candidate = employees.find((employee) => !withAccount.has(Number(employee.id)));
      const created = await owner.post('/api/users', {
        username: 'fin.manager',
        email: 'fin.manager@smarthrm.local',
        password: 'FinUser@12345',
        role: 'finance_manager',
        employee_id: candidate ? candidate.id : null,
      });
      check('a finance manager account is created for the test', created.status === 200, created.body);
      financeRow = created.body.user;
    } else {
      await owner.patch(`/api/users/${financeRow.id}`, { password: 'FinUser@12345' });
    }
    if (financeRow) {
      const finance = new Client();
      const financeLogin = await finance.post('/api/auth/login', {
        email: financeRow.email || 'fin.manager@smarthrm.local',
        username: financeRow.username || 'fin.manager',
        password: 'FinUser@12345',
      });
      check('the finance manager signs in', financeLogin.status === 200, financeLogin.body);
      check('the finance manager lists the runs', (await finance.get('/api/payroll/runs')).status === 200);
      check('and opens one', (await finance.get(`/api/payroll/runs/${runId}`)).status === 200);
      check('and prepares a run', (await finance.post('/api/payroll/runs', { year: 2026, month: 10 })).status === 200);
      check('but does not approve one', (await finance.post(`/api/payroll/runs/${runId}/approve`, {})).status === 403);
    }

    // Preparing a run is its own permission, not a role name: taking it back on the
    // access screen stops it, and giving it again starts it.
    if (financeRow) {
      const access = await owner.get('/api/access/matrix');
      const financeRole = (access.body?.roles || []).find((row) => row.key === 'finance_manager');
      const base = financeRole?.permissions || [];
      check('the finance manager role holds payroll.manage', base.includes('payroll.manage'), base);
      const signIn = async () => {
        const client = new Client();
        await client.post('/api/auth/login', {
          email: financeRow.email || 'fin.manager@smarthrm.local',
          username: financeRow.username || 'fin.manager',
          password: 'FinUser@12345',
        });
        return client;
      };
      const taken = await owner.put('/api/access/roles/finance_manager', { permissions: base.filter((key) => key !== 'payroll.manage') });
      check('it can be taken back from the access screen', taken.status === 200, taken.body);
      check('and then he prepares nothing', (await (await signIn()).post('/api/payroll/runs', { year: 2026, month: 9 })).status === 403);
      const restored = await owner.put('/api/access/roles/finance_manager', { permissions: base });
      check('it can be given again', restored.status === 200, restored.body);
      check('and it works again', (await (await signIn()).post('/api/payroll/runs', { year: 2026, month: 9 })).status === 200);
    }

    // The owner keeps everything.
    check('the owner lists the runs', (await owner.get('/api/payroll/runs')).status === 200);
    check('and opens the run', (await owner.get(`/api/payroll/runs/${runId}`)).status === 200);
  } finally {
    server.kill();
  }

  console.log(`\nResult: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
