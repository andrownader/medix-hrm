/**
 * An official holiday inside a leave is nobody's leave day: adding, moving, confirming or
 * deleting one works every approved leave out again, and so does a religion or a fixed day
 * off that is changed on the card. The balance and the days are checked exactly.
 *
 * Run with: node tests/give-back.test.js
 */
import { run, setSetting } from '../src/db.js';
import { leaveBalanceDrift } from '../src/services/leave-reconcile.js';
import { addDays, weekdayOf } from '../src/time.js';
import { check, finish } from './helpers/app.js';
import { TODAY, startLab } from './helpers/lab.js';

const lab = await startLab();
const { db, id, type, as } = lab;
run(db, 'DELETE FROM holidays');
run(db, "UPDATE employees SET religion = 'muslim', shift_rate = 300");
run(db, "UPDATE employees SET religion = 'christian' WHERE id IN (?, ?)", [id.k1, id.c2]);

/** Saturdays far from today and from each other: one plain week for each case. */
let week = '2031-03-01';
while (weekdayOf(week) !== 6) week = addDays(week, 1);
const nextWeek = () => { week = addDays(week, 7); return week; };
const approve = async (sent) => {
  if (!sent.id) throw new Error(JSON.stringify(sent));
  for (let i = 0; i < 6; i += 1) if ((await lab.decide('sys', sent.approvalRequestId)).state !== 'pending') return sent.id;
  throw new Error('never approved');
};
const SUB = { c1: 'c2', c2: 'c1' };
const ask = (key, start, end = start, more = {}) => lab.leave(key, start, { end, sub: SUB[key], ...more });
const take = async (key, start, end, more) => approve(await ask(key, start, end, more));
/** «free,balance,balance»: what each day of a leave was charged to, with its date as a number of the week. */
const days = (leaveId) =>
  lab.rows('SELECT DISTINCT work_date, charge FROM leave_request_days WHERE leave_request_id = ? ORDER BY work_date', [leaveId])
    .map((row) => `${['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'][weekdayOf(row.work_date)]}:${row.charge}`).join(' ');
const used = (key, year = 2031) => lab.rows('SELECT used_days FROM leave_balances WHERE employee_id = ? AND leave_type_id = ? AND year = ? ORDER BY shift_id', [id[key], type.regular, year]).map((row) => row.used_days).join();
const length = (leaveId) => lab.row('SELECT days FROM leave_requests WHERE id = ?', [leaveId]).days;
const holiday = async (date, scope = 'all', more = {}) => {
  const answer = await as('hr', 'POST', '/api/holidays', { date, name_ar: 'عيد', name_en: 'Feast', scope, ...more });
  if (answer.status !== 200) throw new Error(JSON.stringify(answer));
  return answer;
};
const edit = (holidayId, body) => as('hr', 'PATCH', `/api/holidays/${holidayId}`, body);
const remove = (holidayId) => as('hr', 'DELETE', `/api/holidays/${holidayId}`);
const said = (key) => lab.bell(key).filter((row) => row.type === 'leave_reworked');
const forget = () => run(db, 'DELETE FROM notifications');
const word = (date) => new Intl.DateTimeFormat('ar-EG-u-nu-latn', { day: 'numeric', month: 'long', timeZone: 'UTC' }).format(new Date(`${date}T00:00:00Z`));
const agrees = (name) => check(`${name}: the balances agree with the leaves`, leaveBalanceDrift(db, { companyId: 1 }).ok, leaveBalanceDrift(db, { companyId: 1 }).rows);

