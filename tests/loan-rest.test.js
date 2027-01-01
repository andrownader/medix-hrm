/**
 * A loan while it is being repaid: a second one beside it, finance postponing a month or
 * changing the instalments, and money paid back by hand. Whatever happens, the table adds
 * up to what is left to the piastre, a month never takes instalments of two loans, and the
 * payroll, the screens and the payslip say the same.
 *
 * Run with: node tests/loan-rest.test.js
 */
import zlib from 'node:zlib';
import { check, finish, startApp } from './helpers/app.js';
import { signInRoles } from './helpers/roles.js';
import { applyOutcome } from '../src/api/approvals.js';
import { layOut, loanOnPayslip, nextPeriod, periodOf } from '../src/services/loan-table.js';
import { toDateString } from '../src/time.js';

console.log('\nThe one table, whatever it is given');
{
  // The same numbers on every run, so a failure can be looked at again.
  let seed = 20270102;
  const random = (most) => {
    seed = (seed * 48271) % 2147483647;
    return seed % most;
  };
  const wrong = [];
  for (let round = 0; round < 3000; round += 1) {
    const closed = new Set(Array.from({ length: random(4) }, () => nextPeriod('2027-01', random(20))));
    const busy = new Set(Array.from({ length: random(3) }, () => nextPeriod('2027-01', random(20))));
    const loans = Array.from({ length: 1 + random(3) }, (_, index) => {
      const months = 1 + random(24);
      const left = 1 + random(3000000);
      const changes = new Map(Array.from({ length: random(5) }, () => [nextPeriod('2027-01', random(40)), { amount: random(3) ? random(left + 1) : 0 }]));
      return { id: index + 1, months, left, installment: Math.max(1, Math.round(left / months)), firstMonth: nextPeriod('2027-01', random(6)), taken: [], open: true, changes };
    });
    const tables = layOut({ loans, busy, closed }, '2027-02');
    const used = new Set();
    let before = '';
    for (const loan of loans) {
      const rows = tables.get(loan.id);
      const sum = rows.reduce((total, row) => total + row.amount, 0);
      if (sum !== loan.left) wrong.push(['sum', sum, loan.left]);
      if (rows.some((row) => row.amount < 0 || closed.has(row.period) || busy.has(row.period) || used.has(row.period))) wrong.push(['month', round]);
      if (rows[0].period <= before || rows[0].period < '2027-02' || rows[0].period < loan.firstMonth) wrong.push(['order', round]);
      if (!loan.changes.size && rows.length > loan.months + 1) wrong.push(['a tail', rows.length, loan.months]);
      if (rows.some((row) => loan.changes.get(row.period)?.amount === 0 && row.amount)) wrong.push(['postponed', round]);
      rows.forEach((row) => used.add(row.period));
      before = rows.at(-1).period;
    }
  }
  check('3000 made-up cases: it adds up, one loan a month, oldest first, and no approved month is touched', wrong.length === 0, wrong.slice(0, 3));
  const thirds = layOut({ loans: [{ id: 1, months: 3, left: 100000, installment: 33333, firstMonth: '2027-02', taken: [], open: true, changes: new Map() }], busy: new Set(), closed: new Set() }, '2027-01').get(1);
  check('a thousand over three: the last one takes the piastre', thirds.map((row) => row.amount).join() === '33333,33333,33334', thirds);
}

const app = await startApp();
const { db } = app;
const one = (sql, ...params) => db.prepare(sql).get(...params);

