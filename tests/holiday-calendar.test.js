/**
 * The calendar of official holidays: the days of Egypt and whose they are, filling a
 * year, two groups on one date, a feast that moves, and the reminder before it.
 *
 * Run with: node tests/holiday-calendar.test.js
 */
import { copticEaster, holidaysOfYear, MOON } from '../src/holiday-calendar.js';
import { ensureHolidayCalendar } from '../src/migrations.js';
import { remindExpectedHolidays } from '../src/services/holidays.js';
import { runNotificationRules } from '../src/api/notifications.js';
import { run } from '../src/db.js';
import { check, finish } from './helpers/app.js';
import { startLab } from './helpers/lab.js';

const named = (days, name) => days.filter((day) => day.nameAr === name).map((day) => day.date).join();
const dates = (items) => items.map((item) => item.date).join();

/* ------------------------------- the days -------------------------------- */
console.log('\nThe days of a year');
const EASTERS = '2022-04-24 2023-04-16 2024-05-05 2025-04-20 2026-04-12 2027-05-02 2028-04-16 2029-04-08 2030-04-28 2031-04-13 2032-05-02 2033-04-24'.split(' ');
check('Coptic Easter is right for twelve years', EASTERS.every((date) => copticEaster(Number(date.slice(0, 4))) === date), EASTERS.map((date) => copticEaster(Number(date.slice(0, 4)))));
const y2027 = holidaysOfYear(2027);
const y2028 = holidaysOfYear(2028);
check('Sham el-Nessim is the Monday after it', named(y2027, 'شم النسيم') === '2027-05-03' && named(y2028, 'شم النسيم') === '2028-04-17');
check('the days only Christians take in 2027', dates(y2027.filter((day) => day.scope === 'christian' && !day.apart)) === '2027-01-19,2027-04-25,2027-04-29,2027-05-02', y2027.filter((day) => day.scope === 'christian'));
check('and in 2028, when Epiphany is a day later', dates(y2028.filter((day) => day.scope === 'christian' && !day.apart)) === '2028-01-20,2028-04-09,2028-04-13,2028-04-16');
check('the law gives the Muslim feasts to everybody', y2027.filter((day) => day.expected === 'moon').length === 7 && y2027.every((day) => day.expected !== 'moon' || day.scope === 'all'));
check('two days of Eid al-Fitr, Arafat and two of Eid al-Adha', dates(y2027.filter((day) => /عيد الفطر|عيد الأضحى|عرفات/.test(day.nameAr))) === '2027-03-09,2027-03-10,2027-05-15,2027-05-16,2027-05-17');
check('fifteen paid days for everybody in a year, as decree 294 counts them', [y2027, y2028].every((days) => days.filter((day) => day.scope === 'all').length === 15));
check('a national day may move, unless it is a Thursday already', y2027.find((day) => day.date === '2027-01-25').expected === 'moved' && holidaysOfYear(2026).find((day) => day.date === '2026-07-23').expected === null);
check('a year that is not in the table gets no moon days', !MOON[2035] && holidaysOfYear(2035).every((day) => day.expected !== 'moon'));
// The table against the Umm al-Qura calendar that Node carries.
const hijri = (date) => new Intl.DateTimeFormat('en-u-ca-islamic-umalqura-nu-latn', { timeZone: 'UTC', month: 'numeric', day: 'numeric' }).format(new Date(`${date}T00:00:00Z`)).split(' ')[0];
check('the table agrees with the Umm al-Qura calendar', Object.values(MOON).every((moon) => hijri(moon.fitr) === '10/1' && hijri(moon.arafat) === '12/9' && hijri(moon.hijriYear) === '1/1' && hijri(moon.mawlid) === '3/12'), Object.values(MOON).map((moon) => Object.values(moon).map(hijri)));