/* ------------------------------ a day comes back -------------------------- */
console.log('\nA holiday inside an approved leave');
let sat = nextWeek();
const [sun, mon, tue] = [1, 2, 3].map((n) => addDays(sat, n));
const four = await take('c1', sat, tue);
check('a chemist takes four days: one free, three off the balance', days(four) === 'sat:free sun:balance mon:balance tue:balance' && used('c1') === '3', [days(four), used('c1')]);
const his = await take('k1', sat, tue);
check('somebody with no free days: four off the balance', days(his) === 'sat:balance sun:balance mon:balance tue:balance' && used('k1') === '4');
forget();
let feast = await holiday(mon);
check('the day goes back to the balance it came from', days(four) === 'sat:free sun:balance tue:balance' && used('c1') === '2' && length(four) === 3, [days(four), used('c1')]);
check('for the Christian too, when it is everybody’s', days(his) === 'sat:balance sun:balance tue:balance' && used('k1') === '3' && length(his) === 3);
check('he is told once, in plain words', said('c1').length === 1 && said('c1')[0].body_ar === `يوم ${word(mon)} بقى إجازة رسمية، فرجعلك يوم في رصيدك.`, said('c1'));
check('and in English', said('c1')[0].body_en.endsWith('is now a day off, so 1 day went back to your balance.'), said('c1')[0].body_en);
check('nobody else is', ['c3', 'ma', 'q1', 'owner'].every((key) => said(key).length === 0));
check('whoever saved it reads whom it touched', feast.touched.approved.map((row) => row.id).sort().join() === [id.c1, id.k1].sort().join() && feast.touched.paidMonths.length === 0, feast.touched);

forget();
await remove(feast.holiday.id);
check('deleting it takes the day again, exactly as it was', days(four) === 'sat:free sun:balance mon:balance tue:balance' && used('c1') === '3' && length(four) === 4);
check('and he is told that too', said('c1').length === 1 && said('c1')[0].body_ar === `يوم ${word(mon)} رجع يوم شغل عادي، فاتخصم يوم من رصيدك.`, said('c1'));
agrees('added and deleted');

/* --------------------------- as if never asked for ------------------------- */
console.log('\nThe days after it');
forget();
feast = await holiday(sat);
check('when the free day is the holiday, the next day takes its place', days(four) === 'sun:free mon:balance tue:balance' && used('c1') === '2', [days(four), used('c1')]);
await edit(feast.holiday.id, { date: sun });
check('moved by a day inside the leave: the first is free again', days(four) === 'sat:free mon:balance tue:balance' && used('c1') === '2', [days(four), used('c1')]);
check('which gives him nothing, so he hears only of the first change', said('c1').length === 1, said('c1'));
forget();
await edit(feast.holiday.id, { date: addDays(sat, 6), is_expected: false });
check('confirmed on a date outside the leave: the day is taken again', days(four) === 'sat:free sun:balance mon:balance tue:balance' && used('c1') === '3' && said('c1').length === 1);
await edit(feast.holiday.id, { date: tue, is_expected: false });
check('and confirmed on one inside it, given back', days(four) === 'sat:free sun:balance mon:balance' && used('c1') === '2');
await remove(feast.holiday.id);

sat = nextWeek();
const firstLeave = await take('c1', sat);
const secondLeave = await take('c1', addDays(sat, 2), addDays(sat, 3));
check('two leaves in a week: the free day is the first one’s', days(firstLeave) === 'sat:free' && days(secondLeave) === 'mon:balance tue:balance' && used('c1') === '5');
forget();
feast = await holiday(sat);
check('its place goes to the other leave of the week', days(firstLeave) === '' && length(firstLeave) === 0 && days(secondLeave) === 'mon:free tue:balance' && used('c1') === '4', [days(firstLeave), days(secondLeave), used('c1')]);
check('told once for both', said('c1').length === 1 && said('c1')[0].body_ar.endsWith('فرجعلك يوم في رصيدك.'), said('c1'));
await remove(feast.holiday.id);
check('and comes back to the first, though no day of it was left', days(firstLeave) === 'sat:free' && length(firstLeave) === 1 && days(secondLeave) === 'mon:balance tue:balance' && used('c1') === '5');
feast = await holiday(sat);
await as('c1', 'POST', `/api/leaves/${firstLeave}/cancel`, {});
check('cancelling a leave the holiday emptied gives nothing twice', used('c1') === '4' && days(secondLeave) === 'mon:free tue:balance');
await remove(feast.holiday.id);
check('and the deleted holiday does not bring it back', days(firstLeave) === '' && used('c1') === '4' && days(secondLeave) === 'mon:free tue:balance');
agrees('the same week');

