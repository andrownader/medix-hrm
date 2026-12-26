/**
 * Public holidays: the calendar, and the money rule behind it.
 *
 * A holiday is a closed day. It must never reach payroll as an absence (an
 * absence costs three shifts) and it must not be counted as an absence in the
 * attendance reports either.
 *
 * Run with: node tests/holidays.test.js
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const PORT = Number(process.env.TEST_PORT_HOLIDAYS || 4217);
const BASE = `http://127.0.0.1:${PORT}`;
const DB_FILE = process.env.TEST_DB_HOLIDAYS || path.join(ROOT, 'data', 'test-holidays.sqlite');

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

  delete(url) {
    return this.request('DELETE', url);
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
    console.log('\n\x1b[1mPublic holidays\x1b[0m');
    const owner = new Client();
    check('owner signs in', (await owner.post('/api/auth/login', {
      email: 'admin@smarthrm.local',
      password: 'Admin@12345',
    })).status === 200);

    const list = await owner.get('/api/holidays');
    check('the calendar is not empty on a fresh install', list.status === 200 && list.body.items.length >= 7, list.body.count);
    check('and it carries the fixed national days', list.body.items.some((item) => item.nameAr.includes('عيد العمال')), list.body.items.map((i) => i.nameAr));

    const added = await owner.post('/api/holidays', {
      date: '2026-03-20',
      name_ar: 'عيد الفطر',
      name_en: 'Eid al-Fitr',
    });
    check('the owner can add a holiday', added.status === 200, added.body);
    const duplicate = await owner.post('/api/holidays', {
      date: '2026-03-20',
      name_ar: 'عيد الفطر',
      name_en: 'Eid al-Fitr',
    });
    check('the same date cannot be added twice', duplicate.status === 409, duplicate.body);

    // An employee, an absence on a holiday, and the money rule behind it.
    const employees = await owner.get('/api/employees?limit=5');
    const employee = employees.body.items[0];
    check('there is an employee to test with', Boolean(employee));

    const holidayDate = '2026-03-20';
    const normalDate = '2026-03-21';
    // There is no "record an absence" endpoint, so the two days go straight into
    // the database the way a missed punch leaves them.
    const db = new DatabaseSync(DB_FILE);
    const insert = db.prepare(
      `INSERT INTO attendance_records (employee_id, work_date, shift_id, status, approval_status)
       VALUES (?, ?, ?, 'absent', 'auto_approved')`,
    );
    insert.run(employee.id, holidayDate, employee.shiftId || 1);
    insert.run(employee.id, normalDate, employee.shiftId || 1);
    db.close();
    check('two absence days are recorded, one of them on a holiday', true);

    const run = await owner.post('/api/payroll/runs', { year: 2026, month: 3 });
    check('a March run is prepared', run.status === 200, run.body);
    const detail = await owner.get(`/api/payroll/runs/${run.body.run.id}`);
    const line = detail.body.lines.find((row) => row.employeeId === employee.id);
    check('the absence count leaves the holiday out', Number(line?.absentShifts) === 1, {
      absentShifts: line?.absentShifts,
    });
    const rate = Number(line?.shiftRate || 0);
    check('so only the real absence is charged, at three shifts', Math.abs(Number(line?.breakdown?.absenceDeduction || 0) - rate * 3) < 0.011, {
      deduction: line?.breakdown?.absenceDeduction,
      rate,
    });

    const monthly = await owner.get('/api/reports/monthly?from=2026-03-01&to=2026-03-31');
    const monthRow = monthly.body.rows.find((row) => row.employeeCode === employee.code);
    check('the monthly report counts one absence, not two', Number(monthRow?.absent) === 1, monthRow?.absent);

    const daily = await owner.get('/api/reports/daily?from=2026-03-01&to=2026-03-31');
    const dailySummary = daily.body.summary.find((item) => item.labelEn === 'Absent');
    check('the daily report summary skips the holiday too', Number(dailySummary?.value) === 1, dailySummary);

    // A holiday is PAID, not skipped: the per-shift employee earns that day at
    // their own price, without attending, and the monthly employee is untouched.
    const lineAfter = (await owner.get(`/api/payroll/runs/${run.body.run.id}`)).body.lines
      .find((row) => row.employeeId === employee.id);
    check('the holiday pays a per-shift employee', Math.abs(Number(lineAfter?.breakdown?.holidayAmount || 0) - rate) < 0.011, {
      holidayAmount: lineAfter?.breakdown?.holidayAmount,
      rate,
    });
    check('and it is one paid holiday day', (lineAfter?.breakdown?.holidayPay || []).length === 1, lineAfter?.breakdown?.holidayPay);
    check('the holiday day is not counted as absence', Number(lineAfter?.absentShifts) === 1, lineAfter?.absentShifts);
    check('nor as an attended or leave day', Number(lineAfter?.paidShifts) === Number(lineAfter?.workedShifts) + Number(lineAfter?.leaveShifts), {
      paidShifts: lineAfter?.paidShifts,
      worked: lineAfter?.workedShifts,
      leave: lineAfter?.leaveShifts,
    });

    // A worked holiday pays double.
    const db2 = new DatabaseSync(DB_FILE);
    db2.prepare(
      `INSERT OR REPLACE INTO attendance_records (employee_id, work_date, shift_id, check_in_at, check_out_at, status, approval_status, worked_minutes)
       VALUES (?, ?, ?, ?, ?, 'present', 'auto_approved', 420)`,
    ).run(employee.id, holidayDate, employee.shiftId || 1, `${holidayDate}T06:00:00.000Z`, `${holidayDate}T13:00:00.000Z`);
    db2.close();
    await owner.post(`/api/payroll/runs/${run.body.run.id}/recompute`, {});
    const workedHoliday = (await owner.get(`/api/payroll/runs/${run.body.run.id}`)).body.lines
      .find((row) => row.employeeId === employee.id);
    check('a worked holiday pays double', Math.abs(Number(workedHoliday?.breakdown?.holidayAmount || 0) - rate * 2) < 0.011, {
      holidayAmount: workedHoliday?.breakdown?.holidayAmount,
      rate,
    });

    // The same substitute rule on the per-shift path: worked, but a day off
    // filed instead, so the day stays single.
    const dbSub = new DatabaseSync(DB_FILE);
    dbSub.prepare('UPDATE attendance_records SET holiday_substitute = 1 WHERE employee_id = ? AND work_date = ?').run(
      employee.id,
      holidayDate,
    );
    dbSub.close();
    await owner.post(`/api/payroll/runs/${run.body.run.id}/recompute`, {});
    const shiftSubstitute = (await owner.get(`/api/payroll/runs/${run.body.run.id}`)).body.lines
      .find((row) => row.employeeId === employee.id);
    check('a per-shift substitute day off pays the single day, not double', Math.abs(Number(shiftSubstitute?.breakdown?.holidayAmount || 0) - rate) < 0.011, {
      holidayAmount: shiftSubstitute?.breakdown?.holidayAmount,
      rate,
    });
    const dbBack = new DatabaseSync(DB_FILE);
    dbBack.prepare('UPDATE attendance_records SET holiday_substitute = 0 WHERE employee_id = ? AND work_date = ?').run(
      employee.id,
      holidayDate,
    );
    dbBack.close();

    // A monthly-basis employee is unaffected by the holiday.
    const monthlyEmployee = (await owner.get('/api/employees?limit=50')).body.items
      .find((row) => row.payBasis === 'monthly');
    if (monthlyEmployee) {
      const monthlyLine = (await owner.get(`/api/payroll/runs/${run.body.run.id}`)).body.lines
        .find((row) => row.employeeId === monthlyEmployee.id);
      check('a monthly employee gets nothing extra for the holiday', Number(monthlyLine?.breakdown?.holidayAmount || 0) === 0, monthlyLine?.breakdown?.holidayAmount);
    }

    // A monthly employee who WORKS the holiday: decree 294/2025 art. 2 has no
    // monthly exception, so they earn one extra day's wage - their salary over
    // the same 30-day divisor payroll uses, added once.
    // The seeded data has nobody on a monthly salary, so one is created here:
    // 30,000 a month, which makes the arithmetic easy to check by eye.
    const departments = await owner.get('/api/departments');
    const department = (departments.body.items || [])[0];
    const shifts = await owner.get('/api/shifts');
    const shiftForMonthly = (shifts.body.items || [])[0];
    const createdMonthly = await owner.post('/api/employees', {
      first_name_ar: 'شهري',
      last_name_ar: 'اختبار',
      first_name_en: 'Monthly',
      last_name_en: 'Test',
      email: 'monthly.holiday@smarthrm.local',
      department_id: department?.id,
      branch_id: 1,
      hire_date: '2026-01-01',
      pay_basis: 'monthly',
      monthly_salary: 30000,
      shift_rate: 900,
      shift_id: shiftForMonthly?.id,
    });
    check('a monthly employee is created for the case', createdMonthly.status === 200 && Number(createdMonthly.body.id) > 0, createdMonthly.body);
    const monthlyPerson = createdMonthly.status === 200
      ? { id: createdMonthly.body.id, shiftId: shiftForMonthly?.id }
      : null;
    if (monthlyPerson) {
      const db3 = new DatabaseSync(DB_FILE);
      db3.prepare('UPDATE employees SET monthly_salary = 30000 WHERE id = ?').run(monthlyPerson.id);
      db3.prepare(
        `INSERT OR REPLACE INTO attendance_records
           (employee_id, work_date, shift_id, check_in_at, check_out_at, status, approval_status, worked_minutes, holiday_substitute)
         VALUES (?, ?, ?, ?, ?, 'present', 'auto_approved', 420, 0)`,
      ).run(
        monthlyPerson.id,
        holidayDate,
        monthlyPerson.shiftId || 1,
        `${holidayDate}T06:00:00.000Z`,
        `${holidayDate}T13:00:00.000Z`,
      );
      db3.close();
      await owner.post(`/api/payroll/runs/${run.body.run.id}/recompute`, {});
      const monthlyLine = (await owner.get(`/api/payroll/runs/${run.body.run.id}`)).body.lines
        .find((row) => row.employeeId === monthlyPerson.id);
      const breakdown = monthlyLine?.breakdown || {};
      check('a monthly employee who works the holiday earns one extra day', Math.abs(Number(breakdown.holidayAmount || 0) - 1000) < 0.011, {
        holidayAmount: breakdown.holidayAmount,
        salary: breakdown.monthlySalary,
        dayRate: breakdown.holidayDayRate,
      });
      check('the extra day is the salary over 30, spelled out on the line', Math.abs(Number(breakdown.holidayDayRate || 0) - 1000) < 0.011, breakdown.holidayDayRate);
      check('and the month is the salary plus that one day', Math.abs(Number(breakdown.gross || 0) - 31000) < 0.011, {
        gross: breakdown.gross,
        salary: breakdown.monthlySalary,
      });
      check('not a second full day on top', Number(breakdown.holidayAmount || 0) < 2000, breakdown.holidayAmount);

      // The substitute path: worked, but a day off filed instead, so no money.
      const db4 = new DatabaseSync(DB_FILE);
      db4.prepare('UPDATE attendance_records SET holiday_substitute = 1 WHERE employee_id = ? AND work_date = ?').run(
        monthlyPerson.id,
        holidayDate,
      );
      db4.close();
      await owner.post(`/api/payroll/runs/${run.body.run.id}/recompute`, {});
      const substituteLine = (await owner.get(`/api/payroll/runs/${run.body.run.id}`)).body.lines
        .find((row) => row.employeeId === monthlyPerson.id);
      check('a substitute day off pays the monthly employee nothing extra', Number(substituteLine?.breakdown?.holidayAmount || 0) === 0, substituteLine?.breakdown?.holidayAmount);
      check('and the substitute is recorded on the line', Number(substituteLine?.breakdown?.holidaySubstituteDays || 0) === 1 || (substituteLine?.breakdown?.holidayPay || []).some((day) => day.substitute), substituteLine?.breakdown?.holidayPay);
      check('the month stays the plain salary', Math.abs(Number(substituteLine?.breakdown?.gross || 0) - 30000) < 0.011, substituteLine?.breakdown?.gross);

      // Back to no work at all: still nothing, the day was never lost.
      const db5 = new DatabaseSync(DB_FILE);
      db5.prepare('DELETE FROM attendance_records WHERE employee_id = ? AND work_date = ?').run(monthlyPerson.id, holidayDate);
      db5.close();
      await owner.post(`/api/payroll/runs/${run.body.run.id}/recompute`, {});
      const idleLine = (await owner.get(`/api/payroll/runs/${run.body.run.id}`)).body.lines
        .find((row) => row.employeeId === monthlyPerson.id);
      check('a monthly employee who does not work the holiday gets nothing extra', Number(idleLine?.breakdown?.holidayAmount || 0) === 0, idleLine?.breakdown?.holidayAmount);
      check('and is paid the plain month', Math.abs(Number(idleLine?.breakdown?.gross || 0) - 30000) < 0.011, idleLine?.breakdown?.gross);
    }

    const removed = await owner.delete(`/api/holidays/${added.body.holiday.id}`);
    check('the owner can remove a holiday', removed.status === 200, removed.body);
    const afterRemoval = await owner.get('/api/holidays');
    check('and it is gone from the calendar', !afterRemoval.body.items.some((item) => item.date === holidayDate));

    // An employee cannot edit the calendar.
    const employeeClient = new Client();
    check('employee signs in', (await employeeClient.post('/api/auth/login', {
      email: 'employee@smarthrm.local',
      password: 'Employee@12345',
    })).status === 200);
    check('an employee cannot add a holiday', (await employeeClient.post('/api/holidays', {
      date: '2026-12-31', name_ar: 'اختبار', name_en: 'test',
    })).status === 403);
    check('an employee cannot delete one', (await employeeClient.delete(`/api/holidays/${list.body.items[0].id}`)).status === 403);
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
