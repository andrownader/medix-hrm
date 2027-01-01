/**
 * A department carries all three shifts, each with its own open/closed state and
 * its own manager. A closed shift refuses attendance; a single-manager department
 * keeps working as one manager for the unit.
 *
 * Run with: node tests/department-shifts.test.js
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const PORT = Number(process.env.TEST_PORT_DEPTSHIFT || 4203);
const BASE = `http://127.0.0.1:${PORT}`;
const DB_FILE = process.env.TEST_DB_DEPTSHIFT || path.join(ROOT, 'data', 'test-department-shifts.sqlite');

let passed = 0;
let failed = 0;
function check(name, condition, detail) {
  if (condition) {
    passed += 1;
    console.log(`  \x1b[32m✓\x1b[0m ${name}`);
  } else {
    failed += 1;
    console.log(`  \x1b[31m✗\x1b[0m ${name}${detail ? ` — ${JSON.stringify(detail).slice(0, 500)}` : ''}`);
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
    console.log('\n\x1b[1mDepartment shifts\x1b[0m');
    const admin = new Client();
    check('admin signs in', (await admin.post('/api/auth/login', {
      email: 'admin@smarthrm.local',
      password: 'Admin@12345',
    })).status === 200);

    const shifts = (await admin.get('/api/shifts')).body.items;
    const departments = (await admin.get('/api/departments')).body.items;
    check('the seed has three shifts', shifts.length >= 3, shifts.map((s) => s.code));

    const everyDepartmentHasThree = departments.every((row) => (row.shiftRows || []).length >= 3);
    check('every department carries all its shifts', everyDepartmentHasThree, departments.map((row) => (row.shiftRows || []).length));

    // A department with one manager shows no manager on a shift: one answer only.
    check(
      'a department with one manager shows him once, and nobody on its shifts',
      departments.every((row) => row.managerScope === 'department' && row.manager && row.shiftRows.every((shiftRow) => !shiftRow.manager)),
      departments.slice(0, 2),
    );

    // A fresh department starts with three open shifts.
    const created = await admin.post('/api/departments', {
      name_ar: 'قسم اختبار الشفتات',
      name_en: 'Shift test unit',
      branch_id: 1,
      manager_scope: 'shift',
    });
    check('a department can be created', created.status === 200, created.body);
    const departmentId = created.body.id ?? created.body.departmentId;
    const list = (await admin.get('/api/departments')).body.items;
    const mine = list.find((row) => Number(row.id) === Number(departmentId));
    check('the new department has three shift rows', (mine?.shiftRows || []).length === 3, mine?.shiftRows);
    check('they all start open', (mine?.shiftRows || []).every((row) => row.isOpen === true), mine?.shiftRows);

    // Close one shift for that department.
    const closed = await admin.patch(`/api/departments/${departmentId}`, {
      shifts: [{ shift_id: shifts[0].id, is_open: false }],
    });
    check('a shift can be closed for one department', closed.status === 200, closed.body);
    const afterClose = (await admin.get('/api/departments')).body.items.find((row) => Number(row.id) === Number(departmentId));
    const closedRow = (afterClose?.shiftRows || []).find((row) => Number(row.shiftId) === Number(shifts[0].id));
    check('the closed state reads back', closedRow?.isOpen === false, closedRow);

    // An employee on that shift in that department cannot record attendance.
    const employee = await admin.post('/api/employees', {
      first_name_ar: 'موظف', last_name_ar: 'الشفت المقفول', first_name_en: 'Closed', last_name_en: 'Shift',
      email: 'deptshift.closed@smarthrm.local', department_id: departmentId, branch_id: 1,
      hire_date: '2027-01-01', shift_id: shifts[0].id, shift_rate: 500,
    });
    check('the employee was created', employee.status === 200, employee.body);
    const employeeId = employee.body.id;

    const refusedManual = await admin.post('/api/attendance/records', {
      employee_id: employeeId, work_date: '2027-02-02', status: 'present', shift_id: shifts[0].id,
    });
    check('a closed shift refuses a manual record', refusedManual.status === 409, refusedManual.body);
    check(
      'the refusal says the shift is closed in Arabic',
      /مقفول/.test(refusedManual.body?.error?.message || ''),
      refusedManual.body?.error?.message,
    );

    // The seeded employee account, on a seeded department whose shift we close.
    const asEmployee = new Client();
    const login = await asEmployee.post('/api/auth/login', { email: 'employee@smarthrm.local', password: 'Employee@12345' });
    check('the employee can sign in', login.status === 200, login.body);
    const today = (await asEmployee.get('/api/attendance/today')).body;
    const employeeRecord = (await admin.get(`/api/employees/${today.employee.id}`)).body.employee;
    const theirDepartment = { id: employeeRecord.departmentId };
    const theirShift = employeeRecord.shiftId || today.shift.id;
    await admin.patch(`/api/departments/${theirDepartment?.id ?? departmentId}`, {
      shifts: [{ shift_id: theirShift, is_open: false }],
    });
    const refusedCheckIn = await asEmployee.post('/api/attendance/check-in', {
      method: 'gps', latitude: 30.0838733, longitude: 31.2827204, accuracy: 10, shift_id: theirShift,
    });
    check('a closed shift refuses a check-in', refusedCheckIn.status === 409, refusedCheckIn.body);
    check(
      'and says so in Arabic',
      /مقفول/.test(refusedCheckIn.body?.error?.message || ''),
      refusedCheckIn.body?.error?.message,
    );
    await admin.patch(`/api/departments/${theirDepartment?.id ?? departmentId}`, {
      shifts: [{ shift_id: theirShift, is_open: true }],
    });

    // Reopen it: the same record goes through.
    await admin.patch(`/api/departments/${departmentId}`, {
      shifts: [{ shift_id: shifts[0].id, is_open: true }],
    });
    const accepted = await admin.post('/api/attendance/records', {
      employee_id: employeeId, work_date: '2027-02-02', status: 'present', shift_id: shifts[0].id,
    });
    check('an open shift accepts the record again', accepted.status === 200, accepted.body);

    // A chemists' department takes its manager from the shift, and shows him.
    const chemists = (await admin.get('/api/departments')).body.items.find((row) => Number(row.id) === Number(departmentId));
    const shiftsNow = (await admin.get('/api/shifts')).body.items;
    check(
      'a department managed by shift shows the shift\'s own manager on each shift',
      chemists.shiftRows.every((row) => (row.manager?.id ?? null) === (shiftsNow.find((shift) => shift.id === row.shiftId)?.managerEmployeeId ?? null)),
      chemists.shiftRows,
    );
    const second = await admin.patch(`/api/departments/${departmentId}`, { shifts: [{ shift_id: shifts[1].id, manager_employee_id: 2 }] });
    check('and refuses a second answer of its own', second.status === 400, second.body);

    // A manager can be set per department per shift, without touching the shift.
    const managerEmployee = (await admin.get('/api/employees?limit=5')).body.items[0];
    const setManager = await admin.patch(`/api/departments/${departmentId}`, {
      manager_scope: 'department_shift',
      shifts: [{ shift_id: shifts[1].id, manager_employee_id: managerEmployee.id }],
    });
    check('a shift manager can be set on the department', setManager.status === 200, setManager.body);
    const withManager = (await admin.get('/api/departments')).body.items.find((row) => Number(row.id) === Number(departmentId));
    const managed = (withManager?.shiftRows || []).find((row) => Number(row.shiftId) === Number(shifts[1].id));
    check('that manager reads back on the shift row', managed?.manager?.id === managerEmployee.id, managed);
    const shiftItself = (await admin.get('/api/shifts')).body.items.find((row) => row.id === shifts[1].id);
    check(
      'the shift itself was not changed by a department manager',
      shiftItself?.managerEmployeeId !== managerEmployee.id,
      shiftItself,
    );

    // Single-manager departments still read as one manager for the unit.
    const single = await admin.patch(`/api/departments/${departmentId}`, {
      manager_scope: 'department',
      manager_employee_id: managerEmployee.id,
    });
    check('a department can be switched to one manager', single.status === 200, single.body);
    const singleRow = (await admin.get('/api/departments')).body.items.find((row) => Number(row.id) === Number(departmentId));
    check('it reads back as one manager for the unit', singleRow?.managerScope === 'department' && singleRow?.manager?.id === managerEmployee.id, singleRow);
    check('and it still carries its three shifts', (singleRow?.shiftRows || []).length === 3, singleRow?.shiftRows);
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