/* ------------------------------ whose holiday ------------------------------ */
console.log('\nA Muslim and a Christian');
sat = nextWeek();
const muslims = await take('c1', sat, addDays(sat, 2));
const christians = await take('k1', sat, addDays(sat, 2));
const [m0, c0] = [Number(used('c1')), Number(used('k1'))];
forget();
feast = await holiday(addDays(sat, 1), 'christian');
check('a Christian holiday gives the Christian his day', days(christians) === 'sat:balance mon:balance' && Number(used('k1')) === c0 - 1);
check('and the Muslim’s leave is untouched, and he is not told', days(muslims) === 'sat:free sun:balance mon:balance' && Number(used('c1')) === m0 && said('c1').length === 0);
await edit(feast.holiday.id, { scope: 'muslim' });
check('given to the Muslims, each has the other’s place', days(christians) === 'sat:balance sun:balance mon:balance' && days(muslims) === 'sat:free mon:balance' && Number(used('k1')) === c0 && Number(used('c1')) === m0 - 1);
check('the Christian is told of both changes and the Muslim of one', said('k1').length === 2 && said('c1').length === 1);
await edit(feast.holiday.id, { scope: 'all' });
check('given to everybody, both have it', Number(used('k1')) === c0 - 1 && Number(used('c1')) === m0 - 1 && days(muslims) === 'sat:free mon:balance');
const second = await holiday(addDays(sat, 1), 'christian');
await remove(feast.holiday.id);
check('a second holiday on the date keeps it closed for its own group only', Number(used('k1')) === c0 - 1 && Number(used('c1')) === m0);
await edit(second.holiday.id, { name_ar: 'اسم تاني' });
check('a new name changes nobody’s leave', Number(used('k1')) === c0 - 1 && Number(used('c1')) === m0);
await remove(second.holiday.id);
agrees('whose it is');

/* -------------------------- the numbers HR set since ----------------------- */
console.log('\nWhat was approved under older numbers stays');
sat = nextWeek();
const old = await take('c1', sat, addDays(sat, 3));
let u = Number(used('c1'));
await as('hr', 'PATCH', `/api/employees/${id.c1}`, { free_leave_days: 0 });
feast = await holiday(addDays(sat, 2));
check('with fewer free days now, a holiday still takes nothing away', days(old) === 'sat:free sun:balance tue:balance' && Number(used('c1')) === u - 1, days(old));
await remove(feast.holiday.id);
await as('hr', 'PATCH', `/api/employees/${id.c1}`, { free_leave_days: 5 });
feast = await holiday(addDays(sat, 2));
check('with more, it gives back its own day and no other', days(old) === 'sat:free sun:balance tue:balance' && Number(used('c1')) === u - 1, days(old));
await remove(feast.holiday.id);
check('and deleting it leaves the leave as it was', days(old) === 'sat:free sun:balance mon:balance tue:balance' && Number(used('c1')) === u);
await as('hr', 'PATCH', `/api/employees/${id.c1}`, { free_leave_days: 3 });
const wed = await take('c1', addDays(sat, 4));
check('(a week with two numbers in it)', days(wed) === 'wed:balance', days(wed));
await as('hr', 'PATCH', `/api/employees/${id.c1}`, { free_leave_days: 6 });
const thu = await take('c1', addDays(sat, 5));
check('(and a third)', days(thu) === 'thu:free', days(thu));
u = Number(used('c1'));
feast = await holiday(sat);
check('there the emptied place goes to the first charged day, and nobody loses his', days(old) === 'sun:free mon:balance tue:balance' && days(wed) === 'wed:balance' && days(thu) === 'thu:free' && Number(used('c1')) === u - 1, [days(old), days(wed), days(thu)]);
await remove(feast.holiday.id);
await as('hr', 'PATCH', `/api/employees/${id.c1}`, { free_leave_days: null });
agrees('older numbers');

