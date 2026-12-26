/**
 * The night shift (23:00-06:00).
 *
 * A C-shift day starts on one calendar day and ends on the next. Two things must
 * work: the employee can check out after midnight, and HR can correct that day by
 * hand without the clock time being read as "before the check-in".
 *
 * Run with: node tests/night-shift.test.js
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const PORT = Number(process.env.TEST_PORT_NIGHT || 4219);
const BASE = `http://127.0.0.1:${PORT}`;
const DB_FILE = process.env.TEST_DB_NIGHT || path.join(ROOT, 'data', 'test-night-shift.sqlite');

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

function cairoToday(offsetDays = 0) {
  const date = new Date(Date.now() + offsetDays * 86400000);
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Cairo', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(date);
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
  let log = '';
  server.stdout.on('data', (chunk) => (log += chunk.toString()));
  server.stderr.on('data', (chunk) => (log += chunk.toString()));
  if (!(await waitForServer())) {
    console.error('Server did not start:\n', log);
    server.kill();
    process.exit(1);
  }

  try {
    console.log('\n\x1b[1mNight shift\x1b[0m');
    const owner = new Client();
    check('owner signs in', (await owner.post('/api/auth/login', {
      email: 'admin@smarthrm.local',
      password: 'Admin@12345',
    })).status === 200);

    // The seeded shifts are not necessarily the live ones, so the test sets the
    // night window itself: 23:00 to 06:00, the way the lab runs shift C.
    const shifts = await owner.get('/api/shifts');
    const candidate = shifts.body.items[shifts.body.items.length - 1];
    const patched = await owner.request('PATCH', `/api/shifts/${candidate.id}`, {
      start_time: '23:00',
      end_time: '06:00',
      name_ar: candidate.nameAr || candidate.name_ar,
      name_en: candidate.nameEn || candidate.name_en,
      working_days: candidate.workingDays || candidate.working_days || [0, 1, 2, 3, 4],
    });
    check('a night shift can be set to 23:00-06:00', patched.status === 200, patched.body);
    const night = { ...candidate, startTime: '23:00', endTime: '06:00' };

    // An employee on the night shift.
    const employees = await owner.get('/api/employees?limit=5');
    const employee = employees.body.items[0];
    await owner.request('PATCH', `/api/employees/${employee.id}`, {
      shift_ids: [night.id], shift_id: night.id,
    });

    const yesterday = cairoToday(-1);
    const db = new DatabaseSync(DB_FILE);
    const inserted = db
      .prepare(
        `INSERT INTO attendance_records (employee_id, work_date, shift_id, check_in_at, status, approval_status)
         VALUES (?, ?, ?, ?, 'present', 'auto_approved')`,
      )
      .run(employee.id, cairoToday(-2), night.id, `${yesterday}T21:05:00.000Z`);
    const recordId = Number(inserted.lastInsertRowid);
    db.close();
    check('a night-shift day is open from yesterday', Number.isFinite(recordId));

    // 1. HR corrects that day by hand: in 23:05, out 05:40 the next morning.
    const corrected = await owner.post(`/api/attendance/${recordId}/correct`, {
      check_in_time: '23:05',
      check_out_time: '05:40',
      reason: 'نسيان بصمة الانصراف',
    });
    check('a manual correction accepts a check-out after midnight', corrected.status === 200, corrected.body);
    const afterCorrection = await owner.get(`/api/attendance/${recordId}`);
    const record = afterCorrection.body.record || afterCorrection.body;
    check('the worked time is the real span, not zero', Number(record.workedMinutes ?? record.worked_minutes) > 300, record.workedMinutes ?? record.worked_minutes);
    check('the worked span is the real 6h35 minus the shift break', Number(record.workedMinutes ?? record.worked_minutes) >= 340 && Number(record.workedMinutes ?? record.worked_minutes) <= 400, record.workedMinutes ?? record.worked_minutes);
    check('and 05:40 against a 06:00 end is 20 minutes early, not 23 hours', Number(record.earlyDepartureMinutes ?? record.early_departure_minutes) === 20, record.earlyDepartureMinutes ?? record.early_departure_minutes);

    // 2. A live check-out on the next calendar day finds yesterday's open record.
    // A second employee does this, because the first one already has yesterday's
    // night day recorded and closed.
    const nightEmployee = employees.body.items[1];
    check('there is a second employee for the live punch', Boolean(nightEmployee));
    await owner.request('PATCH', `/api/employees/${nightEmployee.id}`, {
      shift_ids: [night.id], shift_id: night.id,
    });
    const db2 = new DatabaseSync(DB_FILE);
    const open = db2
      .prepare(
        `INSERT INTO attendance_records (employee_id, work_date, shift_id, check_in_at, status, approval_status)
         VALUES (?, ?, ?, ?, 'present', 'auto_approved')`,
      )
      .run(nightEmployee.id, yesterday, night.id, `${yesterday}T21:00:00.000Z`);
    const openId = Number(open.lastInsertRowid);
    db2.close();
    check('a second night-shift day is open from yesterday', Number.isFinite(openId));

    const users = await owner.get('/api/users');
    const row = users.body.items.find((user) => Number(user.employeeId) === Number(nightEmployee.id));
    check('that employee has an account', Boolean(row), users.body.items.map((u) => u.employeeId));
    if (row) {
      await owner.request('PATCH', `/api/users/${row.id}`, { password: 'Night@12345' });
      const employeeClient = new Client();
      const login = await employeeClient.post('/api/auth/login', {
        email: row.email, username: row.username, password: 'Night@12345',
      });
      check('the night-shift employee signs in', login.status === 200, login.body);
      const out = await employeeClient.post('/api/attendance/check-out', { method: 'web' });
      check("a check-out after midnight closes yesterday's night shift", out.status === 200, out.body);
      const closed = await owner.get(`/api/attendance/${openId}`);
      const closedRecord = closed.body.record || closed.body;
      check('and the record is closed, not refused', Boolean(closedRecord.checkOutAt ?? closedRecord.check_out_at), closedRecord);
    }

    // 3. A day shift is untouched: out before in is still refused.
    const dayShift = shifts.body.items.find((shift) => (shift.startTime || shift.start_time) === '09:00');
    const db3 = new DatabaseSync(DB_FILE);
    const dayRecord = db3
      .prepare(
        `INSERT OR REPLACE INTO attendance_records (employee_id, work_date, shift_id, check_in_at, status, approval_status)
         VALUES (?, ?, ?, ?, 'present', 'auto_approved')`,
      )
      .run(employees.body.items[2].id, cairoToday(-20), dayShift.id, `${cairoToday(-20)}T06:10:00.000Z`);
    const dayId = Number(dayRecord.lastInsertRowid);
    db3.close();
    const badDay = await owner.post(`/api/attendance/${dayId}/correct`, {
      check_in_time: '09:10',
      check_out_time: '08:00',
      reason: 'خطأ متعمد',
    });
    check('a day shift still refuses a check-out before the check-in', badDay.status === 400, badDay.body);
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
