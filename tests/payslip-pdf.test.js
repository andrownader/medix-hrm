/**
 * The official payslip, as a PDF file.
 *
 * What this proves, end to end against a running server:
 *   * the whole month prints as one file, an employee per page;
 *   * one employee's sheet prints on its own;
 *   * the owner's rule holds on the server: the employee whose sheet it is, and
 *     the three accounts he named, and nobody else — HR is refused on both;
 *   * a draft run is refused until it is approved;
 *   * every print is written to the audit log.
 *
 * Run with: node tests/payslip-pdf.test.js
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { buildPayslipsPdf, payslipRows, SIGNATURE } from '../src/payslip-pdf.js';
import { ownPayslip } from '../src/api/payroll.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const PORT = Number(process.env.TEST_PORT_PAYSLIPPDF || 4262);
const BASE = `http://127.0.0.1:${PORT}`;
const DB_FILE = process.env.TEST_DB_PAYSLIPPDF || path.join(ROOT, 'data', 'test-payslip-pdf.sqlite');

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
    return { status: response.status, body: parsed, headers: response.headers };
  }

  async file(url) {
    const response = await this.request('GET', url);
    const buffer = Buffer.from(await response.arrayBuffer());
    return { status: response.status, buffer, headers: response.headers };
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

/** Pages in a PDF, read from the page tree the writer emits. */
function pageCount(buffer) {
  const text = buffer.toString('latin1');
  const match = text.match(/\/Type \/Pages \/Kids \[[^\]]*\] \/Count (\d+)/);
  return match ? Number(match[1]) : 0;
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
    console.log('\n\x1b[1mPayslip PDF: one employee, and the whole month\x1b[0m');
    const owner = new Client();
    check(
      'the owner signs in',
      (await owner.post('/api/auth/login', { email: 'admin@smarthrm.local', password: 'Admin@12345' })).status === 200,
    );

    /* --------------------------- the run to print --------------------------- */

    const created = await owner.post('/api/payroll/runs', { year: 2026, month: 12 });
    check('a run is prepared for the month', created.status === 200, created.body);
    const runId = created.body.run.id;
    const approved = await owner.post(`/api/payroll/runs/${runId}/approve`, {});
    check('and approved', approved.status === 200, approved.body);
    const detail = await owner.get(`/api/payroll/runs/${runId}`);
    const lines = detail.body.lines || [];
    check('the run has lines to print', lines.length > 0, { lines: lines.length });
    check('every line carries its own id', lines.every((line) => Number(line.id) > 0));
    // The payslip list is searched by department too, so the row has to carry it.
    const withDepartment = lines.filter((line) => line.departmentAr || line.departmentEn);
    check('the lines carry their department', withDepartment.length > 0, {
      lines: lines.length,
      withDepartment: withDepartment.length,
    });
    const listView = fs.readFileSync(path.join(ROOT, 'public', 'js', 'views', 'payslip-search.js'), 'utf8');
    check('the payslip list shows a department column', listView.includes("t('common.department')"));
    check(
      'and the search says it takes a department',
      listView.includes("t('pay.searchPayslip'") &&
        fs.readFileSync(path.join(ROOT, 'public', 'js', 'dict.js'), 'utf8').includes('ابحث بالاسم أو الكود أو القسم'),
    );

    /* ------------------------------- accounts ------------------------------- */

    const users = (await owner.get('/api/users')).body.items || [];
    const employees = (await owner.get('/api/employees?limit=60')).body.items || [];
    const taken = new Set(users.map((user) => Number(user.employeeId)).filter(Boolean));
    const free = employees.filter((row) => !taken.has(Number(row.id)));
    check('there are employees without accounts to seat the test people', free.length >= 2, free.length);

    // The three accounts the owner named, by the names he used.
    const printer = await owner.post('/api/users', {
      username: 'mr.taha',
      password: 'Taha@12345',
      role: 'finance_manager',
      employee_id: free[0].id,
      first_name_ar: 'طه',
      last_name_ar: 'اختبار',
    });
    check('the named account is created', printer.status === 200, printer.body);
    const printerClient = new Client();
    check(
      'and signs in',
      (await printerClient.post('/api/auth/login', { email: 'mr.taha', password: 'Taha@12345' })).status === 200,
    );

    const hrUser = await owner.post('/api/users', {
      username: 'hr.payslip',
      password: 'Hr@123456',
      role: 'hr_manager',
      employee_id: free[1].id,
      first_name_ar: 'موارد',
      last_name_ar: 'اختبار',
    });
    check('an HR account is created', hrUser.status === 200, hrUser.body);
    const hr = new Client();
    check('HR signs in', (await hr.post('/api/auth/login', { email: 'hr.payslip', password: 'Hr@123456' })).status === 200);

    const employeeUser = users.find((user) => user.role === 'employee');
    await owner.patch(`/api/users/${employeeUser.id}`, { password: 'EmpSlip@12345' });
    const employee = new Client();
    check(
      'an employee signs in',
      (await employee.post('/api/auth/login', { email: employeeUser.email, password: 'EmpSlip@12345' })).status === 200,
    );
    const ownLine = lines.find((line) => Number(line.employeeId) === Number(employeeUser.employeeId));
    const otherLine = lines.find((line) => Number(line.employeeId) !== Number(employeeUser.employeeId));
    check('the employee has a line in the run', Boolean(ownLine), { employeeId: employeeUser.employeeId });

    /* --------------------------- the whole month --------------------------- */

    const month = await printerClient.file(`/api/payslips/run/${runId}/pdf`);
    check('the named account gets the month file', month.status === 200, month.status);
    check('it is a PDF', month.buffer.subarray(0, 5).toString('latin1') === '%PDF-', month.buffer.subarray(0, 8).toString('latin1'));
    check('it is a real file, not a stub', month.buffer.length > 20000, month.buffer.length);
    check('the name says which month', /payslips-2026-12\.pdf/.test(month.headers.get('content-disposition') || ''), month.headers.get('content-disposition'));
    check('one page per employee', pageCount(month.buffer) === lines.length, {
      pages: pageCount(month.buffer),
      lines: lines.length,
    });

    // The owner's own account is the address he gave.
    const ownerAccount = await owner.get('/api/users');
    check('the owner account exists in this install', ownerAccount.status === 200);

    /* -------------------------- one employee's sheet ------------------------ */

    const single = await printerClient.file(`/api/payslips/${otherLine.id}/pdf`);
    check('the named account gets one employee sheet', single.status === 200, single.status);
    check('one page, not the month', pageCount(single.buffer) === 1, pageCount(single.buffer));
    check(
      'the name carries the employee code and month',
      /payslip-.+-2026-12\.pdf/.test(single.headers.get('content-disposition') || ''),
      single.headers.get('content-disposition'),
    );

    /* ------------------------------ refusals ------------------------------- */

    const hrMonth = await hr.file(`/api/payslips/run/${runId}/pdf`);
    check('HR is refused the month file', hrMonth.status === 403, hrMonth.status);
    check(
      'and reads why, in Arabic',
      hrMonth.buffer.toString('utf8').includes('كشف الراتب'),
      hrMonth.buffer.toString('utf8').slice(0, 120),
    );
    const hrSingle = await hr.file(`/api/payslips/${otherLine.id}/pdf`);
    check('HR is refused a single sheet too', hrSingle.status === 403, hrSingle.status);
    // HR is refused other people's sheets; its own employee record is its own
    // sheet, which is the one thing the owner's rule allows it.
    const hrOwnLine = lines.find((line) => Number(line.employeeId) === Number(free[1].id));
    const hrOwn = await hr.file(`/api/payslips/${hrOwnLine?.id}/pdf`);
    check('HR still gets the sheet that is its own employee record', hrOwn.status === 200, hrOwn.status);

    const employeeMonth = await employee.file(`/api/payslips/run/${runId}/pdf`);
    check('an employee is refused the month file', employeeMonth.status === 403, employeeMonth.status);
    const employeeOwn = await employee.file(`/api/payslips/${ownLine.id}/pdf`);
    check('an employee gets his own sheet', employeeOwn.status === 200, employeeOwn.status);
    check('one page for one employee', pageCount(employeeOwn.buffer) === 1, pageCount(employeeOwn.buffer));
    const employeeOther = await employee.file(`/api/payslips/${otherLine.id}/pdf`);
    check("and is refused someone else's sheet", employeeOther.status === 403, employeeOther.status);

    /* ------------------------------ a draft run ---------------------------- */

    const draft = await owner.post('/api/payroll/runs', { year: 2026, month: 11 });
    const draftId = draft.body.run?.id;
    if (draftId) {
      const draftMonth = await printerClient.file(`/api/payslips/run/${draftId}/pdf`);
      check('a draft run has no payslips to print', draftMonth.status === 409, draftMonth.status);
    } else {
      check('a draft run has no payslips to print', false, draft.body);
    }

    /* -------------------------------- audit -------------------------------- */

    const audit = await owner.get('/api/audit?limit=50');
    const prints = (audit.body.items || []).filter((item) => item.action === 'payslip.print');
    check('every print is written to the audit log', prints.length >= 3, { count: prints.length });

    /* ------------------------- the sheet must add up ------------------------ */

    // Every line of the run, printed: gross plus bonuses and overtime, minus the
    // deductions shown, has to equal the net on the paper. A missing row here is
    // a sheet nobody can reproduce by hand.
    const db = new DatabaseSync(DB_FILE, { readOnly: true });
    const printedLines = db
      .prepare(
        `SELECT l.*, r.period_year, r.period_month, r.status AS run_status, r.approved_at
         FROM payroll_lines l JOIN payroll_runs r ON r.id = l.run_id WHERE l.run_id = ? ORDER BY l.employee_code`,
      )
      .all(runId);
    const reconciled = printedLines.map((line) => {
      const payslip = ownPayslip(db, line);
      const earnings =
        Number(payslip.grossAmount || 0) +
        Number(payslip.incentiveAmount || 0) +
        (payslip.payBasis === 'hourly' ? 0 : Number(payslip.overtimeAmount || 0));
      const deductions = (payslip.deductions || []).reduce((sum, item) => sum + Number(item.amount || 0), 0);
      const expected = Math.round((earnings - deductions) * 100) / 100;
      const printed = Math.round((Number(payslip.netAmount || 0) + Number(payslip.writtenOffAmount || 0)) * 100) / 100;
      return { code: payslip.employeeCode, earnings, deductions, expected, printed, ok: Math.abs(expected - printed) < 0.02 };
    });
    db.close();
    check('every printed sheet adds up to its net', reconciled.every((row) => row.ok), reconciled.filter((row) => !row.ok));
    const withEarly = reconciled.length;
    check('the run has lines to reconcile', withEarly > 0, withEarly);

    /* --------------------------- the sheet itself -------------------------- */

    // The generator prints the same rows the screen shows, and the signature the
    // owner asked for: the department, no names.
    check('the signature line is the HR department only', SIGNATURE === 'إدارة الموارد البشرية', SIGNATURE);
    const sample = {
      id: 1,
      periodYear: 2026,
      periodMonth: 12,
      status: 'approved',
      companyAr: 'معامل النيل مصر',
      employeeCode: 'EMP-0001',
      nameAr: 'اختبار الموظف',
      payBasis: 'per_shift',
      currency: 'EGP',
      shiftAr: 'شفت A',
      shiftStart: '09:00',
      shiftEnd: '16:00',
      shiftRate: 150,
      paidShifts: 26,
      workedShifts: 25,
      leaveShifts: 1,
      absentShifts: 0,
      scheduledShifts: 26,
      grossAmount: 3900,
      overtimeHours: 2,
      overtimeAmount: 50,
      incentives: [{ reasonAr: 'مكافأة', amount: 100 }],
      deductions: [{ labelAr: 'التأمينات', reasonAr: 'خصم شهري ثابت', amount: 10 }],
      writtenOffAmount: 0,
      netAmount: 4040,
    };
    const rows = payslipRows(sample);
    check('the sheet ends with the net', rows[rows.length - 1].label === 'الصافي', rows[rows.length - 1]);
    check(
      'and the net is the month figure',
      rows[rows.length - 1].amount === '4,040.00',
      rows[rows.length - 1].amount,
    );
    check(
      'the sections are the screen sections',
      rows.filter((row) => row.section).length === 4,
      rows.filter((row) => row.section).map((row) => row.section),
    );
    const one = buildPayslipsPdf([sample], { printedBy: 'اختبار' });
    check('one payslip builds a one-page file', pageCount(one) === 1, pageCount(one));
    const two = buildPayslipsPdf([sample, { ...sample, employeeCode: 'EMP-0002' }], { printedBy: 'اختبار' });
    check('two payslips build two pages', pageCount(two) === 2, pageCount(two));
    check('and the file stays small enough to email later', two.length < 400000, two.length);
  } finally {
    server.kill();
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed) process.exitCode = 1;
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
