/**
 * The report of the open loans and the report of the fellowship fund: what is in them, to
 * the piastre, for whom, and the three files each comes as.
 *
 * Run with: node tests/loan-reports.test.js
 */
import { check, finish, startApp } from './helpers/app.js';
import { signInRoles } from './helpers/roles.js';
import { nextPeriod, periodText } from '../src/services/loan-table.js';
import { toDateString } from '../src/time.js';

const app = await startApp();
const { db } = app;

try {
  const roles = await signInRoles(app);
  const { owner, finance_manager: finance, accountant, employee, department_manager: manager } = roles;
  const today = toDateString(new Date(), 'Africa/Cairo');
  const codeOf = (id) => db.prepare('SELECT employee_code FROM employees WHERE id = ?').get(id).employee_code;
  const report = async (type, query = '', who = finance) => (await who.get(`/api/reports/${type}?${query}`)).body;
  const files = async (type, query = '', who = accountant) => {
    const out = {};
    for (const kind of ['pdf', 'csv', 'xlsx']) {
      const answer = await who.send('GET', `/api/reports/${type}/export.${kind}?${query}`);
      out[kind] = { status: answer.status, bytes: Buffer.from(await answer.arrayBuffer()) };
    }
    return out;
  };

  console.log('\nThe loans still being repaid');
  const empty = await report('loans');
  check('none yet, and it says so', empty.rows.length === 0 && Boolean(empty.meta.noteAr) && empty.totals.length === 0, empty);
  const release = async (who, amount, months) => {
    const loan = (await who.post('/api/loans', { amount, months })).body.loan;
    for (const seat of [owner, finance, accountant]) await seat.post(`/api/approvals/${loan.approvalRequestId}/decide`, { decision: 'approve' });
    return loan.id;
  };
  const a = await release(employee, 1000, 3);
  const b = await release(employee, 600, 2);
  const c = await release(manager, 900.5, 1);
  db.prepare("INSERT INTO payroll_runs (company_id, period_year, period_month, status) VALUES (1, 2026, 1, 'approved')").run();
  const old = db.prepare('SELECT MAX(id) AS id FROM payroll_runs').get().id;
  db.prepare("INSERT INTO loan_deductions (loan_id, run_id, period_year, period_month, amount, applied_at) VALUES (?, ?, 2026, 1, 333.33, '2026-01-31T10:00:00.000Z')").run(a, old);
  db.prepare('UPDATE loans SET remaining_amount = 666.67 WHERE id = ?').run(a);
  await accountant.post(`/api/loans/${a}/payments`, { amount: 100, paid_on: today });
  const wrong = (await accountant.post(`/api/loans/${a}/payments`, { amount: 50, paid_on: today })).body.paymentId;
  await accountant.post(`/api/loans/${a}/payments/${wrong}/void`, { reason: 'غلطة' });
  const asked = (await manager.post('/api/loans', { amount: 5555, months: 5 })).body.loan;
  const open = await report('loans');
  const rowsOf = (id) => open.rows.filter((row) => row.employeeCode === codeOf(id));
  const [first, second] = rowsOf(employee.employeeId);
  check('total, by instalments, by hand, and what is left', first.total === 1000 && first.byInstallments === 333.33 && first.byHand === 100 && first.left === 566.67, first);
  const now = today.slice(0, 7);
  check('the next month and the last one', first.nextMonth === periodText(nextPeriod(now)) && first.nextMonthEn === periodText(nextPeriod(now), 'en') && first.ends === periodText(nextPeriod(now, 2)) && first.nextAmount === 333.33, first);
  check('a loan that waits for another says when it starts', second.total === 600 && second.nextMonth === periodText(nextPeriod(now, 3)) && second.ends === periodText(nextPeriod(now, 4)), second);
  check('one that is only asked for is not in it', open.rows.length === 3 && !JSON.stringify(open).includes('5555') && asked.status === 'pending');
  check('the totals add up', open.totals[0].values.total === 2500.5 && open.totals[0].values.left === 2067.17 && open.totals[0].values.byHand === 100 && open.totals[0].values.nextAmount === undefined, open.totals);
  check('narrowed to one person', (await report('loans', `employee_id=${manager.employeeId}`)).rows.map((row) => row.total).join() === '900.5');
  const loanFiles = await files('loans');
  check('the three files', loanFiles.pdf.status === 200 && loanFiles.pdf.bytes.subarray(0, 5).toString() === '%PDF-' && loanFiles.xlsx.status === 200 && loanFiles.xlsx.bytes.subarray(0, 2).toString() === 'PK' && loanFiles.csv.status === 200);
  const csv = loanFiles.csv.bytes.toString('utf8');
  check('and the sheet is in Arabic with the same figures', csv.includes('أصل السلفة') && csv.includes('566.67') && csv.includes(first.employeeAr) && csv.includes('2500.5'), csv.slice(0, 300));
  for (const row of open.rows) if (row.employeeCode === codeOf(manager.employeeId)) await accountant.post(`/api/loans/${c}/payments`, { amount: 900.5, paid_on: today });
  check('a loan paid in full leaves it', (await report('loans')).rows.length === 2 && Boolean(b));

  console.log('\nThe fund, between two dates');
  const fund = (who, reason, amount) => who.post('/api/fellowship', { reason, amount }).then((answer) => answer.body.request);
  const decide = (row, body = { decision: 'approve' }) => accountant.post(`/api/approvals/${row.approvalRequestId}/decide`, body);
  const wedding = await fund(employee, 'marriage', 5000);
  await accountant.post(`/api/fellowship/${wedding.id}/amount`, { amount: 3000 });
  await decide(wedding);
  await accountant.post(`/api/fellowship/${wedding.id}/pay`, { paid_on: today });
  const baby = await fund(manager, 'newborn', 700);
  await decide(baby);
  await fund(employee, 'marriage', 40);
  await decide(await fund(manager, 'death', 60), { decision: 'reject', comment: 'سبب' });
  const mistake = await fund(employee, 'death', 9);
  await employee.post(`/api/fellowship/${mistake.id}/cancel`);
  const range = `from=${today}&to=${today}`;
  const gifts = await report('fellowship', range);
  const gift = gifts.rows.find((row) => row.asked === 5000);
  check('who, why, asked, approved, paid, when and by whom', gift.employeeCode === codeOf(employee.employeeId) && gift.reason === 'جواز' && gift.reasonEn === 'Marriage' && gift.approved === 3000 && gift.paid === 3000 && gift.paidDate === today && Boolean(gift.paidBy), gift);
  check('approved and not paid, waiting, and refused each say so', gifts.rows.map((row) => row.stateEn).sort().join() === 'Approved, not paid yet,Paid,Refused,Waiting', gifts.rows.map((row) => row.stateEn));
  check('one he took back is not in it', !gifts.rows.some((row) => row.asked === 9));
  const totals = Object.fromEntries(gifts.totals.map((item) => [item.labelEn, item.values]));
  check('the total, and a total for each reason', totals.Total.paid === 3000 && totals.Total.approved === 3700 && totals['Marriage (2)'].asked === 5040 && totals['Marriage (2)'].paid === 3000 && totals['Newborn (1)'].approved === 700 && totals['Death in the family (1)'].approved === 0, totals);
  const fundFiles = await files('fellowship', range);
  check('the three files', Object.values(fundFiles).every((file) => file.status === 200 && file.bytes.length > 200) && fundFiles.csv.bytes.toString('utf8').includes('جواز (2)'), Object.values(fundFiles).map((file) => file.status));
  db.prepare("UPDATE fellowship_requests SET requested_at = '2026-03-10 09:00:00', paid_on = '2026-04-02' WHERE id = ?").run(wedding.id);
  const march = await report('fellowship', 'from=2026-03-01&to=2026-03-31');
  const april = await report('fellowship', 'from=2026-04-01&to=2026-04-30');
  check('what was paid counts in the month of the cash, once', march.rows.length === 0 && april.rows.length === 1 && april.rows[0].requestDate === '2026-03-10', [march.rows.length, april.rows.length]);
  // Ten at night in London on the 31st is already the 1st in Cairo.
  db.prepare("UPDATE fellowship_requests SET requested_at = '2026-05-31 22:30:00' WHERE id = ?").run(baby.id);
  check("and the day is the lab's own", (await report('fellowship', 'from=2026-06-01&to=2026-06-01')).rows.length === 1 && (await report('fellowship', 'from=2026-05-31&to=2026-05-31')).rows.length === 0);

  console.log('\nFor whom');
  const reach = [];
  for (const [key, who] of Object.entries(roles)) {
    const may = ['owner', 'super_admin', 'finance_manager', 'accountant'].includes(key);
    for (const type of ['loans', 'fellowship']) {
      const answers = [(await who.get(`/api/reports/${type}?${range}`)).status, ...Object.values(await files(type, range, who)).map((file) => file.status)];
      if (answers.some((status) => (status === 200) !== may)) reach.push([key, type, answers]);
    }
  }
  check('only the four who see loans and the fund, the files included', reach.length === 0, reach);
} finally {
  app.close();
}

finish();
