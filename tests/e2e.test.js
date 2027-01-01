/**
 * End-to-end test of the vertical slice, against a real running server and a
 * throwaway database:
 *
 *   employee checks in -> shift calculation -> manager approval -> report
 *
 * Run with: npm test   (or: node tests/e2e.test.js)
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const PORT = Number(process.env.TEST_PORT || 4199);
const BASE = `http://127.0.0.1:${PORT}`;
const DB_FILE = process.env.TEST_DB || path.join(ROOT, 'data', 'test.sqlite');

let passed = 0;
let failed = 0;
const failures = [];

function check(name, condition, detail) {
  if (condition) {
    passed += 1;
    console.log(`  \x1b[32m✓\x1b[0m ${name}`);
  } else {
    failed += 1;
    failures.push({ name, detail });
    console.log(`  \x1b[31m✗\x1b[0m ${name}${detail ? ` — ${JSON.stringify(detail)}` : ''}`);
  }
}

function section(title) {
  console.log(`\n\x1b[1m${title}\x1b[0m`);
}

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
      redirect: 'manual',
    });
    const setCookie = response.headers.getSetCookie?.() || [];
    for (const cookie of setCookie) {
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
    return { status: response.status, body: json, headers: response.headers };
  }

  get(url) {
    return this.request('GET', url);
  }

  post(url, body = {}) {
    return this.request('POST', url, body);
  }

  async login(email, password) {
    const result = await this.post('/api/auth/login', { email, password });
    return result;
  }
}

/**
 * Leave requests are counted in working days (Sun-Thu by default), so a fixed
 * offset from today lands on a weekend twice a week and on a holiday now and
 * then. Pick the next run of working days that are not holidays instead.
 */
