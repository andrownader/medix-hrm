/**
 * Registering a staff list: names, bank accounts and a login each.
 *
 * The records are deliberately incomplete — no salary, no hire date, no
 * national ID — so this test checks that the empty stays empty rather than
 * turning into a zero, and that the person can actually sign in with the
 * username and password the owner hands out.
 *
 * Run with: node tests/employee-roster.test.js
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const PORT = Number(process.env.TEST_PORT_ROSTER || 4251);
const BASE = `http://127.0.0.1:${PORT}`;
const DB_FILE = process.env.TEST_DB_ROSTER || path.join(ROOT, 'data', 'test-roster.sqlite');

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

  async login(email, password) {
    return this.post('/api/auth/login', { email, password });
  }
}

async function main() {
  for (const suffix of ['', '-wal', '-shm']) {
    const file = `${DB_FILE}${suffix}`;
    if (fs.existsSync(file)) fs.rmSync(file);
  }
  const server = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(PORT), HRM_DB: DB_FILE, HRM_DEMO: '1' },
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
    console.log('\n\x1b[1mStaff roster with logins\x1b[0m');
    const owner = new Client();
    await owner.login('admin@smarthrm.local', 'Admin@12345');
    const departments = await owner.get('/api/departments');
    const department = (departments.body.items || [])[0];
    check('there is a department to register them in', Boolean(department?.id), department?.code);

    const rows = [
      { name_ar: 'موظف تجريبي اول واحد', name_en: 'Adam Sample', account: '100000000001' },
      { name_ar: 'موظفة تجريبية ثانية اثنين', name_en: 'Bella Sample', account: '100000000002' },
      { name_ar: 'موظف تجريبي ثالث ثلاثة', name_en: 'Chris Sample', account: '100000000003' },
      // The same English name twice: the second one must get its own username.
      { name_ar: 'موظف تجريبي رابع', name_en: 'Chris Sample', account: '100000000004' },
      // An account that is not a number: refused, and named in the answer.
      { name_ar: 'موظف تجريبي خامس', name_en: 'Dana Sample', account: 'EG0000000000000000' },
    ];

    const created = await owner.post('/api/employees/roster', { department_id: department.id, rows });
    check('the roster is accepted', created.status === 200, created.body);
    check('four of the five are registered', created.body?.createdCount === 4, created.body?.created);
    check('the one with a bad account number is refused, by name', created.body?.skipped?.length === 1, created.body?.skipped);
    check(
      'and the reason says the account must be digits',
      String(created.body?.skipped?.[0]?.reason || '').includes('أرقام'),
      created.body?.skipped?.[0],
    );

    const people = created.body.created;
    check(
      'each one has a code, a username and the password the owner chose',
      people.every((row) => row.code && row.username && row.password === '12345'),
      people,
    );
    check(
      'usernames are lowercase and readable',
      people.every((row) => /^[a-z][a-z0-9._-]+$/.test(row.username)),
      people.map((row) => row.username),
    );
    const usernames = people.map((row) => row.username);
    check('no two usernames collide', new Set(usernames).size === usernames.length, usernames);
    check(
      'the second Chris Sample is disambiguated',
      usernames.filter((name) => name.startsWith('chris.sample')).length === 2,
      usernames.filter((name) => name.startsWith('chris.sample')),
    );
    check('the English name is the two parts from the list', people[0].name_en === 'Adam Sample', people[0].name_en);

    const first = people[0];
    const record = await owner.get(`/api/employees/${first.employee_id}`);
    check('the employee record opens', record.status === 200, record.status);
    check('the account number is on the record', record.body.employee?.bankAccount === '100000000001', record.body.employee?.bankAccount);
    check(
      'the Arabic name keeps the full name from the list',
      record.body.employee?.nameAr === 'موظف تجريبي اول واحد',
      record.body.employee?.nameAr,
    );
    check('the hire date is empty, not invented', !record.body.employee?.hireDate, record.body.employee?.hireDate);
    check(
      'no salary was invented either',
      !record.body.employee?.monthlySalary && !record.body.employee?.shiftRate,
      { monthly: record.body.employee?.monthlySalary, shift: record.body.employee?.shiftRate },
    );

    // The list must show them: an empty department would hide them everywhere.
    const list = await owner.get('/api/employees?pageSize=200');
    const listed = (list.body.items || []).find((item) => item.id === first.employee_id);
    check('the new employee appears in the employee list', Boolean(listed), listed?.code);
    check('with the department it was registered in', Number(listed?.departmentId) === Number(department.id), listed?.departmentId);

    // The login works with the username and the password, from the login screen.
    const person = new Client();
    const signIn = await person.login(first.username, '12345');
    check('the new login works with the username and 12345', signIn.status === 200, signIn.body);
    check(
      'and the account is the employee role',
      signIn.body?.user?.role === 'employee',
      signIn.body?.user?.role,
    );
    const own = await person.get('/api/auth/me');
    check('the signed-in employee is linked to his own record', own.body?.user?.employeeId === first.employee_id, own.body?.user?.employeeId);
    const payroll = await person.get('/api/reports/payroll?year=2026&month=12');
    check('and he cannot read payroll', payroll.status === 403, payroll.status);

    // Running the same list again must not duplicate anybody.
    const again = await owner.post('/api/employees/roster', { department_id: department.id, rows });
    check('a second run registers nobody twice', again.body?.createdCount === 0, again.body);
    check(
      'and says the account is already on a record',
      (again.body?.skipped || []).filter((row) => String(row.reason).includes('مسجل بالفعل')).length === 4,
      again.body?.skipped,
    );

    // An employee cannot register people.
    const employeeClient = new Client();
    await employeeClient.login('employee@smarthrm.local', 'Employee@12345');
    const denied = await employeeClient.post('/api/employees/roster', { department_id: department.id, rows });
    check('an employee cannot register a roster', denied.status === 403, denied.status);

    // The account numbers now feed the bank file without a second pass.
    const run = await owner.post('/api/payroll/runs', { year: 2026, month: 12 });
    await owner.post(`/api/payroll/runs/${run.body.run.id}/approve`, {});
    const missing = await owner.request('GET', `/api/payroll/runs/${run.body.run.id}/bank-file`);
    const missingBody = await missing.json();
    const names = (missingBody?.error?.details?.missing || []).map((row) => row.name);
    check(
      'the people registered here are not among the missing accounts',
      !names.includes('موظف تجريبي اول واحد'),
      names.slice(0, 5),
    );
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