/* ------------------------- by the month, and two shifts --------------------- */
console.log('\nOther leaves');
sat = nextWeek();
const both = await take('both', sat, addDays(sat, 1), { sub: 'c1', shifts: 'AB' });
check('a leave of two shifts takes from both', used('both') === '1,1');
feast = await holiday(addDays(sat, 1));
check('and gives back to both', used('both') === '0,0' && days(both) === 'sat:free' && lab.rows('SELECT days FROM leave_request_shifts WHERE leave_request_id = ?', [both]).every((row) => row.days === 1), used('both'));
await remove(feast.holiday.id);
check('and takes from both again', used('both') === '1,1');

const ill = await take('k1', addDays(sat, 7), addDays(sat, 9), { kind: 'sick' });
forget();
feast = await holiday(addDays(sat, 8));
check('a sick leave gets shorter', length(ill) === 2 && days(ill) === 'sat:free mon:free');
check('and gives nothing back, so nobody is told', said('k1').length === 0);
await remove(feast.holiday.id);
week = addDays(sat, 7);

sat = nextWeek();
await as('hr', 'PUT', '/api/leave-rules', { period: 'month', chemistDays: 1, otherDays: 2, excessFrom: 'balance' });
// The first of a month, so its three days are the month's first.
let start = `${addDays(sat, 31).slice(0, 7)}-02`;
const monthly = await take('k1', start, addDays(start, 2));
check('two free days a month', days(monthly).split(' ').map((day) => day.split(':')[1]).join() === 'free,free,balance');
u = Number(used('k1'));
feast = await holiday(start);
check('by the month, the third day takes the free place', days(monthly).split(' ').map((day) => day.split(':')[1]).join() === 'free,free' && Number(used('k1')) === u - 1);
await remove(feast.holiday.id);
await as('hr', 'PUT', '/api/leave-rules', { period: 'week', chemistDays: 1, otherDays: 0, excessFrom: 'balance' });
week = addDays(start, 28);
while (weekdayOf(week) !== 6) week = addDays(week, 1);

sat = nextWeek();
const ancient = await take('k2', sat, addDays(sat, 2));
run(db, 'DELETE FROM leave_request_days WHERE leave_request_id = ?', [ancient]);
check('(a leave from before days were written down: three off the balance)', used('k2') === '3');
feast = await holiday(addDays(sat, 1));
check('it gives its day back too', used('k2') === '2' && length(ancient) === 2);
await remove(feast.holiday.id);
check('and takes it again', used('k2') === '3' && length(ancient) === 3);
agrees('other leaves');

/* ---------------------------- a request that waits ------------------------- */
console.log('\nA request that waits');
sat = nextWeek();
const waiting = await ask('c1', sat, addDays(sat, 2));
const title = () => lab.row('SELECT title_ar, title_en FROM approval_requests WHERE id = ?', [waiting.approvalRequestId]);
check('(three days)', waiting.days === 3 && title().title_ar.includes('(3 يوم)'));
forget();
u = Number(used('c1'));
feast = await holiday(addDays(sat, 1));
check('its days are counted again, where he and whoever signs read them', length(waiting.id) === 2 && title().title_ar.includes('(2 يوم)') && title().title_en.includes('(2 days)') && feast.touched.waiting === 1, [length(waiting.id), title()]);
check('nothing was taken yet, so nothing is given and he is not told', said('c1').length === 0 && Number(used('c1')) === u);
const shown = (await as('c1', 'GET', '/api/leaves')).items.find((item) => item.id === waiting.id);
check('the list says what it costs now', shown.days === 2 && shown.charges.free === 1 && shown.charges.balance === 1, shown);
await approve(waiting);
check('approving it takes only those days', days(waiting.id) === 'sat:free mon:balance' && Number(used('c1')) === u + 1 && length(waiting.id) === 2);
await remove(feast.holiday.id);
agrees('waiting');