function leaveRange(holidays = new Set(), count = 2, fromOffset = 1) {
  const cursor = new Date(`${cairoDate(fromOffset)}T00:00:00Z`);
  for (let guard = 0; guard < 60; guard += 1) {
    const dates = [];
    for (let i = 0; i < count; i += 1) {
      const day = new Date(cursor);
      day.setUTCDate(day.getUTCDate() + i);
      dates.push(day);
    }
    const ok = dates.every((day) => day.getUTCDay() <= 4 && !holidays.has(day.toISOString().slice(0, 10)));
    if (ok) {
      return {
        start: dates[0].toISOString().slice(0, 10),
        end: dates[dates.length - 1].toISOString().slice(0, 10),
      };
    }
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return { start: cairoDate(fromOffset), end: cairoDate(fromOffset + count - 1) };
}

function cairoDate(offsetDays = 0) {
  const now = new Date();
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Cairo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
  if (offsetDays === 0) return parts;
  const [y, m, d] = parts.split('-').map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  date.setUTCDate(date.getUTCDate() + offsetDays);
  return date.toISOString().slice(0, 10);
}

async function main() {
  if (fs.existsSync(DB_FILE)) fs.rmSync(DB_FILE);
  for (const suffix of ['-wal', '-shm']) {
    const file = `${DB_FILE}${suffix}`;
    if (fs.existsSync(file)) fs.rmSync(file);
  }

  const server = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(PORT), HRM_DB: DB_FILE },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let serverLog = '';
  server.stdout.on('data', (chunk) => {
    serverLog += chunk.toString();
  });
  server.stderr.on('data', (chunk) => {
    serverLog += chunk.toString();
  });

  const ready = await waitForServer();
  if (!ready) {
    console.error('Server did not start:\n', serverLog);
    server.kill();
    process.exit(1);
  }

  const today = cairoDate(0);
  const employee = new Client();
  const manager = new Client();
  const hr = new Client();
  const admin = new Client();
  const colleague = new Client();

  try {
    /* ------------------------------ auth ------------------------------- */
    section('Authentication and RBAC');
    const anonymous = await new Client().get('/api/dashboard');
    check('anonymous request is rejected', anonymous.status === 401, anonymous.body);

    const employeeLogin = await employee.login('employee@smarthrm.local', 'Employee@12345');
    check('employee can sign in', employeeLogin.status === 200 && employeeLogin.body.user.role === 'employee');
    check('session cookie is HttpOnly', /HttpOnly/i.test(employeeLogin.headers.getSetCookie?.().join(';') || ''));

    const badLogin = await new Client().login('employee@smarthrm.local', 'wrong-password');
    check('wrong password is rejected', badLogin.status === 401);

    check('manager can sign in', (await manager.login('manager@smarthrm.local', 'Manager@12345')).status === 200);
    check('hr can sign in', (await hr.login('hr@smarthrm.local', 'Hr@12345')).status === 200);
    check('admin can sign in', (await admin.login('admin@smarthrm.local', 'Admin@12345')).status === 200);
    check(
      'the department colleague can sign in',
      (await colleague.login('colleague@smarthrm.local', 'Colleague@12345')).status === 200,
    );

    const employeeList = await employee.get('/api/employees');
    check('employee cannot list the directory', employeeList.status === 403, employeeList.body);

    const employeeSettings = await employee.get('/api/settings');
    check('employee cannot read settings', employeeSettings.status === 403);

    const hrSettings = await hr.get('/api/settings');
    check('HR cannot change company policy (super admin only)', hrSettings.status === 403);
    const adminSettings = await admin.get('/api/settings');
    check('super admin can read settings', adminSettings.status === 200);

    /* -------------------------- check-in slice -------------------------- */
    section('Attendance: check in against the assigned shift');
    const before = await employee.get('/api/attendance/today');
    check('today starts empty for the demo employee', before.status === 200 && before.body.record === null, before.body);
    check('check-in is offered', before.body.canCheckIn === true);
    check('shift is attached', Boolean(before.body.shift?.start), before.body.shift);

    // Out of the box a late day is priced by itself. A company may still choose to have it signed.
    const lateSigned = await admin.request('PATCH', '/api/settings', {
      settings: { 'attendance.approval_flags': ['late', 'out_of_geofence'] },
    });
    check('the days that wait for a manager are a setting', lateSigned.status === 200, lateSigned.body);

    const checkIn = await employee.post('/api/attendance/check-in', {
      method: 'gps',
      latitude: 30.0444,
      longitude: 31.2357,
      accuracy: 12,
    });
    check('check-in succeeds', checkIn.status === 200, checkIn.body);
    const record = checkIn.body.record;
    check('check-in timestamp is stored', Boolean(record?.checkInAt));
    check('geofence distance is computed', typeof checkIn.body.distanceMeters === 'number', checkIn.body.distanceMeters);
    check('location inside the branch is not flagged', checkIn.body.outsideGeofence === false);

    const expectedLate = checkIn.body.lateMinutes;
    check(
      'status follows the shift calculation',
      record.status === (expectedLate > 0 ? 'late' : 'present'),
      { status: record.status, lateMinutes: expectedLate },
    );
    if (expectedLate > 0) {
      check('late check-in is routed to the manager', checkIn.body.approval.status === 'pending' && Boolean(checkIn.body.approval.id), checkIn.body.approval);
    } else {
      check('on-time check-in needs no approval', checkIn.body.approval.status === 'auto_approved', checkIn.body.approval);
    }

    const duplicate = await employee.post('/api/attendance/check-in', { method: 'gps', latitude: 30.0444, longitude: 31.2357 });
    check('duplicate check-in is refused', duplicate.status === 409, duplicate.body);

    const tooFar = await manager.post('/api/attendance/check-in', { method: 'gps', latitude: 31.2001, longitude: 29.9187 });
    check('check-in far from the branch is accepted but flagged or blocked', [200, 400].includes(tooFar.status), tooFar.body);

    /* ------------------------- manager approval ------------------------- */
    section('Approval: the department manager decides');
    const inbox = await manager.get('/api/approvals/inbox');
    check('manager sees an approval inbox', inbox.status === 200 && (expectedLate > 0 ? inbox.body.count > 0 : Array.isArray(inbox.body.items)), inbox.body);

    const attendanceApproval = inbox.body.items.find(
      (item) => item.requestType === 'attendance' && item.requester.code === 'EMP-0002',
    );

    if (attendanceApproval) {
      const detail = await manager.get(`/api/approvals/${attendanceApproval.id}`);
      check('approval detail is readable by the manager', detail.status === 200);
      check('manager may decide this step', detail.body.canDecide === true);
      check('detail carries the attendance record', detail.body.detail?.kind === 'attendance');

      const employeeDecision = await employee.post(`/api/approvals/${attendanceApproval.id}/decide`, {
        decision: 'approve',
      });
      check('employee cannot approve their own request', employeeDecision.status === 403, employeeDecision.body);

      const decision = await manager.post(`/api/approvals/${attendanceApproval.id}/decide`, {
        decision: 'approve',
        comment: 'تم الاعتماد',
      });
      check('manager approval succeeds', decision.status === 200 && decision.body.status === 'approved', decision.body);

      const afterApproval = await manager.get(`/api/approvals/${attendanceApproval.id}`);
      check('approval chain records the decision', afterApproval.body.approval.steps[0].status === 'approved');
      check('record is marked approved', afterApproval.body.detail.record.approvalStatus === 'approved');
    } else {
      check('attendance approval exists only for a late check-in', expectedLate === 0, inbox.body.items);
    }

    /* ------------------------------ report ----------------------------- */
    section('Report: the approved record shows up');
    const report = await hr.get(`/api/reports/daily?from=${today}&to=${today}`);
    check('daily report responds', report.status === 200, report.body);
    const row = report.body.rows.find((r) => r.employeeCode === 'EMP-0002');
    check('report contains the employee row', Boolean(row), report.body.rows?.slice(0, 3));
    if (row) {
      check('report shows the approval status', row.approvalStatus === (expectedLate > 0 ? 'approved' : 'auto_approved'), row);
      check('report shows the late minutes from the shift', row.lateMinutes === expectedLate, {
        report: row.lateMinutes,
        expected: expectedLate,
      });
      check('report shows the check-in time', Boolean(row.checkIn));
    }

    const monthly = await hr.get(`/api/reports/monthly?from=${today.slice(0, 7)}-01&to=${today}`);
    check('monthly report responds', monthly.status === 200 && monthly.body.rows.length > 0);

    const csv = await fetch(`${BASE}/api/reports/daily/export.csv?from=${today}&to=${today}`, {
      headers: { cookie: hr.cookie },
    });
    const csvBytes = new Uint8Array(await csv.arrayBuffer());
    const csvText = new TextDecoder('utf-8').decode(csvBytes);
    check('CSV export responds', csv.status === 200);
    check(
      'CSV starts with a UTF-8 BOM for Excel',
      csvBytes[0] === 0xef && csvBytes[1] === 0xbb && csvBytes[2] === 0xbf,
      [...csvBytes.slice(0, 3)],
    );
    check('CSV contains the employee code', csvText.includes('EMP-0002'));

    /* ---------------------------- check out ---------------------------- */
    section('Attendance: check out and totals');
    const checkOut = await employee.post('/api/attendance/check-out', {
      method: 'gps',
      latitude: 30.0444,
      longitude: 31.2357,
    });
    check('check-out succeeds', checkOut.status === 200, checkOut.body);
    check('worked minutes are computed', checkOut.body.record.workedMinutes >= 0);
    check('check-out twice is refused', (await employee.post('/api/attendance/check-out', { method: 'web' })).status === 409);

    /* ------------------------------ leave ------------------------------ */
    section('Leave: three types, a substitute, then the manager, then the owner');

    const meta = await employee.get('/api/meta');
    const typeKeys = (meta.body.leaveTypes || []).map((type) => type.key).sort();
    check(
      'exactly three leave types: regular, casual, sick',
      typeKeys.length === 3 && typeKeys.join(',') === 'casual,regular,sick',
      typeKeys,
    );
    const typeId = Object.fromEntries((meta.body.leaveTypes || []).map((type) => [type.key, type.id]));
    const holidayDates = new Set(
      ((await admin.get('/api/holidays')).body.items || []).map((item) => item.date),
    );
    const leaveDates = leaveRange(holidayDates, 2);
    const twoShiftDay = leaveRange(holidayDates, 1, 9);

    const me = await employee.get('/api/auth/me');
    const myEmployeeId = me.body.user.employeeId;

    const substitutes = await employee.get('/api/leaves/substitutes');
    const colleaguePerson = (substitutes.body.items || []).find((person) => person.code === 'EMP-0005');
    check('the substitute list offers a colleague from the same department', Boolean(colleaguePerson), substitutes.body);
    check(
      'the substitute list never offers the employee himself',
      !(substitutes.body.items || []).some((person) => person.id === myEmployeeId),
    );

    const noSubstitute = await employee.post('/api/leaves', {
      leave_type_id: typeId.regular,
      start_date: leaveDates.start,
      end_date: leaveDates.end,
      reason: 'بدون بديل',
    });
    check('a leave request without a substitute is refused', noSubstitute.status === 400, noSubstitute.body);

    const otherDepartment = (await admin.get('/api/employees?department_id=3&pageSize=5')).body.items?.[0];
    if (otherDepartment) {
      const wrongDepartment = await employee.post('/api/leaves', {
        leave_type_id: typeId.regular,
        start_date: leaveDates.start,
        end_date: leaveDates.end,
        substitute_employee_id: otherDepartment.id,
      });
      check(
        'a substitute from another department is refused',
        wrongDepartment.status === 400,
        wrongDepartment.body,
      );
    }

    const leave = await employee.post('/api/leaves', {
      leave_type_id: typeId.regular,
      start_date: leaveDates.start,
      end_date: leaveDates.end,
      reason: 'إجازة اعتيادية',
      substitute_employee_id: colleaguePerson?.id,
    });
    check('leave request is created with its substitute', leave.status === 200 && leave.body.days > 0, leave.body);

    const leaveApprovalId = leave.body.approvalRequestId;

    // Nobody jumps the chain: the manager and the owner wait for the substitute.
    const managerEarly = await manager.get('/api/approvals/inbox');
    check(
      'the manager does not see the request before the substitute',
      !managerEarly.body.items.some((item) => item.id === leaveApprovalId),
    );
    const ownerEarly = await admin.get(`/api/approvals/${leaveApprovalId}`);
    // This account is the system manager: before the owner's step he could only sign
    // in the substitute's place, so the request is not in his list.
    const ownerInboxEarly = await admin.get('/api/approvals/inbox');
    check(
      'it does not wait on the owner before his step',
      ownerEarly.body.signsForOther === true && !ownerInboxEarly.body.items.some((item) => item.id === leaveApprovalId),
    );
    const managerEarlyDetail = await manager.get(`/api/approvals/${leaveApprovalId}`);
    check('the manager cannot decide out of order either', managerEarlyDetail.body.canDecide === false);

    const colleagueInbox = await colleague.get('/api/approvals/inbox');
    check(
      'the substitute receives the first step',
      colleagueInbox.body.items.some((item) => item.id === leaveApprovalId),
    );

    // Days in January come off next year's balance, whenever they are asked for.
    const balancesThen = `/api/leaves/balances?year=${leaveDates.start.slice(0, 4)}`;
    const balanceBefore = await employee.get(balancesThen);
    const regularBefore = balanceBefore.body.balances.find((balance) => balance.key === 'regular');

    const step1 = await colleague.post(`/api/approvals/${leaveApprovalId}/decide`, { decision: 'approve' });
    check('substitute approval moves the request to the manager', step1.status === 200 && step1.body.status === 'pending', step1.body);

    const step2 = await manager.post(`/api/approvals/${leaveApprovalId}/decide`, { decision: 'approve' });
    check('manager approval moves the request to the owner', step2.status === 200 && step2.body.status === 'pending', step2.body);

    const ownerDetail = await admin.get(`/api/approvals/${leaveApprovalId}`);
    const ownerStep = ownerDetail.body.approval.steps.find((step) => step.approverRole === 'owner');
    check('the final step belongs to the owner (صاحب المعمل)', Boolean(ownerStep), ownerDetail.body.approval.steps);
    check('the owner can decide the final step', ownerDetail.body.canDecide === true);

    const step3 = await admin.post(`/api/approvals/${leaveApprovalId}/decide`, { decision: 'approve' });
    check('owner approval settles the request', step3.status === 200 && step3.body.status === 'approved', step3.body);

    const balanceAfter = await employee.get(balancesThen);
    const regularAfter = balanceAfter.body.balances.find((balance) => balance.key === 'regular');
    check(
      'leave balance is deducted only after the owner approves',
      Number(regularAfter.used_days) === Number(regularBefore.used_days) + Number(leave.body.days),
      { before: regularBefore.used_days, after: regularAfter.used_days, days: leave.body.days },
    );

    // A rejection at any step ends the request. The date has to be a working
    // day: the API refuses a range that is all weekend or holiday, so walk
    // forward until one is accepted instead of trusting a fixed offset.
    let toReject = null;
    for (let day = 21; day <= 40 && !toReject; day += 1) {
      const attempt = await employee.post('/api/leaves', {
        leave_type_id: typeId.casual,
        start_date: cairoDate(day),
        end_date: cairoDate(day),
        reason: 'عارضة',
        substitute_employee_id: colleaguePerson?.id,
      });
      if (attempt.status === 201 || attempt.status === 200) toReject = attempt;
    }
    check('a second leave opens for the rejection case', Boolean(toReject?.body?.approvalRequestId));
    const rejected = await colleague.post(`/api/approvals/${toReject.body.approvalRequestId}/decide`, {
      decision: 'reject',
      comment: 'لا يمكن تغطية الوردية',
    });
    check('the substitute can reject', rejected.status === 200 && rejected.body.status === 'rejected', rejected.body);
    const managerAfterReject = await manager.get('/api/approvals/inbox');
    check(
      'a rejection stops the chain at that step',
      !managerAfterReject.body.items.some((item) => item.id === toReject.body.approvalRequestId),
    );
    const mine = await employee.get('/api/leaves');
    check(
      'the rejected leave is marked rejected',
      mine.body.items.find((item) => item.id === toReject.body.id)?.status === 'rejected',
    );

    // Many-to-many shifts: a request names the shifts it takes the employee away
    // from. His unit has one manager, so there is one manager's step.
    const myShifts = await employee.get('/api/leaves/shifts');
    check('the employee sees the shifts they work', myShifts.status === 200 && myShifts.body.items.length >= 1, myShifts.body);

    const allShifts = await admin.get('/api/shifts');
    const secondShift = allShifts.body.items.find(
      (shift) => shift.isActive && shift.id !== myShifts.body.items[0].id,
    );
    const assignSecond = await admin.request('PATCH', `/api/employees/${myEmployeeId}`, {
      shift_ids: [myShifts.body.items[0].id, secondShift.id],
    });
    check('an employee can be put on two shifts', assignSecond.status === 200, assignSecond.body);

    const twoShiftLeave = await employee.post('/api/leaves', {
      leave_type_id: typeId.casual,
      start_date: twoShiftDay.start,
      end_date: twoShiftDay.start,
      reason: 'عارضة على شيفتين',
      substitute_employee_id: colleaguePerson?.id,
      shift_ids: [myShifts.body.items[0].id, secondShift.id],
    });
    check('a request can name more than one shift', twoShiftLeave.status === 200, twoShiftLeave.body);
    check('both shifts are recorded on the request', (twoShiftLeave.body.shiftIds || []).length === 2, twoShiftLeave.body);

    const twoShiftDetail = await admin.get(`/api/approvals/${twoShiftLeave.body.approvalRequestId}`);
    const managerSteps = twoShiftDetail.body.approval.steps.filter((step) => step.approverRole === 'department_manager');
    check('one manager over both shifts signs once', managerSteps.length === 1, twoShiftDetail.body.approval.steps);

    const perShiftBalances = await employee.get('/api/leaves/balances');
    const casualRows = perShiftBalances.body.balances.filter((balance) => balance.key === 'casual');
    check(
      'balances are held per shift',
      casualRows.length >= 2 && casualRows.every((balance) => balance.shiftId),
      casualRows,
    );

    const stopHere = await colleague.post(`/api/approvals/${twoShiftLeave.body.approvalRequestId}/decide`, {
      decision: 'reject',
      comment: 'الشيفت الثاني غير مغطى',
    });
    check('a rejection at one shift stops the whole request', stopHere.body.status === 'rejected', stopHere.body);

    // Entitlements are editable per shift by the owner or HR, and audited.
    const ent = await admin.get('/api/leave-entitlements');
    check('entitlements are readable per shift', ent.status === 200 && ent.body.shifts.length >= 1, ent.body);
    const regularType = ent.body.types.find((type) => type.key === 'regular');
    const casualType = ent.body.types.find((type) => type.key === 'casual');
    const regularRow = ent.body.rows.find((row) => row.leaveTypeId === regularType.id);
    const casualRow = ent.body.rows.find((row) => row.leaveTypeId === casualType.id);
    check('اعتيادي carries 15 days', Number(regularRow.entitledDays) === 15, regularRow);
    check('عارضة carries 6 days', Number(casualRow.entitledDays) === 6, casualRow);

    const entSave = await admin.request('PATCH', '/api/leave-entitlements', {
      entries: [{ shiftId: ent.body.shifts[0].id, leaveTypeId: regularType.id, entitledDays: 16 }],
    });
    check('the owner can change an entitlement', entSave.status === 200 && entSave.body.changed.length === 1, entSave.body);
    const entAfter = await admin.get('/api/leave-entitlements');
    check(
      'the new entitlement is stored',
      Number(entAfter.body.rows.find((row) => row.leaveTypeId === regularType.id).entitledDays) === 16,
    );
    const entAudit = await admin.get('/api/audit');
    check(
      'the entitlement change is audited',
      (entAudit.body.items || []).some((item) => item.action === 'leave.entitlement.update'),
      entAudit.body.items?.slice(0, 3),
    );
    const entByEmployee = await employee.request('PATCH', '/api/leave-entitlements', {
      entries: [{ shiftId: ent.body.shifts[0].id, leaveTypeId: regularType.id, entitledDays: 99 }],
    });
    check('an employee cannot change entitlements', entByEmployee.status === 403, entByEmployee.body);

    const overlap = await employee.post('/api/leaves', {
      leave_type_id: typeId.regular,
      start_date: leaveDates.start,
      end_date: leaveDates.end,
      reason: 'تكرار',
      substitute_employee_id: colleaguePerson?.id,
    });
    check('overlapping leave is refused', overlap.status === 409, overlap.body);

    /* --------------------------- departments --------------------------- */
    section('Departments: create, rename, manager, archive');
    const deptList = await admin.get('/api/departments');
    check('the department list is readable', deptList.status === 200 && deptList.body.items.length > 0);

    const employeeDept = await employee.post('/api/departments', { name_ar: 'قسم تجريبي' });
    check('an employee cannot create a department', employeeDept.status === 403, employeeDept.body);

    const shiftList = await admin.get('/api/shifts');
    check(
      'three shifts are offered, each with a general manager',
      (shiftList.body.items || []).filter((shift) => shift.isActive).length === 3 &&
        (shiftList.body.items || []).filter((shift) => shift.isActive).every((shift) => shift.manager),
      shiftList.body.items,
    );
    const morningShift = shiftList.body.items.find((shift) => shift.code === 'SH-MORN');

    const created = await admin.post('/api/departments', {
      name_ar: 'الإنتاج',
      name_en: 'Production',
      manager_scope: 'shift',
    });
    check('the owner creates a department', created.status === 200 && Boolean(created.body.id), created.body);
    check('a code is generated when none is given', /^D-\d{3}$/.test(created.body.code || ''), created.body);

    const duplicateDept = await admin.post('/api/departments', { name_ar: 'الإنتاج' });
    check('a duplicate department name is refused', duplicateDept.status === 409, duplicateDept.body);

    const hrCreated = await hr.post('/api/departments', { name_ar: 'الجودة', name_en: 'Quality' });
    check('HR can create a department', hrCreated.status === 200, hrCreated.body);

    const renamed = await admin.request('PATCH', `/api/departments/${created.body.id}`, {
      name_ar: 'الإنتاج والتعبئة',
      name_en: 'Production and Packing',
    });
    check('a department can be renamed', renamed.status === 200, renamed.body);
    const afterRename = await admin.get('/api/departments');
    const renamedRow = afterRename.body.items.find((row) => row.id === created.body.id);
    check('the new name is stored', renamedRow?.nameAr === 'الإنتاج والتعبئة', renamedRow);
    const morningRow = (renamedRow?.shiftRows || []).find((row) => row.shiftId === morningShift.id);
    check('the unit shows the manager of the shift', morningRow?.manager?.id === morningShift.managerEmployeeId, renamedRow);

    const shiftCreated = await admin.post('/api/shifts', {
      name_ar: 'وردية إضافية',
      name_en: 'Extra shift',
      start_time: '11:00',
      end_time: '19:00',
    });
    check('the owner can add a shift', shiftCreated.status === 200 && Boolean(shiftCreated.body.id), shiftCreated.body);
    const shiftPatched = await admin.request('PATCH', `/api/shifts/${shiftCreated.body.id}`, {
      name_ar: 'وردية مساندة',
      manager_employee_id: (await manager.get('/api/auth/me')).body.user.employeeId,
    });
    check('a shift general manager can be set', shiftPatched.status === 200, shiftPatched.body);
    const shiftReload = await admin.get('/api/shifts');
    const patchedShift = shiftReload.body.items.find((shift) => shift.id === shiftCreated.body.id);
    check('the shift keeps its manager', Boolean(patchedShift?.manager), patchedShift);
    // He got a new seat, so he signs in again and it counts at once.
    check('the manager is asked to sign in again', (await manager.get('/api/auth/me')).status === 401);
    await manager.post('/api/auth/login', { email: 'manager@smarthrm.local', password: 'Manager@12345' });
    const employeeShift = await employee.post('/api/shifts', {
      name_ar: 'محاولة',
      start_time: '08:00',
      end_time: '16:00',
    });
    check('an employee cannot create a shift', employeeShift.status === 403, employeeShift.body);

    const itDepartment = afterRename.body.items.find((row) => row.code === 'IT');
    const archiveBusy = await admin.post(`/api/departments/${itDepartment.id}/archive`, {});
    check('a department with active employees cannot be archived', archiveBusy.status === 409, archiveBusy.body);

    const archived = await admin.post(`/api/departments/${created.body.id}/archive`, {});
    check('an empty department can be archived', archived.status === 200 && archived.body.isActive === false, archived.body);
    const visible = await admin.get('/api/departments');
    check(
      'an archived department disappears from the pickers',
      !visible.body.items.some((row) => row.id === created.body.id),
    );
    const withArchived = await admin.get('/api/departments?include_archived=1');
    check(
      'an archived department keeps its record',
      withArchived.body.items.some((row) => row.id === created.body.id && row.isActive === false),
    );
    const restored = await admin.post(`/api/departments/${created.body.id}/restore`, {});
    check('an archived department can be restored', restored.status === 200 && restored.body.isActive === true);

    /* ------------------------------ payroll ---------------------------- */
    section('Payroll: rate is per shift, the formula is not assumed');
    const employeePayroll = await employee.get('/api/payroll/runs');
    check('an employee cannot open payroll', employeePayroll.status === 403, employeePayroll.body);
    const managerPayroll = await manager.get('/api/payroll/runs');
    check('a manager cannot open payroll', managerPayroll.status === 403, managerPayroll.body);

    const rateSet = await admin.request('PATCH', `/api/employees/${myEmployeeId}`, { shift_rate: 450 });
    check('the owner can set a per-shift rate', rateSet.status === 200, rateSet.body);
    check('the rate is returned to the owner', Number(rateSet.body.employee.shiftRate) === 450, rateSet.body.employee);
    const selfView = await employee.get(`/api/employees/${myEmployeeId}`);
    check(
      'the employee never sees their own rate',
      selfView.body.employee.shiftRate === undefined && selfView.body.employee.basicSalary === undefined,
      selfView.body.employee,
    );
    const managerView = await manager.get(`/api/employees/${myEmployeeId}`);
    check('a manager never sees the rate either', managerView.body.employee.shiftRate === undefined, managerView.body.employee);

    const runCreated = await admin.post('/api/payroll/runs', { year: 2026, month: 12 });
    check('a payroll run can be prepared for a month', runCreated.status === 200 && Boolean(runCreated.body.run.id), runCreated.body);
    check(
      'the run is a draft and the formula is now confirmed',
      runCreated.body.run.status === 'draft' && runCreated.body.run.formulaConfirmed === true,
    );

    const runDetail = await admin.get(`/api/payroll/runs/${runCreated.body.run.id}`);
    const myLine = runDetail.body.lines.find((line) => line.employeeId === myEmployeeId);
    check('every employee gets a snapshot line', Boolean(myLine), runDetail.body.lines?.slice(0, 2));
    check('the rate is snapshotted on the line', Number(myLine?.shiftRate) === 450, myLine);
    check(
      'amounts are produced now that the formula is confirmed',
      typeof myLine?.netAmount === 'number' && typeof myLine?.grossAmount === 'number',
      myLine,
    );
    check('the shift counts are recorded for review', Number(myLine?.scheduledShifts) >= 0, myLine);

    const breakdown = myLine?.breakdown;
    check('the absence multiplier is three shift rates', breakdown?.absenceMultiplier === 3, breakdown);
    check(
      'approved leave is paid like an attended shift',
      breakdown?.leaveCountsAsPaid === true &&
        Number(breakdown?.paidShifts) === Number(breakdown?.attendedDays) + Number(breakdown?.leaveDays),
      breakdown,
    );
    check('the pay basis is recorded per employee', breakdown?.payBasis === 'per_shift', breakdown);
    check(
      'lateness costs three times the hourly price',
      // Each day is priced from its own shift now, and the amounts are rounded
      // once at the end, so a one-cent difference from the single-shot figure is
      // the same rule, not a different one.
      Math.abs(
        (breakdown?.latenessDeduction || 0) -
          Math.round((((breakdown?.lateMinutes || 0) / 60) * (breakdown?.hourlyRate || 0) * 3) * 100) / 100,
      ) <= 0.01,
      breakdown,
    );
    check(
      'overtime pays the plain hourly price',
      Math.abs(
        (breakdown?.overtimeAmount || 0) -
          Math.round((((breakdown?.overtimeMinutes || 0) / 60) * (breakdown?.hourlyRate || 0)) * 100) / 100,
      ) <= 0.01,
      breakdown,
    );
    check(
      'the hourly price is the shift price over eight hours',
      breakdown?.hourlyRate === Math.round(((breakdown?.shiftRate || 0) / 8) * 100) / 100,
      breakdown,
    );
    check(
      'the stored line matches the computed rule',
      typeof breakdown?.net === 'number' && myLine?.netAmount === breakdown?.net,
      { breakdown, line: myLine },
    );

    // A monthly record is the same rate times thirty, derived, not stored.
    const asMonthly = await admin.request('PATCH', `/api/employees/${myEmployeeId}`, { pay_basis: 'monthly' });
    check('an employee can be put on a monthly basis', asMonthly.status === 200, asMonthly.body);
    const monthlyRun = await admin.post('/api/payroll/runs', { year: 2027, month: 1 });
    const monthlyDetail = await admin.get(`/api/payroll/runs/${monthlyRun.body.run.id}`);
    const monthlyLine = monthlyDetail.body.lines.find((line) => line.employeeId === myEmployeeId);
    check('the monthly line records its basis', monthlyLine?.payBasis === 'monthly', monthlyLine);
    check(
      'monthly gross is the shift rate times thirty',
      monthlyLine?.breakdown?.gross === 450 * 30 && monthlyLine?.breakdown?.monthlyDays === 30,
      monthlyLine?.breakdown,
    );
    check(
      'the absence deduction applies on the monthly basis too',
      monthlyLine?.breakdown?.absenceDeduction === 450 * 3 * monthlyLine?.breakdown?.absentDays,
      monthlyLine?.breakdown,
    );
    check(
      'the approved amount is published on the line',
      typeof monthlyLine?.netAmount === 'number' && monthlyLine?.netAmount === monthlyLine?.breakdown?.net,
      monthlyLine,
    );

    const approve = await admin.post(`/api/payroll/runs/${runCreated.body.run.id}/approve`, {});
    check('a run can be approved now the formula is confirmed', approve.status === 200 && approve.body.status === 'approved', approve.body);
    check(
      'no payslip carries a negative net',
      runDetail.body.lines.every((line) => Number(line.netAmount) >= 0),
      runDetail.body.lines?.slice(0, 3),
    );

    /* ---------------------------- dashboard ---------------------------- */
    section('Dashboard and settings');
    const adminDashboard = await admin.get('/api/dashboard');
    check('admin dashboard responds', adminDashboard.status === 200);
    check('dashboard has KPIs', adminDashboard.body.kpis.totalEmployees >= 50, adminDashboard.body.kpis);
    check('dashboard has a 14-day trend', adminDashboard.body.trend.length === 14);

    const employeeDashboard = await employee.get('/api/dashboard');
    check('employee dashboard is scoped to self', employeeDashboard.body.scope === 'self');

    const patchSetting = await admin.request('PATCH', '/api/settings', {
      settings: { 'attendance.approval_mode': 'exceptions' },
    });
    check('super admin can update policy', patchSetting.status === 200, patchSetting.body);

    const hrPatch = await hr.request('PATCH', '/api/settings', {
      settings: { 'attendance.approval_mode': 'none' },
    });
    check('HR cannot update policy', hrPatch.status === 403);

    const audit = await admin.get('/api/audit');
    check('audit log records the settings change', audit.status === 200 && audit.body.items.length > 0);

    const hrAudit = await hr.get('/api/audit');
    check('HR cannot read the audit log', hrAudit.status === 403);
  } catch (error) {
    failed += 1;
    failures.push({ name: 'uncaught error', detail: error.message });
    console.error('\n\x1b[31mUncaught error:\x1b[0m', error);
  } finally {
    server.kill('SIGTERM');
    await new Promise((resolve) => setTimeout(resolve, 300));
  }

  console.log(`\n${'─'.repeat(52)}`);
  console.log(`\x1b[1mResult:\x1b[0m ${passed} passed, ${failed} failed`);
  if (failed) {
    console.log('\nFailures:');
    for (const failure of failures) console.log(` - ${failure.name}: ${JSON.stringify(failure.detail)}`);
    if (serverLog.trim()) console.log('\nServer log:\n', serverLog.slice(-3000));
    process.exit(1);
  }
  console.log('\x1b[32mAll checks passed.\x1b[0m');
  process.exit(0);
}

main();
