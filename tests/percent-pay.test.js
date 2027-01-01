/**
 * The representative's money: a fixed monthly part that may be empty, and a share of
 * the value of his work, which finance types for each month. He has no attendance, so
 * nothing of the four rules touches him, and the percentage is as secret as a salary.
 *
 * Run with: node tests/percent-pay.test.js
 */
import { check, finish, startApp } from './helpers/app.js';
import { ROLE_KEYS, signInRoles } from './helpers/roles.js';
import { setSetting } from '../src/db.js';
import { payslipRows } from '../src/payslip-pdf.js';
import { payIsMissing } from '../src/services/employee-pay.js';

const app = await startApp();
const { db } = app;
const YEAR = 2026;
const MONTH = 10;
const MONEY = ['owner', 'super_admin', 'finance_manager'];

try {
  const roles = await signInRoles(app);
  const { finance_manager: finance, owner, super_admin: admin, hr_manager: hr, representative } = roles;
  const rep = representative.employeeId;
  const other = db.prepare('SELECT id FROM employees WHERE id NOT IN (SELECT employee_id FROM users WHERE employee_id IS NOT NULL) ORDER BY id LIMIT 1').get().id;
  // Everybody else is paid by the month, so only the representative can hold it back.
  db.prepare("UPDATE employees SET pay_basis = 'monthly', monthly_salary = 9000, pay_method = 'manual', bank_account = '123456789012'").run();
  db.prepare("UPDATE employees SET pay_basis = 'per_shift', monthly_salary = NULL WHERE id = ?").run(rep);
  db.prepare('UPDATE employees SET shift_rate = 500 WHERE id = ?').run(rep);
  // Days that would cost anybody else: he was absent, late, early, and worked a holiday.
  db.prepare('DELETE FROM attendance_records WHERE employee_id = ?').run(rep);
  const shift = db.prepare('SELECT id FROM shifts ORDER BY id LIMIT 1').get().id;
  const day = (date, status, extra = {}) =>
    db.prepare('INSERT INTO attendance_records (employee_id, work_date, shift_id, status, check_in_at, late_minutes, early_departure_minutes, overtime_minutes, worked_minutes) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 400)')
      .run(rep, date, shift, status, status === 'absent' ? null : `${date}T07:00:00.000Z`, extra.late || 0, extra.early || 0, extra.over || 0);
  day('2026-10-04', 'absent');
  day('2026-10-05', 'late', { late: 90 });
  day('2026-10-06', 'present', { early: 60, over: 120 });
  db.prepare("INSERT INTO holidays (company_id, name_ar, name_en, holiday_date, scope) SELECT 1, 'عطلة', 'Holiday', '2026-10-06', 'all' WHERE NOT EXISTS (SELECT 1 FROM holidays WHERE holiday_date = '2026-10-06')").run();
  setSetting(db, 'payroll.insurance_enabled', true);

  const save = (body, who = finance) => who.patch(`/api/employees/${rep}`, body);
  const card = async (who = finance) => (await who.get(`/api/employees/${rep}`)).body.employee;
  const work = (amount, who = finance) => who.post('/api/payroll/work', { year: YEAR, month: MONTH, items: [{ employee_id: rep, work_amount: amount }] });

  console.log('\nWriting his pay');
  check('a shift price left from before is not his pay: he is waiting for it', payIsMissing(db, rep) && (await card()).payPending === true);
  check('a representative cannot be paid by the shift or the hour', (await save({ pay_basis: 'per_shift' })).status === 400 && (await save({ pay_basis: 'hourly', hourly_rate: 50 })).status === 400);
  check('a share is by the month, never by the shift', (await finance.patch(`/api/employees/${other}`, { pay_basis: 'per_shift', pay_by_percent: true, work_percent: 5 })).status === 400);
  for (const bad of [0, -3, 101, 'abc']) check(`a percentage of ${bad} is refused`, (await save({ pay_by_percent: true, work_percent: bad })).status === 400);
  await save({ pay_basis: 'monthly', pay_by_percent: true, monthly_salary: null, work_percent: null });
  check('with neither part written his pay is missing, as for anybody else', payIsMissing(db, rep) && (await card()).payPending === true);
  const fixedOnly = await save({ monthly_salary: 4000 });
  check('a fixed part alone is a pay', fixedOnly.status === 200 && !payIsMissing(db, rep));
  await save({ pay_basis: 'monthly', pay_by_percent: true, monthly_salary: null, work_percent: 7.5 });
  const his = await card();
  check('and so is the percentage alone', !payIsMissing(db, rep) && his.payByPercent === true && his.workPercent === 7.5 && his.monthlySalary === null && his.payPending === false, his);
  check('the list answers both for whoever sees pay', (await owner.get('/api/employees?pageSize=200')).body.items.find((row) => row.id === rep).workPercent === 7.5);

  console.log('\nThe month');
  const unpaid = (await finance.post('/api/payroll/runs', { year: YEAR, month: MONTH - 1 })).body.run;
  await save({ monthly_salary: null, work_percent: null });
  await finance.post(`/api/payroll/runs/${unpaid.id}/recompute`);
  const stopped = await finance.post(`/api/payroll/runs/${unpaid.id}/submit`);
  check('a month with neither part written is stopped, and says what is missing', stopped.status === 409 && stopped.body.error.message.includes('من غير مرتب ثابت ولا نسبة'), stopped.body);
  await finance.del(`/api/payroll/runs/${unpaid.id}`);
  await save({ work_percent: 7.5 });
  const run = (await finance.post('/api/payroll/runs', { year: YEAR, month: MONTH })).body.run;
  const line = async () => (await finance.get(`/api/payroll/runs/${run.id}`)).body.lines.find((row) => row.employeeId === rep);
  const gapsNow = async () => (await finance.get(`/api/payroll/runs/${run.id}`)).body.priceGaps.lines;
  check('the month says whose work is not written yet', (await gapsNow()).some((gap) => gap.workMissing && gap.nameAr === his.nameAr), await gapsNow());
  const early = await finance.post(`/api/payroll/runs/${run.id}/submit`);
  check('and is not sent without it, by name', early.status === 409 && early.body.error.message.includes(his.nameAr) && early.body.error.message.includes('قيمة شغله'), early.body);
  check('nor approved', (await admin.post(`/api/payroll/runs/${run.id}/approve`)).status === 409);
  const list = (await finance.get(`/api/payroll/work?year=${YEAR}&month=${MONTH}`)).body;
  check('the work list names him, waiting', list.missing === 1 && list.items.length === 1 && list.items[0].workAmount === null && list.canWrite, list);
  check('a value below zero or not a number is refused', (await work(-1)).status === 400 && (await work('x')).status === 400);
  check('and so is a value for somebody not paid that way', (await finance.post('/api/payroll/work', { year: YEAR, month: MONTH, items: [{ employee_id: other, work_amount: 5 }] })).status === 400);
  check('the owner reads the values and does not write them', (await owner.get(`/api/payroll/work?year=${YEAR}&month=${MONTH}`)).body.canWrite === false && (await work(5, owner)).status === 403);
  await work(0);
  check('a zero is a value: he did nothing, and the month may go on', (await gapsNow()).length === 0 && (await line()).workShare === 0);
  await work(182350.75);
  const share = await line();
  check('the share is the work times the percentage, and the draft is priced again', share.workShare === 13676.31 && share.grossAmount === 13676.31 && share.workAmount === 182350.75 && share.workPercent === 7.5, [share.workShare, share.grossAmount]);
  check('an old shift price never becomes his fixed part', share.monthlySalary === null && share.shiftRate === null, [share.monthlySalary, share.shiftRate]);
  check('nothing of the four rules touches him, nor a holiday', [share.absentShifts, share.latenessAmount, share.earlyAmount, share.overtimeAmount, share.breakdown.absenceDeduction, share.breakdown.holidayAmount].every((value) => Number(value) === 0), share.breakdown);
  await save({ monthly_salary: 3000 });
  await finance.post(`/api/payroll/runs/${run.id}/recompute`);
  check('with a fixed part he gets both', (await line()).grossAmount === 16676.31 && (await line()).monthlySalary === 3000);

  console.log('\nEverything else works for him as for everybody');
  db.prepare("INSERT INTO loans (company_id, employee_id, amount, months, installment, remaining_amount, status, first_deduction_month) VALUES (1, ?, 1200, 3, 400, 1200, 'approved', ?)").run(rep, `${YEAR}-${MONTH}`);
  db.prepare("INSERT INTO payroll_adjustments (company_id, employee_id, period_year, period_month, kind, amount, reason_ar) VALUES (1, ?, ?, ?, 'deduction', 150, 'خصم تجربة')").run(rep, YEAR, MONTH);
  await owner.post('/api/bonuses', { year: YEAR, month: MONTH, kind: 'bonus', reason: 'أحسن مندوب', items: [{ employee_id: rep, amount: 700 }] });
  await finance.post('/api/payroll/incentives', { year: YEAR, month: MONTH, employee_id: rep, amount: 200, reason_ar: 'حافز' });
  await finance.post('/api/payroll/advances', { year: YEAR, month: MONTH, percent: 10, paid_on: '2026-10-12', employee_ids: [rep] });
  const full = await line();
  check('instalment, deduction, bonus, incentive and insurance', full.loanAmount === 400 && full.deductionAmount === 150 && full.bonusAmount === 700 && full.incentiveAmount === 200 && full.insuranceAmount === 10, full);
  check('the net is all of them together', full.netAmount === 16676.31 + 700 + 200 - 400 - 150 - 10, full.netAmount);
  check('and the advance comes off what is left to pay', full.advanceAmount === 1667.63 && full.payableAmount === Math.round((full.netAmount - 1667.63) * 100) / 100, [full.advanceAmount, full.payableAmount]);
  check('he is on the cash sheet when he is paid in cash', (await finance.get(`/api/payroll/cash?year=${YEAR}&month=${MONTH}`)).body.items.some((row) => row.employeeId === rep));
  const report = (await finance.get(`/api/reports/payroll?year=${YEAR}&month=${MONTH}`)).body;
  const row = report.rows.find((each) => each.employeeCode === full.employeeCode);
  check('the report shows the work and the share beside his price', report.columns.some((column) => column.key === 'workShare') && row.workAmount === 182350.75 && row.workShare === 13676.31 && row.basis.includes('7.5'), row);

  console.log('\nHis payslip');
  const approved = await admin.post(`/api/payroll/runs/${run.id}/approve`);
  check('the month is approved', approved.status === 200, approved.body);
  check('the value is settled with it', (await work(1)).status === 409);
  const slip = (await representative.get('/api/payroll/my-payslips')).body.items[0];
  const rows = payslipRows(slip);
  const shareRow = rows.find((each) => each.label === 'نسبة من الشغل');
  check('says «نسبة من الشغل: قيمة الشغل × النسبة»', shareRow?.detail === 'قيمة الشغل 182,350.75 × 7.5%' && shareRow.amount === '13,676.31', shareRow);
  check('and his fixed part, and no shifts or attendance', rows.some((each) => each.label === 'المرتب الثابت' && each.amount === '3,000.00') && !rows.some((each) => /حضور|الشفت|شفتات/.test(`${each.section || ''} ${each.label || ''}`)), rows.map((each) => each.section || each.label));
  await save({ work_percent: 50 });
  const later = (await finance.get(`/api/payroll/work?year=${YEAR}&month=${MONTH}`)).body.items[0];
  check('a new percentage does not rewrite an approved month', later.percent === 7.5 && later.share === 13676.31, later);

  console.log('\nAs secret as a salary');
  for (const key of ROLE_KEYS.filter((name) => !MONEY.includes(name))) {
    const answers = [await roles[key].get(`/api/payroll/work?year=${YEAR}&month=${MONTH}`), await roles[key].post('/api/payroll/work', { year: YEAR, month: MONTH, items: [{ employee_id: rep, work_amount: 1 }] })];
    const files = [await roles[key].get('/api/employees?pageSize=200'), await roles[key].get(`/api/employees/${rep}`), await roles[key].get('/api/payroll/readiness')];
    const said = JSON.stringify(files.map((file) => file.body));
    check(`${key}: refused the work, and sees no percentage`, answers.every((answer) => answer.status === 403) && !/"workPercent":\d|"payByPercent":true|work_percent/.test(said), answers.map((answer) => answer.status));
  }
  check('HR cannot write it either', (await save({ pay_by_percent: true }, hr)).status === 403 && (await save({ work_percent: 9 }, hr)).status === 403);
  const log = db.prepare("SELECT action, before_json, after_json FROM audit_logs WHERE entity_id = ? AND (before_json LIKE '%work_percent%' OR after_json LIKE '%work_percent%')").all(String(rep));
  check('in the log it is under pay, which the log hides from whoever may not see pay', log.length > 0 && log.every((entry) => entry.action === 'employee.pay'), log.map((entry) => entry.action));
  check('the typed values are in the log', db.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'payroll.work.set'").get().n >= 2);

  console.log('\nBack to an ordinary pay');
  await finance.patch(`/api/employees/${other}`, { pay_basis: 'monthly', pay_by_percent: true, work_percent: 12 });
  await finance.patch(`/api/employees/${other}`, { pay_basis: 'per_shift' });
  const back = (await finance.get(`/api/employees/${other}`)).body.employee;
  check('choosing another way of paying ends the share', back.payByPercent === false && back.payBasis === 'per_shift', back);
} finally {
  app.close();
}

finish();
