/**
 * Per-shift leave entitlements.
 *
 * The bug this guards: the entitlement used to live only on the balance rows of
 * the employees who work a shift, so a shift nobody was assigned to had nowhere
 * to store it. Saving returned ok and wrote nothing, and the screen showed zero
 * again on reload. A shift's entitlement must save whether or not it has staff.
 *
 * Run with: node tests/leave-entitlements.test.js
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const PORT = Number(process.env.TEST_PORT_ENTITLEMENTS || 4198);
const BASE = `http://127.0.0.1:${PORT}`;
const DB_FILE = process.env.TEST_DB_ENTITLEMENTS || path.join(ROOT, 'data', 'test-entitlements.sqlite');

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

  patch(url, body = {}) {
    return this.request('PATCH', url, body);
  }
}

const valueOf = (rows, shiftId, leaveTypeId) => {
  const row = (rows || []).find((entry) => entry.shiftId === shiftId && entry.leaveTypeId === leaveTypeId);
  return row ? row.entitledDays : null;
};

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
    console.log('\n\x1b[1mLeave entitlements per shift\x1b[0m');
    const admin = new Client();
    check(
      'admin signs in',
      (
        await admin.post('/api/auth/login', {
          email: 'admin@smarthrm.local',
          password: 'Admin@12345',
        })
      ).status === 200,
    );

    const types = (await admin.get('/api/leave-entitlements')).body.types;
    const regular = types.find((type) => type.key === 'regular');
    const casual = types.find((type) => type.key === 'casual');
    check('the regular and casual types are there', Boolean(regular && casual), types);

    const first = (await admin.get('/api/leave-entitlements')).body;
    check(
      'every shift has a row for every leave type',
      first.shifts.every((shift) =>
        first.types.every((type) => valueOf(first.rows, shift.id, type.id) !== null),
      ),
      first.rows,
    );

    // A shift with nobody assigned to it is exactly the case that used to fail.
    const created = await admin.post('/api/shifts', {
      name_ar: 'شفت اختبار',
      name_en: 'Test shift',
      start_time: '05:00',
      end_time: '13:00',
    });
    check('a new shift can be created', created.status === 200, created.body);
    const emptyShift = created.body.id;

    const afterCreate = (await admin.get('/api/leave-entitlements')).body;
    check(
      'the new shift starts with the company entitlement, not zero',
      valueOf(afterCreate.rows, emptyShift, regular.id) === 15 &&
        valueOf(afterCreate.rows, emptyShift, casual.id) === 6,
      afterCreate.rows.filter((row) => row.shiftId === emptyShift),
    );

    const saveEmpty = await admin.patch('/api/leave-entitlements', {
      year: afterCreate.year,
      entries: [
        { shiftId: emptyShift, leaveTypeId: regular.id, entitledDays: 12 },
        { shiftId: emptyShift, leaveTypeId: casual.id, entitledDays: 7 },
      ],
    });
    check('saving a shift with no employees reports the change', saveEmpty.body.changed.length === 2, saveEmpty.body);

    const reloaded = (await admin.get('/api/leave-entitlements')).body;
    check('the new shift keeps its regular days', valueOf(reloaded.rows, emptyShift, regular.id) === 12, reloaded.rows);
    check('the new shift keeps its casual days', valueOf(reloaded.rows, emptyShift, casual.id) === 7, reloaded.rows);

    // A shift that does have staff: the number saves and reaches their balances.
    const staffedShift = first.shifts.find((shift) => shift.id !== emptyShift);
    const saveStaffed = await admin.patch('/api/leave-entitlements', {
      year: first.year,
      entries: [{ shiftId: staffedShift.id, leaveTypeId: regular.id, entitledDays: 18 }],
    });
    check('saving a staffed shift reports the change', saveStaffed.body.changed.length === 1, saveStaffed.body);
    const staffedReload = (await admin.get('/api/leave-entitlements')).body;
    check(
      'the staffed shift keeps its new number',
      valueOf(staffedReload.rows, staffedShift.id, regular.id) === 18,
      staffedReload.rows,
    );
    const staffRow = staffedReload.rows.find(
      (row) => row.shiftId === staffedShift.id && row.leaveTypeId === regular.id,
    );
    check('the employees on that shift moved with it', staffRow.employees > 0, staffRow);

    // The value has to survive a restart, not just a reload.
    server.kill();
    await new Promise((resolve) => setTimeout(resolve, 600));
    const restarted = spawn(process.execPath, ['server.js'], {
      cwd: ROOT,
      env: { ...process.env, PORT: String(PORT), HRM_DB: DB_FILE },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    restarted.stdout.on('data', () => {});
    restarted.stderr.on('data', () => {});
    if (!(await waitForServer())) {
      console.error('Server did not restart:\n');
      restarted.kill();
      process.exit(1);
    }
    const again = new Client();
    await again.post('/api/auth/login', { email: 'admin@smarthrm.local', password: 'Admin@12345' });
    const afterRestart = (await again.get('/api/leave-entitlements')).body;
    check(
      'the numbers survive a restart',
      valueOf(afterRestart.rows, emptyShift, regular.id) === 12 &&
        valueOf(afterRestart.rows, emptyShift, casual.id) === 7 &&
        valueOf(afterRestart.rows, staffedShift.id, regular.id) === 18,
      afterRestart.rows,
    );

    const negative = await again.patch('/api/leave-entitlements', {
      year: afterRestart.year,
      entries: [{ shiftId: emptyShift, leaveTypeId: regular.id, entitledDays: -3 }],
    });
    check('a negative entitlement is refused', negative.status === 400, negative.body);

    const unknownShift = await again.patch('/api/leave-entitlements', {
      year: afterRestart.year,
      entries: [{ shiftId: 999999, leaveTypeId: regular.id, entitledDays: 5 }],
    });
    check('an unknown shift is refused', unknownShift.status === 400, unknownShift.body);

    const employee = new Client();
    await employee.post('/api/auth/login', { email: 'employee@smarthrm.local', password: 'Employee@12345' });
    const forbidden = await employee.patch('/api/leave-entitlements', {
      year: afterRestart.year,
      entries: [{ shiftId: emptyShift, leaveTypeId: regular.id, entitledDays: 30 }],
    });
    check('an employee cannot change entitlements', forbidden.status === 403, forbidden.body);

    restarted.kill();
  } finally {
    server.kill();
  }

  console.log('\n' + '─'.repeat(52));
  console.log(`\x1b[1mResult:\x1b[0m ${passed} passed, ${failed} failed`);
  if (failed) {
    console.error('\x1b[31mSome checks failed.\x1b[0m');
    process.exit(1);
  }
  console.log('\x1b[32mEvery shift can hold its own leave entitlement.\x1b[0m');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
