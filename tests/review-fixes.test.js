/**
 * Faults found while reviewing the 29 December merge.
 *
 * Run with: node tests/review-fixes.test.js
 */
import { check, finish, startApp } from './helpers/app.js';
import { computePayFromDays, dayPricing } from '../src/payroll.js';
import { applyPermissionCover, computeMetrics } from '../src/services/attendance.js';
import { dropOldCodes } from '../cloudflare/tick.js';

const app = await startApp();
const { db, owner, client } = app;
const one = (sql, ...params) => db.prepare(sql).get(...params);
const go = (sql, ...params) => db.prepare(sql).run(...params);
const late = (start, end, workDate, checkInAt) =>
  computeMetrics({ shift: { start_time: start, end_time: end, grace_minutes: 10 }, workDate, checkInAt, checkOutAt: null, timeZone: 'UTC' }).lateMinutes;

console.log('\nLateness around midnight');
check('noon to midnight, five minutes early', late('12:00', '00:00', '2026-12-15', '2026-12-15T11:55:00Z') === 0);
check('noon to midnight, half an hour late', late('12:00', '00:00', '2026-12-15', '2026-12-15T12:30:00Z') === 20);
check('a midnight start punched just before midnight', late('00:00', '08:00', '2026-12-15', '2026-12-15T23:50:00Z') === 0);
check('a night shift punched after midnight, on either date',
  late('23:00', '06:00', '2026-12-15', '2026-12-16T00:10:00Z') === 60 && late('23:00', '06:00', '2026-12-16', '2026-12-16T00:10:00Z') === 60);
check('a night shift on time', late('23:00', '06:00', '2026-12-15', '2026-12-15T22:55:00Z') === 0);

console.log('\nAn advance is the cash that was handed over');
go('UPDATE employees SET shift_rate = COALESCE(shift_rate, 100)');
const [first, second, third] = db.prepare('SELECT * FROM employees WHERE archived_at IS NULL ORDER BY id').all();
const [year, month] = [2027, 3];
go('DELETE FROM attendance_records WHERE employee_id IN (?, ?, ?)', first.id, second.id, third.id);
go('DELETE FROM holidays');
go("UPDATE employees SET pay_basis = 'per_shift', shift_id = 1, shift_rate = 200 WHERE id IN (?, ?)", first.id, second.id);
go('DELETE FROM employee_shift_rates WHERE employee_id IN (?, ?)', first.id, second.id);
go('DELETE FROM employee_shifts WHERE employee_id IN (?, ?)', first.id, second.id);
const work = (id, day) => go(
  `INSERT INTO attendance_records (employee_id, work_date, shift_id, status, check_in_at, check_out_at, worked_minutes)
   VALUES (?, ?, 1, 'present', ?, ?, 480)`, id, `2027-03-${day}`, `2027-03-${day}T07:00:00Z`, `2027-03-${day}T15:00:00Z`);
for (const day of ['01', '02', '03', '04']) work(first.id, day);
const recorded = await owner.json('POST', '/api/payroll/advances', { year, month, percent: 50, paid_on: '2027-03-05' });
check('an advance is recorded for the two who worked', recorded.body.employees >= 1, recorded);
const stored = () => one('SELECT amount FROM payroll_advances WHERE employee_id = ? AND period_year = ? AND period_month = ?', first.id, year, month).amount;
check('half of four shifts is 400', stored() === 400, stored());
for (const day of ['08', '09', '10', '11']) work(first.id, day);
const again = await owner.json('POST', '/api/payroll/advances', { year, month, percent: 50, paid_on: '2027-03-12' });
check('pressing it again does not rewrite the cash', stored() === 400 && again.body.kept >= 1, again.body);
const run = (await owner.json('POST', '/api/payroll/runs', { year, month })).body.run;
const line = () => one('SELECT * FROM payroll_lines WHERE run_id = ? AND employee_id = ?', run.id, first.id);
check('the month takes off 400, not half of eight shifts', line().gross_amount === 1600 && line().advance_amount === 400, line());
await owner.json('PATCH', `/api/payroll/advances/${first.id}`, { year, month, paid_on: '2027-03-06' });
check('correcting the date leaves the money', stored() === 400);

