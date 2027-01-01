/**
 * A month whose pay does not cover the loan instalment. Only what was really taken is
 * recorded as paid; the rest is still owed and comes at the end of the table. Nobody whose
 * pay covers his instalment is paid a piastre more or less than before.
 *
 * Run with: node tests/loan-partial.test.js
 */
import { check, finish, startApp } from './helpers/app.js';
import { readPdf } from './helpers/pdf.js';
import { signInRoles } from './helpers/roles.js';
import { computePayFromDays, loanTaken } from '../src/payroll.js';
import { buildPayslipsPdf, payslipRows } from '../src/payslip-pdf.js';
import { loanOnPayslip, nextPeriod, periodOf } from '../src/services/loan-table.js';
import { toDateString } from '../src/time.js';

const cents = (value) => Math.round(Number(value || 0) * 100) / 100;

console.log('\nThe formula');
{
  // The same numbers on every run, so a failure can be looked at again.
  let seed = 20270103;
  const random = (most) => {
    seed = (seed * 48271) % 2147483647;
    return (seed % (most * 100)) / 100;
  };
  const moved = [];
  const wrong = [];
  const seen = { full: 0, part: 0, none: 0 };
  for (let round = 0; round < 6000; round += 1) {
    const parts = { gross: random(9000), absenceDeduction: random(1500), latenessDeduction: random(400), earlyDeduction: random(200), overtimeAmount: random(600) };
    const use = (amount) => [{ amount, times: 1, quantity: 1, price: amount }];
    const pricing = {
      counts: { attended: 20, onLeave: 1, absent: 1 }, missing: [], holidayPay: [], holidayTotal: 0, assignedRate: 300, assignedShiftId: 1,
      shiftBreakdown: [{ shiftId: 1, hours: 8, ...parts }],
      ruleUse: { absence: use(parts.absenceDeduction), late: use(parts.latenessDeduction), early: use(parts.earlyDeduction), overtime: use(parts.overtimeAmount) },
    };
    const terms = { payBasis: 'per_shift', pricing, insuranceAmount: random(200), incentiveAmount: random(500), bonusAmount: random(300), deductionAmount: random(900), advanceAmount: round % 3 ? 0 : random(4000) };
    const loan = random(3000);
    const { breakdown: pay, ...sums } = computePayFromDays({ ...terms, loanAmount: loan });
    const others = cents(cents(parts.absenceDeduction) + cents(parts.latenessDeduction) + cents(parts.earlyDeduction) + cents(terms.insuranceAmount) + cents(terms.deductionAmount));
    const before = cents(cents(parts.gross) + cents(terms.incentiveAmount) + cents(terms.bonusAmount) + cents(parts.overtimeAmount) - others);
    const room = Math.max(0, cents(before - terms.advanceAmount));
    if (room >= loan) {
      // The formula as it was: the whole instalment off the net, then the advance out of it.
      seen.full += 1;
      const net = cents(before - loan);
      const advance = Math.min(terms.advanceAmount, net);
      const old = [cents(others + loan), net, cents(advance), cents(terms.advanceAmount - advance), cents(net - advance), 0, loan];
      const now = [sums.deductions, sums.net, pay.advanceAmount, pay.advanceExcess, pay.payableAmount, pay.writtenOff, pay.loanAmount];
      if (now.some((value, index) => Math.abs(value - old[index]) > 0.0001)) moved.push({ old, now });
    } else {
      seen[room > 0 ? 'part' : 'none'] += 1;
      if (Math.abs(pay.loanAmount - room) > 0.0001) wrong.push(['taken', pay.loanAmount, room]);
      if (Math.abs(pay.writtenOff - Math.max(0, cents(-before))) > 0.0001) wrong.push(['written off', pay.writtenOff, before]);
      if (sums.net < 0 || Math.abs(sums.net - Math.max(0, cents(before - room))) > 0.0001) wrong.push(['net', sums.net, before, room]);
    }
    if (pay.loanDue !== cents(loan)) wrong.push(['due', pay.loanDue, loan]);
  }
  check(`of 6000 made-up months, ${seen.full} cover the instalment and not one figure of them moved`, seen.full > 1500 && moved.length === 0, moved.slice(0, 2));
  check(`the ${seen.part} that cover a part take exactly what is there, and the ${seen.none} with nothing take nothing`, seen.part > 500 && seen.none > 500 && wrong.length === 0, wrong.slice(0, 3));
  check('never less than nothing, never more than is due', loanTaken(100, -5) === 0 && loanTaken(100, 250) === 100 && loanTaken(100, 40.25) === 40.25);
}

