/**
 * A day of approved leave charged to pay is not paid and is not an absence: by the
 * shift or the hour it earns nothing, by the month it takes one day's wage. Free days
 * and days off the balance are paid as leave always was.
 *
 * Run with: node tests/unpaid-leave.test.js
 */
import { check, finish, startApp } from './helpers/app.js';
import { computePayFromDays, dayPricing, setShiftRate } from '../src/payroll.js';
import { fillRunLines, ownPayslip } from '../src/api/payroll.js';
import { buildPayslipsPdf, payslipRows } from '../src/payslip-pdf.js';

const app = await startApp();
const { db } = app;

try {
  const person = db.prepare('SELECT * FROM employees WHERE archived_at IS NULL ORDER BY id DESC LIMIT 1').get();
  const shiftId = db.prepare('SELECT shift_id FROM employee_shifts WHERE employee_id = ? ORDER BY is_primary DESC LIMIT 1').get(person.id).shift_id;
  setShiftRate(db, person.id, shiftId, 500);
  for (const table of ['attendance_records', 'permission_requests', 'leave_requests']) db.prepare(`DELETE FROM ${table} WHERE employee_id = ?`).run(person.id);
  db.prepare('DELETE FROM holidays').run();
  const type = db.prepare('SELECT id FROM leave_types ORDER BY id LIMIT 1').get().id;

  const record = (date, status) =>
    db.prepare('INSERT INTO attendance_records (employee_id, work_date, shift_id, status, check_in_at, check_out_at, worked_minutes) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(person.id, date, shiftId, status, ...(status === 'present' ? [`${date}T07:00:00.000Z`, `${date}T15:00:00.000Z`, 480] : [null, null, 0]));
  const leave = (date, charge, { status = 'approved', shift = shiftId } = {}) => {
    const id = db.prepare("INSERT INTO leave_requests (employee_id, leave_type_id, start_date, end_date, days, reason, status) VALUES (?, ?, ?, ?, 1, 'x', ?)")
      .run(person.id, type, date, date, status).lastInsertRowid;
    db.prepare('INSERT INTO leave_request_days (leave_request_id, employee_id, shift_id, work_date, charge) VALUES (?, ?, ?, ?, ?)').run(id, person.id, shift, date, charge);
  };
  const pay = (payBasis, extra = {}) => {
    const pricing = dayPricing(db, { ...person, pay_basis: payBasis }, '2025-06-01', '2025-06-30', { payBasis });
    return computePayFromDays({ payBasis, pricing, ...extra });
  };

  record('2025-06-01', 'present');
  record('2025-06-02', 'on_leave'); leave('2025-06-02', 'free');
  record('2025-06-03', 'on_leave'); leave('2025-06-03', 'balance');
  record('2025-06-04', 'on_leave'); leave('2025-06-04', 'pay');
  record('2025-06-05', 'absent'); leave('2025-06-05', 'pay');
  record('2025-06-08', 'absent');

  console.log('\nBy the shift');
  const shift = pay('per_shift');
  check('a free day and a day off the balance are paid, two days charged to pay are not', shift.gross === 1500, shift.gross);
  check('the two days are counted on their own', shift.breakdown.unpaidLeaveDays === 2 && shift.breakdown.leaveDays === 2, [shift.breakdown.unpaidLeaveDays, shift.breakdown.leaveDays]);
  check('neither of them is an absence, whatever the record says', shift.breakdown.absentDays === 1 && shift.breakdown.absenceDeduction === 1500, shift.breakdown.absenceDeduction);
  check('and no money is taken for them: they were never earned', shift.breakdown.unpaidLeaveDeduction === 0);

  console.log('\nBy the month');
  const month = pay('monthly', { monthlySalary: 9000 });
  check('each day takes a thirtieth of the salary', month.breakdown.unpaidLeaveDeduction === 600 && month.gross === 9000, month.breakdown.unpaidLeaveDeduction);
  check('the day off the balance and the free one take nothing', month.net === 9000 - 600 - 1500, month.net);

  console.log('\nBy the hour');
  const hour = pay('hourly', { hourlyRate: 50 });
  check('only the hours worked are paid', hour.gross === 400 && hour.deductions === 0, [hour.gross, hour.deductions]);
  check('and the days are still counted for the sheet', hour.breakdown.unpaidLeaveDays === 2);

  console.log('\nThe edges');
  leave('2025-06-10', 'pay');
  check('a day with no attendance record counts too', pay('monthly', { monthlySalary: 9000 }).breakdown.unpaidLeaveDays === 3);
  leave('2025-06-01', 'pay');
  check('a day he came in after all is paid and not counted', pay('monthly', { monthlySalary: 9000 }).breakdown.unpaidLeaveDays === 3 && pay('per_shift').gross === 1500);
  leave('2025-06-11', 'pay', { status: 'cancelled' });
  check('a leave that is no longer approved takes nothing', pay('monthly', { monthlySalary: 9000 }).breakdown.unpaidLeaveDays === 3);
  leave('2025-06-12', 'pay', { shift: null });
  record('2025-06-12', 'on_leave');
  check('a day written without a shift covers the shift of that day', pay('per_shift').breakdown.unpaidLeaveDays === 4 && pay('per_shift').gross === 1500);
  db.prepare("INSERT INTO holidays (company_id, name_ar, name_en, holiday_date, scope) VALUES (1, 'عطلة', 'Holiday', '2025-06-10', 'all')").run();
  check('a public holiday inside the leave is not taken from him', pay('monthly', { monthlySalary: 9000 }).breakdown.unpaidLeaveDays === 3);
  check('the deduction never passes the salary', pay('monthly', { monthlySalary: 0.01 }).breakdown.unpaidLeaveDeduction <= 0.01);

  console.log('\nWhere it shows');
  db.prepare("UPDATE employees SET pay_basis = 'monthly', monthly_salary = 9000 WHERE id = ?").run(person.id);
  const runId = Number(db.prepare("INSERT INTO payroll_runs (company_id, period_year, period_month, status) VALUES (1, 2025, 6, 'draft')").run().lastInsertRowid);
  fillRunLines(db, runId, 2025, 6);
  const line = (await app.owner.json('GET', `/api/payroll/runs/${runId}`)).body.lines.find((row) => row.employeeId === person.id);
  check('on the payroll screen, with the days and the money', line.unpaidLeaveDays === 3 && line.unpaidLeaveAmount === 900, [line.unpaidLeaveDays, line.unpaidLeaveAmount]);
  const slip = ownPayslip(db, db.prepare(
    `SELECT l.*, r.period_year, r.period_month, r.status AS run_status, r.approved_at
     FROM payroll_lines l JOIN payroll_runs r ON r.id = l.run_id WHERE l.run_id = ? AND l.employee_id = ?`,
  ).get(runId, person.id));
  const taken = slip.deductions.find((row) => row.key === 'unpaidLeave');
  check('on the payslip, as its own line', slip.unpaidLeaveDays === 3 && taken.amount === 900 && taken.reasonAr.startsWith('3 يوم'), taken);
  const rows = payslipRows(slip);
  check('on the PDF, the count and the money', rows.some((row) => row.label === 'إجازة من غير مرتب' && row.amount === '3') && rows.some((row) => row.label === 'إجازة من غير مرتب' && row.amount === '900.00'), rows.map((row) => row.label));
  check('and the PDF is built', buildPayslipsPdf([{ ...slip, status: 'approved' }]).subarray(0, 5).toString() === '%PDF-');
  const report = (await app.owner.json('GET', '/api/reports/payroll?year=2025&month=6')).body;
  check('and in the payroll report, in a column of its own', report.columns.some((column) => column.key === 'unpaidLeaveDays') && report.rows.find((row) => row.employeeCode === line.employeeCode).unpaidLeaveDays === 3);
} finally {
  app.close();
}

finish();
