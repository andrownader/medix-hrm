/**
 * One person's own hours on a shift.
 *
 * Run with: node tests/shift-times.test.js
 */
import { check, finish, startApp } from './helpers/app.js';
import { dayPricing } from '../src/payroll.js';
import { shiftForPunch } from '../src/api/attendance.js';

const app = await startApp();
const { db, owner } = app;
const one = (sql, ...params) => db.prepare(sql).get(...params);

const morning = one("SELECT * FROM shifts WHERE start_time = '09:00' ORDER BY id LIMIT 1")
  || one('SELECT * FROM shifts ORDER BY id LIMIT 1');
db.prepare("UPDATE shifts SET start_time = '09:00', end_time = '16:00', grace_minutes = 10 WHERE id = ?").run(morning.id);
const evening = one('SELECT * FROM shifts WHERE id <> ? ORDER BY id LIMIT 1', morning.id);
db.prepare("UPDATE shifts SET start_time = '16:00', end_time = '23:00' WHERE id = ?").run(evening.id);
db.prepare('UPDATE department_shifts SET is_open = 1').run();
// Two people other than the one signed in: nobody corrects his own day.
const people = db
  .prepare("SELECT * FROM employees WHERE archived_at IS NULL AND id <> (SELECT employee_id FROM users WHERE email = 'admin@smarthrm.local') ORDER BY id LIMIT 3 OFFSET 2")
  .all();
const [his, other] = people;
db.prepare('DELETE FROM attendance_records WHERE employee_id IN (?, ?)').run(his.id, other.id);
db.prepare('DELETE FROM holidays').run();

for (const person of [his, other]) {
  await owner.json('PATCH', `/api/employees/${person.id}`, { pay_basis: 'per_shift', shift_ids: [morning.id] });
  await owner.json('PATCH', `/api/employees/${person.id}`, { shift_rates: { [morning.id]: 700 } });
}

const set = (times) => owner.json('PATCH', `/api/employees/${his.id}`, { shift_times: { [morning.id]: times } });
const stored = () => one('SELECT start_time, end_time FROM employee_shift_times WHERE employee_id = ? AND shift_id = ?', his.id, morning.id);

check('a half pair is refused', (await set({ start: '10:00', end: '' })).status === 400);
check('an impossible time is refused', (await set({ start: '25:00', end: '18:00' })).status === 400);
check('the same start and end is refused', (await set({ start: '10:00', end: '10:00' })).status === 400);
check('nothing was kept from a refused pair', !stored());
check('his own hours are saved', (await set({ start: '10:00', end: '18:00' })).status === 200 && stored()?.start_time === '10:00', stored());
await owner.json('PATCH', `/api/employees/${his.id}`, { shift_ids: [morning.id] });
check('saving his shifts again keeps them', stored()?.end_time === '18:00', stored());
const file = await owner.json('GET', `/api/employees/${his.id}`);
check('his file shows them', JSON.stringify(file.body).includes('"ownTimes":{"startTime":"10:00","endTime":"18:00"}'));
check('the change is in the audit log', Boolean(one("SELECT id FROM audit_logs WHERE action = 'employee.shift_times'")));

async function day(person, date, body = {}) {
  await owner.json('POST', '/api/attendance/records', { employee_id: person.id, work_date: date, shift_id: morning.id, status: 'absent' });
  const record = one('SELECT id FROM attendance_records WHERE employee_id = ? AND work_date = ?', person.id, date);
  const answer = await owner.json('POST', `/api/attendance/${record.id}/correct`, {
    check_in_time: '10:30', check_out_time: '18:00', reason: 'test punch', ...body,
  });
  if (answer.status !== 200) console.log(answer);
  return one('SELECT * FROM attendance_records WHERE id = ?', record.id);
}

const date = '2026-12-15';
const hisDay = await day(his, date);
const otherDay = await day(other, date);
check('he is late by his own start', hisDay.late_minutes === 20, hisDay.late_minutes);
check('a colleague on the same shift is late by the shift', otherDay.late_minutes === 80, otherDay.late_minutes);
check('leaving at his own end is no overtime', hisDay.overtime_minutes === 0, hisDay.overtime_minutes);
check('the day keeps the hours it was judged by', hisDay.shift_start === '10:00' && hisDay.shift_end === '18:00');

const priced = () => dayPricing(db, one('SELECT * FROM employees WHERE id = ?', his.id), date, date).shiftBreakdown[0];
// 700 over his eight hours is 87.5 an hour; 20 minutes late, three times over.
check('his hour is priced over his own hours', Math.abs(priced().latenessDeduction - 87.5) < 0.01, priced());

check('his hours can be switched off', (await set(null)).status === 200 && !stored());
check('the day already worked is not priced again', Math.abs(priced().latenessDeduction - 87.5) < 0.01, priced());
check('correcting that day keeps its hours', (await day(his, date)).late_minutes === 20);
check('unless HR asks for the current ones', (await day(his, date, { use_current_times: true })).late_minutes === 80);

// Two shifts: the punch goes to the one that fits the clock.
await owner.json('PATCH', `/api/employees/${his.id}`, { shift_ids: [morning.id, evening.id] });
const employee = one('SELECT * FROM employees WHERE id = ?', his.id);
const at = (hm) => shiftForPunch(db, employee, new Date(`2026-12-16T${hm}:00Z`), 'UTC').id;
check('a morning punch is the morning shift', at('08:50') === morning.id && at('12:00') === morning.id);
check('an evening punch is the evening shift', at('15:40') === evening.id && at('17:30') === evening.id);
check('a late morning is not moved to the evening', at('14:30') === morning.id);

app.close();
finish();