const lab = await startLab();
const { db, id, userId, as } = lab;
run(db, 'DELETE FROM holidays');
run(db, "UPDATE employees SET religion = 'muslim', shift_rate = 300");
run(db, "UPDATE employees SET religion = 'christian' WHERE id = ?", [id.c1]);
run(db, 'UPDATE employees SET religion = NULL WHERE id = ?', [id.c2]);
const add = (body, who = 'hr') => as(who, 'POST', '/api/holidays', body);

/* -------------------------------- reading -------------------------------- */
console.log('\nWho reads and who changes');
await add({ date: '2027-04-25', name_ar: 'عيد تحرير سيناء', name_en: 'Sinai' });
const shared = await add({ date: '2027-04-25', name_ar: 'أحد الزعف', name_en: 'Palm Sunday', scope: 'christian' });
check('a second holiday on a date, for another group', shared.status === 200, shared);
const again = await add({ date: '2027-04-25', name_ar: 'تاني', scope: 'christian' });
check('the same group never has a date twice, and is told which holiday is there', again.status === 409 && again.error.message.includes('أحد الزعف'), again);
const seen = await as('c1', 'GET', '/api/holidays?year=2027');
check('an employee reads the year, with whose feasts are his', seen.status === 200 && seen.count === 2 && seen.me.religion === 'christian' && seen.canManage === false, seen);
check('and is not told how many cards have no religion', !('withoutReligion' in seen));
check('an empty card says so', (await as('c2', 'GET', '/api/holidays?year=2027')).me.religion === null);
for (const [method, url, body] of [
  ['POST', '/api/holidays', { date: '2027-09-01', name_ar: 'يوم' }],
  ['PATCH', `/api/holidays/${shared.holiday.id}`, { is_expected: false }],
  ['DELETE', `/api/holidays/${shared.holiday.id}`],
  ['GET', '/api/holidays/plan?year=2027'],
  ['POST', '/api/holidays/seed-year', { year: 2027 }],
  ['GET', '/api/holidays/without-religion'],
]) check(`an employee may not ${method} ${url.replace(/\d+$/, ':id')}`, (await as('c1', method, url, body)).status === 403);
const rep = run(db, "UPDATE users SET role_id = (SELECT id FROM roles WHERE key = 'representative') WHERE id = ?", [userId.k2]);
run(db, 'UPDATE employees SET religion = NULL WHERE id = ?', [id.k2]);
const unknown = await as('hr', 'GET', '/api/holidays/without-religion');
check('HR reads who has no religion on the card, a representative left out', rep.changes === 1 && unknown.items.map((item) => item.id).join() === String(id.c2), unknown);
check('and how many', (await as('hr', 'GET', '/api/holidays')).withoutReligion === 1);

/* ------------------------------ counted once ----------------------------- */
console.log('\nA date two groups share is one day');
const absence = (key, date) =>
  run(db, "INSERT INTO attendance_records (employee_id, work_date, shift_id, status, approval_status) VALUES (?, ?, ?, 'absent', 'auto_approved')", [id[key], date, lab.shift.A]);
absence('c1', '2027-04-25');
absence('k1', '2027-04-25');
const april = await as('fin', 'POST', '/api/payroll/runs', { year: 2027, month: 4 });
const lineOf = async (key, runId = april.run.id) => (await as('fin', 'GET', `/api/payroll/runs/${runId}`)).lines.find((row) => row.employeeId === id[key]);
let line = await lineOf('c1');
check('payroll pays it once to somebody it belongs to twice', line.breakdown.holidayPay.length === 1 && line.breakdown.holidayAmount === 300, line.breakdown.holidayPay);
check('and nobody is absent on it', line.absentShifts === 0 && (await lineOf('k1')).absentShifts === 0);
const sinai = lab.row("SELECT id FROM holidays WHERE name_ar = 'عيد تحرير سيناء'").id;
await as('hr', 'PATCH', `/api/holidays/${sinai}`, { scope: 'muslim' });
// Written last, the Muslims' row used to hide the Christians' one in two reports.
run(db, 'UPDATE holidays SET id = id + 1000 WHERE id = ?', [sinai]);
const daily = await as('hr', 'GET', '/api/reports/daily?from=2027-04-25&to=2027-04-25');
check('the daily report knows both groups are off', daily.summary.find((item) => item.labelEn === 'Absent').value === 0, daily.summary);
run(db, 'DELETE FROM attendance_records');
const missing = (await as('hr', 'GET', '/api/reports/absence?from=2027-04-25&to=2027-04-25')).rows.map((row) => row.employeeCode);
check('and so does the absence report, which leaves only the empty cards', !missing.includes('T-c1') && !missing.includes('T-k1') && missing.includes('T-c2'), missing);

