/**
 * المكافآت والمعايدات: what the owner gives is paid with the month, shown apart from
 * finance's incentives and counted once, can be changed until the month is approved,
 * and reaches the person's ears only then.
 *
 * Run with: node tests/bonuses.test.js
 */
import { busiestMonth, check, finish, startApp } from './helpers/app.js';
import { growLab, typeWork } from './helpers/fifty.js';
import { readPdf } from './helpers/pdf.js';
import { readSheet } from '../src/xlsx.js';
import { payslipRows } from '../src/payslip-pdf.js';

const app = await startApp({ lab: true });
const { db } = app;
const two = (value) => Math.round(value * 100) / 100;

try {
  const ids = growLab(db);
  const [admin, owner, finance, employee] = [await app.as('admin'), await app.as('owner'), await app.as('fin'), await app.as('employee')];
  const period = busiestMonth(db);
  typeWork(db, period);
  const at = `year=${period.year}&month=${period.month}`;
  const give = (body, who = owner) => who.json('POST', '/api/bonuses', { year: period.year, month: period.month, kind: 'bonus', reason: 'شغل يوم الجمعة', ...body });
  const people = (list, amount) => list.map((id) => ({ employee_id: id, amount }));
  const me = employee.user.employeeId;
  const told = () => db.prepare("SELECT title_ar, body_ar, link FROM notifications WHERE user_id = ? AND type = 'bonus'").all(employee.user.id);

  console.log('\nWho can be picked');
  const choice = (await owner.json('GET', '/api/bonuses/people')).body;
  check('everybody at work, by name and department', choice.people.length === ids.length && choice.people.every((row) => row.code && row.nameAr && row.departmentAr));
  const managers = choice.people.filter((row) => row.manager).map((row) => row.id);
  const sits = db.prepare('SELECT manager_employee_id AS id FROM shifts WHERE manager_employee_id IS NOT NULL').all().map((row) => row.id);
  check('the managers are marked, whatever their department', managers.length > 3 && managers.length < ids.length && sits.every((id) => managers.includes(id)) && !managers.includes(me), managers);
  check('and no pay comes with any of them', !/salary|rate|amount|bank|basis|percent/i.test(JSON.stringify(choice)));

  console.log('\nGiving');
  const run = (await finance.json('POST', '/api/payroll/runs', { year: period.year, month: period.month })).body.run;
  const lineOf = async (id) => (await finance.json('GET', `/api/payroll/runs/${run.id}`)).body.lines.find((row) => row.employeeId === id);
  const plain = await lineOf(me);
  await finance.json('POST', '/api/payroll/incentives', { employee_id: me, ...{ year: period.year, month: period.month }, amount: 300, reason_ar: 'حافز المدير المالي' });
  check('one amount for several people', (await give({ items: people([me, ids[4]], 500) })).status === 200);
  const month = (await give({ kind: 'greeting', reason: 'عيد الفطر', items: [{ employee_id: me, amount: 250.5 }, { employee_id: ids[7], amount: 900 }] })).body;
  check('or a different one for each', month.items.find((row) => row.employeeId === ids[7]).amount === 900 && month.items.find((row) => row.employeeId === me && row.kind === 'greeting').amount === 250.5);
  check('the month answers the list, the people and the total', month.items.length === 4 && month.people === 3 && month.total === 2150.5, [month.people, month.total]);
  const mine = await lineOf(me);
  check('a draft month is priced again at once', mine.netAmount === two(plain.netAmount + 300 + 750.5), [plain.netAmount, mine.netAmount]);
  check('in a column of its own, beside the incentives and not inside them', mine.incentiveAmount === 300 && mine.bonusAmount === 750.5, [mine.incentiveAmount, mine.bonusAmount]);
  check('finance hears that the month moved', db.prepare("SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND type = 'payroll_bonus'").get(finance.user.id).n >= 1);

  console.log('\nWhat is refused');
  const count = () => db.prepare("SELECT COUNT(*) AS n FROM payroll_adjustments WHERE source IN ('bonus', 'greeting')").get().n;
  const had = count();
  for (const [why, body] of [
    ['nobody picked', { items: [] }],
    ['no occasion', { reason: ' ', items: people([ids[1]], 100) }],
    ['an amount of zero', { items: people([ids[1]], 0) }],
    ['an amount below zero', { items: people([ids[1]], -5) }],
    ['another kind of money', { kind: 'bulk', items: people([ids[1]], 100) }],
    ['the same person twice', { items: people([ids[1], ids[1]], 100) }],
    ['somebody who does not exist', { items: people([ids[1], 999999], 100) }],
    ['one bad amount among good ones', { items: [{ employee_id: ids[1], amount: 100 }, { employee_id: ids[2], amount: '' }] }],
  ]) check(`${why}, and nothing is written`, (await give(body)).status === 400 && count() === had, body);
  const again = await give({ items: people([me], 500) });
  check('a second press for the same occasion is caught by name', again.status === 409 && again.body.error.message.includes('شغل يوم الجمعة') && count() === had, again.body);

  console.log('\nChanging and taking back');
  const first = month.items.find((row) => row.employeeId === ids[4]);
  await owner.json('PATCH', `/api/bonuses/${first.id}`, { amount: 650 });
  check('a changed amount is on the month at once', (await lineOf(ids[4])).bonusAmount === 650);
  const back = (await owner.json('POST', '/api/bonuses/take-back', { ids: [first.id] })).body;
  check('and one taken back is gone from both', !back.items.some((row) => row.id === first.id) && (await lineOf(ids[4])).bonusAmount === 0);
  const list = (await finance.json('GET', `/api/payroll/incentives?${at}`)).body.items;
  const his = list.find((row) => row.bonusKind === 'greeting' && row.employeeId === me);
  check("finance reads the owner's among the month's additions, marked as his", Boolean(his) && list.some((row) => !row.bonusKind && row.amount === 300));
  check('and cannot take one away', (await finance.json('DELETE', `/api/payroll/incentives/${his.id}`)).status === 403 && count() === 3);
  for (const call of [['GET', `/api/bonuses?${at}`], ['GET', '/api/bonuses/people'], ['PATCH', `/api/bonuses/${his.id}`, { amount: 1 }], ['POST', '/api/bonuses/take-back', { ids: [his.id] }]]) {
    check(`${call[0]} ${call[1].split('?')[0]}: finance is refused`, (await finance.json(...call)).status === 403);
  }
  check('the system manager gives in his place, under his own name', (await give({ reason: 'بدل صاحب العمل', items: people([ids[10]], 100) }, admin)).body.items[0].byAr !== month.items[0].byAr);

  console.log('\nOn paper and in the reports');
  check('nobody is told while the month is a draft', told().length === 0, told());
  check('and his payslips do not show it', (await employee.json('GET', '/api/payroll/my-payslips')).body.items.every((slip) => slip.periodMonth !== period.month || slip.periodYear !== period.year));
  const report = (await finance.json('GET', `/api/reports/payroll?${at}`)).body;
  const keys = report.columns.map((column) => column.key);
  check('the report has the column beside the incentives', keys.indexOf('bonusAmount') === keys.indexOf('incentiveAmount') + 1, keys);
  const row = report.rows.find((each) => each.employeeCode === mine.employeeCode);
  check('with the same figures', row.bonusAmount === 750.5 && row.incentiveAmount === 300 && report.totals[0].values.bonusAmount === two(750.5 + 900 + 100), report.totals[0].values.bonusAmount);
  const excel = readSheet(Buffer.from(await (await finance.send('GET', `/api/reports/payroll/export.xlsx?${at}`)).arrayBuffer()));
  const head = excel.findIndex((cells) => cells.includes('مكافآت ومعايدات'));
  check('and so has the Excel file', head >= 0 && Number(excel.find((cells) => cells[0] === mine.employeeCode)[excel[head].indexOf('مكافآت ومعايدات')]) === 750.5);

  console.log('\nApproval');
  db.prepare("UPDATE employees SET bank_account = '123456789012'").run();
  await finance.json('POST', `/api/payroll/runs/${run.id}/submit`);
  await give({ reason: 'آخر لحظة', items: people([me], 100) });
  check("the owner's own addition does not send the month back to finance", (await finance.json('GET', `/api/payroll/runs/${run.id}`)).body.run.turn === 'owner');
  const done = await owner.json('POST', `/api/payroll/runs/${run.id}/approve`);
  check('the month is approved', done.status === 200, done.body);
  const heard = told();
  check('now he is told, once, with the occasions and without the amount', heard.length === 1 && ['شغل يوم الجمعة', 'عيد الفطر', 'آخر لحظة'].every((reason) => heard[0].title_ar.includes(reason)) && !/750|850|250/.test(JSON.stringify(heard)), heard);
  check('somebody who got nothing is not', db.prepare("SELECT COUNT(DISTINCT user_id) AS n FROM notifications WHERE type = 'bonus'").get().n <= 3);
  const closed = [await give({ items: people([ids[1]], 100) }), await owner.json('PATCH', `/api/bonuses/${his.id}`, { amount: 1 }), await owner.json('POST', '/api/bonuses/take-back', { ids: [his.id] })];
  check('an approved month refuses a new one, a change and a take-back', closed.every((answer) => answer.status === 409), closed.map((answer) => answer.status));

  const slip = (await employee.json('GET', '/api/payroll/my-payslips')).body.items[0];
  check('each is on his payslip with its occasion', slip.bonuses.length === 3 && slip.bonuses.map((item) => `${item.labelAr} ${item.reasonAr} ${item.amount}`).includes('معايدة عيد الفطر 250.5'), slip.bonuses);
  const rows = payslipRows(slip);
  check('a line for each on the paper, and one for the incentive', rows.filter((each) => each.label === 'مكافأة').length === 2 && rows.filter((each) => each.label === 'معايدة').length === 1 && rows.filter((each) => each.detail === 'حافز المدير المالي').length === 1, rows.map((each) => each.label));
  const taken = slip.deductions.reduce((sum, item) => sum + Number(item.amount || 0), 0);
  check('and the payslip adds up: nothing is counted twice', Math.abs(two(slip.grossAmount + slip.incentiveAmount + slip.bonusAmount + slip.overtimeAmount - taken) - slip.netAmount) < 0.02, [slip.netAmount, slip.grossAmount, taken]);
  const [page] = readPdf(Buffer.from(await (await employee.send('GET', `/api/payslips/${slip.id}/pdf`)).arrayBuffer()));
  check('his PDF says so too', page.has('معايدة عيد الفطر') && page.find('250.50').length === 1);

  console.log('\nWho may know');
  for (const name of ['hr', 'acc', 'admin.manager', 'chem.a', 'employee']) {
    const person = await app.as(name);
    const answers = [];
    for (const call of [['GET', `/api/bonuses?${at}`], ['GET', '/api/bonuses/people'], ['POST', '/api/bonuses', { year: period.year, month: period.month, kind: 'bonus', reason: 'تجربة', items: people([ids[1]], 5) }], ['PATCH', `/api/bonuses/${his.id}`, { amount: 5 }], ['POST', '/api/bonuses/take-back', { ids: [his.id] }]]) answers.push((await person.json(...call)).status);
    check(`${name} is refused all of it`, answers.every((status) => status === 403), answers);
  }
  const log = db.prepare("SELECT action, actor_user_id FROM audit_logs WHERE action LIKE 'payroll.bonus.%'").all();
  check('every change is in the log', ['add', 'change', 'remove'].every((what) => log.some((entry) => entry.action === `payroll.bonus.${what}`)) && log.some((entry) => entry.actor_user_id === admin.user.id));
} finally {
  app.close();
}

finish();
