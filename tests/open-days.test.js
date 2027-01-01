/**
 * A day with one punch of its two, whose shift is over, is not paid until somebody
 * completes it, and it is not an absence. Completing it makes it a normal day, in a
 * month still being prepared at once; an approved month never changes.
 *
 * Run with: node tests/open-days.test.js
 */
import { busiestMonth, check, finish, startApp } from './helpers/app.js';
import { typeWork } from './helpers/fifty.js';
import { readPdf } from './helpers/pdf.js';
import { computePayFromDays, dayPricing, setShiftRate } from '../src/payroll.js';
import { ownPayslip } from '../src/api/payroll.js';
import { monthSheet } from '../src/payroll-sheets.js';
import { payslipRows } from '../src/payslip-pdf.js';
import { runNotificationRules } from '../src/api/notifications.js';
import { openDays } from '../src/services/open-days.js';
import { addDays, toDateString, zonedToUtc } from '../src/time.js';

const TZ = 'Africa/Cairo';
const at = (date, clock, zone = TZ) => {
  const [hour, minute] = clock.split(':').map(Number);
  return new Date(zonedToUtc(date, hour * 60 + minute, zone)).toISOString();
};
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/* ------------------------- what the day comes to ------------------------- */
{
  const app = await startApp();
  const { db } = app;
  try {
    const person = db.prepare('SELECT * FROM employees WHERE archived_at IS NULL ORDER BY id DESC LIMIT 1').get();
    for (const table of ['attendance_records', 'permission_requests', 'leave_requests', 'employee_shifts']) db.prepare(`DELETE FROM ${table} WHERE employee_id = ?`).run(person.id);
    db.prepare('DELETE FROM holidays').run();
    const newShift = (name, start, end) =>
      Number(db.prepare("INSERT INTO shifts (company_id, code, name_ar, name_en, start_time, end_time, break_minutes, grace_minutes) VALUES (1, ?, ?, ?, ?, ?, 0, 0)").run(name, name, name, start, end).lastInsertRowid);
    const day = newShift('Day', '09:00', '17:00');
    const night = newShift('Night', '23:00', '07:00');
    db.prepare('UPDATE employees SET shift_id = ? WHERE id = ?').run(day, person.id);
    for (const [shift, main] of [[day, 1], [night, 0]]) {
      db.prepare('INSERT INTO employee_shifts (employee_id, shift_id, is_primary) VALUES (?, ?, ?)').run(person.id, shift, main);
      setShiftRate(db, person.id, shift, 500);
    }
    person.shift_id = day;
    const type = db.prepare('SELECT id FROM leave_types ORDER BY id LIMIT 1').get().id;

    const clear = () => { for (const table of ['attendance_records', 'permission_requests', 'leave_requests', 'holidays']) db.prepare(`DELETE FROM ${table}`).run(); };
    const record = (date, { shift = day, checkIn = null, checkOut = null, status = 'present', late = 0, worked = 0, overtime = 0, cancelled = 0, start = null, end = null } = {}) =>
      Number(db.prepare(
        `INSERT INTO attendance_records (employee_id, work_date, shift_id, status, check_in_at, check_out_at, late_minutes, worked_minutes, overtime_minutes, is_cancelled, shift_start, shift_end)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(person.id, date, shift, status, checkIn, checkOut, late, worked, overtime, cancelled, start, end).lastInsertRowid);
    const full = (date, extra = {}) => record(date, { checkIn: at(date, '09:00'), checkOut: at(date, '17:00'), worked: 480, ...extra });
    const pay = (payBasis, { now = new Date('2025-07-05T12:00:00Z'), ...extra } = {}) => {
      const pricing = dayPricing(db, { ...person, pay_basis: payBasis }, '2025-06-01', '2025-06-30', { payBasis, now });
      return computePayFromDays({ payBasis, pricing, ...extra });
    };
    const byShift = (options) => pay('per_shift', options);
    const byMonth = (options) => pay('monthly', { monthlySalary: 9000, ...options });
    const byHour = (options) => pay('hourly', { hourlyRate: 50, ...options });
    const openOn = (now) => openDays(db, { from: '2025-06-01', to: '2025-06-30', employeeId: person.id, now: new Date(now) }).map((row) => row.date);

    console.log('\nEach way of being paid');
    full('2025-06-01');
    const complete = [byShift(), byMonth(), byHour()].map((line) => [line.gross, line.deductions, line.net]);
    check('complete days come to what they always did', same(complete, [[500, 0, 500], [9000, 0, 9000], [400, 0, 400]]), complete);
    record('2025-06-02', { checkIn: at('2025-06-02', '10:30'), late: 90, overtime: 60 });
    const [shift, month, hour] = [byShift(), byMonth(), byHour()];
    check('by the shift an open day adds nothing', shift.gross === 500 && shift.net === 500, [shift.gross, shift.net]);
    check('by the month one day\'s wage comes off', month.gross === 9000 && month.breakdown.openDayDeduction === 300 && month.net === 8700, [month.gross, month.net]);
    check('by the hour it was nothing already', hour.gross === 400 && hour.net === 400);
    check('it is no absence, for any of them', [shift, month, hour].every((line) => line.breakdown.absentDays === 0 && Number(line.breakdown.absenceDeduction || 0) === 0));
    check('and nobody is charged its lateness or paid its overtime', [shift, month, hour].every((line) => Number(line.breakdown.latenessDeduction || 0) === 0 && Number(line.overtimeAmount || line.breakdown.overtimeAmount || 0) === 0));
    check('it is counted, with its date, and what completing it brings', [shift, month, hour].every((line) => line.breakdown.openDays === 1 && line.breakdown.openDayList[0].date === '2025-06-02' && line.breakdown.openDayList[0].missing === 'out')
      && same([shift, month, hour].map((line) => line.breakdown.openDayList[0].amount), [500, 300, null]), shift.breakdown.openDayList);

    console.log('\nWhich days are open');
    clear();
    record('2025-06-02', { checkOut: at('2025-06-02', '17:00'), status: 'absent' });
    check('a check-out with no check-in is open too, whatever the status says', byShift().breakdown.openDayList[0]?.missing === 'in' && byShift().breakdown.absentDays === 0 && byMonth().net === 8700, byMonth().net);
    clear();
    record('2025-06-02', { status: 'present' });
    check('a day HR wrote as present with no times is paid', byShift().gross === 500 && byMonth().net === 9000 && byShift().breakdown.openDays === 0);
    clear();
    record('2025-06-02', { checkIn: at('2025-06-02', '09:00'), status: 'business_trip' });
    check('and so is a mission HR wrote', byShift().gross === 500 && byShift().breakdown.openDays === 0);
    clear();
    record('2025-06-02', { checkIn: at('2025-06-02', '09:00') });
    db.prepare("INSERT INTO permission_requests (employee_id, kind, request_date, minutes, status) VALUES (?, 'early_departure', '2025-06-02', 120, 'approved')").run(person.id);
    check('a permit for leaving early does not complete the day', byShift().gross === 0 && byShift().breakdown.openDays === 1);
    clear();
    record('2025-06-02', { checkIn: at('2025-06-02', '09:00'), cancelled: 1 });
    check('a cancelled day is not open: it is decided', byMonth().breakdown.openDays === 0 && openOn('2025-07-05T12:00:00Z').length === 0);
    clear();
    db.prepare('DELETE FROM employee_shift_rates WHERE employee_id = ? AND shift_id = ?').run(person.id, night);
    record('2025-06-02', { shift: night, checkIn: at('2025-06-02', '23:00') });
    const unpriced = byShift();
    check('an open day with no price holds nobody\'s month back', !(unpriced.breakdown.missing || []).length && unpriced.net === 0 && unpriced.breakdown.openDayList[0].amount === null, unpriced.breakdown.missing);
    setShiftRate(db, person.id, night, 500);

    console.log('\nA day still running');
    clear();
    record('2025-06-10', { checkIn: at('2025-06-10', '09:00') });
    const running = { now: new Date(at('2025-06-10', '16:59')) };
    check('before its shift ends it is a day like before', byShift(running).gross === 500 && byMonth(running).net === 9000 && byShift(running).breakdown.openDays === 0);
    check('and it is open from the minute the shift is over', openOn(at('2025-06-10', '17:00')).length === 1);
    db.prepare("UPDATE attendance_records SET shift_start = '12:00', shift_end = '20:00'").run();
    check('his own hours on the day are the ones that count', openOn(at('2025-06-10', '19:59')).length === 0 && openOn(at('2025-06-10', '20:00')).length === 1);

    console.log('\nA night shift');
    clear();
    record('2025-06-10', { shift: night, checkIn: at('2025-06-10', '22:50') });
    check('it runs across midnight, and is not open in the middle', openOn(at('2025-06-11', '00:30')).length === 0 && openOn(at('2025-06-11', '06:59')).length === 0);
    check('it is open once it ends, on the day it started', same(openOn(at('2025-06-11', '07:00')), ['2025-06-10']));
    check('and is not paid', byShift().gross === 0 && byMonth().net === 8700);
    db.prepare("UPDATE companies SET timezone = 'America/New_York'").run();
    clear();
    record('2025-06-10', { checkIn: at('2025-06-10', '09:00', 'America/New_York') });
    check('the clock is the lab\'s own', openOn(at('2025-06-10', '16:59', 'America/New_York')).length === 0 && openOn(at('2025-06-10', '17:00', 'America/New_York')).length === 1);
    db.prepare('UPDATE companies SET timezone = ?').run(TZ);

    console.log('\nAn official holiday');
    clear();
    db.prepare("INSERT INTO holidays (company_id, name_ar, name_en, holiday_date, scope) VALUES (1, 'عطلة', 'Holiday', '2025-06-10', 'all')").run();
    const idle = [byShift(), byMonth(), byHour()].map((line) => line.net);
    const onHoliday = record('2025-06-10', { checkIn: at('2025-06-10', '09:00') });
    const left = [byShift(), byMonth(), byHour()];
    check('left open, it is paid as a holiday he did not work', same(left.map((line) => line.net), idle), [left.map((line) => line.net), idle]);
    check('and is still listed, with what completing it brings', same(left.map((line) => line.breakdown.openDayList.map((row) => [row.holiday, row.amount])), [[[true, 500]], [[true, 300]], [[true, null]]]), left.map((line) => line.breakdown.openDayList));
    db.prepare('UPDATE attendance_records SET check_out_at = ?, worked_minutes = 480 WHERE id = ?').run(at('2025-06-10', '17:00'), onHoliday);
    const worked = [byShift(), byMonth(), byHour()].map((line) => line.net);
    check('completed, it is a holiday he worked', same(worked, [idle[0] + 500, idle[1] + 300, idle[2] + 800]), [worked, idle]);

    console.log('\nWhat is never taken twice');
    clear();
    record('2025-06-10', { checkIn: at('2025-06-10', '09:00') });
    record('2025-06-10', { shift: night, checkIn: at('2025-06-10', '23:00') });
    const two = byMonth();
    check('two open shifts on one date are one day\'s wage by the month', two.breakdown.openDayDeduction === 300 && two.breakdown.openDayList.length === 2 && two.breakdown.openDayList.reduce((sum, row) => sum + row.amount, 0) === 300, two.breakdown.openDayList);
    db.prepare('UPDATE attendance_records SET check_out_at = ?, worked_minutes = 480 WHERE shift_id = ?').run(at('2025-06-10', '17:00'), day);
    check('and none when he completed one of them', byMonth().breakdown.openDayDeduction === 0 && byShift().gross === 500);
    clear();
    record('2025-06-10', { checkIn: at('2025-06-10', '09:00') });
    const leave = Number(db.prepare("INSERT INTO leave_requests (employee_id, leave_type_id, start_date, end_date, days, reason, status) VALUES (?, ?, '2025-06-10', '2025-06-10', 1, 'x', 'approved')").run(person.id, type).lastInsertRowid);
    db.prepare("INSERT INTO leave_request_days (leave_request_id, employee_id, shift_id, work_date, charge) VALUES (?, ?, ?, '2025-06-10', 'pay')").run(leave, person.id, day);
    check('a leave charged to pay on the same date is not a second day', byMonth().net === 8700, byMonth().net);
    db.prepare('UPDATE leave_request_days SET shift_id = ?').run(night);
    check('nor is one charged for his other shift of that date', byMonth().net === 8700 && byMonth().breakdown.unpaidLeaveDays === 1, byMonth().net);
    db.prepare("UPDATE leave_request_days SET charge = 'balance', shift_id = ?").run(day);
    check('and a leave off the balance pays the day, punch or no punch', byMonth().net === 9000 && byMonth().breakdown.openDays === 0, byMonth().net);
    clear();
    for (let n = 1; n <= 30; n += 1) record(`2025-06-${String(n).padStart(2, '0')}`, { checkIn: at(`2025-06-${String(n).padStart(2, '0')}`, '09:00') });
    check('the whole month open takes the salary and no more', byMonth().net === 0 && byMonth({ monthlySalary: 100 }).breakdown.openDayDeduction <= 100, byMonth().net);
    db.prepare('UPDATE employees SET pay_by_percent = 1, work_percent = 10 WHERE id = ?').run(person.id);
    check('somebody paid a share of his work has no days to complete', openOn('2025-07-05T12:00:00Z').length === 0);
  } finally {
    app.close();
  }
}

/* ------------------------ the month, from end to end ---------------------- */
const app = await startApp({ lab: true });
const { db } = app;
const one = (sql, ...args) => db.prepare(sql).get(...args);
const all = (sql, ...args) => db.prepare(sql).all(...args);
try {
  const [fin, hr, owner, chemist] = [await app.as('fin'), await app.as('hr'), await app.as('owner'), await app.as('employee')];
  const { year, month, text } = busiestMonth(db);
  db.prepare('INSERT OR IGNORE INTO employee_shift_rates (employee_id, shift_id, rate) SELECT employee_id, shift_id, 400 FROM employee_shifts').run();
  typeWork(db, { year, month });
  // Every day is complete but the ones this test opens.
  db.prepare('UPDATE attendance_records SET is_cancelled = 1 WHERE (check_in_at IS NULL) <> (check_out_at IS NULL)').run();
  const punched = (employeeId) => one('SELECT * FROM attendance_records WHERE employee_id = ? AND substr(work_date, 1, 7) = ? AND check_in_at IS NOT NULL AND check_out_at IS NOT NULL AND COALESCE(is_cancelled, 0) = 0 AND late_minutes = 0 AND overtime_minutes = 0 AND early_departure_minutes = 0 AND work_date NOT IN (SELECT holiday_date FROM holidays) ORDER BY work_date LIMIT 1', employeeId, text);
  const mine = chemist.user.employeeId;
  db.prepare("UPDATE employees SET pay_basis = 'monthly', monthly_salary = 9000 WHERE id = ?").run(mine);
  const colleague = all("SELECT e.id FROM employees e WHERE e.pay_basis = 'per_shift' AND e.pay_by_percent = 0 AND e.id <> ? AND EXISTS (SELECT 1 FROM employee_shifts s WHERE s.employee_id = e.id)", mine).map((row) => row.id).find((id) => punched(id) && id !== hr.user.employeeId && id !== fin.user.employeeId);
  const [monthlyDay, shiftDay] = [punched(mine), punched(colleague)];
  const open = (row) => db.prepare('UPDATE attendance_records SET check_out_at = NULL, worked_minutes = 0, overtime_minutes = 0, early_departure_minutes = 0 WHERE id = ?').run(row.id);
  const clockOf = (iso) => new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(iso));
  const runId = (await fin.json('POST', '/api/payroll/runs', { year, month })).body.run.id;
  const opened = async (person = fin) => (await person.json('GET', `/api/payroll/runs/${runId}`)).body;
  const lineOf = (answer, id) => answer.lines.find((row) => row.employeeId === id);
  const whole = await opened();
  check('with every day complete the month says nothing', whole.openDays.count === 0 && whole.lines.every((line) => line.openDays === 0));

  console.log('\nFinance sees it before sending the month');
  open(monthlyDay);
  open(shiftDay);
  const refused = await fin.json('POST', `/api/payroll/runs/${runId}/submit`);
  check('figures that moved since he opened the month are shown before they are sent', refused.status === 409 && refused.body.error.details?.repriced === true, refused.body);
  const draft = await opened();
  const info = draft.openDays;
  const code = (id) => one('SELECT employee_code AS code FROM employees WHERE id = ?', id).code;
  check('by person and date', same(info.items.map((row) => [row.employeeCode, row.date]).sort(), [[code(mine), monthlyDay.work_date], [code(colleague), shiftDay.work_date]].sort()) && info.items.every((row) => row.nameAr && row.missing === 'out'), info.items);
  const price = info.items.find((row) => row.employeeId === colleague).amount;
  check('how many, and what they come to', info.count === 2 && info.people === 2 && price > 0 && info.amount === 300 + price, info.amount);
  check('which is what the lines lost', Math.round((lineOf(whole, mine).netAmount - lineOf(draft, mine).netAmount) * 100) === 30000 && Math.round(lineOf(whole, colleague).grossAmount - lineOf(draft, colleague).grossAmount) === Math.round(price), [lineOf(whole, mine).netAmount, lineOf(draft, mine).netAmount]);
  check('and everybody else is as he was', draft.lines.every((line) => [mine, colleague].includes(line.employeeId) || line.netAmount === lineOf(whole, line.employeeId).netAmount));
  check('the column has the day, and the money of the salary', lineOf(draft, mine).openDays === 1 && lineOf(draft, mine).openDayAmount === 300 && lineOf(draft, colleague).openDays === 1 && lineOf(draft, colleague).openDayAmount === 0);

  console.log('\nHR sees days, and never the money');
  const list = (await hr.json('GET', `/api/attendance-missing?from=${text}-01&to=${addDays(`${text}-28`, 3).slice(0, 7) === text ? addDays(`${text}-28`, 3) : `${text}-28`}`)).body;
  const shown = list.items.find((row) => row.id === monthlyDay.id);
  check('the page says the day is not paid until completed, above the rest', shown.unpaid === true && shown.monthClosed === false && list.unpaid === 2 && list.items.slice(0, 2).every((row) => row.unpaid), [shown, list.unpaid]);
  check('with no amount anywhere in it', !/amount|salary|rate|price/i.test(JSON.stringify(Object.keys(shown))) && !JSON.stringify(list).includes('300'));
  const today = toDateString(new Date(), TZ);
  const first = (await hr.json('GET', '/api/attendance-missing')).body;
  check('it opens from the start of last month', first.from === `${addDays(`${today.slice(0, 7)}-01`, -1).slice(0, 7)}-01` && first.to === today, first.from);
  check('HR may not open the month itself', (await hr.json('GET', `/api/payroll/runs/${runId}`)).status === 403);
  const ready = (await hr.json('GET', '/api/payroll/readiness')).body;
  check('readiness says how many there are, and who completes them', ready.openDays.days === first.unpaid && ready.openDays.canComplete === true && !('amount' in ready.openDays), ready.openDays);
  check('finance reads the count and is sent to HR', same([(await fin.json('GET', '/api/payroll/readiness')).body.openDays].map((row) => [row.days, row.canComplete]), [[ready.openDays.days, false]]));

  console.log('\nThe papers');
  const slipOf = (id) => ownPayslip(db, one('SELECT l.*, r.period_year, r.period_month, r.status AS run_status, r.approved_at FROM payroll_lines l JOIN payroll_runs r ON r.id = l.run_id WHERE l.run_id = ? AND l.employee_id = ?', runId, id));
  const taken = slipOf(mine).deductions.find((row) => row.key === 'openDays');
  check('the payslip has its own line, by the month with its amount', slipOf(mine).openDays === 1 && taken.amount === 300 && /لحد ما تكتمل/.test(taken.reasonAr), taken);
  check('by the shift it has the days and takes nothing', slipOf(colleague).openDays === 1 && !slipOf(colleague).deductions.find((row) => row.key === 'openDays').amount);
  const report = (await fin.json('GET', `/api/reports/payroll?year=${year}&month=${month}`)).body;
  const keys = report.columns.map((column) => column.key);
  check('the report has the count beside the other days', keys[keys.indexOf('absentShifts') + 1] === 'openDays' && report.rows.find((row) => row.employeeCode === code(mine)).openDays === 1 && report.totals[0].values.openDays === 2, [keys, report.totals]);
  check('and its Excel is built', (await fin.send('GET', `/api/reports/payroll/export.xlsx?year=${year}&month=${month}`)).status === 200);
  const sheet = readPdf(Buffer.from(await (await fin.send('GET', `/api/payroll/runs/${runId}/sheet.pdf`)).arrayBuffer()));
  const columns = monthSheet(one('SELECT * FROM payroll_runs WHERE id = ?', runId), draft.lines).columns.map((column) => column.key);
  check('the month\'s sheet has the days and the money, each in its column', columns.includes('openDays') && columns.includes('openDayAmount') && sheet.some((page) => page.has('ناقصها')), columns);
  const printed = payslipRows(slipOf(colleague)).filter((row) => row.label === 'أيام ناقصها بصمة');
  check('and the payslip on paper counts them for somebody paid by the shift', printed.length >= 1 && printed[0].amount === '1' && /لحد ما تكتمل/.test(printed[0].detail), printed);

  console.log('\nCompleting the day');
  const sent = await fin.json('POST', `/api/payroll/runs/${runId}/submit`);
  check('the warning does not stop the month', sent.status === 200, sent.body);
  const word = one("SELECT body_ar FROM notifications WHERE user_id = ? AND type = 'payroll_submitted' ORDER BY id DESC LIMIT 1", owner.user.id);
  check('the owner reads how many in the message, and on the month', /ناقصها بصمة: 2/.test(word.body_ar) && (await opened(owner)).openDays.count === 2, word);
  const out = clockOf(monthlyDay.check_out_at);
  const fixed = await hr.json('POST', `/api/attendance/${monthlyDay.id}/correct`, { check_out_time: out, reason: 'نسي يبصم انصراف' });
  check('HR writes the time', fixed.status === 200 && fixed.body.record, fixed.body);
  const stored = one('SELECT snapshot_json, net_amount FROM payroll_lines WHERE run_id = ? AND employee_id = ?', runId, mine);
  check('the draft is priced again by itself, before anybody opens it', JSON.parse(stored.snapshot_json).breakdown.openDays === 0 && stored.net_amount === lineOf(whole, mine).netAmount, [stored.net_amount, lineOf(whole, mine).netAmount]);
  const back = one('SELECT submitted_at FROM payroll_runs WHERE id = ?', runId);
  check('the month comes back to finance, who is told why', back.submitted_at === null && one("SELECT body_ar FROM notifications WHERE user_id = ? AND type = 'payroll_returned' ORDER BY id DESC LIMIT 1", fin.user.id)?.body_ar.includes(monthlyDay.work_date));
  check('and it is in the log', one("SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'payroll.run.recompute' AND entity_id = ? AND after_json LIKE '%attendance-day%'", String(runId)).n === 1);
  const again = one('SELECT COUNT(*) AS n FROM audit_logs WHERE action = ?', 'payroll.run.recompute').n;
  await hr.json('POST', `/api/attendance/${monthlyDay.id}/correct`, { check_out_time: out, reason: 'نفس الوقت تاني' });
  check('writing the same time again prices nothing', one('SELECT COUNT(*) AS n FROM audit_logs WHERE action = ?', 'payroll.run.recompute').n === again);
  const early = await hr.json('POST', `/api/attendance/${shiftDay.id}/correct`, { check_out_time: clockOf(new Date(new Date(shiftDay.check_in_at).getTime() + 3600000).toISOString()), reason: 'مشي بعد ساعة' });
  const after = lineOf(await opened(), colleague);
  check('a day completed short has everything that goes with it', early.body.record.earlyDepartureMinutes > 0 && after.openDays === 0 && after.grossAmount === lineOf(whole, colleague).grossAmount && after.earlyAmount > 0, [early.body, after.earlyAmount]);

  console.log('\nAn approved month');
  check('it is sent again', (await fin.json('POST', `/api/payroll/runs/${runId}/submit`)).status === 200);
  open(monthlyDay);
  const moved = await owner.json('POST', `/api/payroll/runs/${runId}/approve`);
  check('the owner never approves figures that moved after he opened them', moved.status === 409 && moved.body.error.details?.repriced === true && lineOf(await opened(owner), mine).openDays === 1, moved.body);
  check('and then approves it with the day still open', (await owner.json('POST', `/api/payroll/runs/${runId}/approve`)).status === 200);
  const frozen = all('SELECT * FROM payroll_lines WHERE run_id = ? ORDER BY id', runId);
  const late = await hr.json('POST', `/api/attendance/${monthlyDay.id}/correct`, { check_out_time: out, reason: 'اتكتب بعد الاعتماد' });
  await opened(owner);
  check('completing the day afterwards changes nothing in it', late.status === 200 && same(all('SELECT * FROM payroll_lines WHERE run_id = ? ORDER BY id', runId), frozen));
  open(shiftDay);
  await opened(owner);
  await fin.send('GET', `/api/payroll/runs/${runId}/sheet.pdf`);
  check('and a day opened afterwards does not either', same(all('SELECT * FROM payroll_lines WHERE run_id = ? ORDER BY id', runId), frozen));
  const closed = (await hr.json('GET', `/api/attendance-missing?from=${shiftDay.work_date}&to=${shiftDay.work_date}`)).body;
  check('HR reads that its month is approved', closed.items.find((row) => row.id === shiftDay.id)?.monthClosed === true && closed.unpaid === 0, closed);
  const paper = readPdf(Buffer.from(await (await chemist.send('GET', `/api/payslips/${one('SELECT id FROM payroll_lines WHERE run_id = ? AND employee_id = ?', runId, mine).id}/pdf`)).arrayBuffer()));
  check('his own payslip says it, with the amount', paper.some((page) => page.has('ناقصها') && page.has('300.00')));

  console.log('\nThe reminder');
  const his = one('SELECT shift_id FROM employee_shifts WHERE employee_id = ? ORDER BY is_primary DESC LIMIT 1', mine).shift_id;
  const words = () => all("SELECT body_ar, body_en FROM notifications WHERE user_id = ? AND type = 'missing_punch' ORDER BY id", chemist.user.id);
  const remind = async (date, clock) => { await runNotificationRules(db, { now: new Date(at(date, clock)) }); return words(); };
  db.prepare('DELETE FROM attendance_records WHERE employee_id = ?').run(mine);
  db.prepare("INSERT INTO attendance_records (employee_id, work_date, shift_id, status, check_in_at, shift_start, shift_end) VALUES (?, '2025-06-10', ?, 'present', ?, '23:00', '07:00')").run(mine, his, at('2025-06-10', '23:00'));
  check('nobody is reminded while his night shift is running', (await remind('2025-06-11', '05:00')).length === 0);
  const told = await remind('2025-06-11', '08:30');
  check('after it he is told the day is not paid until completed', told.length === 1 && /مش محسوب في مرتبك لحد ما يكتمل/.test(told[0].body_ar) && /not paid until it is completed/.test(told[0].body_en), told);
  check('once', (await remind('2025-06-11', '09:00')).length === 1);
} finally {
  app.close();
}

finish();