/* --------------------------------- money --------------------------------- */
console.log('\nA month being prepared follows the calendar');
await as('fin', 'POST', `/api/payroll/runs/${april.run.id}/recompute`, {});
const before = (await lineOf('c1')).breakdown.holidayAmount;
const thursday = await add({ date: '2027-04-29', name_ar: 'خميس العهد', scope: 'christian' });
check('a new holiday is paid in the draft at once', before === 300 && (await lineOf('c1')).breakdown.holidayAmount === 600, { before });
await as('hr', 'DELETE', `/api/holidays/${thursday.holiday.id}`);
check('and taken out when it is deleted', (await lineOf('c1')).breakdown.holidayAmount === 300);
run(db, "UPDATE payroll_runs SET status = 'approved' WHERE id = ?", [april.run.id]);
await add({ date: '2027-04-29', name_ar: 'خميس العهد', scope: 'christian' });
check('an approved month is history', (await lineOf('c1')).breakdown.holidayAmount === 300);

/* -------------------------------- changing ------------------------------- */
console.log('\nAdding and changing');
const feast = await add({ date: '2027-03-09', to: '2027-03-11', name_ar: 'عيد', is_expected: true });
check('several days in a row in one go', feast.status === 200 && dates(feast.items) === '2027-03-09,2027-03-10,2027-03-11' && feast.items.every((item) => item.isExpected), feast);
check('all or nothing, when one of them is taken', (await add({ date: '2027-03-08', to: '2027-03-09', name_ar: 'عيد' })).status === 409 && !lab.row("SELECT id FROM holidays WHERE holiday_date = '2027-03-08'"));
check('an end before the start is refused', (await add({ date: '2027-08-08', to: '2027-08-07', name_ar: 'عيد' })).status === 400);
check('and so is a month in one go', (await add({ date: '2027-08-01', to: '2027-08-30', name_ar: 'عيد' })).status === 400);
check('a date that does not exist is refused', (await add({ date: '2027-02-30', name_ar: 'عيد' })).status === 400);
check('and a holiday with no name', (await add({ date: '2027-08-08', name_ar: ' ' })).status === 400);
const alone = await as('hr', 'PATCH', `/api/holidays/${feast.items[0].id}`, { date: '2027-03-10' });
check('one day cannot land on its neighbour', alone.status === 409, alone);
const moved = await as('hr', 'PATCH', `/api/holidays/${feast.items[1].id}`, { date: '2027-03-11', together: true });
check('a feast moves as one', moved.status === 200 && dates(moved.items) === '2027-03-10,2027-03-11,2027-03-12', moved);
const sure = await as('hr', 'PATCH', `/api/holidays/${feast.items[0].id}`, { is_expected: false, together: true });
check('and is confirmed as one', sure.items.length === 3 && !lab.row('SELECT id FROM holidays WHERE is_expected = 1'), sure);
const renamed = await as('hr', 'PATCH', `/api/holidays/${feast.items[0].id}`, { name_ar: 'عيد الفطر', name_en: 'Eid', date: '2027-03-09', scope: 'muslim' });
check('the name, the date and whose it is', renamed.holiday.nameAr === 'عيد الفطر' && renamed.holiday.nameEn === 'Eid' && renamed.holiday.date === '2027-03-09' && renamed.holiday.scope === 'muslim', renamed);
const log = lab.rows("SELECT action, before_json, after_json FROM audit_logs WHERE entity_type = 'holiday' AND entity_id = ? ORDER BY id", [String(feast.items[0].id)]);
check('every change is in the log, with what was there', log.map((row) => row.action).join() === 'holiday.create,holiday.update,holiday.confirm,holiday.update' && log[3].before_json.includes('2027-03-10') && log[3].after_json.includes('2027-03-09'), log);

