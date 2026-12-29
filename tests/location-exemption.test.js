/**
 * Punching from anywhere: one person, cleared by the owner.
 *
 * What this proves, end to end against a running server:
 *   * only a holder of attendance.exempt_location can switch the flag on, and the
 *     switch is written to the audit log with the value it replaced;
 *   * with the ring enforced, a punch from outside is refused for everybody else;
 *   * for the cleared person the same punch goes through, the record says it was
 *     taken outside the ring, and no approval is opened for it;
 *   * the clearance covers check-out as well as check-in.
 *
 * Run with: node tests/location-exemption.test.js
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const PORT = Number(process.env.TEST_PORT_LOCEXEMPT || 4276);
const BASE = `http://127.0.0.1:${PORT}`;
const DB_FILE = process.env.TEST_DB_LOCEXEMPT || path.join(ROOT, 'data', 'test-location-exemption.sqlite');

let passed = 0;
let failed = 0;
function check(name, condition, detail) {
  if (condition) {
    passed += 1;
    console.log(`  \x1b[32m✓\x1b[0m ${name}`);
  } else {
    failed += 1;
    console.log(`  \x1b[31m✗\x1b[0m ${name}${detail !== undefined ? ` — ${JSON.stringify(detail).slice(0, 400)}` : ''}`);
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

  // A point on the branch and a ring tight enough that a far fix is outside it.
  const FAR = { latitude: 24.7136, longitude: 46.6753 };

  try {
    console.log('\n\x1b[1mPunching from anywhere, for one cleared person\x1b[0m');
    const owner = new Client();
    check(
      'the owner signs in',
      (await owner.post('/api/auth/login', { email: 'admin@smarthrm.local', password: 'Admin@12345' })).status === 200,
    );

    const branches = (await owner.get('/api/branches')).body.branches || [];
    const branch = branches[0];
    const branchSaved = await owner.patch(`/api/branches/${branch.id}`, {
      latitude: 30.0444,
      longitude: 31.2357,
      geofence_radius_m: 250,
    });
    check('the branch has a point and a ring', branchSaved.status === 200, branchSaved.body);

    const enforced = await owner.patch('/api/settings', { 'attendance.geofence_enforcement': 'block' });
    check('the ring is enforced for everybody', enforced.status === 200, enforced.body);

    const me = (await owner.get('/api/auth/me')).body.user;
    check('the owner has an employee record', Boolean(me.employeeId), me);

    // A fresh employee with no punch today, so the gate is what refuses the punch
    // and not the "already checked in" guard.
    let worker = null;
    for (const [email, password] of [
      ['employee@smarthrm.local', 'Employee@12345'],
      ['colleague@smarthrm.local', 'Colleague@12345'],
    ]) {
      const client = new Client();
      if ((await client.post('/api/auth/login', { email, password })).status !== 200) continue;
      const today = (await client.get('/api/attendance/today')).body;
      if (!(today.records || []).length && !today.record) {
        worker = { client, employeeId: (await client.get('/api/auth/me')).body.user.employeeId, email };
        break;
      }
    }
    check('there is an employee with no punch today', Boolean(worker), worker);

    // 1. Refused for an ordinary record: the punch from far away is a conflict.
    const blocked = await worker.client.post('/api/attendance/check-in', { ...FAR, method: 'gps' });
    check('a punch from outside the ring is refused while the flag is off', blocked.status === 409, blocked.body);
    check(
      'the refusal says how far away it was',
      Boolean(blocked.body?.details?.distanceMeters) || /متر/.test(JSON.stringify(blocked.body)),
      blocked.body,
    );

    // 2. HR may not switch the flag.
    const hr = new Client();
    const hrSignedIn = await hr.post('/api/auth/login', { email: 'hr@smarthrm.local', password: 'Hr@12345' });
    check('HR signs in', hrSignedIn.status === 200, hrSignedIn.body);
    const hrAttempt = await hr.patch(`/api/employees/${worker.employeeId}`, { allow_any_location: true });
    check('HR cannot switch the clearance on', hrAttempt.status === 403, hrAttempt.body);
    const stillOff = (await owner.get(`/api/employees/${worker.employeeId}`)).body;
    check(
      'and the flag is still off',
      (stillOff.employee || stillOff).allowAnyLocation === false,
      (stillOff.employee || stillOff).allowAnyLocation,
    );

    // 3. The owner switches it on, and the change is in the audit log.
    const switched = await owner.patch(`/api/employees/${worker.employeeId}`, { allow_any_location: true });
    check('the owner switches the clearance on', switched.status === 200, switched.body);
    const detail = (await owner.get(`/api/employees/${worker.employeeId}`)).body;
    check('the record now says he may punch from anywhere', (detail.employee || detail).allowAnyLocation === true);

    const audit = (await owner.get('/api/audit?limit=50')).body;
    const auditRows = audit.items || audit.rows || [];
    check(
      'the switch is in the audit log',
      auditRows.some((row) => row.action === 'employee.location_exemption'),
      auditRows.slice(0, 5).map((row) => row.action),
    );

    // 4. The same punch now goes through, and the record says it was outside.
    const allowed = await worker.client.post('/api/attendance/check-in', { ...FAR, method: 'gps' });
    check('the cleared person can punch in from outside', allowed.status === 200, allowed.body);
    check('and the answer says it was outside the ring', allowed.body?.outsideGeofence === true, allowed.body);
    check(
      'no out-of-geofence approval is opened for a punch the owner allowed',
      !(allowed.body?.approval?.reasons || []).includes('out_of_geofence'),
      allowed.body?.approval,
    );

    // Asked for this employee's own rows: the demo roster fills a whole day of
    // punches, so a page of everything would not necessarily hold this one.
    const listed = (
      await owner.get(`/api/attendance?from=${new Date(Date.now() - 86400000).toISOString().slice(0, 10)}&to=${new Date(Date.now() + 86400000).toISOString().slice(0, 10)}&pageSize=50&employee_id=${worker.employeeId}`)
    ).body;
    const todays = (listed.rows || []).find((row) => row.id === allowed.body?.record?.id);
    check('the record carries the outside mark for the screen', todays?.outsideGeofence === true, todays);

    // 5. Check-out is covered by the same clearance.
    const out = await worker.client.post('/api/attendance/check-out', { ...FAR, method: 'gps' });
    check('the cleared person can punch out from outside too', out.status === 200, out.body);

    // 6. Switching it off puts the person back on the ring.
    const switchedOff = await owner.patch(`/api/employees/${worker.employeeId}`, { allow_any_location: false });
    check('the owner can switch it off again', switchedOff.status === 200, switchedOff.body);
    const after = (await owner.get(`/api/employees/${worker.employeeId}`)).body;
    check('and the record says so', (after.employee || after).allowAnyLocation === false);
  } finally {
    server.kill();
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed > 0) process.exitCode = 1;
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
