/**
 * The fixed weekly day off on an employee's file. It counts wherever working days are
 * counted: leave, the absence report, the missing punches, his own pages and who the
 * dashboard waits for. Every other day of the week is a working day for him, even one
 * the company is closed on.
 *
 * Run with: node tests/weekly-off.test.js
 */
import { check, finish, startApp } from './helpers/app.js';
import { freeLeaveDays } from '../src/services/leave-rules.js';
import { shiftCountsFor } from '../src/payroll.js';
import { weeklyOff } from '../src/services/weekly-off.js';
import { addDays, toDateString, weekdayOf } from '../src/time.js';

const { db, as, close } = await startApp({ lab: true });
const one = (sql, ...values) => db.prepare(sql).get(...values);
const all = (sql, ...values) => db.prepare(sql).all(...values);
const id = (name) => Number(one('SELECT employee_id AS id FROM users WHERE username = ?', name).id);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const today = toDateString(new Date(), 'Africa/Cairo');
const [SUN, TUE, FRI] = [0, 2, 5];
/** The first such weekday on or after a date. */
const next = (from, weekday) => addDays(from, (weekday - weekdayOf(from) + 7) % 7);
// Holidays move with the calendar; the weeks below are plain ones.
db.prepare('DELETE FROM holidays').run();

