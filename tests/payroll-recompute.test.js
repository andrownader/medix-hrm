/**
 * Recomputing a draft run.
 *
 * A month is prepared, then a punch is corrected or a shift price is edited.
 * «احسب تاني» rebuilds the lines from today's records without deleting the month.
 * An approved or paid run is history and refuses.
 *
 * Run with: node tests/payroll-recompute.test.js
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const PORT = Number(process.env.TEST_PORT_RECOMPUTE || 4221);
const BASE = `http://127.0.0.1:${PORT}`;
const DB_FILE = process.env.TEST_DB_RECOMPUTE || path.join(ROOT, 'data', 'test-recompute.sqlite');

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
    console.log('\n\x1b[1mRecompute a draft run\x1b[0m');
    const owner = new Client();
    check('owner signs in', (await owner.post('/api/auth/login', {
      email: 'admin@smarthrm.local',
      password: 'Admin@12345',
    })).status === 200);

    const run = await owner.post('/api/payroll/runs', { year: 2026, month: 12 });
    check('a December run is prepared', run.status === 200, run.body);
    const runId = run.body.run.id;
    const first = await owner.get(`/api/payroll/runs/${runId}`);
    check('it has lines', first.body.lines.length > 0, first.body.lines.length);
    // A per-shift employee: on the monthly basis an extra day changes nothing,
    // so the recompute proof has to use someone paid by the shift.
    const firstLine = first.body.lines.find((line) => line.payBasis === 'per_shift') || first.body.lines[0];
    const firstNet = Number(firstLine.netAmount || 0);
    check('the test employee is paid by the shift', firstLine.payBasis === 'per_shift', firstLine.payBasis);

    // A corrected punch: a full present day on a date that carries no record yet.
    const employee = firstLine.employeeId;
    const db = new DatabaseSync(DB_FILE);
    const taken = new Set(
      db
        .prepare("SELECT work_date FROM attendance_records WHERE employee_id = ? AND work_date LIKE '2026-12-%'")
        .all(employee)
        .map((row) => row.work_date),
    );
    let freeDate = null;
    for (let day = 1; day <= 28; day += 1) {
      const candidate = `2026-12-${String(day).padStart(2, '0')}`;
      if (!taken.has(candidate)) {
        freeDate = candidate;
        break;
      }
    }
    check('there is a free day in the month to punch', Boolean(freeDate), [...taken]);
    db.prepare(
      `INSERT INTO attendance_records (employee_id, work_date, shift_id, check_in_at, check_out_at, status, approval_status, worked_minutes)
       VALUES (?, ?, 1, ?, ?, 'present', 'auto_approved', 420)`,
    ).run(employee, freeDate, `${freeDate}T06:00:00.000Z`, `${freeDate}T13:00:00.000Z`);
    db.close();

    const recomputed = await owner.post(`/api/payroll/runs/${runId}/recompute`, {});
    check('the owner can recompute a draft run', recomputed.status === 200, recomputed.body);
    check('it reports the same employees', recomputed.body.employees > 0, recomputed.body.employees);
    const second = await owner.get(`/api/payroll/runs/${runId}`);
    const secondLine = second.body.lines.find((line) => line.employeeId === employee);
    check('the corrected punch is now in the money', Number(secondLine.netAmount || 0) > firstNet, {
      before: firstNet,
      after: secondLine.netAmount,
    });
    check('no duplicate lines were left behind', second.body.lines.length === first.body.lines.length, {
      before: first.body.lines.length,
      after: second.body.lines.length,
    });

    // An edited shift price also lands on recompute.
    const beforePrice = Number(secondLine.shiftRate || 0);
    await owner.request('PATCH', `/api/employees/${employee}`, { shift_rate: beforePrice + 100, shift_ids: [1], shift_id: 1 });
    const repriced = await owner.post(`/api/payroll/runs/${runId}/recompute`, {});
    check('recomputing after a price edit works', repriced.status === 200, repriced.body);
    const third = await owner.get(`/api/payroll/runs/${runId}`);
    const thirdLine = third.body.lines.find((line) => line.employeeId === employee);
    check('the new price is the one that pays', Number(thirdLine.shiftRate || 0) === beforePrice + 100, {
      before: beforePrice,
      after: thirdLine.shiftRate,
    });

    // Approved months are history.
    await owner.post(`/api/payroll/runs/${runId}/approve`, {});
    const refused = await owner.post(`/api/payroll/runs/${runId}/recompute`, {});
    check('an approved run refuses recompute', refused.status === 409, refused.body);

    // HR is not payroll any more.
    const users = await owner.get('/api/users');
    const hrRow = users.body.items.find((user) => user.role === 'hr_manager');
    if (hrRow) {
      await owner.request('PATCH', `/api/users/${hrRow.id}`, { password: 'HrUser@12345' });
      const hr = new Client();
      await hr.post('/api/auth/login', { email: hrRow.email, password: 'HrUser@12345' });
      check('HR cannot recompute a run', (await hr.post(`/api/payroll/runs/${runId}/recompute`, {})).status === 403);
    }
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