console.log('\nApproval and the bank file');
go("UPDATE employees SET pay_method = 'bank'");
db.prepare('SELECT id FROM employees').all().forEach((row, index) => go('UPDATE employees SET bank_account = ? WHERE id = ?', `15200${String(index).padStart(7, '0')}`, row.id));
go('UPDATE employees SET bank_account = NULL WHERE id = ?', second.id);
const approved = await owner.json('POST', `/api/payroll/runs/${run.id}/approve`, {});
check('the month is approved', approved.status === 200, approved.body);
const bank = await (await owner.send('GET', `/api/payroll/runs/${run.id}/bank-file?format=csv`)).text();
check('nobody is transferred zero, and an idle person with no account blocks nothing', bank.includes(first.employee_code) && !bank.includes(second.employee_code), bank.slice(0, 200));
check('an approved month cannot be approved again', approved.status === 200 && (await owner.json('POST', `/api/payroll/runs/${run.id}/approve`, {})).status === 409);

console.log('\nA permission comes off once');
const shift = one('SELECT * FROM shifts WHERE id = 1');
go("UPDATE shifts SET start_time = '09:00', end_time = '17:00', grace_minutes = 0 WHERE id = 1");
go("INSERT INTO permission_requests (employee_id, kind, request_date, shift_id, minutes, covered_minutes, status) VALUES (?, 'late_arrival', '2027-04-05', 1, 60, 60, 'approved')", first.id);
const punch = '2027-04-05T08:30:00Z'; // 10:30 in Cairo, before summer time
const raw = computeMetrics({ shift: { ...shift, start_time: '09:00', end_time: '17:00', grace_minutes: 0 }, workDate: '2027-04-05', checkInAt: punch, checkOutAt: null, timeZone: 'Africa/Cairo' });
const net = applyPermissionCover(db, first.id, '2027-04-05', raw, 1).metrics.lateMinutes;
check('ninety minutes late with an hour allowed is thirty', raw.lateMinutes === 90 && net === 30, { raw: raw.lateMinutes, net });
go("INSERT INTO attendance_records (employee_id, work_date, shift_id, status, check_in_at, late_minutes) VALUES (?, '2027-04-05', 1, 'late', ?, ?)", first.id, punch, net);
const charged = () => dayPricing(db, one('SELECT * FROM employees WHERE id = ?', first.id), '2027-04-05', '2027-04-05').days[0].lateMinutes;
check('payroll charges the thirty that are left', charged() === 30, charged());
go("UPDATE attendance_records SET late_minutes = 90 WHERE employee_id = ? AND work_date = '2027-04-05'", first.id);
check('also when the record was not corrected yet', charged() === 30, charged());

console.log('\nA holiday worked by the hour');
go("INSERT INTO holidays (company_id, name_ar, name_en, holiday_date, is_recurring, scope) VALUES (1, 'عطلة', 'Holiday', '2027-05-03', 0, 'all')");
go("INSERT INTO attendance_records (employee_id, work_date, shift_id, status, check_in_at, worked_minutes) VALUES (?, '2027-05-03', 1, 'present', '2027-05-03T07:00:00Z', 480)", third.id);
const hourly = () => computePayFromDays({ payBasis: 'hourly', hourlyRate: 50, pricing: dayPricing(db, one('SELECT * FROM employees WHERE id = ?', third.id), '2027-05-01', '2027-05-31', { payBasis: 'hourly' }) }).breakdown.gross;
check('eight hours at 50 are paid double', hourly() === 800, hourly());
go("UPDATE attendance_records SET holiday_substitute = 1 WHERE employee_id = ? AND work_date = '2027-05-03'", third.id);
check('and once when a day off is taken instead', hourly() === 400, hourly());

