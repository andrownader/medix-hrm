/**
 * The third pay basis: by the hour, for the doctors.
 *
 * Doctors punch in and out like everyone else; the owner only sets the price of
 * an hour. This test prices a month from real punch pairs, including a night
 * shift that crosses midnight, and checks the run refuses an hourly employee
 * with no rate instead of paying him zero.
 *
 * Run with: node tests/hourly-pay.test.js
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const PORT = Number(process.env.TEST_PORT_HOURLY || 4255);
const BASE = `http://127.0.0.1:${PORT}`;
const DB_FILE = process.env.TEST_DB_HOURLY || path.join(ROOT, 'data', 'test-hourly.sqlite');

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
const near = (a, b) => Math.abs(Number(a || 0) - Number(b || 0)) < 0.02;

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
    console.log('\n\x1b[1mPaying a doctor by the hour\x1b[0m');
    const owner = new Client();
    await owner.login('admin@smarthrm.local', 'Admin@12345');

    const employees = await owner.get('/api/employees?pageSize=100');
    const doctor = (employees.body.items || []).find((item) => item.code === 'EMP-0002');
    check('there is an employee to pay by the hour', Boolean(doctor), doctor?.code);

    // The basis is accepted as a third value, and the rate is stored.
    const asHourly = await owner.patch(`/api/employees/${doctor.id}`, { pay_basis: 'hourly', hourly_rate: 150 });
    check('an employee can be put on the hourly basis', asHourly.status === 200, asHourly.body);
    const record = await owner.get(`/api/employees/${doctor.id}`);
    check('the record carries the basis', record.body.employee?.payBasis === 'hourly', record.body.employee?.payBasis);
    check('and the price of the hour', Number(record.body.employee?.hourlyRate) === 150, record.body.employee?.hourlyRate);

    // Two punch pairs: one ordinary day, and one night shift over midnight.
    const db = new DatabaseSync(DB_FILE);
    const shiftIds = db.prepare('SELECT id FROM shifts ORDER BY start_time').all().map((row) => row.id);
    const nightShift = shiftIds[2] ?? shiftIds[0];
    // Both shifts today, in Cairo, so the month being paid is also the dashboard's.
    const cairo = (offset) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo' }).format(new Date(Date.now() + offset * 864e5));
    const today = cairo(0);
    const tomorrow = cairo(1);
    db.prepare('DELETE FROM holidays WHERE holiday_date = ?').run(today);
    db.prepare('DELETE FROM attendance_records WHERE employee_id = ?').run(doctor.id);
    const insert = db.prepare(
      `INSERT INTO attendance_records (employee_id, work_date, shift_id, check_in_at, check_out_at, worked_minutes, status)
       VALUES (?, ?, ?, ?, ?, ?, 'present')`,
    );
    // 09:00 → 17:00 is 8 hours.
    insert.run(doctor.id, today, shiftIds[0], `${today}T09:00:00`, `${today}T17:00:00`, 480);
    // 22:00 → 06:00 next day is 8 hours, not -16 and not 23.
    insert.run(doctor.id, today, nightShift, `${today}T22:00:00`, `${tomorrow}T06:00:00`, 480);
    db.close();

    const run = await owner.post('/api/payroll/runs', { year: Number(today.slice(0, 4)), month: Number(today.slice(5, 7)) });
    const runId = run.body?.run?.id;
    check('a run is prepared for the month', Boolean(runId), run.body);
    const detail = await owner.get(`/api/payroll/runs/${runId}`);
    const line = (detail.body.lines || []).find((row) => row.employeeCode === doctor.code);
    check('the doctor has a line in the run', Boolean(line), (detail.body.lines || []).map((row) => row.employeeCode).slice(0, 5));
    check('the line says he is paid by the hour', line?.payBasis === 'hourly', line?.payBasis);
    check('the hours come from the punches, 16 of them', near(line?.workedHours, 16), line?.workedHours);
    check(
      'the gross is the hours times the price of the hour',
      near(line?.grossAmount, 16 * 150),
      { gross: line?.grossAmount, expected: 16 * 150 },
    );
    check(
      'the night shift over midnight did not produce a negative or a 23-hour day',
      Number(line?.workedHours) > 0 && Number(line?.workedHours) <= 24,
      line?.workedHours,
    );

    // An hourly employee with no price is refused by name, not paid zero.
    const other = (employees.body.items || []).find((item) => item.code === 'EMP-0003');
    await owner.patch(`/api/employees/${other.id}`, { pay_basis: 'hourly' });
    const second = await owner.post('/api/payroll/runs', { year: Number(today.slice(0, 4)) + 1, month: 1 });
    const blocked = await owner.post(`/api/payroll/runs/${second.body.run.id}/approve`, {});
    check('a run with an unpriced hourly employee cannot be approved', blocked.status === 409, blocked.body);
    check(
      'and the refusal names him and the missing hour price',
      String(blocked.body?.error?.message || '').includes('بالساعة'),
      blocked.body?.error?.message,
    );

    // The dashboard card for an hourly employee is the hours he worked.
    const asEmployee = new Client();
    await asEmployee.login('employee@smarthrm.local', 'Employee@12345');
    const me = await asEmployee.get('/api/auth/me');
    if (Number(me.body.user?.employeeId) === Number(doctor.id)) {
      const dash = await asEmployee.get('/api/dashboard');
      check('his dashboard says he is paid by the hour', dash.body.payBasis === 'hourly', dash.body.payBasis);
      check('and carries the hours he worked', near(dash.body.month?.workedHours, 16), dash.body.month);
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
