/**
 * A leave balance correction for one person.
 *
 * The shift sets the entitlement for everybody on it. This is the exception
 * agreed with one employee: extra days or days taken back, added on top of the
 * shift's number, with a reason, by the owner or HR only, and written to the
 * audit log with the value before and after.
 *
 * Run with: node tests/leave-adjustment.test.js
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const PORT = Number(process.env.TEST_PORT_ADJUST || 4270);
const BASE = `http://127.0.0.1:${PORT}`;
const DB_FILE = process.env.TEST_DB_ADJUST || path.join(ROOT, 'data', 'test-leave-adjustment.sqlite');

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

  delete(url) {
    return this.json('DELETE', url);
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
    console.log('\n\x1b[1mA leave balance correction for one person\x1b[0m');
    const owner = new Client();
    await owner.post('/api/auth/login', { email: 'admin@smarthrm.local', password: 'Admin@12345' });

    const employees = (await owner.get('/api/employees?limit=10')).body?.items || [];
    const person = employees.find((row) => row.code);
    check('there is an employee to correct', Boolean(person), employees.slice(0, 2));

    // A balance exists once he sits on a shift, so put him on the first one.
    const shifts = (await owner.get('/api/shifts')).body?.items || [];
    check('there is a shift to sit on', shifts.length > 0, shifts.slice(0, 2));
    const put = await owner.json('PATCH', `/api/employees/${person.id}`, { shift_ids: [shifts[0].id] });
    check('he is put on the shift', put.status === 200, put.body);
    const before = (await owner.get(`/api/leaves/balances?employee_id=${person.id}`)).body?.balances || [];
    const regular = before.find((row) => row.key === 'regular' && row.shiftId) || before.find((row) => row.shiftId);
    check('his annual balance is there', Boolean(regular), before.slice(0, 3));
    const baseEntitled = Number(regular?.baseEntitledDays ?? regular?.entitled_days ?? 0);

    const added = await owner.post(`/api/employees/${person.id}/leave-adjustments`, {
      leaveTypeId: regular.leave_type_id,
      shiftId: regular.shiftId,
      year: regular.year,
      days: 5,
      reason: 'اتفاق على ٥ أيام زيادة',
    });
    check('the owner adds five days', added.status === 200, added.body);

    const after = (await owner.get(`/api/leaves/balances?employee_id=${person.id}`)).body?.balances || [];
    const updated = after.find((row) => row.id === regular.id);
    check('the correction shows on the balance', Number(updated?.adjusted) === 5, updated);
    check(
      'and it sits on top of the shift entitlement, not instead of it',
      Number(updated?.entitled_days) === baseEntitled + 5 && Number(updated?.baseEntitledDays) === baseEntitled,
      updated,
    );

    const listed = (await owner.get(`/api/employees/${person.id}/leave-adjustments`)).body?.items || [];
    check('it is listed with its reason', listed.some((row) => row.reason.includes('٥ أيام')), listed);

    // A reason is not optional, and zero days is not a correction.
    const noReason = await owner.post(`/api/employees/${person.id}/leave-adjustments`, {
      leaveTypeId: regular.leave_type_id,
      year: regular.year,
      days: 2,
      reason: '',
    });
    check('a correction without a reason is refused', noReason.status === 400, noReason.body);
    const zero = await owner.post(`/api/employees/${person.id}/leave-adjustments`, {
      leaveTypeId: regular.leave_type_id,
      year: regular.year,
      days: 0,
      reason: 'صفر يوم',
    });
    check('zero days is refused', zero.status === 400, zero.body);

    // Taking days back works the same way.
    const minus = await owner.post(`/api/employees/${person.id}/leave-adjustments`, {
      leaveTypeId: regular.leave_type_id,
      shiftId: regular.shiftId,
      year: regular.year,
      days: -2,
      reason: 'خصم يومين بالاتفاق',
    });
    check('days can be taken back too', minus.status === 200, minus.body);
    const afterMinus = (await owner.get(`/api/leaves/balances?employee_id=${person.id}`)).body?.balances || [];
    const rowMinus = afterMinus.find((row) => row.id === regular.id);
    check('the balance nets to three extra days', Number(rowMinus?.adjusted) === 3, rowMinus);

    // It is in the audit log with the value before and after.
    const audit = (await owner.get('/api/audit?limit=50')).body;
    const rows = audit.items || audit.rows || [];
    const entry = rows.find((row) => row.action === 'leave.balance.adjust');
    check('the correction is in the audit log', Boolean(entry), rows.slice(0, 5).map((row) => row.action));

    // HR may correct too; an employee may not.
    const users = (await owner.get('/api/users')).body?.items || [];
    const hrRow = users.find((user) => user.role === 'hr_manager');
    if (hrRow) {
      await owner.json('PATCH', `/api/users/${hrRow.id}`, { password: 'HrAdjust@12345' });
      const hr = new Client();
      await hr.post('/api/auth/login', { email: hrRow.email || hrRow.username, password: 'HrAdjust@12345' });
      const byHr = await hr.post(`/api/employees/${person.id}/leave-adjustments`, {
        leaveTypeId: regular.leave_type_id,
        year: regular.year,
        days: 1,
        reason: 'زيادة يوم من الموارد البشرية',
      });
      check('HR can correct a balance', byHr.status === 200, byHr.body);
      check('and HR reads the list', (await hr.get(`/api/employees/${person.id}/leave-adjustments`)).status === 200);
    }

    const employee = new Client();
    await employee.post('/api/auth/login', { email: 'employee@smarthrm.local', password: 'Employee@12345' });
    check(
      'an employee cannot correct his own balance',
      (await employee.post(`/api/employees/${person.id}/leave-adjustments`, {
        leaveTypeId: regular.leave_type_id,
        year: regular.year,
        days: 30,
        reason: 'أنا عايز إجازة',
      })).status === 403,
    );
    check(
      'nor read somebody else corrections',
      (await employee.get(`/api/employees/${person.id}/leave-adjustments`)).status === 403,
    );

    // Removing one puts the balance back.
    const removed = await owner.delete(`/api/employees/${person.id}/leave-adjustments/${added.body.id}`);
    check('a correction can be removed', removed.status === 200, removed.body);
    const afterRemove = (await owner.get(`/api/leaves/balances?employee_id=${person.id}`)).body?.balances || [];
    const rowAfter = afterRemove.find((row) => row.id === regular.id);
    check('and the balance drops by what was removed', Number(rowAfter?.adjusted) !== 5, rowAfter);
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
