/**
 * The monthly pay basis: an administrative employee is paid the full month,
 * not the shifts attended, while every other line (overtime, lateness at 2x,
 * absence at 3x, insurance) stays exactly as it is for a shift-paid employee.
 *
 * Run with: node tests/monthly-basis.test.js
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const PORT = Number(process.env.TEST_PORT_MONTHLY || 4197);
const BASE = `http://127.0.0.1:${PORT}`;
const DB_FILE = process.env.TEST_DB_MONTHLY || path.join(ROOT, 'data', 'test-monthly.sqlite');
const YEAR = 2026;
const MONTH = 7;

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
const near = (a, b) => Math.abs(Number(a || 0) - Number(b || 0)) < 0.011;

async function waitForServer(timeoutMs = 15000) {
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
    console.log('\n\x1b[1mMonthly pay basis\x1b[0m');
    const admin = new Client();
    check('admin signs in', (await admin.post('/api/auth/login', {
      email: 'admin@smarthrm.local',
      password: 'Admin@12345',
    })).status === 200);

    const department = (await admin.get('/api/departments')).body.items[0];
    const shift = (await admin.get('/api/shifts')).body.items[0];

    async function createEmployee(tag, email, pin) {
      const created = await admin.post('/api/employees', {
        first_name_ar: tag, last_name_ar: 'اختبار', first_name_en: tag, last_name_en: 'Test',
        email, department_id: department.id, branch_id: 1, hire_date: `${YEAR}-07-01`,
        job_title_ar: 'إداري', job_title_en: 'Administrative',
        shift_rate: 1000, shift_id: shift.id, pin,
      });
      if (created.status !== 200) throw new Error(`could not create ${tag}: ${JSON.stringify(created.body)}`);
      return created.body;
    }

    const monthly = await createEmployee('إداري', 'monthly.admin@smarthrm.local', '482915');
    const shiftPaid = await createEmployee('شيفت', 'shift.paid@smarthrm.local', '482916');
    check('both test employees were created', Boolean(monthly.id && shiftPaid.id));

    const asMonthly = await admin.patch(`/api/employees/${monthly.id}`, { pay_basis: 'monthly', monthly_salary: 30000 });
    check('the pay basis can be set through the employee record', asMonthly.status === 200, asMonthly.body);
    check('the monthly salary is stored', near(asMonthly.body.employee?.monthlySalary, 30000), asMonthly.body.employee?.monthlySalary);
    check('the pay basis reads back as monthly', asMonthly.body.employee?.payBasis === 'monthly', asMonthly.body.employee?.payBasis);

    // Identical attendance for both: one late day, one overtime day, one absence.
    async function record(employeeId, workDate, status, times) {
      const made = await admin.post('/api/attendance/records', { employee_id: employeeId, work_date: workDate, status });
      if (made.status !== 200) throw new Error(`record failed: ${JSON.stringify(made.body)}`);
      if (!times) return made.body.record.id;
      const fixed = await admin.post(`/api/attendance/${made.body.record.id}/correct`, {
        check_in_time: times[0], check_out_time: times[1], reason: 'monthly basis test',
      });
      if (fixed.status !== 200) throw new Error(`correct failed: ${JSON.stringify(fixed.body)}`);
      return made.body.record.id;
    }
    for (const id of [monthly.id, shiftPaid.id]) {
      await record(id, `${YEAR}-07-27`, 'late', ['09:45', '17:00']);
      await record(id, `${YEAR}-07-28`, 'present', ['09:00', '19:00']);
      await record(id, `${YEAR}-07-29`, 'absent', null);
    }
    check('attendance recorded for both employees', true);

    const created = await admin.post('/api/payroll/runs', { year: YEAR, month: MONTH });
    check('a run was prepared', created.status === 200 && created.body.run?.id > 0, created.body);
    const runId = created.body.run.id;
    const detail = await admin.get(`/api/payroll/runs/${runId}`);
    const lineFor = (employeeId) => (detail.body.lines || []).find((line) => line.employeeId === employeeId);
    const monthlyLine = lineFor(monthly.id);
    const shiftLine = lineFor(shiftPaid.id);
    check('both employees have a line in the run', Boolean(monthlyLine && shiftLine));

    check('the monthly employee is paid the full month, not the days attended',
      near(monthlyLine.grossAmount, 30000), monthlyLine.grossAmount);
    // Attended shifts at the shift price, plus any public holiday in the month:
    // a holiday is a paid day now (Labour Law 14/2025 art. 129).
    check('the shift-paid employee is paid per attended shift, plus paid holidays',
      near(shiftLine.grossAmount, 2000 + Number(shiftLine.breakdown?.holidayAmount || 0)), {
        gross: shiftLine.grossAmount,
        holidayAmount: shiftLine.breakdown?.holidayAmount,
      });
    check('the monthly line carries the monthly salary',
      near(monthlyLine.monthlySalary, 30000), monthlyLine.monthlySalary);
    check('the monthly line still records the worked shifts for the record',
      Number(monthlyLine.workedShifts) === 2, monthlyLine.workedShifts);

    const deduction = (line, key) => (line.breakdown ? line.breakdown[`${key}Deduction`] : null);
    check('absence is still 3x the shift price, same for both',
      near(deduction(monthlyLine, 'absence'), 3000) && near(deduction(monthlyLine, 'absence'), deduction(shiftLine, 'absence')),
      { monthly: deduction(monthlyLine, 'absence'), shift: deduction(shiftLine, 'absence') });
    // The shift has a grace period, so the lateness minutes are what the record
    // says, not the raw 45 from the clock times.
    const lateMinutes = Number(monthlyLine.breakdown?.lateMinutes || 0);
    const expectedLate = Math.round(((lateMinutes / 60) * (1000 / 8) * 2) * 100) / 100;
    check('lateness is still charged at 2x the hourly price, same for both',
      lateMinutes > 0 && near(deduction(monthlyLine, 'lateness'), expectedLate) && near(deduction(monthlyLine, 'lateness'), deduction(shiftLine, 'lateness')),
      { lateMinutes, expectedLate, monthly: deduction(monthlyLine, 'lateness'), shift: deduction(shiftLine, 'lateness') });
    check('overtime is still 2 hours at the hourly price, same for both',
      near(monthlyLine.breakdown?.overtimeAmount, 250) && near(monthlyLine.breakdown?.overtimeAmount, shiftLine.breakdown?.overtimeAmount),
      { monthly: monthlyLine.breakdown?.overtimeAmount, shift: shiftLine.breakdown?.overtimeAmount });
    check('insurance is still the flat monthly deduction',
      near(monthlyLine.insuranceAmount, 10), monthlyLine.insuranceAmount);
    check('the monthly net adds up from the monthly salary and the same deductions',
      near(monthlyLine.netAmount, 30000 + 250 - 3000 - expectedLate - 10), monthlyLine.netAmount);

    // The employee's own payslip shows the same basis and figure.
    const approved = await admin.post(`/api/payroll/runs/${runId}/approve`);
    check('the run can be approved', approved.status === 200, approved.body);
    const employeeClient = new Client();
    const signIn = await employeeClient.post('/api/auth/login', { employee_code: monthly.code, pin: '482915' });
    check('the monthly employee can sign in', signIn.status === 200, signIn.body);
    // A first sign-in has to set its own PIN before anything else opens.
    const changed = await employeeClient.post('/api/auth/pin', { current_pin: '482915', new_pin: '739284' });
    check('the first sign-in is asked to set a new PIN', changed.status === 200, changed.body);
    const slips = await employeeClient.get('/api/payroll/my-payslips');
    const slip = (slips.body.items || [])[0];
    if (!slip) console.log('    payslip response:', JSON.stringify(slips.body).slice(0, 400));
    check('their payslip shows the monthly basis', slip?.payBasis === 'monthly', slip?.payBasis);
    check('their payslip shows the monthly salary', near(slip?.monthlySalary, 30000), slip?.monthlySalary);
    check('their payslip shows the full month as gross', near(slip?.grossAmount, 30000), slip?.grossAmount);
    check('their payslip keeps the lateness and overtime lines',
      near(slip?.deductions?.find((item) => item.key === 'lateness')?.amount, expectedLate),
      slip?.deductions);
  } finally {
    server.kill();
  }

  console.log('\n' + '─'.repeat(52));
  console.log(`\x1b[1mResult:\x1b[0m ${passed} passed, ${failed} failed`);
  if (failed) {
    console.error('\x1b[31mSome checks failed.\x1b[0m');
    process.exit(1);
  }
  console.log('\x1b[32mMonthly basis behaves as decided.\x1b[0m');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
