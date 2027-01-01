/**
 * Leave days that cost nothing, and what the others come off. Points 20 and 21, and
 * the screen that changes the numbers.
 *
 * Run with: node tests/free-leave-days.test.js
 */
import { check, finish } from './helpers/app.js';
import { startLab } from './helpers/lab.js';
import { addDays, weekdayOf } from '../src/time.js';
import { leaveBalanceDrift } from '../src/services/leave-reconcile.js';

const lab = await startLab();
const { db, id, type } = lab;
// Dates of its own, so no week of the test falls across a year or on today.
const FROM = '2031-02-01';
/** The first Saturday at least `days` ahead: a week starts there. */
const saturday = (days) => {
  let date = addDays(FROM, days);
  while (weekdayOf(date) !== 6) date = addDays(date, 1);
  return date;
};
const preview = (key, start, { end = start, kind = 'regular', sub } = {}) =>
  lab.as(key, 'GET', `/api/leaves/preview?leave_type_id=${type[kind]}&start_date=${start}&end_date=${end}${sub ? `&substitute_employee_id=${id[sub]}` : ''}`);
const kinds = (answer) => `${answer.free}/${answer.balance}/${answer.pay}`;
/** Used days of the year a leave starts in, over all his shifts. */
const used = (key, date) =>
  lab.rows('SELECT used_days FROM leave_balances WHERE employee_id = ? AND leave_type_id = ? AND year = ? ORDER BY shift_id', [id[key], type.regular, Number(date.slice(0, 4))]).map((row) => row.used_days).join();
const written = (leaveId) =>
  lab.rows('SELECT work_date, charge FROM leave_request_days WHERE leave_request_id = ? ORDER BY work_date, shift_id', [leaveId]).map((row) => row.charge).join();
/** Every signature a request needs, by the system manager. */
const approve = async (sent) => {
  for (let i = 0; i < 6; i += 1) if ((await lab.decide('sys', sent.approvalRequestId)).state !== 'pending') return;
};
const ask = async (key, start, options = {}) => {
  const sent = await lab.leave(key, start, options);
  if (!sent.id) throw new Error(JSON.stringify(sent));
  return sent;
};
const rules = (more) => lab.as('hr', 'PUT', '/api/leave-rules', { period: 'week', chemistDays: 1, otherDays: 0, excessFrom: 'balance', ...more });

