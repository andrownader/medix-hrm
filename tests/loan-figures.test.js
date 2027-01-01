/**
 * A loan the owner changes, what each of the next two reads, and what the person reads
 * afterwards: the whole, which instalment, what was taken and what is left.
 *
 * Run with: node tests/loan-figures.test.js
 */
import { check, finish, startApp } from './helpers/app.js';
import { signInRoles } from './helpers/roles.js';
import { payslipRows } from '../src/payslip-pdf.js';

const app = await startApp();
const { db } = app;

try {
  const { owner, super_admin: system, finance_manager: finance, accountant, hr_manager: hr, employee } = await signInRoles(app);

  console.log('\nThe owner changes it');
  const asked = await employee.post('/api/loans', { amount: 6000, months: 6, reason: 'سبب' });
  const id = asked.body.loan.id;
  check('the person asks', asked.status === 200 && asked.body.loan.adjusted === false, asked.body);
  const steps = db.prepare('SELECT approver_role, approver_employee_id FROM approval_steps WHERE approval_request_id = ? ORDER BY level').all(asked.body.loan.approvalRequestId);
  check('three signatures, in order: owner, finance, accounts', steps.map((step) => step.approver_role).join() === 'owner,finance_manager,accountant', steps);
  check('each held by the seat, not by a name', steps.every((step) => step.approver_employee_id === null), steps);
  for (const [name, who, status] of [['finance', finance, 403], ['accounts', accountant, 403], ['the person', employee, 403], ['HR', hr, 404]]) {
    check(`${name} cannot change it`, (await who.post(`/api/loans/${id}/adjust`, { amount: 1 })).status === status);
  }
  const changed = await owner.post(`/api/loans/${id}/adjust`, { amount: 4000, months: 4 });
  check('the owner changes the amount and the months', changed.status === 200 && changed.body.loan.installment === 1000, changed.body);
  const read = (await finance.get(`/api/loans/${id}`)).body.loan;
  check('finance reads the new figures, that they were changed, and what was asked', read.amount === 4000 && read.months === 4 && read.adjusted && read.requestedAmount === 6000 && read.requestedMonths === 6, read);
  const title = db.prepare('SELECT title_ar FROM approval_requests WHERE id = ?').get(read.approvalRequestId).title_ar;
  check('and the title says the same', title.includes('4000') && title.includes('عدّلها صاحب العمل') && title.includes('6000'), title);
  check('the person is told', employee.told().some((row) => row.type === 'loan_changed' && row.body_ar.includes('4000')));
  const again = await system.post(`/api/loans/${id}/adjust`, { amount: 5000, months: 4 });
  check('the system manager may do it in his place, and it says so', again.status === 200 && db.prepare('SELECT title_ar FROM approval_requests WHERE id = ?').get(read.approvalRequestId).title_ar.includes('عدّلها مدير النظام'));
  check('what was asked for stays the first figure', again.body.loan.requestedAmount === 6000);
  db.prepare('UPDATE approval_requests SET current_level = 2 WHERE id = ?').run(read.approvalRequestId);
  check('after his signature the figures are fixed', (await owner.post(`/api/loans/${id}/adjust`, { amount: 1000 })).status === 409);
  const mine = await system.post('/api/loans', { amount: 900, months: 3 });
  check('nobody changes his own loan', (await system.post(`/api/loans/${mine.body.loan.id}/adjust`, { amount: 9000 })).status === 403);

  console.log('\nMonth after month');
  // A thousand over three: 333.33 three times leaves a piastre, and the last one takes it.
  db.prepare("UPDATE loans SET status = 'approved', amount = 1000, months = 3, installment = 333.33, remaining_amount = 1000, first_deduction_month = '2025-01' WHERE id = ?").run(id);
  db.prepare("UPDATE employees SET pay_basis = 'monthly', monthly_salary = 9000 WHERE id = ?").run(employee.employeeId);
  const month = async (number, approve = true) => {
    const run = (await finance.post('/api/payroll/runs', { year: 2025, month: number })).body.run;
    if (approve) {
      db.prepare("UPDATE payroll_lines SET snapshot_json = json_set(snapshot_json, '$.breakdown.missingRate', json('false'), '$.missingRate', json('false')) WHERE run_id = ?").run(run.id);
      const answer = await system.post(`/api/payroll/runs/${run.id}/approve`);
      if (answer.status !== 200) throw new Error(JSON.stringify(answer.body));
    }
    return run;
  };
  const slip = async (number) => (await employee.get('/api/payroll/my-payslips')).body.items.find((row) => row.periodYear === 2025 && row.periodMonth === number);
  await month(1);
  const first = await slip(1);
  check('the payslip shows the whole loan, instalment 1 of 3, this month and what is left',
    JSON.stringify(first.loan) === JSON.stringify({ total: 1000, number: 1, months: 3, amount: 333.33, left: 666.67 }), first.loan);
  const printed = payslipRows(first);
  const cell = (label) => printed.find((row) => row.label === label)?.amount;
  check('the PDF prints the same four', cell('إجمالي السلفة') === '1,000.00' && cell('القسط') === '1 من 3' && cell('خصم القسط') === '333.33' && cell('الباقي') === '666.67', printed.slice(-5));
  check('the deduction row names the instalment too', first.deductions.find((row) => row.key === 'loan').reasonAr === 'قسط 1 من 3');
  const second = await month(2, false);
  await month(3, false);
  const draftOf = async (id2) => (await finance.get(`/api/payroll/runs/${id2}`)).body.lines.find((row) => row.employeeId === employee.employeeId).loanAmount;
  check('a month still a draft has its instalment', (await draftOf(second.id)) === 333.33);
  db.prepare("DELETE FROM payroll_runs WHERE period_month = 3 AND period_year = 2025").run();
  await system.post(`/api/payroll/runs/${second.id}/approve`);
  if ((await slip(2)) === undefined) {
    db.prepare("UPDATE payroll_lines SET snapshot_json = json_set(snapshot_json, '$.missingRate', json('false'), '$.breakdown.missingRate', json('false')) WHERE run_id = ?").run(second.id);
    await system.post(`/api/payroll/runs/${second.id}/approve`);
  }
  await month(3);
  const last = await slip(3);
  check('the last instalment carries the piastre: 333.34, and nothing is left', last.loan.number === 3 && last.loan.amount === 333.34 && last.loan.left === 0, last.loan);
  check('the first payslip still says what it said', JSON.stringify((await slip(1)).loan) === JSON.stringify(first.loan));
  const settled = (await employee.get('/api/loans/mine')).body.items.find((row) => row.id === id);
  check('and his loans page says it is paid: 3 of 3', settled.status === 'settled' && settled.paidInstallments === 3 && settled.remainingAmount === 0, settled);
  await month(4);
  check('no fourth instalment', (await slip(4)).loan === null);
} finally {
  app.close();
}

finish();
