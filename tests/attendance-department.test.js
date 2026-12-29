/**
 * A person who works in two departments.
 *
 * What this proves, end to end against a running server:
 *   * the department is stored per shift, next to its price, and comes back on
 *     the employee record;
 *   * a record written by hand (the HR path, not a punch) carries the department
 *     of the shift it names, not the employee's home department;
 *   * the payroll report has a department column and fills it from the run.
 *
 * Run with: node tests/attendance-department.test.js
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const PORT = Number(process.env.TEST_PORT_ATTDEPT || 4272);
const BASE = `http://127.0.0.1:${PORT}`;
const DB_FILE = process.env.TEST_DB_ATTDEPT || path.join(ROOT, 'data', 'test-attendance-department.sqlite');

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

  try {
    console.log('\n\x1b[1mA person who works in two departments\x1b[0m');
    const owner = new Client();
    check(
      'the owner signs in',
      (await owner.post('/api/auth/login', { email: 'admin@smarthrm.local', password: 'Admin@12345' })).status === 200,
    );

    const employees = (await owner.get('/api/employees?limit=60')).body.items || [];
    const employee = employees.find((row) => row.id && row.departmentId);
    const shifts = (await owner.get('/api/shifts')).body.items || [];
    const departments = (await owner.get('/api/departments')).body.items || [];
    check('there are employees, shifts and departments to work with', Boolean(employee) && shifts.length >= 2 && departments.length >= 2, {
      employee: employee?.id,
      shifts: shifts.length,
      departments: departments.length,
    });

    const [shiftA, shiftB] = shifts;
    // Two departments that are not the employee's own, so a fallback would show.
    const others = departments.filter((row) => Number(row.id) !== Number(employee.departmentId));
    const [deptA, deptB] = others.length >= 2 ? others : departments;
    check('two different departments are available', Number(deptA.id) !== Number(deptB.id), [deptA.id, deptB.id]);

    const saved = await owner.patch(`/api/employees/${employee.id}`, {
      shift_ids: [shiftA.id, shiftB.id],
      shift_rates: { [shiftA.id]: 100, [shiftB.id]: 200 },
      shift_departments: { [shiftA.id]: deptA.id, [shiftB.id]: deptB.id },
    });
    check('the employee saves with a department on each shift', saved.status === 200, saved.body);

    const detail = (await owner.get(`/api/employees/${employee.id}`)).body;
    const record = detail.employee || detail;
    const rateRows = record.shiftRates || [];
    const rowA = rateRows.find((row) => Number(row.shiftId) === Number(shiftA.id));
    const rowB = rateRows.find((row) => Number(row.shiftId) === Number(shiftB.id));
    check(
      'shift A keeps its own department',
      Number(rowA?.departmentId) === Number(deptA.id),
      rowA,
    );
    check(
      'shift B keeps a different one',
      Number(rowB?.departmentId) === Number(deptB.id),
      rowB,
    );

    // The manual path: HR writes a day against shift B, not a punch.
    const madeB = await owner.post('/api/attendance/records', {
      employee_id: employee.id,
      work_date: '2026-12-10',
      shift_id: shiftB.id,
      status: 'present',
    });
    check('HR can write a day on shift B by hand', madeB.status === 200, madeB.body);
    check(
      'and the record carries shift B\'s department, not the employee\'s',
      Number(madeB.body?.record?.departmentId) === Number(deptB.id),
      madeB.body?.record,
    );

    const madeA = await owner.post('/api/attendance/records', {
      employee_id: employee.id,
      work_date: '2026-12-11',
      shift_id: shiftA.id,
      status: 'present',
    });
    check(
      'a day on shift A carries shift A\'s department',
      Number(madeA.body?.record?.departmentId) === Number(deptA.id),
      madeA.body?.record,
    );

    // A shift with no department of its own falls back to the employee's.
    await owner.patch(`/api/employees/${employee.id}`, { shift_departments: { [shiftA.id]: null } });
    const madeFallback = await owner.post('/api/attendance/records', {
      employee_id: employee.id,
      work_date: '2026-12-12',
      shift_id: shiftA.id,
      status: 'present',
    });
    check(
      'a shift with no department falls back to the employee\'s own',
      Number(madeFallback.body?.record?.departmentId) === Number(employee.departmentId),
      { record: madeFallback.body?.record?.departmentId, home: employee.departmentId },
    );

    // The payroll report has the department column and fills it.
    const report = (await owner.get('/api/reports/payroll?year=2026&month=11')).body;
    const keys = (report.columns || []).map((column) => column.key);
    check('the payroll report has a department column', keys.includes('department'), keys);
    const run = await owner.post('/api/payroll/runs', { year: 2026, month: 11 });
    if (run.status === 200) {
      const runId = run.body.run.id;
      await owner.post(`/api/payroll/runs/${runId}/approve`, {});
      const filled = (await owner.get('/api/reports/payroll?year=2026&month=11')).body;
      const withDepartment = (filled.rows || []).filter((row) => row.department);
      check(
        'every payroll line says which department it was earned in',
        filled.rows?.length > 0 && withDepartment.length === filled.rows.length,
        { rows: filled.rows?.length, withDepartment: withDepartment.length },
      );
    }
  } finally {
    server.kill();
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed) process.exit(1);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