try {
  console.log('\nBefore sending');
  const w1 = saturday(20);
  const chemist = await preview('c1', w1, { end: addDays(w1, 2), sub: 'c2' });
  check('20: a chemist: one day a week costs nothing, the other two come off the balance', kinds(chemist) === '1/2/0' && chemist.excessFrom === 'balance' && chemist.period === 'week' && chemist.allowed === 1, chemist);
  check('it says which day is which', chemist.charges.map((day) => day.charge).join() === 'free,balance,balance', chemist.charges);
  check('and who will sign', chemist.steps.map((step) => step.approverRole).join('>') === 'substitute>department_manager>owner', chemist.steps);
  check('anybody else: none', kinds(await preview('k1', w1, { end: addDays(w1, 2) })) === '0/3/0');
  check('two weeks: a day in each', kinds(await preview('c1', addDays(w1, 6), { end: addDays(w1, 7) })) === '2/0/0');
  check('Friday and Saturday are two weeks, Saturday and Sunday one', kinds(await preview('c1', w1, { end: addDays(w1, 1) })) === '1/1/0');
  check('21: sick leave costs nothing', kinds(await preview('k1', w1, { end: addDays(w1, 4), kind: 'sick' })) === '5/0/0');

  console.log('\nCounted for the person, over what is approved and what waits');
  const first = await ask('c1', w1, { sub: 'c2' });
  check('the first day of the week is free', kinds(first) === '1/0/0', first);
  check('while it waits, a second day of the same week is not', kinds(await preview('c1', addDays(w1, 2))) === '0/1/0');
  const second = await ask('c1', addDays(w1, 2), { sub: 'c2' });
  await approve(second);
  check('the second is approved first and is still the one that pays', written(second.id) === 'balance' && used('c1', w1) === '1', [written(second.id), used('c1', w1)]);
  await approve(first);
  check('and the first is still free', written(first.id) === 'free' && used('c1', w1) === '1', [written(first.id), used('c1', w1)]);
  check('the balances agree with the leave', leaveBalanceDrift(db, { companyId: 1 }).ok, leaveBalanceDrift(db, { companyId: 1 }).rows);

  console.log('\nCancelling undoes all of it');
  await lab.as('c1', 'POST', `/api/leaves/${first.id}/cancel`, {});
  check('the days of the cancelled leave are gone', written(first.id) === '');
  check('its free place goes to the day that was charged', written(second.id) === 'free' && used('c1', w1) === '0', [written(second.id), used('c1', w1)]);
  await lab.as('c1', 'POST', `/api/leaves/${second.id}/cancel`, {});
  check('nothing is left on the balance', used('c1', w1) === '0' && written(second.id) === '');
  check('and it never goes below zero', leaveBalanceDrift(db, { companyId: 1 }).ok);

  const w2 = saturday(40);
  const waiting = await ask('c1', w2, { sub: 'c2' });
  const paid = await ask('c1', addDays(w2, 1), { sub: 'c2' });
  await approve(paid);
  await lab.decide('c2', waiting.approvalRequestId, 'reject');
  check('a refused leave gives its free place back too', written(paid.id) === 'free' && used('c1', w2) === '0', [written(paid.id), used('c1', w2)]);

  const sick = await ask('k1', w2, { end: addDays(w2, 2), kind: 'sick' });
  await approve(sick);
  check('21: an approved sick leave is written free', written(sick.id) === 'free,free,free', written(sick.id));
  await rules({ otherDays: 1 });
  check('and uses up nobody\'s free day', kinds(await preview('k1', addDays(w2, 4))) === '1/0/0');

  console.log('\nSomebody on two shifts');
  const w3 = saturday(60);
  const two = await ask('both', w3, { end: addDays(w3, 1), sub: 'c1', shifts: 'AB' });
  check('a day is one day, whatever the shifts', kinds(two) === '1/1/0', two);
  await approve(two);
  check('each shift has its row and pays its own balance', written(two.id) === 'free,free,balance,balance' && used('both', w3) === '1,1', [written(two.id), used('both', w3)]);

  console.log('\nThe numbers change on a screen');
  for (const key of ['hr', 'owner', 'sys']) check(`${key} may open it`, (await lab.as(key, 'GET', '/api/leave-rules')).status === 200);
  for (const key of ['fin', 'admin', 'ma', 'c1']) check(`${key} may not`, (await lab.as(key, 'GET', '/api/leave-rules')).status === 403 && (await lab.as(key, 'PUT', '/api/leave-rules', { period: 'week', chemistDays: 9, otherDays: 9, excessFrom: 'pay' })).status === 403);
  const page = await lab.as('hr', 'GET', '/api/leave-rules');
  check('it carries no money', !/salary|rate|bank|amount|مرتب/i.test(JSON.stringify(page)), Object.keys(page.people[0]));
  for (const wrong of [{ period: 'year' }, { chemistDays: -1 }, { chemistDays: 1.5 }, { otherDays: '' }, { otherDays: 40 }, { excessFrom: 'nothing' }]) {
    check(`refused: ${JSON.stringify(wrong)}`, (await rules(wrong)).status === 400);
  }
  await rules({ period: 'month', chemistDays: 4, excessFrom: 'pay' });
  const audit = lab.row("SELECT * FROM audit_logs WHERE action = 'leave.rules.update' ORDER BY id DESC LIMIT 1");
  check('the change is in the audit log, before and after', JSON.parse(audit.before_json).period === 'week' && JSON.parse(audit.after_json).excessFrom === 'pay' && audit.actor_user_id === lab.userId.hr, audit);
  const count = () => lab.row("SELECT COUNT(*) AS c FROM audit_logs WHERE action = 'leave.rules.update'").c;
  const before = count();
  await rules({ period: 'month', chemistDays: 4, excessFrom: 'pay' });
  check('saving the same numbers again writes nothing', count() === before);

  const month = `${addDays(FROM, 100).slice(0, 7)}-01`;
  check('by the month: four days, then the pay', kinds(await preview('c1', month, { end: addDays(month, 5) })) === '4/0/2', await preview('c1', month, { end: addDays(month, 5) }));
  const own = await lab.as('hr', 'PUT', `/api/leave-rules/people/${id.c1}`, { days: 2 });
  check('one person has a number of his own', own.person.days === 2 && kinds(await preview('c1', month, { end: addDays(month, 5) })) === '2/0/4', own);
  check('0 is a number too', (await lab.as('hr', 'PUT', `/api/leave-rules/people/${id.c1}`, { days: 0 })).person.days === 0 && kinds(await preview('c1', month)) === '0/0/1');
  const cleared = await lab.as('hr', 'PUT', `/api/leave-rules/people/${id.c1}`, { days: null });
  check('and emptied, he follows his kind again', cleared.person.days === null && cleared.counts === 4, cleared);
  check('each is in the audit log', lab.row("SELECT COUNT(*) AS c FROM audit_logs WHERE action = 'leave.rules.person' AND entity_id = ?", [String(id.c1)]).c === 3);

  console.log('\nBalance and pay');
  const unpaid = await ask('c1', month, { end: addDays(month, 5), sub: 'c2' });
  const had = used('c1', month);
  await approve(unpaid);
  check('days charged to the pay leave the balance alone', written(unpaid.id) === 'free,free,free,free,pay,pay' && used('c1', month) === had, [written(unpaid.id), had, used('c1', month)]);
  db.prepare('UPDATE leave_balances SET entitled_days = 1 WHERE employee_id = ?').run(id.c1);
  const later = `${addDays(month, 40).slice(0, 7)}-01`;
  check('an empty balance refuses nothing that comes off the pay', !(await preview('c1', later, { end: addDays(later, 5) })).short.length);
  await rules({ period: 'month', chemistDays: 4 });
  const short = await preview('c1', later, { end: addDays(later, 5) });
  check('it is said before sending when the balance cannot carry the days', short.short[0]?.requested === 2 && short.short[0]?.available === 1, short.short);
  check('and sending is refused', (await lab.leave('c1', later, { end: addDays(later, 5), sub: 'c2' })).status === 400);
  check('only the days off the balance count: four free and one', (await lab.leave('c1', later, { end: addDays(later, 4), sub: 'c2' })).status === 200);

  console.log('\nA closed month is history');
  const w4 = saturday(150);
  await rules({});
  const free = await ask('c2', w4, { sub: 'c1' });
  const charged = await ask('c2', addDays(w4, 1), { sub: 'c1' });
  await approve(charged);
  db.prepare("INSERT INTO payroll_runs (company_id, period_year, period_month, status) VALUES (1, ?, ?, 'approved')").run(Number(charged.dates[0].slice(0, 4)), Number(charged.dates[0].slice(5, 7)));
  await lab.as('c2', 'POST', `/api/leaves/${free.id}/cancel`, {});
  check('what its payroll read does not change afterwards', written(charged.id) === 'balance', written(charged.id));

  const detail = await lab.as('ma', 'GET', `/api/approvals/${unpaid.approvalRequestId}`);
  check('whoever signs sees what the days cost', detail.detail.charges.free === 4 && detail.detail.charges.pay === 2, detail.detail);
} finally {
  lab.close();
}
finish();