/* ------------------------------- the month's pay --------------------------- */
console.log('\nThe month it falls in');
await as('hr', 'PUT', '/api/leave-rules', { period: 'week', chemistDays: 1, otherDays: 0, excessFrom: 'pay' });
start = `${addDays(nextWeek(), 31).slice(0, 7)}-01`;
sat = start;
while (weekdayOf(sat) !== 6) sat = addDays(sat, 1);
const paidLeave = await take('k1', sat, addDays(sat, 1));
const balanceLeave = lab.row('SELECT COUNT(*) AS n FROM leave_request_days WHERE leave_request_id = ? AND charge = ?', [paidLeave, 'pay']).n;
const [year, month] = [Number(sat.slice(0, 4)), Number(sat.slice(5, 7))];
run(db, "UPDATE employees SET pay_basis = 'monthly', monthly_salary = 9000 WHERE id = ?", [id.k1]);
const sheet = await as('fin', 'POST', '/api/payroll/runs', { year, month });
const line = async () => (await as('fin', 'GET', `/api/payroll/runs/${sheet.run.id}`)).lines.find((row) => row.employeeId === id.k1);
const before = await line();
check('(two days charged to the pay)', balanceLeave === 2 && before.breakdown.unpaidLeaveDays === 2, before.breakdown);
forget();
feast = await holiday(addDays(sat, 1));
const draft = await line();
check('a draft month is priced again: one day is charged, not two', draft.breakdown.unpaidLeaveDays === 1 && draft.netAmount > before.netAmount, [before.netAmount, draft.netAmount]);
check('he reads that it will not be taken from his pay', said('k1')[0]?.body_ar === `يوم ${word(addDays(sat, 1))} بقى إجازة رسمية، فيوم مش هيتخصم من مرتبك.`, said('k1'));
await remove(feast.holiday.id);
check('and back', (await line()).breakdown.unpaidLeaveDays === 2 && (await line()).netAmount === before.netAmount);

await as('hr', 'PUT', '/api/leave-rules', { period: 'week', chemistDays: 1, otherDays: 0, excessFrom: 'balance' });
const fromBalance = await take('c1', addDays(sat, 7), addDays(sat, 8));
u = Number(used('c1'));
run(db, "UPDATE payroll_runs SET status = 'approved' WHERE id = ?", [sheet.run.id]);
const frozen = JSON.stringify((await as('fin', 'GET', `/api/payroll/runs/${sheet.run.id}`)).lines);
forget();
const late = await holiday(addDays(sat, 1), 'all', { to: addDays(sat, 8) });
const told = (key) => lab.bell(key).filter((row) => row.type === 'leave_paid_month');
check('an approved month does not change', JSON.stringify((await as('fin', 'GET', `/api/payroll/runs/${sheet.run.id}`)).lines) === frozen);
check('the balance is still put right', days(fromBalance) === '' && Number(used('c1')) === u - 1);
const nameOf = (key) => lab.row("SELECT first_name_ar || ' ' || last_name_ar AS name FROM employees WHERE id = ?", [id[key]]).name;
check('HR is told that the month was already paid, by name and date', ['hr', 'hr2'].every((key) => told(key).length === 1 && told(key)[0].body_ar.includes(`${nameOf('k1')} (${word(addDays(sat, 1))})`) && told(key)[0].body_ar.includes(`${nameOf('c1')} (${word(addDays(sat, 8))})`)), told('hr'));
check('finance only of the day that was taken from pay', told('fin').length === 1 && told('fin')[0].body_ar.includes(nameOf('k1')) && !told('fin')[0].body_ar.includes(nameOf('c1')), told('fin'));
check('and nobody else', ['owner', 'acc', 'ma', 'mcall'].every((key) => told(key).length === 0));
check('he is not promised money from a month that is closed', said('k1').length === 1 && said('k1')[0].body_ar.includes('بلّغنا الموارد البشرية') && !said('k1')[0].body_ar.includes('مش هيتخصم'), said('k1'));
check('the answer names them too', late.touched.paidMonths.map((row) => row.id).sort().join() === [id.c1, id.k1].sort().join(), late.touched);
for (const item of late.items) await remove(item.id);
check('deleting puts the balance back where it was', Number(used('c1')) === u && days(fromBalance) === 'sat:free sun:balance');
agrees('the month');

