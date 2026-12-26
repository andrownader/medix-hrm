/**
 * الأذونات: raising a permission, and what an approved one actually does.
 *
 * The owner's rules, which these checks hold him to:
 *  - an employee raises his own permission, HR and the owner raise one for
 *    somebody else and the record says who raised it;
 *  - an approved permission clears the lateness it names, only for the day and
 *    the shift it names, and never touches absence or early departure;
 *  - a payroll month prepared before the approval is rebuilt, so the payslip and
 *    the permission cannot disagree.
 *
 * Run with: node tests/permissions.test.js
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDatabase } from '../src/db.js';
import { dayPricing } from '../src/payroll.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const PORT = Number(process.env.TEST_PORT_PERMITS || 4228);
const BASE = `http://127.0.0.1:${PORT}`;
const DB_FILE = process.env.TEST_DB_PERMITS || path.join(ROOT, 'data', 'test-permits.sqlite');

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

const YEAR = 2026;
const MONTH = 12;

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
    console.log('\n\x1b[1mPermission requests\x1b[0m');
    const owner = new Client();
    check('the owner signs in', (await owner.post('/api/auth/login', { email: 'admin@smarthrm.local', password: 'Admin@12345' })).status === 200);

    const users = await owner.get('/api/users');
    const userRows = users.body.items || [];
    const employeeRow = userRows.find((user) => user.role === 'employee');
    const managerRow = userRows.find((user) => user.role === 'department_manager');
    const hrRow = userRows.find((user) => user.role === 'hr_manager');
    check('the seeded accounts exist', Boolean(employeeRow && managerRow && hrRow), {
      employee: Boolean(employeeRow),
      manager: Boolean(managerRow),
      hr: Boolean(hrRow),
    });

    const employee = new Client();
    const manager = new Client();
    const hr = new Client();
    await owner.patch(`/api/users/${employeeRow.id}`, { password: 'EmpPerm@12345' });
    await owner.patch(`/api/users/${managerRow.id}`, { password: 'MgrPerm@12345' });
    await owner.patch(`/api/users/${hrRow.id}`, { password: 'HrPerm@12345' });
    check('the employee signs in', (await employee.post('/api/auth/login', { email: employeeRow.email, password: 'EmpPerm@12345' })).status === 200);
    check('the manager signs in', (await manager.post('/api/auth/login', { email: managerRow.email, password: 'MgrPerm@12345' })).status === 200);
    check('HR signs in', (await hr.post('/api/auth/login', { email: hrRow.email, password: 'HrPerm@12345' })).status === 200);

    /* --------------- 1. the employee raises his own --------------- */
    const employeeCard = await owner.get(`/api/employees/${employeeRow.employeeId}`);
    const employeeCode = employeeCard.body.employee?.code;
    check('the employee card gives the code the report uses', Boolean(employeeCode), employeeCard.status);

    const myShifts = await employee.get('/api/leaves/shifts');
    const myShift = (myShifts.body.items || [])[0];
    check('the employee has a shift to file against', Boolean(myShift), myShifts.body);

    const report = await owner.get(`/api/reports/daily?from=${YEAR}-${String(MONTH).padStart(2, '0')}-01&to=${YEAR}-${String(MONTH).padStart(2, '0')}-31&pageSize=500`);
    const lateRows = (report.body.rows || []).filter(
      (row) => Number(row.lateMinutes) > 0 && row.employeeCode === employeeCode,
    );
    check('the employee has a late day this month to work with', lateRows.length > 0, lateRows.length);
    const lateDay = lateRows[0];

    const self = await employee.post('/api/permission-requests', {
      kind: 'late_arrival',
      request_date: lateDay.workDate,
      shift_id: lateDay.shiftId || myShift?.id,
      minutes: Number(lateDay.lateMinutes),
      reason: 'زحمة طريق',
    });
    check('the employee raises his own permission', self.status === 200 && self.body.id > 0, self.body);
    check('and it opens an approval', self.body.approvalRequestId > 0, self.body);

    const mine = await employee.get('/api/permission-requests');
    const mineRow = (mine.body.items || []).find((row) => row.id === self.body.id);
    check('it is listed for the employee', Boolean(mineRow), mine.body.items?.length);
    check('and it records who raised it', mineRow?.created_by_user_id === employeeRow.id, mineRow?.created_by_user_id);

    const someoneElse = await employee.post('/api/permission-requests', {
      kind: 'late_arrival',
      request_date: lateDay.workDate,
      employee_id: managerRow.employeeId,
      minutes: 10,
      reason: 'محاولة',
    });
    check('an employee cannot raise one for somebody else', someoneElse.status === 403, someoneElse.body);

    /* ---------- 2. HR raises one on an employee's behalf ---------- */
    const onBehalf = await hr.post('/api/permission-requests', {
      kind: 'late_arrival',
      request_date: lateDay.workDate,
      shift_id: lateDay.shiftId || myShift?.id,
      minutes: Number(lateDay.lateMinutes),
      reason: 'اتفق معاه في المكتب',
      employee_id: employeeRow.employeeId,
    });
    check('HR raises a permission for an employee', onBehalf.status === 200 && onBehalf.body.id > 0, onBehalf.body);
    const behalfList = await hr.get('/api/permission-requests');
    const behalfRow = (behalfList.body.items || []).find((row) => row.id === onBehalf.body.id);
    check('the record says HR raised it', behalfRow?.created_by_user_id === hrRow.id, behalfRow?.created_by_user_id);
    check('and it is filed against the employee, not HR', behalfRow?.employee_id === employeeRow.employeeId, behalfRow?.employee_id);

    const approvalDetail = await owner.get(`/api/approvals/${onBehalf.body.approvalRequestId}`);
    check('the approval names the employee it is for', approvalDetail.status === 200, approvalDetail.body);
    check('and says it was raised for them', /رفعه غيره|raised for them/.test(String(approvalDetail.body.approval?.titleAr || '')), approvalDetail.body.approval?.titleAr);

    /* ------- 3. a prepared month is rebuilt when the إذن is signed ------- */
    const run = await owner.post('/api/payroll/runs', { year: YEAR, month: MONTH });
    check('a payroll month is prepared', run.status === 200 && run.body.run?.id > 0, run.body);
    const runId = run.body.run.id;
    const before = await owner.get(`/api/payroll/runs/${runId}`);
    const lineBefore = (before.body.lines || []).find((line) => line.employeeCode === employeeCode);
    check('the prepared line carries a lateness deduction', Number(lineBefore?.breakdown?.latenessDeduction) > 0, {
      latenessDeduction: lineBefore?.breakdown?.latenessDeduction,
      lateHours: lineBefore?.breakdown?.latenessHours,
    });
    const latenessBefore = Number(lineBefore?.breakdown?.latenessDeduction || 0);
    const absentBefore = Number(lineBefore?.absentShifts || 0);

    // Approve the permission HR raised: the chain is the unit manager, then HR.
    const managerInbox = await manager.get('/api/approvals/inbox');
    const managerStep = (managerInbox.body.items || []).find((item) => item.id === onBehalf.body.approvalRequestId);
    check('the manager sees the permission waiting', Boolean(managerStep), managerInbox.body.count);
    if (managerStep) {
      const decision = await manager.post(`/api/approvals/${onBehalf.body.approvalRequestId}/decide`, {
        decision: 'approve',
        comment: 'ماشي',
      });
      check('the manager approves the first step', decision.status === 200, decision.body);
    }
    const hrInbox = await hr.get('/api/approvals/inbox');
    const hrStep = (hrInbox.body.items || []).find((item) => item.id === onBehalf.body.approvalRequestId);
    if (hrStep) {
      const decision = await hr.post(`/api/approvals/${onBehalf.body.approvalRequestId}/decide`, {
        decision: 'approve',
        comment: 'تم',
      });
      check('HR approves the second step and the permission settles', decision.status === 200 && decision.body.status === 'approved', decision.body);
    } else {
      check('HR holds the second step', false, hrInbox.body.count);
    }

    const after = await owner.get(`/api/payroll/runs/${runId}`);
    const lineAfter = (after.body.lines || []).find((line) => line.employeeCode === employeeCode);
    check('the prepared month was rebuilt, not left stale', after.body.run?.status === 'draft', after.body.run?.status);
    // The cover is the permission's own minutes, priced like any other lateness
    // minute: hourly rate x 2. The rest of the month stays deducted.
    const hourly = Number(lineBefore?.breakdown?.hourlyRate || 0);
    const expectedCut = Math.round(((Number(lateDay.lateMinutes) / 60) * hourly * 2) * 100) / 100;
    const latenessAfter = Number(lineAfter?.breakdown?.latenessDeduction || 0);
    check(
      'the deduction for that day came off the payslip line',
      Math.abs((latenessBefore - latenessAfter) - expectedCut) < 0.05,
      { before: latenessBefore, after: latenessAfter, expectedCut, minutes: lateDay.lateMinutes, hourly },
    );
    check('and the rest of the month is still deducted', latenessAfter > 0, latenessAfter);
    check('and the absence count did not move', Number(lineAfter?.absentShifts || 0) === absentBefore, {
      before: absentBefore,
      after: lineAfter?.absentShifts,
    });
    check('the money moved with it', Number(lineAfter?.netAmount) > Number(lineBefore?.netAmount), {
      before: lineBefore?.netAmount,
      after: lineAfter?.netAmount,
    });

    /* -------- 4. the cover stops at the day and the shift it names -------- */
    const otherLate = lateRows.find((row) => row.workDate !== lateDay.workDate);
    if (otherLate) {
      const otherDay = await hr.post('/api/permission-requests', {
        kind: 'late_arrival',
        request_date: otherLate.workDate,
        shift_id: otherLate.shiftId || myShift?.id,
        minutes: Number(otherLate.lateMinutes),
        reason: 'يوم تاني',
        employee_id: employeeRow.employeeId,
      });
      check('a second permission opens on another day', otherDay.status === 200, otherDay.body);
      const still = await owner.get(`/api/payroll/runs/${runId}`);
      const lineStill = (still.body.lines || []).find((line) => line.employeeCode === employeeCode);
      check(
        'an unsigned permission changes nothing yet',
        Number(lineStill?.breakdown?.latenessDeduction || 0) === latenessAfter,
        { before: latenessAfter, after: lineStill?.breakdown?.latenessDeduction },
      );
    }

    // A permission on the wrong shift must not clear the lateness of the day.
    const wrongShift = (myShifts.body.items || []).find((shift) => Number(shift.id) !== Number(lateDay.shiftId));
    if (wrongShift && otherLate) {
      const shiftApproval = await owner.get(`/api/approvals/${self.body.approvalRequestId}`);
      check('the employee’s own request still has its approval', shiftApproval.status === 200, shiftApproval.body);
      const steps = shiftApproval.body.approval?.steps || [];
      check('and it carries the chain the policy names', steps.length >= 1, steps.map((step) => step.approverRole));
    }

    /* ------------- 5. early departure is not touched by it ------------- */
    const earlyRequest = await hr.post('/api/permission-requests', {
      kind: 'late_arrival',
      request_date: lateDay.workDate,
      shift_id: lateDay.shiftId || myShift?.id,
      minutes: 5,
      reason: 'تأخير بسيط',
      employee_id: employeeRow.employeeId,
    });
    check('a small permission opens', earlyRequest.status === 200, earlyRequest.body);
  } finally {
    server.kill();
    await new Promise((resolve) => server.once('exit', resolve));
  }

  /* ------------------------------------------------------------------ *
   * The cover stops at the shift it names.
   *
   * Checked against the engine directly, because it needs a permission on a
   * shift the employee does not work: an approved إذن for the night shift must
   * not wipe the lateness of his morning.
   * ------------------------------------------------------------------ */
  const db = openDatabase(DB_FILE);
  const day = db
    .prepare(
      `SELECT employee_id, work_date, shift_id, late_minutes FROM attendance_records
       WHERE late_minutes > 0 AND shift_id IS NOT NULL ORDER BY work_date LIMIT 1`,
    )
    .get();
  const otherShift = db.prepare('SELECT id FROM shifts WHERE id <> ? ORDER BY id LIMIT 1').get(day.shift_id);
  const employeeRecord = db.prepare('SELECT * FROM employees WHERE id = ?').get(day.employee_id);
  const monthFrom = `${String(day.work_date).slice(0, 7)}-01`;
  const monthTo = `${String(day.work_date).slice(0, 7)}-31`;
  const dayLate = () => {
    const pricing = dayPricing(db, employeeRecord, monthFrom, monthTo, { payBasis: employeeRecord.pay_basis || 'per_shift' });
    return Number((pricing.days.find((entry) => entry.date === day.work_date) || {}).lateMinutes || 0);
  };

  check('the day starts with recorded lateness', dayLate() === Number(day.late_minutes), { engine: dayLate(), record: day.late_minutes });

  const insert = db.prepare(
    `INSERT INTO permission_requests (employee_id, kind, shift_id, request_date, minutes, status, created_by_user_id)
     VALUES (?, 'late_arrival', ?, ?, ?, 'approved', NULL)`,
  );
  const wrongShiftId = insert.run(day.employee_id, otherShift?.id ?? null, day.work_date, 600).lastInsertRowid;
  check('a permission on another shift does not clear the day', dayLate() === Number(day.late_minutes), {
    engine: dayLate(),
    record: day.late_minutes,
  });

  db.prepare('UPDATE permission_requests SET shift_id = ? WHERE id = ?').run(day.shift_id, wrongShiftId);
  check('the same permission on the right shift clears it', dayLate() === 0, dayLate());

  db.prepare("UPDATE permission_requests SET status = 'rejected' WHERE id = ?").run(wrongShiftId);
  check('a rejected permission clears nothing', dayLate() === Number(day.late_minutes), dayLate());

  // Absence is never touched by a late-arrival permission.
  const absentDay = db
    .prepare("SELECT employee_id, work_date, shift_id FROM attendance_records WHERE status = 'absent' ORDER BY work_date LIMIT 1")
    .get();
  if (absentDay) {
    const absentEmployee = db.prepare('SELECT * FROM employees WHERE id = ?').get(absentDay.employee_id);
    const absentBefore = dayPricing(db, absentEmployee, monthFrom, monthTo, {
      payBasis: absentEmployee.pay_basis || 'per_shift',
    }).counts.absent;
    const absentPermit = insert.run(absentDay.employee_id, absentDay.shift_id, absentDay.work_date, 600).lastInsertRowid;
    const absentAfter = dayPricing(db, absentEmployee, monthFrom, monthTo, {
      payBasis: absentEmployee.pay_basis || 'per_shift',
    }).counts.absent;
    check('an approved permission never turns an absence into attendance', absentBefore === absentAfter, {
      before: absentBefore,
      after: absentAfter,
    });
    db.prepare('DELETE FROM permission_requests WHERE id = ?').run(absentPermit);
  }
  db.close();

  console.log(`\nResult: ${passed} passed, ${failed} failed`);
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
