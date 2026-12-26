/**
 * Creating an employee through the API: the record, its shift membership and
 * the login account it issues. This path was broken on the live site (the
 * INSERT had one placeholder fewer than columns, and the shift membership
 * insert referenced an undefined `db`), so it gets its own guard.
 *
 * Run with: node tests/employee-create.test.js
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const PORT = Number(process.env.TEST_PORT_EMP || 4198);
const BASE = `http://127.0.0.1:${PORT}`;
const DB_FILE = process.env.TEST_DB_EMP || path.join(ROOT, 'data', 'test-employee.sqlite');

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

async function waitForServer(timeoutMs = 15000) {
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
    const text = await response.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = { raw: text };
    }
    return { status: response.status, body: json };
  }

  get(url) {
    return this.request('GET', url);
  }

  post(url, body = {}) {
    return this.request('POST', url, body);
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
  let serverLog = '';
  server.stdout.on('data', (chunk) => (serverLog += chunk.toString()));
  server.stderr.on('data', (chunk) => (serverLog += chunk.toString()));

  if (!(await waitForServer())) {
    console.error('Server did not start:\n', serverLog);
    server.kill();
    process.exit(1);
  }

  try {
    console.log('\n\x1b[1mCreating an employee\x1b[0m');
    const admin = new Client();
    check('admin signs in', (await admin.post('/api/auth/login', {
      email: 'admin@smarthrm.local',
      password: 'Admin@12345',
    })).status === 200);

    const departments = await admin.get('/api/departments');
    const department = departments.body.items[0];
    const shifts = await admin.get('/api/shifts');
    const shift = shifts.body.items[0];

    const noEmail = await admin.post('/api/employees', {
      first_name_ar: 'بلا', last_name_ar: 'بريد', first_name_en: 'No', last_name_en: 'Email',
      department_id: department.id, branch_id: 1, hire_date: '2026-12-01',
    });
    // The owner does not have an address for everyone he hires, and the login is
    // the username, so a record without an email is a normal record now.
    check('an employee without an email is created', noEmail.status === 200 && Number(noEmail.body.id) > 0, noEmail.body);

    const created = await admin.post('/api/employees', {
      first_name_ar: 'موظف', last_name_ar: 'إداري', first_name_en: 'Admin', last_name_en: 'Employee',
      email: 'admin.employee@smarthrm.local',
      department_id: department.id, branch_id: 1, hire_date: '2026-12-01',
      job_title_ar: 'إداري', job_title_en: 'Administrative',
      shift_rate: 1000, shift_id: shift.id, pin: '482915',
    });
    check('the employee is created', created.status === 200 && Number(created.body.id) > 0, created.body);
    check('the employee gets a code', /^EMP-\d{4}$/.test(created.body.code || ''), created.body.code);
    check('the employee is put on the shift', (created.body.shiftIds || []).includes(shift.id), created.body.shiftIds);
    check('a PIN account is issued', Boolean(created.body.account?.pin), created.body.account);

    const record = await admin.get(`/api/employees/${created.body.id}`);
    const employee = record.body.employee || {};
    check('the record reads back with the administrative title', employee.jobTitleAr === 'إداري', employee.jobTitleAr);
    check('the record reads back on its shift', (employee.shifts || []).some((item) => item.id === shift.id), employee.shifts);
    check('the record reads back with the shift rate', Number(employee.shiftRate) === 1000, employee.shiftRate);

    const login = new Client();
    const signIn = await login.post('/api/auth/login', { employee_code: created.body.code, pin: created.body.account.pin });
    check('the new employee can sign in with the issued PIN', signIn.status === 200, signIn.body);
    check('the new employee is an employee, not an admin', signIn.body?.user?.role === 'employee', signIn.body?.user?.role);
  } finally {
    server.kill();
  }

  console.log('\n' + '─'.repeat(52));
  console.log(`\x1b[1mResult:\x1b[0m ${passed} passed, ${failed} failed`);
  if (failed) {
    console.error('\x1b[31mSome checks failed.\x1b[0m');
    process.exit(1);
  }
  console.log('\x1b[32mEmployee creation works.\x1b[0m');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
