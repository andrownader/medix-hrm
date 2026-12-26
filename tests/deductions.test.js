/**
 * Manager-issued deductions: a manager raises one against someone under them,
 * the owner approves, payroll applies it as its own line, and it shows on the
 * payslip. Three kinds: fixed EGP, one shift, half a shift, with the shift
 * priced from THAT employee's own price.
 *
 * Run with: node tests/deductions.test.js
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const PORT = Number(process.env.TEST_PORT_DEDUCTIONS || 4207);
const BASE = `http://127.0.0.1:${PORT}`;
const DB_FILE = process.env.TEST_DB_DEDUCTIONS || path.join(ROOT, 'data', 'test-deductions.sqlite');
const YEAR = 2027;
const MONTH = 3;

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
const near = (a, b) => Math.abs(Number(a || 0) - Number(b || 0)) < 0.011;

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
    console.log('\n\x1b[1mManager deductions\x1b[0m');
    const admin = new Client();
    check('owner signs in', (await admin.post('/api/auth/login', {
      email: 'admin@smarthrm.local',
      password: 'Admin@12345',
    })).status === 200);

    const shift = (await admin.get('/api/shifts')).body.items[0];
    const otherShift = (await admin.get('/api/shifts')).body.items[1];
    const department = (await admin.get('/api/departments')).body.items[0];

    async function createEmployee(nameAr, email, extra = {}) {
      const created = await admin.post('/api/employees', {
        first_name_ar: nameAr, last_name_ar: 'اختبار', first_name_en: 'Test', last_name_en: 'Test',
        email, department_id: department.id, branch_id: 1, hire_date: `${YEAR}-03-01`,
        shift_id: shift.id, ...extra,
      });
      if (created.status !== 200) throw new Error(`could not create ${nameAr}: ${JSON.stringify(created.body)}`);
      return created.body;
    }

    const manager = await createEmployee('مدير', 'ded.manager@smarthrm.local', { shift_rate: 800 });
    const target = await createEmployee('موظف', 'ded.target@smarthrm.local', { shift_rate: 700 });
    const otherDepartment = (await admin.post('/api/departments', {
      name_ar: 'قسم تاني', name_en: 'Other', branch_id: 1,
    })).body;
    const outsider = await createEmployee('بره القسم', 'ded.outsider@smarthrm.local', {
      shift_rate: 500, department_id: otherDepartment.id ?? otherDepartment.department?.id,
    });
    check('three employees created', Boolean(manager.id && target.id && outsider.id));

    // The manager gets an account and manages this department's first shift.
    // Employee accounts are created with the record: no username, a forced PIN change.
    // Set a PIN, sign in with the employee code, then clear the forced change.
    async function accountFor(employee, role, pin, nextPin) {
      const users = await admin.get('/api/users');
      const row = users.body.items.find((item) => Number(item.employeeId ?? item.employee_id) === Number(employee.id));
      if (!row) throw new Error(`no account for ${employee.first_name_ar}`);
      const patched = await admin.patch(`/api/users/${row.id}`, { role });
      const issued = await admin.post(`/api/employees/${employee.id}/account/pin`, { pin });
      const client = new Client();
      const login = await client.post('/api/auth/login', {
        employee_code: row.employeeCode || row.employee_code,
        pin,
      });
      const changed = await client.post('/api/auth/pin', { current_pin: pin, new_pin: nextPin });
      return { row, patched, issued, login, changed, client };
    }

    const managerAccount = await accountFor(manager, 'department_manager', '482913', '739164');
    check('the manager account takes the manager role', managerAccount.patched.status === 200, managerAccount.patched.body);
    check('a PIN is issued', managerAccount.issued.status === 200, managerAccount.issued.body);
    check('the manager can sign in', managerAccount.login.status === 200, managerAccount.login.body);
    check('the forced PIN change is cleared', managerAccount.changed.status === 200, managerAccount.changed.body);
    const asManager = managerAccount.client;

    const assigned = await admin.patch(`/api/departments/${department.id}`, {
      shifts: [{ shift_id: shift.id, manager_employee_id: manager.id }],
    });
    check('the manager is set on that shift in that department', assigned.status === 200, assigned.body);

    // A full shift, priced from the target's own 700, not the manager's 800.
    const fullShift = await asManager.post('/api/deductions', {
      employee_id: target.id, kind: 'shift', reason_ar: 'غياب بدون إذن يوم السبت', year: YEAR, month: MONTH,
    });
    check('the manager can raise a deduction', fullShift.status === 200, fullShift.body);
    check('a full shift is priced from the employee\'s own price', near(fullShift.body?.deduction?.amount, 700), fullShift.body?.deduction);

    const halfShift = await asManager.post('/api/deductions', {
      employee_id: target.id, kind: 'half_shift', reason_ar: 'انصراف مبكر نصف شفت', year: YEAR, month: MONTH,
    });
    check('half a shift is half of that price', near(halfShift.body?.deduction?.amount, 350), halfShift.body?.deduction);

    const fixed = await asManager.post('/api/deductions', {
      employee_id: target.id, kind: 'fixed', amount: 120, reason_ar: 'تلف عهدة', year: YEAR, month: MONTH,
    });
    check('a fixed amount is the number typed', near(fixed.body?.deduction?.amount, 120), fixed.body?.deduction);

    const refusedOutsider = await asManager.post('/api/deductions', {
      employee_id: outsider.id, kind: 'fixed', amount: 100, reason_ar: 'بره نطاقه', year: YEAR, month: MONTH,
    });
    check('a manager cannot deduct for someone outside their scope', refusedOutsider.status === 403, refusedOutsider.body);

    const managerList = await asManager.get(`/api/deductions?year=${YEAR}&month=${MONTH}`);
    check('the manager sees only what they raised', managerList.body.items.length === 3, managerList.body.items?.length);
    check('and cannot approve', managerList.body.canApprove === false);

    // The owner approves all three.
    const ownerList = await admin.get(`/api/deductions?year=${YEAR}&month=${MONTH}`);
    check('the owner sees them waiting', ownerList.body.pendingCount === 3, ownerList.body.pendingCount);
    for (const item of ownerList.body.items) {
      const approved = await admin.post(`/api/deductions/${item.id}/approve`, {});
      if (approved.status !== 200) throw new Error(`approve failed: ${JSON.stringify(approved.body)}`);
    }
    const afterApproval = await admin.get(`/api/deductions?year=${YEAR}&month=${MONTH}`);
    check('all three are approved', afterApproval.body.items.every((item) => item.status === 'approved'));

    // Payroll for that month carries the total as its own line.
    const run = await admin.post('/api/payroll/runs', { year: YEAR, month: MONTH });
    check('a run is prepared', run.status === 200, run.body);
    const detail = await admin.get(`/api/payroll/runs/${run.body.run.id}`);
    const line = detail.body.lines.find((row) => row.employeeId === target.id);
    check('the deduction total is 1,170 on the line', near(line?.deductionAmount, 1170), line?.deductionAmount);
    check('the line carries the three reasons', (line?.deductionItems || []).length === 3, line?.deductionItems);
    check('the breakdown carries the same deduction', near(line?.breakdown?.deductionAmount, 1170), line?.breakdown?.deductionAmount);

    // The payslip shows it as its own line.
    const targetAccount = await accountFor(target, 'employee', '615204', '928461');
    check('the employee can sign in too', targetAccount.login.status === 200, targetAccount.login.body);
    const asTarget = targetAccount.client;
    const approvedRun = await admin.post(`/api/payroll/runs/${run.body.run.id}/approve`, {});
    check('the run is approved', approvedRun.status === 200, approvedRun.body);
    const mySlips = await asTarget.get('/api/payroll/my-payslips');
    check('the employee sees their payslip', mySlips.status === 200 && mySlips.body.items.length === 1, mySlips.body);
    const slipId = mySlips.body.items[0].id;
    const ownSlip = await asTarget.get(`/api/payroll/my-payslips/${slipId}`);
    check('the employee reads it', ownSlip.status === 200, ownSlip.body);
    const ownLines = (ownSlip.body?.payslip?.deductions || []).filter((item) => item.key?.startsWith('deduction-'));
    check('it has three manager deduction lines of its own', ownLines.length === 3, ownLines);
    check('their total is 1,170', near(ownLines.reduce((sum, item) => sum + Number(item.amount || 0), 0), 1170), ownLines);
    const shiftLine = ownLines.find((item) => item.amount === 700);
    const halfLine = ownLines.find((item) => item.amount === 350);
    check('a full shift resolved to 700 with its reason', Boolean(shiftLine) && shiftLine.reasonAr.includes('غياب'), shiftLine);
    check('half a shift resolved to 350', Boolean(halfLine), ownLines);
    check('the fixed one stayed 120', ownLines.some((item) => item.amount === 120), ownLines);
    // A deduction approved while the month's run is still a draft must land on
    // that run without anyone re-preparing it.
    const laterYear = YEAR;
    const laterMonth = 5;
    const draftRun = await admin.post('/api/payroll/runs', { year: laterYear, month: laterMonth });
    check('a draft run exists for a later month', draftRun.status === 200 && draftRun.body.run.status === 'draft', draftRun.body);
    const laterDeduction = await asManager.post('/api/deductions', {
      employee_id: target.id, kind: 'fixed', amount: 90, reason_ar: 'خصم بعد تجهيز الكشف',
      year: laterYear, month: laterMonth,
    });
    // A department manager may raise a deduction but never decide one.
    const managerCannotDecide = await asManager.post(`/api/deductions/${laterDeduction.body.deduction.id}/approve`, {});
    check('a department manager cannot approve it', managerCannotDecide.status === 403, managerCannotDecide.body);
    // Nor does a finance role get it by itself: the owner named رامي's account,
    // not every finance seat, so طه (finance_manager) is refused here.
    await admin.patch(`/api/users/${managerAccount.row.id}`, { role: 'finance_manager' });
    const financeCannotDecide = await asManager.post(`/api/deductions/${laterDeduction.body.deduction.id}/approve`, {});
    check('a finance manager who is not the pinned owner is refused', financeCannotDecide.status === 403, financeCannotDecide.body);
    // The account the owner step is pinned to decides, and it applies on its own.
    const pin = await admin.request('PATCH', '/api/settings', {
      settings: { 'approvals.owner_employee_id': manager.id },
    });
    check('the owner step can be pinned to an employee', pin.status === 200, pin.body);
    const approvedLater = await asManager.post(`/api/deductions/${laterDeduction.body.deduction.id}/approve`, {});
    check('the pinned owner account approves it', approvedLater.status === 200, approvedLater.body);
    check('approving it refreshes the draft run', approvedLater.body?.refreshedDraftRun === true, approvedLater.body);
    const refreshed = await admin.get(`/api/payroll/runs/${draftRun.body.run.id}`);
    const refreshedLine = refreshed.body.lines.find((row) => row.employeeId === target.id);
    check('the draft run now carries it', near(refreshedLine?.deductionAmount, 90), refreshedLine?.deductionAmount);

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
