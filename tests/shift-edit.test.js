/**
 * Editing a shift's own terms: name, start, end, grace, break. And the promise
 * that comes with it: a day already recorded keeps the minutes it was given.
 *
 * Run with: node tests/shift-edit.test.js
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const PORT = Number(process.env.TEST_PORT_SHIFT || 4196);
const BASE = `http://127.0.0.1:${PORT}`;
const DB_FILE = process.env.TEST_DB_SHIFT || path.join(ROOT, 'data', 'test-shift.sqlite');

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

  patch(url, body = {}) {
    return this.request('PATCH', url, body);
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
    console.log('\n\x1b[1mEditing a shift\x1b[0m');
    const admin = new Client();
    check('admin signs in', (await admin.post('/api/auth/login', {
      email: 'admin@smarthrm.local',
      password: 'Admin@12345',
    })).status === 200);
    const employee = new Client();
    await employee.post('/api/auth/login', { email: 'employee@smarthrm.local', password: 'Employee@12345' });

    const before = (await admin.get('/api/shifts')).body.items[0];
    check('the shift starts with the seeded times', before.startTime === '09:00' && before.graceMinutes === 10, before);

    const edited = await admin.patch(`/api/shifts/${before.id}`, {
      name_ar: 'شفت A', name_en: 'Shift A', start_time: '10:00', end_time: '18:00',
      grace_minutes: 15, break_minutes: 45,
    });
    check('the shift can be edited', edited.status === 200, edited.body);

    const after = (await admin.get('/api/shifts')).body.items.find((item) => item.id === before.id);
    check('the Arabic name is saved', after.nameAr === 'شفت A', after.nameAr);
    check('the English name is saved', after.nameEn === 'Shift A', after.nameEn);
    check('the start time is saved', after.startTime === '10:00', after.startTime);
    check('the end time is saved', after.endTime === '18:00', after.endTime);
    check('the grace is saved', after.graceMinutes === 15, after.graceMinutes);
    check('the break is saved', after.breakMinutes === 45, after.breakMinutes);
    check('the shift keeps its code and its manager', after.code === before.code && after.managerEmployeeId === before.managerEmployeeId);

    const badTime = await admin.patch(`/api/shifts/${before.id}`, { start_time: '9:5' });
    check('a malformed time is refused', badTime.status === 400, badTime.body);
    const badGrace = await admin.patch(`/api/shifts/${before.id}`, { grace_minutes: 999 });
    check('an out-of-range grace is refused', badGrace.status === 400, badGrace.body);

    const forbidden = await employee.patch(`/api/shifts/${before.id}`, { start_time: '08:00' });
    check('an employee cannot edit a shift', forbidden.status === 403, forbidden.body);

    // A day already recorded keeps the minutes it was given, whatever the shift
    // says afterwards. This is the promise the screen makes to the owner.
    const departments = (await admin.get('/api/departments')).body.items[0];
    const created = await admin.post('/api/employees', {
      first_name_ar: 'حضور', last_name_ar: 'اختبار', first_name_en: 'Attendance', last_name_en: 'Test',
      email: 'shift.edit@smarthrm.local', department_id: departments.id, branch_id: 1,
      hire_date: '2026-07-01', shift_rate: 1000, shift_id: before.id, pin: '482917',
    });
    check('a test employee was created on the shift', created.status === 200, created.body);
    const day = await admin.post('/api/attendance/records', {
      employee_id: created.body.id, work_date: '2026-07-15', status: 'present',
    });
    const corrected = await admin.post(`/api/attendance/${day.body.record.id}/correct`, {
      check_in_time: '10:45', check_out_time: '18:00', reason: 'shift edit test',
    });
    const lateBefore = corrected.body.record.lateMinutes;
    const checkInBefore = corrected.body.record.checkInAt;
    check('the day was recorded late against the old start', Number(lateBefore) === 30, lateBefore);

    await admin.patch(`/api/shifts/${before.id}`, { start_time: '12:00' });
    const reread = await admin.get(`/api/attendance/${day.body.record.id}`);
    const record = reread.body.record || reread.body;
    check('changing the shift time does not rewrite the recorded day',
      Number(record.lateMinutes) === Number(lateBefore), { before: lateBefore, after: record.lateMinutes });
    check('the recorded day keeps its own check-in time',
      record.checkInAt === checkInBefore, { before: checkInBefore, after: record.checkInAt });
  } finally {
    server.kill();
  }

  console.log('\n' + '─'.repeat(52));
  console.log(`\x1b[1mResult:\x1b[0m ${passed} passed, ${failed} failed`);
  if (failed) {
    console.error('\x1b[31mSome checks failed.\x1b[0m');
    process.exit(1);
  }
  console.log('\x1b[32mShift editing works and history is safe.\x1b[0m');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