/* --------------------------------- the card -------------------------------- */
console.log('\nThe card');
week = addDays(sat, 21);
sat = nextWeek();
const wrong = await take('c3', sat, addDays(sat, 2), { sub: 'both' });
await holiday(addDays(sat, 1), 'christian');
u = Number(used('c3'));
forget();
check('(a Christian written as a Muslim)', days(wrong) === 'sat:free sun:balance mon:balance');
await as('hr', 'PATCH', `/api/employees/${id.c3}`, { religion: 'christian' });
check('his religion is corrected, and the day comes back', days(wrong) === 'sat:free mon:balance' && Number(used('c3')) === u - 1, [days(wrong), used('c3')]);
check('he is told once, and why', said('c3').length === 1 && said('c3')[0].body_ar === 'الديانة اتعدّلت على الكارت، فرجعلك يوم في رصيدك.', said('c3'));
await as('hr', 'PATCH', `/api/employees/${id.c3}`, { religion: 'muslim' });
check('and back, the same', days(wrong) === 'sat:free sun:balance mon:balance' && Number(used('c3')) === u);

// One leave behind him and one ahead, both over a Monday.
let past = addDays(TODAY, -40);
while (weekdayOf(past) !== 6) past = addDays(past, 1);
let ahead = addDays(TODAY, 10);
while (weekdayOf(ahead) !== 6) ahead = addDays(ahead, 1);
const usedAll = () => lab.row('SELECT SUM(used_days) AS n FROM leave_balances WHERE employee_id = ? AND leave_type_id = ?', [id.c2, type.regular]).n;
const behind = await take('c2', past, addDays(past, 2));
const coming = await take('c2', ahead, addDays(ahead, 2));
const onLeave = () => lab.rows("SELECT work_date FROM attendance_records WHERE employee_id = ? AND status = 'on_leave' AND work_date >= ? ORDER BY work_date", [id.c2, ahead]).map((row) => weekdayOf(row.work_date)).join();
u = usedAll();
check('(both take a Monday, and the attendance page has him away)', days(behind) === 'sat:free sun:balance mon:balance' && days(coming) === 'sat:free sun:balance mon:balance' && onLeave() === '6,0,1', [days(behind), days(coming), onLeave()]);
forget();
await as('hr', 'PATCH', `/api/employees/${id.c2}`, { weekly_off_days: [1] });
check('Monday becomes his fixed day off: the leave ahead gives it back', days(coming) === 'sat:free sun:balance' && length(coming) === 2 && usedAll() === u - 1, [days(coming), usedAll()]);
check('the one behind was worked by the old day off, and stays', days(behind) === 'sat:free sun:balance mon:balance' && length(behind) === 3);
check('the attendance page follows', onLeave() === '6,0', onLeave());
const bell = lab.bell('c2').filter((row) => ['weekly_off', 'leave_reworked'].includes(row.type));
check('one message says both', bell.length === 1 && bell[0].body_ar === 'الاثنين. وإجازتك اتحسبت من جديد، فرجعلك يوم في رصيدك.', bell);
await as('hr', 'PATCH', `/api/employees/${id.c2}`, { weekly_off_days: [] });
check('and back, with the attendance page', days(coming) === 'sat:free sun:balance mon:balance' && usedAll() === u && onLeave() === '6,0,1', [days(coming), onLeave()]);
await as('hr', 'PATCH', `/api/employees/${id.c2}`, { phone: '01000000000' });
check('anything else on the card changes no leave', usedAll() === u && days(behind) === 'sat:free sun:balance mon:balance');
run(db, 'UPDATE employees SET weekly_off_days = ? WHERE id = ?', ['[6]', id.c2]);
feast = await holiday(addDays(past, 1));
check('a holiday touches its own date only, whatever his day off is by now', days(behind) === 'sat:free mon:balance' && usedAll() === u - 1, days(behind));
await remove(feast.holiday.id);
run(db, 'UPDATE employees SET weekly_off_days = NULL WHERE id = ?', [id.c2]);
agrees('the card');

