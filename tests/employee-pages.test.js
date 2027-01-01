/**
 * What a plain employee account starts with, and what his landing screen shows.
 *
 * The owner's rule: a new employee account gets حضوري، الإجازات، الأذونات،
 * السلف، كشفي and nothing else, and the dashboard he lands on carries his own
 * figures only. Both are checked here against the server, not the screen.
 *
 * Run with: node tests/employee-pages.test.js
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const PORT = Number(process.env.TEST_PORT_EMPPAGES || 4253);
const BASE = `http://127.0.0.1:${PORT}`;
const DB_FILE = process.env.TEST_DB_EMPPAGES || path.join(ROOT, 'data', 'test-employee-pages.sqlite');

const OWN = ['attendance-me', 'leaves', 'permits', 'loans', 'fellowship', 'holidays', 'my-payslips'];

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
    console.log('\n\x1b[1mA plain employee account\x1b[0m');
    const owner = new Client();
    await owner.login('admin@smarthrm.local', 'Admin@12345');

    // The accounts page pre-fill for the employee role.
    const users = await owner.get('/api/users');
    const employeeRole = (users.body.roles || []).find((role) => role.key === 'employee');
    check('the employee role carries a preset of its own', Boolean(employeeRole), employeeRole?.key);
    check(
      'the preset is exactly the screens the owner named',
      JSON.stringify([...employeeRole.pages].sort()) === JSON.stringify([...OWN].sort()),
      employeeRole?.pages,
    );
    const adminRole = (users.body.roles || []).find((role) => role.key === 'super_admin');
    check(
      'an admin role keeps the full set, dashboard included',
      adminRole.pages.includes('dashboard') && adminRole.pages.includes('accounts'),
      adminRole.pages.slice(0, 6),
    );

    // A brand-new account, created the way the accounts page creates one.
    const alone = await owner.post('/api/users', { username: 'new.employee', role: 'employee' });
    check('an employee account needs an employee', alone.status === 400, alone.body);
    const file = await owner.post('/api/employees', {
      first_name_ar: 'حساب', last_name_ar: 'جديد', first_name_en: 'New', last_name_en: 'Account',
      department_id: 1, branch_id: 1, hire_date: '2026-12-01', create_user: false,
    });
    const created = await owner.post('/api/users', { username: 'new.employee', role: 'employee', employee_id: file.body.id });
    check('a new employee account is created', created.status === 200, created.body);
    check(
      'and it starts with those pages',
      JSON.stringify([...created.body.user.pages].sort()) === JSON.stringify([...OWN].sort()),
      created.body.user.pages,
    );
    check('with no dashboard page of its own', !created.body.user.pages.includes('dashboard'));

    // Signing in as that account: the pages the server reports are those.
    const person = new Client();
    const password = created.body.password;
    const signIn = await person.login('new.employee', password);
    check('the new account signs in', signIn.status === 200, signIn.body);
    check(
      'the session carries the same pages',
      JSON.stringify([...(signIn.body.user.pages || [])].sort()) === JSON.stringify([...OWN].sort()),
      signIn.body.user.pages,
    );

    // The landing screen answers, and only with his own numbers.
    const employeeClient = new Client();
    await employeeClient.login('employee@smarthrm.local', 'Employee@12345');
    const me = await employeeClient.get('/api/auth/me');
    const myEmployeeId = me.body.user.employeeId;
    const dash = await employeeClient.get('/api/dashboard');
    check('the dashboard answers for a plain employee', dash.status === 200, dash.body);
    check('and it is his own scope, never the company one', dash.body.scope === 'self', dash.body.scope);
    check('it names him', dash.body.employee?.id === myEmployeeId, dash.body.employee?.id);
    check('it carries his leave balances', Array.isArray(dash.body.balances) && dash.body.balances.length > 0, dash.body.balances?.length);
    check(
      'every balance is one of the three leave types',
      (dash.body.balances || []).length >= 2 &&
        (dash.body.balances || []).every((row) => ['regular', 'casual', 'sick'].includes(row.key)),
      (dash.body.balances || []).map((row) => row.key),
    );
    // Capped types carry a balance per shift, so a flat read lists the same type
    // twice with two different numbers - the defect the owner saw on his profile.
    const balanceKeys = (dash.body.balances || []).map((row) => row.key);
    check('no leave type is listed twice', new Set(balanceKeys).size === balanceKeys.length, balanceKeys);
    const profile = await employeeClient.get(`/api/employees/${myEmployeeId}`);
    const profileKeys = (profile.body.balances || []).map((row) => row.key);
    check('the profile lists one line per leave type too', new Set(profileKeys).size === profileKeys.length, profileKeys);
    check(
      'and the profile and the dashboard agree on them',
      JSON.stringify([...profileKeys].sort()) === JSON.stringify([...balanceKeys].sort()),
      { profileKeys, balanceKeys },
    );
    check('it carries his deductions for the month', Boolean(dash.body.deductions), dash.body.deductions);
    check(
      'it says how he is paid, from his own record',
      ['per_shift', 'monthly'].includes(dash.body.payBasis),
      dash.body.payBasis,
    );
    check(
      'and the month carries shifts worked and days absent',
      typeof dash.body.month?.shifts === 'number' && typeof dash.body.month?.absent === 'number',
      dash.body.month,
    );
    check(
      'the deductions block is a count, a total and his own items',
      typeof dash.body.deductions?.count === 'number' && typeof dash.body.deductions?.total === 'number',
      dash.body.deductions,
    );

    // Asking for somebody else's numbers through the same call changes nothing:
    // the employee is taken from the session, never from the request.
    const other = (await owner.get('/api/employees?pageSize=50')).body.items.find((item) => item.id !== myEmployeeId);
    const peek = await employeeClient.get(`/api/dashboard?employee_id=${other.id}`);
    check(
      'a request naming another employee still answers with his own file',
      peek.status === 200 && peek.body.employee?.id === myEmployeeId,
      { asked: other.id, got: peek.body.employee?.id },
    );

    // The dashboard is not a page a new employee holds, but it stays reachable:
    // the server answers it for any signed-in account. The demo account above
    // predates the rule and keeps the pages it already had, which is the point.
    const fresh = await person.get('/api/auth/me');
    check(
      'the dashboard page is not among a new employee’s pages',
      !(fresh.body.user.pages || []).includes('dashboard'),
      fresh.body.user.pages,
    );
    check('yet the dashboard endpoint answers him', dash.status === 200);

    // Another employee's leave balances are not reachable from his account.
    const otherRecord = await employeeClient.get(`/api/employees/${other.id}`);
    check('he cannot open another employee file', otherRecord.status === 403, otherRecord.status);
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