console.log('\nLeave corrections');
const employee = client();
await employee.login('employee@smarthrm.local', 'Employee@12345');
const me = (await employee.json('GET', '/api/auth/me')).body.user.employeeId;
if (me) {
  const type = one("SELECT id FROM leave_types WHERE deducts_balance = 1 ORDER BY id LIMIT 1").id;
  const mine = 1;
  await owner.json('PATCH', `/api/employees/${me}`, { shift_ids: [mine] });
  await employee.json('GET', '/api/leaves/balances?year=2027');
  const cover = (await employee.json('GET', '/api/leaves/substitutes')).body.items[0]?.id;
  const ask = (start, end) => employee.json('POST', '/api/leaves', {
    leave_type_id: type, start_date: start, end_date: end, shift_ids: [mine], reason: 'test', substitute_employee_id: cover,
  });
  await ask('2027-06-06', '2027-06-06');
  go('UPDATE leave_balances SET entitled_days = 0, carried_over = 0, used_days = 0 WHERE employee_id = ?', me);
  const refused = await ask('2027-06-13', '2027-06-14');
  await owner.json('POST', `/api/employees/${me}/leave-adjustments`, { leaveTypeId: type, year: 2027, days: 5, reason: 'extra days' });
  const allowed = await ask('2027-06-13', '2027-06-14');
  check('days added by hand can be taken', refused.status === 400 && allowed.status === 200, { refused: refused.body, allowed: allowed.body });
  const other = one('SELECT id FROM employees WHERE id <> ? ORDER BY id DESC LIMIT 1', me).id;
  check("a colleague's permission balance is refused", (await employee.json('GET', `/api/permission-requests?employee_id=${other}`)).status === 403);
}

console.log('\nA cancelled day punched again');
if (me) {
  go("UPDATE settings SET value_json = '\"flag\"' WHERE key = 'attendance.geofence_enforcement'");
  go("DELETE FROM attendance_records WHERE employee_id = ? AND work_date >= date('now', '-2 day')", me);
  go("DELETE FROM attendance_events WHERE employee_id = ?", me);
  const entered = await employee.json('POST', '/api/attendance/check-in', { method: 'web' });
  await employee.json('POST', '/api/attendance/check-out', { method: 'web' });
  await owner.json('POST', `/api/attendance/${entered.body.record.id}/cancel`, { reason: 'wrong punch' });
  const today = await employee.json('GET', '/api/attendance/today');
  check('the check-in button opens again', today.body.canCheckIn === true && !today.body.record, today.body.record);
  const back = await employee.json('POST', '/api/attendance/check-in', { method: 'web' });
  check('the new punch has no old check-out', back.status === 200 && !back.body.record.checkOutAt, back.body);
  check('and can be closed', (await employee.json('POST', '/api/attendance/check-out', { method: 'web' })).status === 200);
}

console.log('\nPassword sheet and door codes');
const before = await employee.json('GET', '/api/auth/me');
await owner.json('POST', '/api/users/credential-sheet', {});
const after = await employee.json('GET', '/api/auth/me');
check('a new sheet signs people out', before.status === 200 && before.body.user && !(after.body?.user), { before: before.status, after: after.status });
go("INSERT INTO kiosk_devices (id, company_id, branch_id, label, secret_hash) VALUES (900, 1, 1, 'door', 'x')");
for (const [hash, used, expires] of [['a', null, '2026-01-01T00:00:00Z'], ['b', me || 1, '2026-01-01T00:00:00Z'], ['c', null, new Date().toISOString()]]) {
  go('INSERT INTO qr_tokens (company_id, branch_id, kiosk_device_id, token_hash, expires_at, used_by_employee_id) VALUES (1, 1, 900, ?, ?, ?)', hash, expires, used);
}
dropOldCodes(db);
check('old unused door codes go, used and fresh ones stay', db.prepare('SELECT token_hash AS h FROM qr_tokens ORDER BY h').all().map((row) => row.h).join('') === 'bc');

app.close();
finish();