/* ------------------------------ before saving it --------------------------- */
console.log('\nBefore it is saved');
week = addDays(sat, 7);
sat = nextWeek();
const l1 = await take('c1', sat, addDays(sat, 2));
const l2 = await take('k1', sat, addDays(sat, 2));
await ask('k2', sat, addDays(sat, 2));
forget();
const all = () => JSON.stringify(['holidays', 'leave_requests', 'leave_request_days', 'leave_balances', 'audit_logs', 'notifications', 'approval_requests'].map((table) => lab.rows(`SELECT * FROM ${table} ORDER BY id`)));
const was = all();
const tried = await as('hr', 'POST', '/api/holidays/preview', { action: 'add', date: addDays(sat, 1), to: addDays(sat, 2), scope: 'all' });
const staff = lab.row("SELECT COUNT(*) AS n FROM employees WHERE archived_at IS NULL AND employment_status <> 'terminated'").n;
check('HR reads how many people it touches, and whose leave', tried.people === staff && tried.approved.map((row) => row.id).sort().join() === [id.c1, id.k1].sort().join() && tried.waiting === 1, tried);
check('a holiday of one group counts only them', (await as('hr', 'POST', '/api/holidays/preview', { action: 'add', date: addDays(sat, 1), scope: 'christian' })).people === lab.row("SELECT COUNT(*) AS n FROM employees WHERE religion = 'christian'").n);
check('and nothing at all was written', all() === was);
check('a taken date is refused before saving too', (await (async () => { const there = await holiday(addDays(sat, 5)); const answer = await as('hr', 'POST', '/api/holidays/preview', { action: 'add', date: addDays(sat, 5), scope: 'all' }); await remove(there.holiday.id); return answer; })()).status === 409);
check('an employee may not ask', (await as('c1', 'POST', '/api/holidays/preview', { action: 'add', date: sat })).status === 403);
forget();
const filled = await holiday(addDays(sat, 1), 'all', { to: addDays(sat, 2) });
check('saving it touches whom it said', filled.touched.people === tried.people && filled.touched.approved.length === 2 && days(l1) === 'sat:free' && days(l2) === 'sat:balance');
check('two days in one change are one message', said('c1').length === 1 && said('c1')[0].body_ar === `أيام ${word(addDays(sat, 1))}، ${word(addDays(sat, 2))} بقت إجازة رسمية، فرجعلك يومين في رصيدك.`, said('c1'));
for (const [name, body] of [['deleting', { action: 'delete', id: filled.items[0].id }], ['moving', { action: 'edit', id: filled.items[0].id, date: addDays(sat, 4) }]]) {
  check(`the same is told before ${name} it`, (await as('hr', 'POST', '/api/holidays/preview', body)).approved.length === 2);
}
const seeded = await as('hr', 'POST', '/api/holidays/preview', { action: 'fill', year: 2031, days: [{ date: sat, name_ar: 'أ', scope: 'all' }, { date: addDays(sat, 20), name_ar: 'ب', scope: 'all' }] });
check('and before a year is filled', seeded.approved.length === 2, seeded);

/* ---------------------------------- the log --------------------------------- */
console.log('\nThe log');
const log = lab.rows("SELECT a.*, u.username FROM audit_logs a JOIN users u ON u.id = a.actor_user_id WHERE action = 'leave.rework' AND entity_id = ? ORDER BY a.id", [String(l1)]);
const [from, to] = [JSON.parse(log[0].before_json), JSON.parse(log[0].after_json)];
check('who changed what: the leave, its days before and after, and why', log.length === 1 && log[0].username === 'hr' && from.leave_days === 3 && to.leave_days === 1 && to.reason === 'عطلة جديدة: عيد' && from.dates === `${addDays(sat, 1)}: من الرصيد، ${addDays(sat, 2)}: من الرصيد` && to.dates.includes('مش محسوب'), [from, to]);
check('and no amount of money', !/amount|salary|rate/i.test(log[0].after_json));
agrees('the end');
setSetting(db, 'leave.free_period', 'week');

lab.close();
finish();
