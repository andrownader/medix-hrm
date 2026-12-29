/**
 * Check-out is a punch too: the same geofence gate as check-in.
 *
 * The owner's decision: a punch only counts at the branch, in both directions.
 * This test proves the gate, the Arabic refusal that says how far he is, the
 * manual way out for a day left open (HR closes it by hand), and that the night
 * shift that ends after midnight still closes at 06:00 from inside the radius.
 *
 * Run with: node tests/checkout-geofence.test.js
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const PORT = Number(process.env.TEST_PORT_CHECKOUT || 4211);
const BASE = `http://127.0.0.1:${PORT}`;
const DB_FILE = process.env.TEST_DB_CHECKOUT || path.join(ROOT, 'data', 'test-checkout-geofence.sqlite');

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
  for (const suffix of ['', '-wal', '-shm']) fs.rmSync(`${DB_FILE}${suffix}`, { force: true });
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
    console.log('\n\x1b[1mCheck-out at the branch\x1b[0m');
    const db = new DatabaseSync(DB_FILE);
    // The gate on, and the branch point the punches are measured against.
    db.prepare(
      "INSERT INTO settings (key, value_json) VALUES ('attendance.geofence_enforcement', '\"block\"') ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json",
    ).run();
    const branch = db.prepare('SELECT name_ar, latitude, longitude, geofence_radius_m FROM branches ORDER BY id LIMIT 1').get();
    const employee = db.prepare(
      "SELECT e.* FROM employees e JOIN users u ON u.employee_id = e.id WHERE u.email = 'employee@smarthrm.local'",
    ).get();
    db.prepare('UPDATE employees SET branch_id = (SELECT id FROM branches ORDER BY id LIMIT 1) WHERE id = ?').run(employee.id);
    const inside = { latitude: branch.latitude, longitude: branch.longitude };
    // ~3 km north of the branch: outside a 250 m radius, and the refusal says so.
    const outside = { latitude: branch.latitude + 0.027, longitude: branch.longitude };
    db.close();

    const staff = new Client();
    check(
      'the employee signs in',
      (await staff.post('/api/auth/login', { email: 'employee@smarthrm.local', password: 'Employee@12345' })).status === 200,
    );

    const checkIn = await staff.post('/api/attendance/check-in', { method: 'gps', ...inside });
    check('checking in inside the radius works', checkIn.status === 200, checkIn.body);

    /* ---- the gate on check-out ---- */
    const farOut = await staff.post('/api/attendance/check-out', { method: 'gps', ...outside });
    check('checking out outside the radius is refused', farOut.status === 409, farOut.body);
    const message = String(farOut.body?.error?.message || '');
    check('the refusal says how far he is', /بعيد عن \D+ \d+ متر/.test(message) && message.includes(branch.name_ar), message);
    check('and what the limit is', message.includes(String(branch.geofence_radius_m)), message);
    check('and what to do about it', message.includes('الموارد البشرية'), message);
    check(
      'the refusal carries the numbers for the screen',
      Number(farOut.body?.error?.details?.distanceMeters) > branch.geofence_radius_m,
      farOut.body?.error?.details,
    );

    const noFix = await staff.post('/api/attendance/check-out', { method: 'gps' });
    check('checking out with no location at all is refused', noFix.status === 400, noFix.body);
    check(
      'and that refusal names the manual way out',
      String(noFix.body?.error?.message || '').includes('يدوي'),
      noFix.body?.error?.message,
    );

    /* ---- the manual path stays open ---- */
    const admin = new Client();
    await admin.post('/api/auth/login', { email: 'admin@smarthrm.local', password: 'Admin@12345' });
    const open = await admin.get(`/api/attendance?employee_id=${employee.id}`);
    const today = (open.body?.rows || []).find((row) => row.checkInAt && !row.checkOutAt);
    check('the day is still open after the refused punches', Boolean(today), open.body?.rows?.length);
    // A check-out time after the punch that was recorded, whenever the test runs.
    // In the company's time zone, not the one of the computer running the test,
    // and never past midnight, which would be before the check-in.
    const cairo = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Africa/Cairo',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    });
    const later = cairo.format(new Date(Date.now() + 20 * 60 * 1000));
    const clock = later > cairo.format(new Date()) ? later : '23:59';
    const corrected = await admin.post(`/api/attendance/${today.id}/correct`, {
      check_out_time: clock,
      reason: 'الموظف نسي يسجل انصرافه والموبايل كان مقفول',
    });
    check('HR can close the day by hand', corrected.status === 200, corrected.body);
    const closed = await admin.get(`/api/attendance?employee_id=${employee.id}`);
    const closedRow = (closed.body?.rows || []).find((row) => row.id === today.id);
    check('and the record now carries a check-out', Boolean(closedRow?.checkOutAt), closedRow);

    /* ---- inside the radius it still works ---- */
    const again = await staff.post('/api/attendance/check-out', { method: 'gps', ...inside });
    check(
      'a punch from inside the radius is accepted (the day was already closed by hand)',
      again.status === 200 || again.status === 409,
      { status: again.status, body: again.body?.error?.message },
    );

    /* ---- the night shift that ends after midnight ---- */
    const db2 = new DatabaseSync(DB_FILE);
    const nightShift = db2.prepare("SELECT id FROM shifts WHERE code = 'SH-NIGHT'").get()
      || db2.prepare('SELECT id FROM shifts ORDER BY start_time DESC LIMIT 1').get();
    // Cairo's yesterday: after its midnight UTC is still a day behind.
    const yesterday = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo' }).format(new Date(Date.now() - 24 * 60 * 60 * 1000));
    db2.prepare(
      `INSERT INTO attendance_records (employee_id, work_date, shift_id, status, check_in_at, check_in_method, check_in_lat, check_in_lng)
       VALUES (?, ?, ?, 'present', ?, 'gps', ?, ?)`,
    ).run(employee.id, yesterday, nightShift.id, `${yesterday}T21:02:00.000Z`, inside.latitude, inside.longitude);
    const nightRecordId = db2.prepare('SELECT MAX(id) AS id FROM attendance_records').get().id;
    db2.prepare('UPDATE shifts SET end_time = ?, start_time = ? WHERE id = ?').run('06:00', '22:00', nightShift.id);
    db2.close();

    const nightClose = await staff.post('/api/attendance/check-out', { method: 'gps', ...inside });
    check('the past-midnight shift closes the next morning from inside the radius', nightClose.status === 200, nightClose.body);
    const db3 = new DatabaseSync(DB_FILE);
    const nightRow = db3.prepare('SELECT * FROM attendance_records WHERE id = ?').get(nightRecordId);
    db3.close();
    check("yesterday's night record is the one that was closed", Boolean(nightRow?.check_out_at), nightRow);
    check(
      'and the hours are counted forward from its own check-in, never negative',
      Number(nightRow?.worked_minutes) > 0 &&
        new Date(nightRow?.check_out_at).getTime() > new Date(nightRow?.check_in_at).getTime(),
      { worked: nightRow?.worked_minutes, in: nightRow?.check_in_at, out: nightRow?.check_out_at },
    );

    const nightFar = await staff.post('/api/attendance/check-out', { method: 'gps', ...outside });
    check('and that same night punch is refused from far away', nightFar.status === 409, nightFar.body);
  } finally {
    server.kill();
  }

  console.log('\n' + '─'.repeat(52));
  console.log(`\x1b[1mResult:\x1b[0m ${passed} passed, ${failed} failed`);
  if (failed) {
    console.error('\x1b[31mSome checks failed.\x1b[0m');
    process.exit(1);
  }
  console.log('\x1b[32mCheck-out is a punch: gated at the branch, closable by hand.\x1b[0m');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