try {
  const roles = await signInRoles(app);
  const { owner, super_admin: system, finance_manager: finance, accountant, hr_manager: hr, department_manager: manager, employee } = roles;
  db.prepare("UPDATE employees SET pay_basis = 'monthly', monthly_salary = 30000").run();
  const now = toDateString(new Date(), 'Africa/Cairo').slice(0, 7);
  const today = toDateString(new Date(), 'Africa/Cairo');
  const at = (months) => nextPeriod(now, months);

  const sign = async (loan) => {
    for (const who of [owner, finance, accountant]) {
      const answer = await who.post(`/api/approvals/${loan.approvalRequestId}/decide`, { decision: 'approve' });
      if (answer.status !== 200) throw new Error(JSON.stringify(answer.body));
    }
  };
  const ask = async (amount, months) => (await employee.post('/api/loans', { amount, months, reason: 'سبب للاختبار' })).body.loan;
  const read = async (id, who = finance) => (await who.get(`/api/loans/${id}`)).body.loan;
  const rows = (loan) => loan.table.map((row) => `${row.period}:${row.amount}`).join(' ');
  const sum = (loan, states = ['due', 'draft', 'postponed']) => Math.round(loan.table.filter((row) => states.includes(row.state)).reduce((total, row) => total + row.amount, 0) * 100) / 100;
  const schedule = (id, body, who = finance) => who.post(`/api/loans/${id}/schedule`, { reason: 'ظروف الموظف', ...body });
  const prepare = async (period) => (await finance.post('/api/payroll/runs', { year: Number(period.slice(0, 4)), month: Number(period.slice(5)) })).body.run;
  const lineOf = async (run) => (await finance.get(`/api/payroll/runs/${run.id}`)).body.lines.find((row) => row.employeeId === employee.employeeId);
  const turnOf = async (run) => (await finance.get(`/api/payroll/runs/${run.id}`)).body.run.turn;
  const approve = async (run) => {
    db.prepare("UPDATE payroll_lines SET snapshot_json = json_set(snapshot_json, '$.breakdown.missingRate', json('false'), '$.missingRate', json('false')) WHERE run_id = ?").run(run.id);
    const answer = await system.post(`/api/payroll/runs/${run.id}/approve`);
    if (answer.status !== 200) throw new Error(JSON.stringify(answer.body));
  };
  const slipOf = async (period) => (await employee.get('/api/payroll/my-payslips')).body.items.find((row) => periodOf(row.periodYear, row.periodMonth) === period);

  console.log('\nNote 4: a second loan while the first is being repaid');
  const first = await ask(3000, 3);
  const early = await employee.post('/api/loans', { amount: 500, months: 1 });
  check('while a request is waiting he may not send another', early.status === 409 && early.body.error.message.includes('مستني'), early.body);
  await sign(first);
  const mine = (await employee.get('/api/loans/mine')).body;
  check('once it runs he may, and the form says what he owes and when a new one starts', mine.blocked === false && mine.openLeft === 3000 && mine.startsMonth === at(4), { left: mine.openLeft, starts: mine.startsMonth });
  const second = await ask(2000, 2);
  check('he asks for a second', second?.status === 'pending', second);
  const inbox = (await owner.get('/api/approvals/inbox')).body.items.find((item) => item.id === second.approvalRequestId);
  check('whoever signs reads what is left of the first in his list', inbox.openLeft === 3000 && inbox.startsMonth === at(4), inbox);
  const page = (await owner.get(`/api/approvals/${second.approvalRequestId}`)).body.detail;
  check('and on the request: the open loan, what is left, and the first and last month of the new one',
    page.openLeft === 3000 && page.openLoans.length === 1 && page.openLoans[0].left === 3000 && page.openLoans[0].ends === at(3) && page.expectedFirstDeductionMonth === at(4) && page.expectedLastDeductionMonth === at(5), page);
  const listed = (await finance.get('/api/loans')).body.items.find((row) => row.id === second.id);
  check('and in the list of loans', listed.openLeft === 3000 && listed.startsMonth === at(4), listed);
  await sign(second);
  check('approved, it starts the month after the last instalment of the first',
    rows(await read(first.id)) === [1, 2, 3].map((n) => `${at(n)}:1000`).join(' ') && rows(await read(second.id)) === [4, 5].map((n) => `${at(n)}:1000`).join(' '), [rows(await read(first.id)), rows(await read(second.id))]);
  check('and says which one it waits for', (await read(second.id)).waitsFor === first.id && (await read(first.id)).waitsFor === null);

  console.log('\nNote 5: finance postpones and reschedules');
  for (const [name, who, status] of [['the owner', owner, 403], ['accounts', accountant, 403], ['the person himself', employee, 403], ['HR', hr, 404], ['a manager', manager, 404]]) {
    check(`${name} does not`, (await schedule(first.id, { period: at(2), amount: 0 }, who)).status === status);
  }
  const financeLoan = (await finance.post('/api/loans', { amount: 600, months: 2 })).body.loan;
  db.prepare("UPDATE loans SET status = 'approved', first_deduction_month = ? WHERE id = ?").run(at(1), financeLoan.id);
  check('nor finance on his own loan', (await schedule(financeLoan.id, { period: at(1), amount: 0 })).status === 403);
  check('the system manager does, in their place', (await system.post(`/api/loans/${financeLoan.id}/schedule`, { period: at(1), amount: 0, reason: 'مكانه' })).status === 200);
  check('a reason is required', (await schedule(first.id, { period: at(2), amount: 0, reason: '' })).status === 400);
  const before = rows(await read(first.id));
  const trial = await schedule(first.id, { period: at(2), amount: 0, reason: '', preview: true });
  check('a preview shows the new table and the loan behind it', trial.status === 200 && trial.body.endsMonth === at(4) && trial.body.next.starts === at(5), trial.body);
  check('and saves nothing', rows(await read(first.id)) === before && one('SELECT COUNT(*) AS n FROM loan_month_changes WHERE loan_id = ?', first.id).n === 0);
  await schedule(first.id, { period: at(2), amount: 0 });
  let loan = await read(first.id);
  check('a postponed month takes nothing and the rest moves by one', rows(loan) === `${at(1)}:1000 ${at(2)}:0 ${at(3)}:1000 ${at(4)}:1000` && loan.table[1].state === 'postponed' && loan.table[1].reason === 'ظروف الموظف', loan.table);
  check('the second loan moves with it', (await read(second.id)).startsMonth === at(5), rows(await read(second.id)));
  const told = employee.told().filter((row) => row.type === 'loan_schedule').at(-1);
  check('the person is told, with the reason and the new table', told.body_ar.includes('ظروف الموظف') && told.body_ar.includes('1,000 جنيه') && told.body_ar.includes('من غير قسط') && told.body_ar.includes('السلفة اللي بعدها') && /no instalment/.test(told.body_en), told);
  const logged = one("SELECT * FROM audit_logs WHERE action = 'loan.schedule' AND entity_id = ? ORDER BY id DESC LIMIT 1", String(first.id));
  check('and it is in the log with the reason and both tables', JSON.parse(logged.after_json).reason === 'ظروف الموظف' && JSON.parse(logged.before_json).table.length === 3 && JSON.parse(logged.after_json).table.length === 4, logged);
  await schedule(first.id, { period: at(3), amount: 250.55 });
  loan = await read(first.id);
  check('one month may take another amount, and the table still adds up', rows(loan) === `${at(1)}:1000 ${at(2)}:0 ${at(3)}:250.55 ${at(4)}:1000 ${at(5)}:749.45` && sum(loan) === 3000, loan.table);
  const over = await schedule(first.id, { period: at(3), amount: 2000.01 });
  check('never more than what is left by then', over.status === 400 && over.body.error.details?.most === 2000, over.body);
  check('a month outside the table is refused', (await schedule(first.id, { period: at(9), amount: 0 })).status === 400);
  check('and so is an amount that is not a number', (await schedule(first.id, { period: at(3), amount: '' })).status === 400 && (await schedule(first.id, { period: at(3), amount: -5 })).status === 400);
  await schedule(first.id, { period: at(3), amount: null });
  check('a month goes back to the plan', rows(await read(first.id)) === `${at(1)}:1000 ${at(2)}:0 ${at(3)}:1000 ${at(4)}:1000`);
  check('changing nothing is said, not saved', (await schedule(first.id, { installment: 1000 })).status === 400);
  await schedule(first.id, { period: at(3), amount: 250.55 });
  await schedule(first.id, { rest_months: 7 });
  loan = await read(first.id);
  check('the rest over another number of months: exactly that many, to the piastre, the postponed one still postponed',
    loan.table.filter((row) => row.amount > 0).length === 7 && sum(loan) === 3000 && loan.table[1].amount === 0 && loan.installment === 428.57 && loan.table.at(-1).amount === 428.58, loan.table);
  await schedule(first.id, { installment: 700 });
  loan = await read(first.id);
  check('or with another instalment', rows(loan) === `${at(1)}:700 ${at(2)}:0 ${at(3)}:700 ${at(4)}:700 ${at(5)}:700 ${at(6)}:200` && loan.totalInstallments === 5, loan.table);
  check('so small that it would take more than ten years is refused', (await schedule(first.id, { installment: 1 })).status === 400);
  check('the owner changed nothing in it, and it does not say he did', loan.adjusted === false);

  console.log('\nA month that is being prepared, and one that is approved');
  const run1 = await prepare(at(1));
  check('the payroll takes what the table says', (await lineOf(run1)).loanAmount === 700 && (await read(first.id)).table[0].state === 'draft', (await lineOf(run1)).loanAmount);
  await finance.post(`/api/payroll/runs/${run1.id}/submit`);
  db.prepare("UPDATE payroll_runs SET submitted_at = COALESCE(submitted_at, '2027-01-01') WHERE id = ?").run(run1.id);
  await schedule(first.id, { period: at(3), amount: 300 });
  check('a change that does not reach the month leaves it with the owner', (await turnOf(run1)) === 'owner' && (await lineOf(run1)).loanAmount === 700);
  await schedule(first.id, { period: at(1), amount: 900 });
  check('one that does prices it again', (await lineOf(run1)).loanAmount === 900 && one('SELECT amount FROM loan_deductions WHERE run_id = ? AND loan_id = ?', run1.id, first.id).amount === 900);
  check('and it goes back to finance', (await turnOf(run1)) === 'finance');
  await schedule(first.id, { period: at(1), amount: 0 });
  check('postponed while it is being prepared: nothing is taken', (await lineOf(run1)).loanAmount === 0 && one('SELECT COUNT(*) AS n FROM loan_deductions WHERE run_id = ? AND loan_id IN (?, ?)', run1.id, first.id, second.id).n === 0);
  await schedule(first.id, { period: at(1), amount: 900 });
  await approve(run1);
  const closed = await schedule(first.id, { period: at(1), amount: 0 });
  check('once approved, the month never changes', closed.status === 409 && one('SELECT amount FROM loan_deductions WHERE run_id = ? AND loan_id = ?', run1.id, first.id).amount === 900, closed.body);
  await schedule(first.id, { rest_months: 3 });
  loan = await read(first.id);
  check('and the rest is laid out from what is left', loan.table[0].state === 'taken' && loan.table[0].amount === 900 && loan.remainingAmount === 2100 && sum(loan) === 2100 && loan.installment === 700, loan.table);
  const slip1 = (await slipOf(at(1))).loan;
  check('the payslip of the approved month still says what was true in it', slip1.amount === 900 && slip1.number === 1 && slip1.left === 2100 && slip1.total === 3000, slip1);

  console.log('\nNote 7: money paid back by hand');
  const pay = (id, body, who = accountant) => who.post(`/api/loans/${id}/payments`, { paid_on: today, ...body });
  for (const [name, who, status] of [['the owner', owner, 403], ['the person himself', employee, 403], ['HR', hr, 404]]) check(`${name} does not record it`, (await pay(first.id, { amount: 100 }, who)).status === status);
  check('nor finance on his own loan', (await pay(financeLoan.id, { amount: 100 }, finance)).status === 403);
  const much = await pay(first.id, { amount: 2100.01 });
  check('at most what is left', much.status === 400 && much.body.error.message.includes('2,100'), much.body);
  check('not a day that has not come, and a real one', (await pay(first.id, { amount: 1, paid_on: '2999-01-01' })).status === 400 && (await pay(first.id, { amount: 1, paid_on: '2026-02-31' })).status === 400);
  check('and not before the loan was paid out', (await pay(first.id, { amount: 1, paid_on: '2020-01-01' })).status === 400);
  const run2 = await prepare(at(2));
  check('the postponed month takes nothing', (await lineOf(run2)).loanAmount === 0 && (await read(first.id)).table[1].amount === 0);
  const paid = await pay(first.id, { amount: 800.5, note: 'كاش في المكتب' });
  check('accounts record it', paid.status === 200 && paid.body.loan.remainingAmount === 1299.5, paid.body);
  loan = paid.body.loan;
  check('the instalment stays and the loan ends sooner', loan.installment === 700 && loan.table.filter((row) => row.state === 'due').map((row) => row.amount).join() === '700,599.5' && loan.paidByHand === 800.5 && loan.paidByInstallments === 900, loan.table);
  check('it is no deduction in any month', one("SELECT COUNT(*) AS n FROM loan_deductions WHERE loan_id = ?", first.id).n === 1 && one("SELECT COUNT(*) AS n FROM payroll_adjustments WHERE employee_id = ?", employee.employeeId).n === 0);
  check('the person is told what he paid, what is left and when it ends', employee.told().at(-1).body_ar.includes('800.5') && employee.told().at(-1).body_ar.includes('1,299.5'), employee.told().at(-1));
  const seen = (await read(first.id, employee)).payments;
  check('and reads it on his loan beside the instalments', seen.length === 1 && seen[0].amount === 800.5 && seen[0].note === 'كاش في المكتب' && Boolean(seen[0].byAr), seen);
  check('the payslip of a month before it is not rewritten', JSON.stringify((await slipOf(at(1))).loan) === JSON.stringify(slip1));
  await approve(run2);
  const run3 = await prepare(at(3));
  await finance.post(`/api/payroll/runs/${run3.id}/submit`);
  db.prepare("UPDATE payroll_runs SET submitted_at = COALESCE(submitted_at, '2027-01-01') WHERE id = ?").run(run3.id);
  check('the next month takes the instalment and its payslip counts the payment', JSON.stringify(loanOnPayslip(db, run3.id, employee.employeeId)) === JSON.stringify({ total: 3000, number: 2, months: 3, amount: 700, left: 599.5 }), loanOnPayslip(db, run3.id, employee.employeeId));
  const heard = finance.told().length;
  await pay(first.id, { amount: 99.5 });
  check('paid while the month is prepared: the month is priced again and says the new balance', loanOnPayslip(db, run3.id, employee.employeeId).left === 500 && (await turnOf(run3)) === 'finance', loanOnPayslip(db, run3.id, employee.employeeId));
  check('and finance is told that it came back from the owner', finance.told().slice(heard).some((row) => row.type === 'payroll_returned'));

  const payment = (await read(first.id)).payments.at(-1);
  const undo = (body, who = accountant) => who.post(`/api/loans/${first.id}/payments/${payment.id}/void`, body);
  check('a mistake is voided with a reason', (await undo({ reason: '' })).status === 400 && (await undo({ reason: 'اتسجل مرتين' }, employee)).status === 403 && (await undo({ reason: 'اتسجل مرتين' })).status === 200);
  loan = await read(first.id);
  check('never erased, and the amount comes back', loan.payments.length === 2 && loan.payments[1].voidReason === 'اتسجل مرتين' && loan.remainingAmount === 1299.5 && loan.paidByHand === 800.5 && loanOnPayslip(db, run3.id, employee.employeeId).left === 599.5, loan.payments);
  check('once only', (await undo({ reason: 'اتسجل مرتين' })).status === 409);
  check('both are in the log', ['loan.payment', 'loan.payment_void'].every((action) => one('SELECT COUNT(*) AS n FROM audit_logs WHERE action = ?', action).n > 0));

  const receipt = await accountant.send('GET', `/api/loans/${first.id}/payments/${seen[0].id}/receipt.pdf`);
  const bytes = Buffer.from(await receipt.arrayBuffer());
  check('a receipt comes as a PDF of one page', receipt.status === 200 && bytes.subarray(0, 5).toString() === '%PDF-' && /\/Count 1\b/.test(bytes.toString('latin1')));
  check('not for a voided one, and not for a stranger', (await accountant.send('GET', `/api/loans/${first.id}/payments/${payment.id}/receipt.pdf`)).status === 409 && (await manager.send('GET', `/api/loans/${first.id}/payments/${seen[0].id}/receipt.pdf`)).status === 404);

  await pay(first.id, { amount: 1299.5 });
  loan = await read(first.id);
  check('paid in full, the loan closes', loan.status === 'settled' && loan.remainingAmount === 0 && loan.canRecordPayment === false, loan.status);
  check('the month being prepared moves to the second loan at once', (await lineOf(run3)).loanAmount === 1000 && loanOnPayslip(db, run3.id, employee.employeeId).total === 2000, loanOnPayslip(db, run3.id, employee.employeeId));
  check('which now starts there', (await read(second.id)).startsMonth === at(3));
  const reopened = await accountant.post(`/api/loans/${first.id}/payments/${(await read(first.id)).payments.at(-1).id}/void`, { reason: 'الفلوس رجعتله' });
  check('voiding it opens the loan again, and the second waits again', reopened.body.loan.status === 'approved' && (await lineOf(run3)).loanAmount === 700 && (await read(second.id)).startsMonth === at(5), rows(await read(second.id)));

  console.log('\nTo the end: payroll, screen and payslip, month by month');
  const takenIn = new Map();
  const disagree = [];
  for (let n = 3; n <= 8; n += 1) {
    const both = [await read(first.id), await read(second.id)];
    const expected = both.flatMap((item) => item.table.filter((row) => row.period === at(n)).map((row) => row.amount)).filter(Boolean);
    const run = n === 3 ? run3 : await prepare(at(n));
    const line = await lineOf(run);
    await approve(run);
    const slip = (await slipOf(at(n)))?.loan;
    if (expected.length > 1 || (expected[0] || 0) !== line.loanAmount || (slip?.amount || 0) !== line.loanAmount) disagree.push([at(n), expected, line.loanAmount, slip]);
    for (const row of db.prepare('SELECT d.loan_id, d.amount FROM loan_deductions d JOIN loans l ON l.id = d.loan_id WHERE d.run_id = ? AND l.employee_id = ?').all(run.id, employee.employeeId)) {
      takenIn.set(at(n), [...(takenIn.get(at(n)) || []), row.loan_id]);
    }
  }
  check('the three say the same in every month', disagree.length === 0, disagree);
  check('no month took from two loans, and the first ended before the second began',
    [...takenIn.values()].every((list) => list.length === 1) && [...takenIn.values()].flat().join() === [first.id, first.id, second.id, second.id].join(), [...takenIn]);
  const ends = [await read(first.id), await read(second.id)];
  check('both are paid to the last piastre', ends.every((item) => item.status === 'settled' && item.remainingAmount === 0 && Math.round((item.paidByInstallments + item.paidByHand) * 100) === item.amount * 100), ends.map((item) => [item.status, item.paidByInstallments, item.paidByHand]));
  check('what was said on the first payslip is still there', JSON.stringify((await slipOf(at(1))).loan) === JSON.stringify(slip1));

  console.log('\nThe small things');
  const refused = (await employee.post('/api/loans', { amount: 700, months: 1 })).body.loan;
  await owner.post(`/api/approvals/${refused.approvalRequestId}/decide`, { decision: 'reject', comment: 'مش الشهر ده' });
  check('a refused loan says why', (await read(refused.id, employee)).decisionNote === 'مش الشهر ده');
  const late = (await employee.post('/api/loans', { amount: 700, months: 1 })).body.loan;
  // Released on the 31st of January: the month after is February, which has no 31st.
  const RealDate = Date;
  globalThis.Date = class extends RealDate { constructor(...args) { super(...(args.length ? args : ['2035-01-31T10:00:00Z'])); } static now() { return new RealDate('2035-01-31T10:00:00Z').getTime(); } };
  try {
    applyOutcome({ db, user: { id: system.userId, companyId: 1, role: 'super_admin' } }, { request_type: 'loan', request_id: late.id }, true);
  } finally {
    globalThis.Date = RealDate;
  }
  check('released on the 31st, it starts the next month and not the one after', one('SELECT first_deduction_month AS month FROM loans WHERE id = ?', late.id).month === '2035-02');
  check('the receipt is real Arabic text, not an empty page', zlib.inflateSync(streamOf(bytes)).length > 2000);
} finally {
  app.close();
}

/** The content of the page: the last compressed stream that draws text. */
function streamOf(pdf) {
  const text = pdf.toString('latin1');
  const start = text.lastIndexOf('stream\n', text.lastIndexOf('endstream') - 1) + 7;
  return pdf.subarray(start, text.lastIndexOf('\nendstream'));
}

finish();