/* ------------------------------- a whole year ----------------------------- */
console.log('\nFilling a year');
run(db, 'DELETE FROM holidays');
run(db, "DELETE FROM app_meta WHERE key LIKE 'holidays.filled.%'");
ensureHolidayCalendar(db, [2027]);
check('a new year starts with the seven national days', lab.rows('SELECT id FROM holidays').length === 7);
check('those that may move are marked expected', lab.rows('SELECT holiday_date FROM holidays WHERE is_expected = 0').map((row) => row.holiday_date).join() === '2027-01-07');
const police = lab.row("SELECT id FROM holidays WHERE holiday_date = '2027-01-25'").id;
await as('hr', 'PATCH', `/api/holidays/${police}`, { date: '2027-01-28', is_expected: false });
await as('hr', 'DELETE', `/api/holidays/${lab.row("SELECT id FROM holidays WHERE holiday_date = '2027-07-23'").id}`);
ensureHolidayCalendar(db, [2027]);
check('the next start brings back neither a moved day nor a deleted one', !lab.row("SELECT id FROM holidays WHERE holiday_date IN ('2027-01-25', '2027-07-23')"));
run(db, "DELETE FROM app_meta WHERE key LIKE 'holidays.filled.%'");
ensureHolidayCalendar(db, [2027]);
check('nor in a database from before this update', !lab.row("SELECT id FROM holidays WHERE holiday_date IN ('2027-01-25', '2027-07-23')"));

const plan = await as('hr', 'GET', '/api/holidays/plan?year=2027');
const held = (name) => plan.days.find((day) => day.nameAr === name).held;
check('the preview knows a day that was moved', held('عيد الشرطة')?.date === '2027-01-28' && plan.moonKnown, plan.days);
check('and offers what is missing', !held('شم النسيم') && !held('أحد الزعف') && !held('ثورة ٢٣ يوليو'));
check("New Year's Day is offered apart: only some Christians take it", plan.days.find((day) => day.apart)?.date === '2027-01-01');
const ticked = plan.days
  .filter((day) => !day.held && !day.apart && day.nameAr !== 'خميس العهد')
  .map((day) => ({ date: day.nameAr === 'المولد النبوي الشريف' ? '2027-08-15' : day.date, name_ar: day.nameAr, name_en: day.nameEn, scope: day.scope, is_expected: Boolean(day.expected) }));