try {
  const [hr, owner, admin, him, chemA] = [await as('hr'), await as('owner'), await as('admin'), await as('employee'), await as('chem.a')];
  const me = id('employee');
  const path = `/api/employees/${me}`;
  const fileDays = () => one('SELECT weekly_off_days AS days FROM employees WHERE id = ?', me).days;

  /* ------------------------------- writing it ------------------------------ */
  check('the company is closed on Friday only', same(JSON.parse(one("SELECT value_json AS v FROM settings WHERE key = 'work.working_days'").v), [0, 1, 2, 3, 4, 6]));
  check('somebody with none follows his shift and the company', (await hr.json('GET', path)).body.employee.weeklyOffDays === null && weeklyOff(db, me) === null);
  const saved = await hr.json('PATCH', path, { weekly_off_days: [TUE] });
  check('HR sets Tuesday, and the card answers with it', saved.status === 200 && same(saved.body.employee.weeklyOffDays, [TUE]) && fileDays() === '[2]', saved.body);
  check('and the change is in the audit log', one("SELECT after_json AS j FROM audit_logs WHERE action = 'employee.update' AND entity_id = ? ORDER BY id DESC LIMIT 1", String(me)).j.includes('"weekly_off_days":"[2]"'));
  const told = (await him.json('GET', '/api/notifications')).body.items.filter((item) => item.type === 'weekly_off');
  check('he is told, in words', told.length === 1 && told[0].body_ar === 'الثلاثاء' && told[0].body_en === 'Tuesday', told);
  check('he reads it on his own card', same((await him.json('GET', path)).body.employee.weeklyOffDays, [TUE]));
  check('neither he nor his manager changes it', (await him.json('PATCH', path, { weekly_off_days: [] })).status === 403 && (await chemA.json('PATCH', path, { weekly_off_days: [] })).status === 403);
  const bad = [];
  for (const value of [[0, 1, 2, 3, 4, 5, 6], [7], [-1], ['x'], [1.5], 'الجمعة', { day: 5 }]) bad.push((await hr.json('PATCH', path, { weekly_off_days: value })).status);
  check('the whole week, or what is not a day, is refused', bad.every((status) => status === 400) && fileDays() === '[2]', bad);
  await hr.json('PATCH', path, { weekly_off_days: [] });
  check('none ticked goes back to the shift and the company', fileDays() === null);
  const fresh = { first_name_ar: 'سامي', last_name_ar: 'الجديد', first_name_en: 'Sami', last_name_en: 'Newday', department_id: 1, branch_id: 1, hire_date: '2026-12-20', shift_ids: [1] };
  const added = await hr.json('POST', '/api/employees', { ...fresh, weekly_off_days: [FRI, TUE, TUE] });
  check('it is set while adding somebody, more than one day if need be', same(weeklyOff(db, added.body.id), [TUE, FRI]), added.body);
  check('and a wrong one adds nobody', (await hr.json('POST', '/api/employees', { ...fresh, last_name_en: 'Nobody', weekly_off_days: [9] })).status === 400 && !one("SELECT 1 AS n FROM employees WHERE last_name_en = 'Nobody'"));

  /* -------------------------------- leave ---------------------------------- */
  await hr.json('PATCH', path, { weekly_off_days: [TUE] });
  await hr.json('PUT', `/api/leave-rules/people/${me}`, { days: 0 });
  const type = Number(one("SELECT id FROM leave_types WHERE key = 'regular'").id);
  const sunday = next(addDays(today, 10), SUN);
  const week = (person) => person.json('GET', `/api/leaves/preview?leave_type_id=${type}&start_date=${sunday}&end_date=${addDays(sunday, 6)}`);
  const mine = (await week(him)).body;
  const hers = (await week(await as('colleague'))).body;
  const dates = (answer) => answer.charges.map((day) => weekdayOf(day.date));
  check('a week of leave costs him every day but Tuesday, Friday too', same(dates(mine), [0, 1, 3, 4, 5, 6]), mine);
  check('and costs his colleague every day but Friday', same(dates(hers), [0, 1, 2, 3, 4, 6]), hers);
  check('a leave on his day off alone has no working day in it', (await him.json('GET', `/api/leaves/preview?leave_type_id=${type}&start_date=${addDays(sunday, 2)}&end_date=${addDays(sunday, 2)}`)).status === 400);
  check('the free leave days are another number, and stay as they were', freeLeaveDays(db, me) === 0 && mine.free === 0);

  const asked = await him.json('POST', '/api/leaves', { leave_type_id: type, start_date: sunday, end_date: addDays(sunday, 6), substitute_employee_id: id('colleague') });
  check('he asks for that week: six days', asked.body.days === 6, asked.body);
  for (const person of [await as('colleague'), chemA, owner]) await person.json('POST', `/api/approvals/${asked.body.approvalRequestId}/decide`, { decision: 'approve' });
  const calendar = all("SELECT work_date FROM attendance_records WHERE employee_id = ? AND status = 'on_leave' AND work_date >= ? ORDER BY work_date", me, sunday).map((row) => weekdayOf(row.work_date));
  check('once approved, the calendar has him on leave on those days and not on Tuesday', same(calendar, [0, 1, 3, 4, 5, 6]), calendar);
  check('and each day is charged once, six in all', Number(one('SELECT COUNT(*) AS n FROM leave_request_days WHERE leave_request_id = ?', asked.body.id).n) === 6);

  /* ------------------------------ absence, reports --------------------------- */
  const from = next(addDays(today, -200), SUN);
  const to = addDays(from, 6);
  const codeOf = (employeeId) => one('SELECT employee_code AS code FROM employees WHERE id = ?', employeeId).code;
  const absences = async (employeeId) => (await hr.json('GET', `/api/reports/absence?from=${from}&to=${to}&employee_id=${employeeId}`)).body.rows.map((row) => weekdayOf(row.workDate));
  check('with nothing recorded, he is not called absent on Tuesday, and is on Friday', same(await absences(me), [0, 1, 3, 4, 5, 6]), await absences(me));
  check('others are absent by the company\'s week', same(await absences(id('colleague')), [0, 1, 2, 3, 4, 6]));
  const [tuesday, friday] = [addDays(from, 2), addDays(from, 5)];
  const monthly = async () => (await hr.json('GET', `/api/reports/monthly?from=${from}&to=${to}&employee_id=${me}`)).body.rows[0];
  const missing = async () => (await hr.json('GET', `/api/attendance-missing?from=${from}&to=${to}`)).body.items.filter((item) => item.employeeId === me).map((item) => item.workDate);

  // HR wrote an absence on both days: what is written stays, and only Friday is still asked about.
  for (const date of [tuesday, friday]) await hr.json('POST', '/api/attendance/records', { employee_id: me, work_date: date, status: 'absent' });
  check('an absence HR wrote on his day off stays as written', one("SELECT status FROM attendance_records WHERE employee_id = ? AND work_date = ?", me, tuesday).status === 'absent' && (await monthly()).absent === 2 && shiftCountsFor(db, me, from, to).absent === 2);
  check('but the missing-punches page does not ask about it', same(await missing(), [friday]), await missing());
  db.prepare('DELETE FROM attendance_records WHERE employee_id = ? AND work_date BETWEEN ? AND ?').run(me, from, to);

  // He came in on his day off and forgot to check out.
  const worked = await hr.json('POST', '/api/attendance/records', { employee_id: me, work_date: tuesday, check_in_time: '07:00', reason: 'نسي يبصم' });
  check('a day he came in on and left open is still to be fixed', worked.status === 200 && same(await missing(), [tuesday]), [worked.body, await missing()]);
  await hr.json('POST', `/api/attendance/${worked.body.record.id}/correct`, { check_out_time: '15:00', reason: 'نسي يبصم' });
  const counts = shiftCountsFor(db, me, from, to);
  check('coming in on his day off is a normal paid day', (await monthly()).present === 1 && counts.attended === 1 && counts.absent === 0 && (await missing()).length === 0, counts);

  /* ------------------------ his own pages, and the dashboard --------------------- */
  const list = async (person, query) => (await person.json('GET', `/api/attendance?from=${addDays(from, 7)}&to=${addDays(from, 20)}${query}`)).body.daysOff;
  check('his list shows the Tuesdays nobody wrote on as his day off', same((await list(him, '')).map(weekdayOf), [TUE, TUE]), await list(him, ''));
  check('HR sees the same for him, and nothing in a list of everybody', same(await list(hr, `&employee_id=${me}`), await list(him, '')) && same(await list(hr, ''), []));
  check('a manager learns no day off of somebody outside his team', same(await list(await as('calls'), `&employee_id=${me}`), []) && (await list(chemA, `&employee_id=${me}`)).length === 2);
  const weekday = weekdayOf(today);
  db.prepare('DELETE FROM attendance_records WHERE employee_id = ? AND work_date = ?').run(me, today);
  await hr.json('PATCH', path, { weekly_off_days: [(weekday + 3) % 7] });
  const expected = (await admin.json('GET', '/api/dashboard')).body.kpis.notRecordedToday;
  check('on a working day his page does not call it a day off', (await him.json('GET', '/api/attendance/today')).body.dayOff === false);
  await hr.json('PATCH', path, { weekly_off_days: [weekday] });
  const day = (await him.json('GET', '/api/attendance/today')).body;
  check('on his day off it says so, and he can still check in', day.dayOff === true && day.workingDay === false && day.canCheckIn === true, day);
  check('and the dashboard stops waiting for him', (await admin.json('GET', '/api/dashboard')).body.kpis.notRecordedToday === expected - 1);
  await hr.json('PATCH', path, { weekly_off_days: [(weekday + 3) % 7] });
  check('a day the company is closed is a working day for him', (await him.json('GET', '/api/attendance/today')).body.workingDay === true);

  /* ------------------------------- the made-up lab ------------------------------ */
  const fixed = all('SELECT e.id, e.weekly_off_days AS days FROM employees e WHERE e.weekly_off_days IS NOT NULL AND e.id NOT IN (?, ?)', me, added.body.id);
  check('several people in the lab have a fixed day, one of them two', fixed.length >= 5 && fixed.some((row) => JSON.parse(row.days).length === 2), fixed);
  const onDayOff = fixed.flatMap((row) => all('SELECT work_date FROM attendance_records WHERE employee_id = ?', row.id).filter((record) => JSON.parse(row.days).includes(weekdayOf(record.work_date))));
  check('and the attendance it writes never falls on one', onDayOff.length === 0, onDayOff);
  check('its codes stay as they were', codeOf(id('employee')) === 'EMP-0017' && codeOf(id('new.employee')) === 'EMP-0048' && codeOf(id('rep.1')) === 'EMP-0049' && codeOf(id('rep.2')) === 'EMP-0050');
  const pays = ['rep.1', 'rep.2'].map((name) => one('SELECT pay_by_percent AS share, monthly_salary AS fixed, work_percent AS percent, pay_method AS method FROM employees WHERE id = ?', id(name)));
  check('one representative has a fixed part and a share, in cash, and the other a share alone, by bank', pays.every((pay) => pay.share === 1 && pay.percent > 0) && pays[0].fixed > 0 && pays[0].method === 'manual' && pays[1].fixed === null && pays[1].method === 'bank', pays);
  check('more people are paid in cash', Number(one("SELECT COUNT(*) AS n FROM employees WHERE pay_method = 'manual'").n) >= 8);
  const loan = (await (await as('agent')).json('GET', '/api/loans/mine')).body.items[0];
  const paid = Number(one('SELECT SUM(amount) AS n FROM loan_payments WHERE loan_id = ?', loan.id).n);
  check('and somebody has paid back half a loan', loan.status === 'approved' && loan.remainingAmount === loan.amount / 2 && paid === loan.amount / 2, [loan, paid]);
} finally {
  close();
}
finish();
