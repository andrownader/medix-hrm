/**
 * Deduction and overtime numbers: each day of work is priced by the number in force
 * on that day, a line keeps the numbers it was priced with, an approved month never
 * moves, and only the owner, the system manager and the finance manager change them.
 *
 * Run with: node tests/pay-rules.test.js
 */
import { check, finish, startApp } from './helpers/app.js';
import { ROLE_KEYS, signInRoles } from './helpers/roles.js';
import { computePayFromDays, dayPricing, setShiftRate, shiftLengthHours } from '../src/payroll.js';
import { fillRunLines, ownPayslip } from '../src/api/payroll.js';
import { payslipRows } from '../src/payslip-pdf.js';
import { toDateString } from '../src/time.js';

const app = await startApp();
const { db } = app;
const near = (a, b) => Math.abs(Number(a) - Number(b)) < 0.011;

try {
  const roles = await signInRoles(app);
  const person = db.prepare('SELECT * FROM employees WHERE id = ?').get(roles.employee.employeeId);
  db.prepare("UPDATE employees SET pay_basis = 'per_shift' WHERE id = ?").run(person.id);
  person.pay_basis = 'per_shift';
  const shift = db.prepare('SELECT * FROM shifts WHERE id = (SELECT shift_id FROM employee_shifts WHERE employee_id = ? ORDER BY is_primary DESC LIMIT 1)').get(person.id);
  const PRICE = shiftLengthHours(shift) * 100; // a hundred pounds an hour
  setShiftRate(db, person.id, shift.id, PRICE);
  for (const table of ['attendance_records', 'permission_requests']) db.prepare(`DELETE FROM ${table} WHERE employee_id = ?`).run(person.id);
  db.prepare('DELETE FROM holidays').run();

  const day = (date, { late = 0, early = 0, overtime = 0, status = 'present' } = {}) =>
    db
      .prepare(
        `INSERT INTO attendance_records (employee_id, work_date, shift_id, status, check_in_at, check_out_at, late_minutes, early_departure_minutes, overtime_minutes)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(person.id, date, shift.id, status, ...(status === 'absent' ? [null, null] : [`${date}T07:00:00.000Z`, `${date}T15:00:00.000Z`]), late, early, overtime);
  const priced = (from, to) => computePayFromDays({ payBasis: 'per_shift', pricing: dayPricing(db, person, from, to) }).breakdown;
  const rule = (key, value, from) => db.prepare('INSERT INTO pay_rules (key, value, effective_from) VALUES (?, ?, ?)').run(key, value, from);

  console.log('\nThe starting numbers');
  day('2025-03-03', { late: 60, early: 60, overtime: 60 });
  day('2025-03-04', { status: 'absent' });
  const start = priced('2025-03-01', '2025-03-31');
  check('an hour late without permission costs three hours', start.latenessDeduction === 300, start.latenessDeduction);
  check('an hour gone early costs three hours', start.earlyDepartureDeduction === 300, start.earlyDepartureDeduction);
  check('an hour of overtime pays one hour', start.overtimeAmount === 100, start.overtimeAmount);
  check('a day absent costs three shifts', start.absenceDeduction === PRICE * 3, start.absenceDeduction);
  for (const [kind, date] of [['late_arrival', '2025-03-03'], ['early_departure', '2025-03-03']]) {
    db.prepare("INSERT INTO permission_requests (employee_id, kind, request_date, minutes, status) VALUES (?, ?, ?, 120, 'approved')").run(person.id, kind, date);
  }
  check('leaving early with an approved permit costs nothing', priced('2025-03-01', '2025-03-31').earlyDepartureDeduction === 0);
  db.prepare('DELETE FROM permission_requests WHERE employee_id = ?').run(person.id);

  console.log('\nA month with two values');
  day('2025-04-10', { late: 60 });
  day('2025-04-20', { late: 30 });
  day('2025-04-21', { status: 'absent' });
  rule('late', 2, '2025-04-15');
  const two = priced('2025-04-01', '2025-04-30');
  check('each day is priced by the number of its own day', two.latenessDeduction === 400, two.latenessDeduction);
  check('and both numbers are kept, with the day the change counted from',
    JSON.stringify(two.ruleUse.late.map((part) => [part.times, part.quantity, part.price, part.amount, part.since]))
      === JSON.stringify([[3, 1, 100, 300, null], [2, 0.5, 100, 100, '2025-04-15']]), two.ruleUse.late);
  check('the month before the change is not touched', priced('2025-03-01', '2025-03-31').latenessDeduction === 300);
  check('a number nobody changed stays', two.absenceDeduction === PRICE * 3);
  rule('late', 0, '2025-05-01');
  day('2025-05-06', { late: 90 });
  check('a rule of zero takes nothing', priced('2025-05-01', '2025-05-31').latenessDeduction === 0);

  console.log('\nThe saved month and its payslip');
  const runId = Number(db.prepare("INSERT INTO payroll_runs (company_id, period_year, period_month, status) VALUES (1, 2025, 4, 'draft')").run().lastInsertRowid);
  fillRunLines(db, runId, 2025, 4);
  const LINE = `SELECT l.*, r.period_year, r.period_month, r.status AS run_status, r.approved_at
                FROM payroll_lines l JOIN payroll_runs r ON r.id = l.run_id WHERE l.run_id = ? AND l.employee_id = ?`;
  const slip = ownPayslip(db, db.prepare(LINE).get(runId, person.id));
  const late = slip.deductions.filter((row) => row.key.startsWith('lateness'));
  check('the payslip has a row for each number', late.length === 2 && late[0].amount === 300 && late[1].amount === 100, late);
  check('and each row says its number and its dates', late[0].reasonAr.includes('× 3') && late[0].reasonAr.includes('قبل 15/4') && late[1].reasonAr.includes('× 2') && late[1].reasonAr.includes('من 15/4'), late.map((row) => row.reasonAr));
  const printed = payslipRows(slip).filter((row) => row.label === 'خصم التأخير');
  check('the PDF prints the same two rows', printed.length === 2 && printed[0].detail === late[0].reasonAr, printed);
  const sum = slip.deductions.reduce((total, row) => total + Number(row.amount || 0), 0);
  check('and the rows add up to the deductions exactly', near(sum, slip.deductionAmount), { sum, total: slip.deductionAmount });

  db.prepare("UPDATE payroll_runs SET status = 'approved' WHERE id = ?").run(runId);
  const before = db.prepare(LINE).get(runId, person.id);
  rule('late', 5, '2025-04-01');
  const refused = await roles.super_admin.post(`/api/payroll/runs/${runId}/recompute`);
  check('an approved month is not computed again', refused.status === 409, refused.status);
  const after = db.prepare(LINE).get(runId, person.id);
  check('and keeps its figures and its numbers', before.snapshot_json === after.snapshot_json && before.net_amount === after.net_amount);

  console.log('\nThe screen');
  db.prepare('DELETE FROM pay_rules').run();
  const today = toDateString(new Date(), 'Africa/Cairo');
  const allowed = new Set(['owner', 'super_admin', 'finance_manager']);
  for (const key of ROLE_KEYS) {
    const statuses = [(await roles[key].get('/api/pay-rules')).status, (await roles[key].post('/api/pay-rules', { values: {} })).status];
    check(`${key}: ${allowed.has(key) ? 'opens and saves' : 'is refused both ways'}`, statuses.every((status) => status === (allowed.has(key) ? 200 : 403)), statuses);
  }
  const first = (await roles.finance_manager.get('/api/pay-rules')).body;
  check('the four numbers start at 3, 3, 1 and 3', first.rules.map((item) => `${item.key}:${item.value}`).join() === 'late:3,early:3,overtime:1,absence:3', first.rules);
  for (const [name, value] of [['below zero', -1], ['above the top', 11], ['a quarter', 2.25], ['empty', ''], ['a word', 'x']]) {
    check(`${name} is refused`, (await roles.owner.post('/api/pay-rules', { values: { late: value } })).status === 400);
  }
  check('a rule nobody knows is refused', (await roles.owner.post('/api/pay-rules', { values: { bonus: 2 } })).status === 400);
  check('and nothing was written', db.prepare('SELECT COUNT(*) AS c FROM pay_rules').get().c === 0);

  // A draft of this month shows the change at once; the day of the change is today.
  const [year, month] = [Number(today.slice(0, 4)), Number(today.slice(5, 7))];
  db.prepare('DELETE FROM attendance_records WHERE employee_id = ?').run(person.id);
  day(today, { late: 60 });
  const draft = (await roles.finance_manager.post('/api/payroll/runs', { year, month })).body.run;
  const lateOn = async () => (await roles.owner.get(`/api/payroll/runs/${draft.id}`)).body.lines.find((row) => row.employeeId === person.id).latenessAmount;
  check('today costs three hours an hour', (await lateOn()) === 300, await lateOn());
  const saved = await roles.finance_manager.post('/api/pay-rules', { values: { late: 2.5, early: 3 } });
  check('halves are allowed, and only what changed is written', saved.status === 200 && saved.body.changed === 1, saved.body?.changed);
  check('it counts from today', saved.body.rules[0].value === 2.5 && saved.body.rules[0].since === today, saved.body.rules[0]);
  check('and a month still being prepared shows it', (await lateOn()) === 250, await lateOn());
  await roles.owner.post('/api/pay-rules', { values: { late: 2 } });
  const history = (await roles.super_admin.get('/api/pay-rules')).body.history;
  check('the history says who, from what and to what, newest first',
    history.length === 2 && history[0].from === 2.5 && history[0].to === 2 && history[1].from === 3 && Boolean(history[0].byAr) && history[1].roleAr === 'المدير المالي', history);
  const logged = db.prepare("SELECT actor_user_id, before_json, after_json FROM audit_logs WHERE action = 'pay_rule.change' ORDER BY id").all();
  check('every change is in the audit log', logged.length === 2 && logged[0].actor_user_id === roles.finance_manager.userId && logged[0].before_json.includes('3') && logged[0].after_json.includes('2.5'), logged);
} finally {
  app.close();
}

finish();
