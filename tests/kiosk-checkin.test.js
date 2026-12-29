/**
 * The reception kiosk, end to end.
 *
 * An admin authorises a tablet, the tablet draws a QR that changes every 90
 * seconds, and an employee who is not signed in on that phone punches by
 * scanning it and typing a code and a PIN. The first PIN is replaced on the
 * spot, and the punch lands with the token and the device recorded.
 *
 * Run with: node tests/kiosk-checkin.test.js
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const PORT = Number(process.env.TEST_PORT_KIOSK || 4266);
const BASE = `http://127.0.0.1:${PORT}`;
const DB_FILE = process.env.TEST_DB_KIOSK || path.join(ROOT, 'data', 'test-kiosk-checkin.sqlite');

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

  async request(method, url, body, headers = {}) {
    const merged = { 'x-requested-with': 'fetch', ...headers };
    if (this.cookie) merged.cookie = this.cookie;
    if (body !== undefined) merged['content-type'] = 'application/json';
    const response = await fetch(`${BASE}${url}`, {
      method,
      headers: merged,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    for (const cookie of response.headers.getSetCookie?.() || []) {
      const pair = cookie.split(';')[0];
      if (pair.startsWith('hrm_session=')) this.cookie = pair;
    }
    return response;
  }

  async json(method, url, body, headers) {
    const response = await this.request(method, url, body, headers);
    const text = await response.text();
    let parsed = null;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      parsed = { raw: text };
    }
    return { status: response.status, body: parsed };
  }

  get(url, headers) {
    return this.json('GET', url, undefined, headers);
  }

  post(url, body = {}, headers) {
    return this.json('POST', url, body, headers);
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
    console.log('\n\x1b[1mKiosk QR check-in\x1b[0m');
    const admin = new Client();
    await admin.post('/api/auth/login', { email: 'admin@smarthrm.local', password: 'Admin@12345' });

    const meta = (await admin.get('/api/meta')).body;
    const branchId = meta?.branches?.[0]?.id;
    check('there is a branch for the tablet to stand in', Boolean(branchId), meta?.branches);

    const device = await admin.post('/api/kiosk/devices', { label: 'تابلت الاستقبال', branch_id: branchId, days: 30 });
    check('an admin authorises a tablet', device.status === 200 && device.body?.secret, device.body);
    const deviceId = device.body?.device?.id;
    const secret = device.body?.secret;

    const wrong = await new Client().post('/api/kiosk/token', {}, { 'x-kiosk-device': deviceId, 'x-kiosk-secret': 'nope' });
    check('a wrong device secret gets no QR', wrong.status === 403, wrong.status);

    const kiosk = new Client();
    const token = await kiosk.post('/api/kiosk/token', {}, { 'x-kiosk-device': deviceId, 'x-kiosk-secret': secret });
    check('the tablet asks for a QR and gets one', token.status === 200 && token.body?.token, token.body);
    check('the QR is good for ninety seconds', token.body?.windowSeconds === 90, token.body?.windowSeconds);

    // An employee on the demo roster, with a PIN issued the way HR issues one.
    const employees = (await admin.get('/api/employees?limit=5')).body?.items || [];
    const person = employees.find((row) => row.code && row.status !== 'terminated' && row.status !== 'archived');
    check('there is an employee to punch as', Boolean(person), employees.slice(0, 2));
    const issued = await admin.post(`/api/employees/${person.id}/account/pin`, {});
    check('HR issues a PIN', issued.status === 200 && issued.body?.pin, issued.body);
    const firstPin = issued.body.pin;

    // Scan, then identify: no app session on the phone.
    const phone = new Client();
    const anonymous = await phone.post('/api/attendance/check-in', {
      method: 'qr',
      qr_token: token.body.token,
      latitude: 30.0,
      longitude: 31.0,
    });
    check('a phone with no session is asked who it is', anonymous.status === 401, anonymous.status);

    const login = await phone.post('/api/auth/login', { employee_code: person.code, pin: firstPin });
    check('code and PIN sign the person in', login.status === 200, login.body);
    check('and the PIN is marked as needing a change', login.body?.user?.mustChangePin === true, login.body?.user);

    // The first PIN becomes their own on the same screen, then the punch lands.
    const newPin = '481902';
    const changed = await phone.post('/api/auth/pin', { current_pin: firstPin, new_pin: newPin });
    check('the person sets their own PIN without leaving the scan', changed.status === 200, changed.body);

    const punch = await phone.post('/api/attendance/check-in', {
      method: 'qr',
      qr_token: token.body.token,
      latitude: 30.0,
      longitude: 31.0,
      accuracy: 15,
    });
    check('the scan checks the person in', punch.status === 200, punch.body);
    check('the punch names the employee', Boolean(punch.body?.employeeName), punch.body?.employeeName);
    check('and records the method as the QR', punch.body?.record?.checkInMethod === 'qr', punch.body?.record);

    const again = await new Client().post('/api/attendance/check-in', {
      method: 'qr',
      qr_token: token.body.token,
      latitude: 30.0,
      longitude: 31.0,
    });
    check('the same QR cannot be used twice', again.status === 409 || again.status === 401 || again.status === 400, again.body);

    // The punch is traceable to the device and the token.
    const db = new DatabaseSync(DB_FILE);
    const row = db
      .prepare('SELECT check_in_method, kiosk_device_id, qr_token_id FROM attendance_records WHERE employee_id = ? ORDER BY id DESC LIMIT 1')
      .get(person.id);
    check('the record carries the tablet and the token', Number(row?.kiosk_device_id) === Number(deviceId) && Boolean(row?.qr_token_id), row);
    db.close();

    // A wrong punch has to be cancellable, or HR is stuck with it.
    const cancelled = await admin.post(`/api/attendance/${punch.body?.record?.id}/cancel`, {
      reason: 'بصمة اختبار من البوابة',
    });
    check('a punch can be cancelled', cancelled.status === 200, cancelled.body);
    check('and the screen is told it is cancelled', cancelled.body?.record?.isCancelled === true, cancelled.body?.record);
    check(
      'while the status still says what happened that day',
      ['present', 'late'].includes(cancelled.body?.record?.status),
      cancelled.body?.record?.status,
    );

    // Cancelling a mistaken punch must not lock the person out of punching again.
    const repunch = await phone.post('/api/attendance/check-in', {
      method: 'gps',
      latitude: 30.0,
      longitude: 31.0,
      accuracy: 10,
    });
    check('a cancelled day can be punched again', repunch.status === 200, repunch.body);
    check(
      'and the same row comes back, no longer cancelled',
      repunch.body?.record?.id === punch.body?.record?.id && repunch.body?.record?.isCancelled === false,
      repunch.body?.record,
    );

    // Revoking the tablet stops it handing out QR codes at once.
    await admin.post(`/api/kiosk/devices/${deviceId}/revoke`, {});
    const afterRevoke = await new Client().post('/api/kiosk/token', {}, { 'x-kiosk-device': deviceId, 'x-kiosk-secret': secret });
    check('a revoked tablet gets no QR', afterRevoke.status === 403, afterRevoke.status);

    // A password still has to be changed, but it never blocks a punch.
    const staff = (await admin.get('/api/users')).body?.items?.find((user) => user.role === 'employee');
    if (staff) {
      await admin.json('PATCH', `/api/users/${staff.id}`, { password: 'StaffPass@12345' });
      const db2 = new DatabaseSync(DB_FILE);
      db2.prepare('UPDATE users SET must_change_password = 1 WHERE id = ?').run(staff.id);
      db2.close();
      const staffClient = new Client();
      const staffLogin = await staffClient.post('/api/auth/login', {
        email: staff.email || staff.username,
        password: 'StaffPass@12345',
      });
      check('the staff account signs in', staffLogin.status === 200, staffLogin.body);
      check(
        'a bootstrap password still blocks the rest of the app',
        (await staffClient.get('/api/attendance/me')).status === 403,
      );
      const punchTry = await staffClient.post('/api/attendance/check-in', { method: 'qr', qr_token: 'not-a-token' });
      check('but it never blocks a punch', punchTry.status !== 403, punchTry.status);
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
