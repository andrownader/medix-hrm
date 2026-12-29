/**
 * The permission allowance: four hours a month, renewed on the first.
 *
 * The owner's rule: every employee has four hours of أذونات in a month, nothing
 * carries over, and a request that would take the month past four hours is
 * refused by the server - not just greyed out on a screen.
 *
 * Run with: node tests/permission-allowance.test.js
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const PORT = Number(process.env.TEST_PORT_ALLOWANCE || 4268);
const BASE = `http://127.0.0.1:${PORT}`;
const DB_FILE = process.env.TEST_DB_ALLOWANCE || path.join(ROOT, 'data', 'test-permission-allowance.sqlite');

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
}

const thisMonth = () => new Date().toISOString().slice(0, 7);
const nextMonth = () => {
  const now = new Date();
  const next = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
  return next.toISOString().slice(0, 7);
};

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
    console.log('\n\x1b[1mThe four-hour permission allowance\x1b[0m');
    const employee = new Client();
    const login = await employee.post('/api/auth/login', { email: 'employee@smarthrm.local', password: 'Employee@12345' });
    check('an employee signs in', login.status === 200, login.body);
    const employeeId = login.body?.user?.employeeId;
    check('and the account is tied to an employee file', Boolean(employeeId), login.body?.user);

    // A clean month for this person, so the count starts from zero.
    const db = new DatabaseSync(DB_FILE);
    db.prepare('DELETE FROM permission_requests WHERE employee_id = ?').run(employeeId);
    db.close();

    const fresh = await employee.get('/api/permission-requests');
    check('a new month starts with the full allowance', fresh.body?.balance?.remainingMinutes === 240, fresh.body?.balance);
    check('and nothing used', fresh.body?.balance?.usedMinutes === 0, fresh.body?.balance);
    check('the allowance is four hours', fresh.body?.balance?.limitMinutes === 240, fresh.body?.balance);

    const first = await employee.post('/api/permission-requests', {
      kind: 'late_arrival',
      request_date: `${thisMonth()}-15`,
      start_time: '09:00',
      end_time: '11:00',
      minutes: 120,
      reason: 'ظرف عائلي',
    });
    check('two hours go through', first.status === 200, first.body);
    const afterFirst = (await employee.get('/api/permission-requests')).body?.balance;
    check('and two hours are taken off the balance', afterFirst?.usedMinutes === 120 && afterFirst?.remainingMinutes === 120, afterFirst);

    const second = await employee.post('/api/permission-requests', {
      kind: 'early_departure',
      request_date: `${thisMonth()}-16`,
      minutes: 120,
      reason: 'مشوار',
    });
    check('the last two hours go through', second.status === 200, second.body);
    const afterSecond = (await employee.get('/api/permission-requests')).body?.balance;
    check('the balance is finished', afterSecond?.remainingMinutes === 0, afterSecond);

    const third = await employee.post('/api/permission-requests', {
      kind: 'hourly',
      request_date: `${thisMonth()}-17`,
      minutes: 30,
      reason: 'زيادة',
    });
    check('a request past the allowance is refused', third.status === 409, third.body);
    check(
      'the refusal says the balance is finished and when it comes back',
      /رصيد الأذونات خلص/.test(third.body?.error?.message || '') && /أول الشهر الجاي/.test(third.body?.error?.message || ''),
      third.body?.error?.message,
    );
    const db2 = new DatabaseSync(DB_FILE);
    const count = db2.prepare('SELECT COUNT(*) AS c FROM permission_requests WHERE employee_id = ?').get(employeeId).c;
    db2.close();
    check('and nothing was stored for it', Number(count) === 2, count);

    // The month after is untouched by this month's spending.
    const nextMonthTry = await employee.post('/api/permission-requests', {
      kind: 'late_arrival',
      request_date: `${nextMonth()}-02`,
      minutes: 180,
      reason: 'الشهر الجاي',
    });
    check('next month starts with a full allowance again', nextMonthTry.status === 200, nextMonthTry.body);

    // A request whose minutes come from its own window counts the same way.
    const db3 = new DatabaseSync(DB_FILE);
    db3.prepare('DELETE FROM permission_requests WHERE employee_id = ?').run(employeeId);
    db3.close();
    const windowed = await employee.post('/api/permission-requests', {
      kind: 'late_arrival',
      request_date: `${thisMonth()}-20`,
      start_time: '09:00',
      end_time: '12:30',
      reason: 'بدون دقايق مكتوبة',
    });
    check('a request with only a time window is accepted', windowed.status === 200, windowed.body);
    const windowBalance = (await employee.get('/api/permission-requests')).body?.balance;
    check('and its window counts against the allowance', windowBalance?.usedMinutes === 210, windowBalance);

    const overWindow = await employee.post('/api/permission-requests', {
      kind: 'hourly',
      request_date: `${thisMonth()}-21`,
      start_time: '09:00',
      end_time: '10:00',
      reason: 'ساعة زيادة',
    });
    check('a window that would pass the four hours is refused', overWindow.status === 409, overWindow.body);

    // HR raising a permission for someone else spends that person's balance.
    const owner = new Client();
    await owner.post('/api/auth/login', { email: 'admin@smarthrm.local', password: 'Admin@12345' });
    const other = (await owner.get('/api/employees?limit=5')).body?.items?.find(
      (row) => Number(row.id) !== Number(employeeId) && row.code,
    );
    if (other) {
      const db4 = new DatabaseSync(DB_FILE);
      db4.prepare('DELETE FROM permission_requests WHERE employee_id = ?').run(other.id);
      db4.close();
      const raised = await owner.post('/api/permission-requests', {
        employee_id: other.id,
        kind: 'late_arrival',
        request_date: `${thisMonth()}-18`,
        minutes: 240,
        reason: 'إذن كامل الشهر',
      });
      check('the owner can spend another employee allowance', raised.status === 200, raised.body);
      const otherBalance = (await owner.get(`/api/permission-requests?employee_id=${other.id}`)).body?.balance;
      check("and it lands on that employee's balance", otherBalance?.remainingMinutes === 0, otherBalance);
    }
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
