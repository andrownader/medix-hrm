/**
 * A night worker's week, punched from the attendance screen with the clock moved.
 *
 * Run with: node tests/night-week.test.js
 */
import { mock } from 'node:test';
import { check, finish, startApp } from './helpers/app.js';

const app = await startApp();
const { db, client } = app;
const go = (sql, ...params) => db.prepare(sql).run(...params);

const user = db.prepare("SELECT employee_id FROM users WHERE email = 'employee@smarthrm.local'").get();
const id = user.employee_id;
const night = db.prepare('SELECT id FROM shifts ORDER BY id DESC LIMIT 1').get().id;
go("UPDATE shifts SET start_time = '23:00', end_time = '06:00', grace_minutes = 10, is_active = 1, is_flexible = 0 WHERE id = ?", night);
go('UPDATE department_shifts SET is_open = 1');
go("UPDATE settings SET value_json = '\"flag\"' WHERE key = 'attendance.geofence_enforcement'");
go('DELETE FROM employee_shifts WHERE employee_id = ?', id);
go('INSERT INTO employee_shifts (employee_id, shift_id, is_primary) VALUES (?, ?, 1)', id, night);
go('UPDATE employees SET shift_id = ? WHERE id = ?', night, id);
go("DELETE FROM attendance_records WHERE employee_id = ? AND work_date >= '2027-01-01'", id);

// Cairo is two hours ahead of UTC in January.
mock.timers.enable({ apis: ['Date'], now: new Date('2027-01-10T12:00:00Z') });
const at = (stamp) => mock.timers.setTime(new Date(`${stamp}:00+02:00`).getTime());
// He signs in each time: a session does not outlive the clock being moved.
const signedIn = async () => {
  const person = client();
  await person.login('employee@smarthrm.local', 'Employee@12345');
  return person;
};
const press = async (kind) => (await signedIn()).json('POST', `/api/attendance/${kind}`, { method: 'web' });
const screen = async () => (await (await signedIn()).json('GET', '/api/attendance/today')).body;
const row = (date) => db.prepare('SELECT * FROM attendance_records WHERE employee_id = ? AND work_date = ?').get(id, date);

at('2027-01-10T22:55');
check('he arrives on time', (await press('check-in')).status === 200 && row('2027-01-10')?.late_minutes === 0, row('2027-01-10'));
at('2027-01-11T06:05');
let now = await screen();
check('in the morning the screen lets him check out', now.canCheckOut === true && now.canCheckIn === false, { out: now.canCheckOut, in: now.canCheckIn });
check('and he does', (await press('check-out')).status === 200 && Boolean(row('2027-01-10').check_out_at));

at('2027-01-12T00:10');
const late = await press('check-in');
check('an arrival after midnight belongs to the night before', late.status === 200 && row('2027-01-11')?.late_minutes === 60, late.body);
at('2027-01-12T06:00');
check('that night is closed in the morning', (await press('check-out')).status === 200 && Boolean(row('2027-01-11').check_out_at));
at('2027-01-12T22:58');
check('and the next night finds its day free', (await press('check-in')).status === 200 && Boolean(row('2027-01-12')));

// He forgets to check out.
at('2027-01-13T22:57');
now = await screen();
check('a forgotten check-out does not block the next night', now.canCheckIn === true, { in: now.canCheckIn });
check('which he starts as usual', (await press('check-in')).status === 200 && Boolean(row('2027-01-13')));

mock.timers.reset();
app.close();
finish();