const app = await startApp();
const { db } = app;
const one = (sql, ...params) => db.prepare(sql).get(...params);

try {
  const roles = await signInRoles(app);
  const { owner, super_admin: system, finance_manager: finance, accountant, employee, department_manager: manager, representative } = roles;
  const now = toDateString(new Date(), 'Africa/Cairo').slice(0, 7);
  const today = toDateString(new Date(), 'Africa/Cairo');
  const at = (months) => nextPeriod(now, months);
  // Everybody else is paid plenty, so a month is never stopped by somebody this is not about.
  db.prepare("UPDATE employees SET pay_basis = 'monthly', monthly_salary = 30000, pay_by_percent = 0").run();
  // The flat insurance would take ten pounds of every figure below.
  db.prepare("UPDATE settings SET value_json = 'false' WHERE key = 'payroll.insurance_enabled'").run();
  const earns = (who, salary) => db.prepare('UPDATE employees SET monthly_salary = ? WHERE id = ?').run(salary, who.employeeId);

  const lend = async (who, amount, months) => {
    const loan = (await who.post('/api/loans', { amount, months, reason: 'سبب للاختبار' })).body.loan;
    for (const seat of [owner, finance, accountant]) {
      const answer = await seat.post(`/api/approvals/${loan.approvalRequestId}/decide`, { decision: 'approve' });
      if (answer.status !== 200) throw new Error(JSON.stringify(answer.body));
    }
    return loan.id;
  };
  const read = async (id, who = finance) => (await who.get(`/api/loans/${id}`)).body.loan;
  const rows = (loan) => loan.table.map((row) => `${row.state}:${row.amount}${row.due ? `/${row.due}` : ''}`).join(' ');
  const prepare = async (period) => (await finance.post('/api/payroll/runs', { year: Number(period.slice(0, 4)), month: Number(period.slice(5)) })).body.run;
  const page = async (run, who = finance) => (await who.get(`/api/payroll/runs/${run.id}`)).body;
  const lineOf = async (run, who = employee) => (await page(run)).lines.find((row) => row.employeeId === who.employeeId);
  const approve = async (run) => {
    const answer = await system.post(`/api/payroll/runs/${run.id}/approve`);
    if (answer.status !== 200) throw new Error(JSON.stringify(answer.body));
  };
  const slipOf = async (period, who = employee) => (await who.get('/api/payroll/my-payslips')).body.items.find((row) => periodOf(row.periodYear, row.periodMonth) === period);
  const deduct = (who, period, amount) => finance.post('/api/deductions/direct', { employee_id: who.employeeId, kind: 'fixed', amount, reason_ar: 'سبب للاختبار', year: Number(period.slice(0, 4)), month: Number(period.slice(5)) });
  const adds = (loan) => cents(loan.paidByInstallments + loan.paidByHand + loan.remainingAmount) === loan.amount
    && cents(loan.table.filter((row) => !row.past).reduce((sum, row) => sum + row.amount, 0)) === loan.remainingAmount;

  console.log('\nA part of it: an instalment of 2,000 and 1,000 to take it from');
  const first = await lend(employee, 6000, 3);
  const second = await lend(employee, 900, 3);
  earns(employee, 1000);
  const run1 = await prepare(at(1));
  let line = await lineOf(run1);
  check('the line takes 1,000 and remembers that 2,000 was due', line.loanAmount === 1000 && line.loanDue === 2000 && line.netAmount === 0 && line.breakdown.writtenOff === 0, [line.loanAmount, line.loanDue, line.netAmount]);
  check('1,000 is what is recorded against the month', one('SELECT amount FROM loan_deductions WHERE run_id = ? AND loan_id = ?', run1.id, first).amount === 1000);
  const warned = (await page(run1)).shortOfLoan;
  check('finance reads who will not cover it before sending the month, and nobody else is named', warned.length === 1 && warned[0].employeeId === employee.employeeId && warned[0].due === 2000 && warned[0].amount === 1000, warned);
  check('finance sees it on the loan already: a part now, and the rest at the end', rows(await read(first)) === 'draft:1000/2000 due:2000 due:2000 due:1000', rows(await read(first)));
  check('the person reads his table as agreed until the month is approved', rows(await read(first, employee)) === 'draft:2000 due:2000 due:2000', rows(await read(first, employee)));
  await approve(run1);
  let loan = await read(first, employee);
  check('approved: 1,000 is paid and 5,000 is owed, not 4,000', loan.remainingAmount === 5000 && loan.paidByInstallments === 1000 && adds(loan), loan);
  check('the instalment stays, and the loan ends a month later', loan.installment === 2000 && rows(loan) === 'partial:1000/2000 due:2000 due:2000 due:1000' && loan.endsMonth === at(4), rows(loan));
  check('it is not counted as an instalment paid in full', loan.paidInstallments === 1 && loan.partialInstallments === 1 && loan.totalInstallments === 4, loan);
  check('the second loan waits one month more', (await read(second)).startsMonth === at(5) && (await read(second)).waitsFor === first, (await read(second)).startsMonth);
  const told = employee.told().filter((row) => row.type === 'loan_installment').at(-1);
  check('the person is told what was due, what was taken and what is left', told.title_ar === 'اتخصم جزء من قسط السلفة' && told.body_ar.includes('القسط 2,000، اتخصم منه 1,000، والباقي اترحّل') && told.body_ar.includes('5000') && /1,000 was taken/.test(told.body_en), told);
  const slip1 = await slipOf(at(1));
  check('the payslip: instalment 1 of 4, 1,000 taken of 2,000, 5,000 left', JSON.stringify(slip1.loan) === JSON.stringify({ total: 6000, number: 1, months: 4, amount: 1000, left: 5000, due: 2000 }), slip1.loan);
  check('with the same words beside the deduction', slip1.deductions.find((row) => row.key === 'loan').reasonAr === 'قسط 1 من 4 · القسط 2,000، اتخصم منه 1,000، والباقي اترحّل');
  const printed = payslipRows(slip1).filter((row) => row.label === 'خصم القسط');
  const paper = readPdf(buildPayslipsPdf([{ ...slip1, status: 'approved' }]));
  check('and the paper carries them, tidily', paper.length === 1 && paper[0].has('اتخصم منه') && paper[0].has('والباقي اترحّل') && paper[0].clean, paper[0].faults);
  check('and so does the printed one', printed.length === 1 && printed[0].amount === '1,000.00' && printed[0].detail === 'القسط 2,000، اتخصم منه 1,000، والباقي اترحّل', printed);

  console.log('\nNothing at all: the other deductions are more than the pay');
  earns(employee, 500);
  await deduct(employee, at(2), 600);
  const run2 = await prepare(at(2));
  line = await lineOf(run2);
  check('nothing is taken, and only the other deductions are written off', line.loanAmount === 0 && line.loanDue === 2000 && line.netAmount === 0 && line.breakdown.writtenOff === 100, [line.loanAmount, line.breakdown.writtenOff]);
  check('the month being prepared stands on the loan once, with nothing in it', rows(await read(first)) === 'partial:1000/2000 draft:0/2000 due:2000 due:2000 due:1000', rows(await read(first)));
  await approve(run2);
  loan = await read(first);
  check('the month is in the history as one that took nothing', rows(loan) === 'partial:1000/2000 none:0/2000 due:2000 due:2000 due:1000' && loan.table[1].number === undefined, rows(loan));
  check('it is no paid instalment, and the balance did not move', loan.paidInstallments === 1 && loan.remainingAmount === 5000 && adds(loan) && loan.endsMonth === at(5), loan);
  check('the second loan took nothing of that month either', (await read(second)).table.every((row) => row.period !== at(2)) && one('SELECT COUNT(*) AS n FROM loan_deductions WHERE run_id = ? AND loan_id = ?', run2.id, second).n === 0);
  const silent = employee.told().filter((row) => row.type === 'loan_installment').at(-1);
  check('the person is told that nothing was taken', silent.title_ar === 'قسط السلفة ما اتخصمش الشهر ده' && silent.body_ar.includes('ما اتخصمش منه حاجة') && silent.body_ar.includes('5000'), silent);
  const slip2 = await slipOf(at(2));
  check('the payslip says it, without an instalment number', slip2.loan.amount === 0 && slip2.loan.due === 2000 && slip2.loan.number === null && slip2.loan.left === 5000 && payslipRows(slip2).some((row) => row.label === 'القسط' && row.amount === 'ما اتخصمش حاجة'), slip2.loan);
  check('and the payslip of the month before still says what it said', JSON.stringify((await slipOf(at(1))).loan) === JSON.stringify(slip1.loan));

  console.log('\nThe whole of it');
  earns(employee, 30000);
  const run3 = await prepare(at(3));
  line = await lineOf(run3);
  check('the next month takes one instalment, not two', line.loanAmount === 2000 && line.netAmount === 28000 && (await page(run3)).shortOfLoan.length === 0, line.loanAmount);
  check('a payslip that took it all says nothing more than before', JSON.stringify(loanOnPayslip(db, run3.id, employee.employeeId)) === JSON.stringify({ total: 6000, number: 2, months: 4, amount: 2000, left: 3000 }), loanOnPayslip(db, run3.id, employee.employeeId));

  console.log('\nWhile the month is being prepared');
  earns(employee, 1200);
  await finance.post(`/api/payroll/runs/${run3.id}/recompute`);
  check('less pay, and the draft takes less', (await lineOf(run3)).loanAmount === 1200);
  await finance.post('/api/payroll/incentives', { employee_id: employee.employeeId, year: Number(at(3).slice(0, 4)), month: Number(at(3).slice(5)), amount: 300, reason_ar: 'حافز للاختبار' });
  await finance.post(`/api/payroll/runs/${run3.id}/recompute`);
  check('an incentive is there for it too', (await lineOf(run3)).loanAmount === 1500 && one('SELECT amount FROM loan_deductions WHERE run_id = ? AND loan_id = ?', run3.id, first).amount === 1500);
  const trial = (await finance.post(`/api/loans/${first}/schedule`, { period: at(3), amount: 800, preview: true })).body;
  const more = (await finance.post(`/api/loans/${first}/schedule`, { period: at(3), amount: 2600, preview: true })).body;
  check('nor does it promise more than there is', more.table.find((row) => row.period === at(3)).amount === 1500 && more.table.find((row) => row.period === at(3)).due === 2600 && cents(more.table.filter((row) => !row.past).reduce((sum, row) => sum + row.amount, 0)) === 5000, more.table);
  db.prepare("UPDATE payroll_runs SET submitted_at = '2026-12-30T00:00:00.000Z' WHERE id = ?").run(run3.id);
  await finance.post(`/api/loans/${first}/schedule`, { period: at(5), amount: 0, reason: 'شهر بعيد' });
  check('a change of a later month leaves the short one with the owner', (await page(run3)).run.turn === 'owner' && (await lineOf(run3)).loanAmount === 1500, (await page(run3)).run.turn);
  await finance.post(`/api/loans/${first}/schedule`, { period: at(5), amount: null, reason: 'رجع زي ما كان' });
  check('what finance sees before changing a month knows what the pay covers', trial.table.find((row) => row.period === at(3)).amount === 800 && !trial.table.find((row) => row.period === at(3)).due, trial.table);
  await finance.post(`/api/loans/${first}/schedule`, { period: at(3), amount: 2600, reason: 'يعوض اللي فات' });
  check('finance raises the month by hand, and it still takes no more than there is', (await lineOf(run3)).loanAmount === 1500 && (await lineOf(run3)).loanDue === 2600 && adds(await read(first)), rows(await read(first)));
  const run4 = await prepare(at(4));
  check('a later month prepared beside it takes its own', (await lineOf(run4)).loanAmount === 1200 && loanOnPayslip(db, run4.id, employee.employeeId).left === 2300, loanOnPayslip(db, run4.id, employee.employeeId));
  earns(employee, 30000);
  await finance.post(`/api/payroll/runs/${run3.id}/recompute`);
  await approve(run3);
  loan = await read(first);
  check('approved, the later one follows what was really taken', loan.remainingAmount === 2400 && loanOnPayslip(db, run4.id, employee.employeeId).left === 400 && (await lineOf(run4)).loanAmount === 2000 && adds({ ...loan, table: (await read(first)).table }), [loan.remainingAmount, loanOnPayslip(db, run4.id, employee.employeeId)]);

  console.log('\nAn advance that was handed over in cash');
  await finance.del(`/api/payroll/runs/${run4.id}`);
  earns(employee, 3000);
  db.prepare("INSERT INTO payroll_advances (company_id, employee_id, period_year, period_month, percent, base_amount, amount, paid_on) VALUES (1, ?, ?, ?, 80, 3000, 2500, ?)").run(employee.employeeId, Number(at(4).slice(0, 4)), Number(at(4).slice(5)), today);
  const run4b = await prepare(at(4));
  line = await lineOf(run4b);
  check('that money is gone: the instalment takes only what is left after it', line.loanAmount === 500 && line.loanDue === 2000 && line.netAmount === 2500 && line.advanceAmount === 2500 && line.payableAmount === 0 && line.breakdown.advanceExcess === 0, line);
  await approve(run4b);
  check('1,900 is still owed', (await read(first)).remainingAmount === 1900 && adds(await read(first)));

  console.log('\nOne loan after the other, to the end');
  earns(employee, 30000);
  const taken = [];
  for (let n = 5; n <= 8; n += 1) {
    const run = await prepare(at(n));
    await approve(run);
    taken.push(...db.prepare('SELECT d.loan_id AS id, d.amount FROM loan_deductions d JOIN loans l ON l.id = d.loan_id WHERE d.run_id = ? AND l.employee_id = ?').all(run.id, employee.employeeId));
    if (![await read(first), await read(second)].every((item) => cents(item.paidByInstallments + item.remainingAmount) === item.amount)) taken.push(['balance', n]);
  }
  check('the first is paid to the last pound, and only then the second', JSON.stringify(taken) === JSON.stringify([{ id: first, amount: 1900 }, { id: second, amount: 300 }, { id: second, amount: 300 }, { id: second, amount: 300 }]), taken);
  const over = [await read(first), await read(second)];
  check('both are settled for exactly what was lent', over.every((item) => item.status === 'settled' && item.remainingAmount === 0 && item.paidByInstallments === item.amount), over.map((item) => item.paidByInstallments));
  check('and the history keeps which months were not in full', over[0].partialInstallments === 2 && rows(over[0]) === 'partial:1000/2000 none:0/2000 taken:2600 partial:500/2000 taken:1900', rows(over[0]));

  console.log('\nA representative, paid a share of his work');
  db.prepare("UPDATE employees SET pay_basis = 'monthly', monthly_salary = NULL, pay_by_percent = 1, work_percent = 5 WHERE id = ?").run(representative.employeeId);
  const his = await lend(representative, 2400, 3);
  const worth = (period, value) => db.prepare('INSERT INTO employee_month_work (employee_id, period_year, period_month, work_amount) VALUES (?, ?, ?, ?)').run(representative.employeeId, Number(period.slice(0, 4)), Number(period.slice(5)), value);
  const run9 = await prepare(at(9));
  check('before his work is written he is missing a figure, not short of an instalment', (await page(run9)).shortOfLoan.every((row) => row.employeeId !== representative.employeeId) && (await page(run9)).priceGaps.count === 1, (await page(run9)).priceGaps);
  worth(at(9), 10000);
  await finance.post(`/api/payroll/runs/${run9.id}/recompute`);
  line = await lineOf(run9, representative);
  check('his share is 500, so 500 of the 800 is taken', line.workShare === 500 && line.loanAmount === 500 && line.loanDue === 800 && line.netAmount === 0, line);

  console.log('\nThe papers of that month');
  const report = (await finance.get(`/api/reports/payroll?year=${at(9).slice(0, 4)}&month=${Number(at(9).slice(5))}`)).body;
  const row = report.rows.find((item) => item.loanDue === 800);
  check('the payroll report puts what was due beside what was taken', report.columns.findIndex((column) => column.key === 'loanDue') === report.columns.findIndex((column) => column.key === 'loanAmount') - 1 && row.loanAmount === 500 && report.totals[0].values.loanDue === 800 && report.totals[0].values.loanAmount === 500 && report.meta.noteAr.includes('ما غطتش قسط السلفة'), report.totals);
  const csv = Buffer.from(await (await finance.send('GET', `/api/reports/payroll/export.csv?year=${at(9).slice(0, 4)}&month=${Number(at(9).slice(5))}`)).arrayBuffer()).toString('utf8');
  const excel = await finance.send('GET', `/api/reports/payroll/export.xlsx?year=${at(9).slice(0, 4)}&month=${Number(at(9).slice(5))}`);
  check('so do the CSV and Excel', csv.includes('قسط السلفة المستحق') && excel.status === 200 && Buffer.from(await excel.arrayBuffer()).toString('latin1').length > 1000);
  const before = (await finance.get(`/api/reports/payroll?year=${at(8).slice(0, 4)}&month=${Number(at(8).slice(5))}`)).body;
  check('a month where nobody was short has no such column', !before.columns.some((column) => column.key === 'loanDue') && before.meta.noteAr === null, before.meta);
  const sheet = readPdf(Buffer.from(await (await finance.send('GET', `/api/payroll/runs/${run9.id}/sheet.pdf`)).arrayBuffer()));
  check('the sheet prints both with a line that says why, and nothing runs off the page', sheet[0].has('المستحق') && sheet[0].has('اترحّل لآخر جدول السلفة') && sheet.some((each) => each.find('800').length && each.find('500').length) && sheet.every((each) => each.clean), sheet.map((each) => each.faults));
  await approve(run9);
  const loans = (await finance.get('/api/reports/loans')).body;
  const open = loans.rows.find((item) => item.total === 2400);
  check('the loans report has the real amounts and says which month was short', open.byInstallments === 500 && open.left === 1900 && open.short.includes('القسط 800، اتخصم منه 500') && loans.columns.at(-1).key === 'short', open);
  check('his own page says it too', (await read(his, representative)).partialInstallments === 1 && rows(await read(his, representative)) === 'partial:500/800 due:800 due:800 due:300', rows(await read(his, representative)));

  console.log('\nWhat was there before');
  const old = await lend(manager, 1000, 2);
  const run10 = await prepare(at(10)).then(async (run) => { worth(at(10), 90000); await finance.post(`/api/payroll/runs/${run.id}/recompute`); return run; });
  const forget = (id, change) => db.prepare(`UPDATE payroll_lines SET snapshot_json = json_remove(${change}, '$.breakdown.loanDue') WHERE run_id = ? AND employee_id = ?`).run(id, manager.employeeId);
  forget(run10.id, "json_set(snapshot_json, '$.breakdown.rawNet', -300, '$.breakdown.writtenOff', 300)");
  const stale = await system.post(`/api/payroll/runs/${run10.id}/approve`);
  check('a draft priced the old way, with an instalment larger than the pay, is priced again before it is approved', stale.status === 409 && stale.body.error.message.includes('يحسبه تاني'), stale.body);
  check('nor is it sent like that', (await finance.post(`/api/payroll/runs/${run10.id}/submit`)).status === 409);
  await finance.post(`/api/payroll/runs/${run10.id}/recompute`);
  await approve(run10);
  forget(run10.id, 'snapshot_json');
  db.prepare("UPDATE payroll_lines SET adjustments_json = json_remove(adjustments_json, '$.loan') WHERE run_id = ? AND employee_id = ?").run(run10.id, manager.employeeId);
  check('a month approved the old way stays as it was recorded', rows(await read(old)) === 'taken:500 due:500' && (await read(old)).partialInstallments === 0 && (await lineOf(run10, manager)).loanDue === 500, rows(await read(old)));
} finally {
  app.close();
}

finish();