const kept = lab.rows('SELECT * FROM holidays ORDER BY id');
const filled = await as('hr', 'POST', '/api/holidays/seed-year', { year: 2027, days: ticked });
check('only the ticked lines are added, on the dates he put', filled.added === ticked.length && !lab.row("SELECT id FROM holidays WHERE name_ar = 'خميس العهد'") && lab.row("SELECT holiday_date FROM holidays WHERE name_ar = 'المولد النبوي الشريف'").holiday_date === '2027-08-15', filled);
check('what was there is untouched', JSON.stringify(lab.rows('SELECT * FROM holidays ORDER BY id').slice(0, kept.length)) === JSON.stringify(kept));
check('the moon days wait to be confirmed', lab.row("SELECT COUNT(*) AS n FROM holidays WHERE is_expected = 1 AND name_ar LIKE '%عيد الفطر%'").n === 2);
check('a second press finds only what he left out', (await as('hr', 'GET', '/api/holidays/plan?year=2027')).days.filter((day) => !day.held && !day.apart).map((day) => day.nameAr).join() === 'خميس العهد');
check('with no lines it adds what is missing', (await as('hr', 'POST', '/api/holidays/seed-year', { year: 2027 })).added === 1 && (await as('hr', 'POST', '/api/holidays/seed-year', { year: 2027 })).added === 0);
check('a line outside the year is refused', (await as('hr', 'POST', '/api/holidays/seed-year', { year: 2027, days: [{ ...ticked[0], date: '2028-01-01' }] })).status === 400);
check('and a line on a taken date, with nothing written', (await as('hr', 'POST', '/api/holidays/seed-year', { year: 2027, days: [{ ...ticked[0], date: '2027-12-20' }, { ...ticked[0], scope: 'all', date: '2027-01-07' }] })).status === 409 && !lab.row("SELECT id FROM holidays WHERE holiday_date = '2027-12-20'"));
const far = await as('hr', 'GET', '/api/holidays/plan?year=2040');
check('a far year says the moon days are not known', far.moonKnown === false && far.days.length === 13, far.days?.length);
check('and a year outside the sums is refused', (await as('hr', 'GET', '/api/holidays/plan?year=2150')).status === 400);

/* ------------------------------- the reminder ----------------------------- */
console.log('\nThe reminder before an expected day');
run(db, 'DELETE FROM holidays');
run(db, 'DELETE FROM notifications');
const eid = await add({ date: '2027-05-15', to: '2027-05-17', name_ar: 'عيد الأضحى', name_en: 'Eid', is_expected: true });
const told = (key) => lab.bell(key).filter((row) => row.type === 'holiday_expected');
check('fifteen days before, nobody is asked', remindExpectedHolidays(db, '2027-04-30') === 0);
remindExpectedHolidays(db, '2027-05-01');
check('fourteen days before, HR and the system manager are, once for the whole feast', ['hr', 'hr2', 'sys'].every((key) => told(key).length === 1) && told('hr')[0].body_ar.includes('15/5/2027 - 17/5/2027'), told('hr'));
check('and nobody else', ['owner', 'fin', 'c1', 'ma'].every((key) => told(key).length === 0));
check('asking again says nothing', remindExpectedHolidays(db, '2027-05-02') === 0 && remindExpectedHolidays(db, '2027-05-16') === 0);
await as('hr', 'PATCH', `/api/holidays/${eid.holiday.id}`, { date: '2027-05-16', together: true });
check('a new date that is still expected is asked about again', remindExpectedHolidays(db, '2027-05-03') === 3);
await add({ date: '2027-05-10', name_ar: 'يوم أكيد' });
check('a date that is sure never is', remindExpectedHolidays(db, '2027-05-04') === 0);
run(db, "UPDATE holidays SET holiday_date = '2027-06-06', is_expected = 1 WHERE name_ar = 'يوم أكيد'");
const rules = await runNotificationRules(db, { now: new Date('2027-05-25T09:00:00Z') });
check('the timer does it with the other rules', rules.expectedHolidays === 3, rules);

/* ------------------------------ in the leave form ------------------------- */
console.log('\nThe leave form');
run(db, 'DELETE FROM holidays');
await add({ date: '2027-04-25', name_ar: 'عيد تحرير سيناء' });
await add({ date: '2027-04-26', name_ar: 'يوم المسيحيين', scope: 'christian', is_expected: true });
const ask = (key) => as(key, 'GET', `/api/leaves/preview?leave_type_id=${lab.type.regular}&start_date=2027-04-24&end_date=2027-04-27`);
const his = await ask('c1');
const other = await ask('k1');
check('it names the holidays inside the leave that are his, and they are not counted', dates(his.holidays) === '2027-04-25,2027-04-26' && his.holidays[1].isExpected && his.days === 2, his);
check('and only those', dates(other.holidays) === '2027-04-25' && other.days === 3, other);

lab.close();
finish();
