/**
 * The leave days without a deduction on the employee's file: set while adding him, in the
 * form and on the card, empty for the general number, and never for a representative. The
 * fixed weekly day off is another field and takes nothing from it.
 *
 * Run with: node tests/free-leave-card.test.js
 */
import { check, finish } from './helpers/app.js';
import { startLab } from './helpers/lab.js';
import { addDays, weekdayOf } from '../src/time.js';
import { run } from '../src/db.js';

const lab = await startLab();
const { db, id, unit, type, as } = lab;
run(db, 'DELETE FROM holidays');
const person = (more = {}) => ({
  first_name_ar: 'جديد', last_name_ar: 'الموظف', first_name_en: 'New', last_name_en: 'Person', department_id: unit.chem, branch_id: 1,
  hire_date: '2026-12-01', shift_ids: [lab.shift.A], ...more,
});
const add = (more, who = 'hr') => as(who, 'POST', '/api/employees', person(more));
const card = async (employeeId, who = 'hr') => (await as(who, 'GET', `/api/employees/${employeeId}`)).employee.freeLeave;
const set = (employeeId, days, who = 'hr') => as(who, 'PATCH', `/api/employees/${employeeId}`, { free_leave_days: days });
const people = () => lab.row('SELECT COUNT(*) AS n FROM employees').n;

/* ------------------------------ while adding him -------------------------- */
console.log('\nOn the way in');
const plain = await add({});
const general = await card(plain.id);
check('left empty, a chemist follows the general number: one a week', general.own === null && general.days === 1 && general.general === 1 && general.source === 'chemist' && general.period === 'week', general);
const other = await card((await add({ department_id: unit.call })).id);
check('and anybody else the other one', other.own === null && other.days === 0 && other.source === 'everybody', other);
const two = await add({ free_leave_days: 2 });
const own = await card(two.id);
check('HR writes his number while adding him, and the general one is still shown', own.own === 2 && own.days === 2 && own.general === 1 && own.source === 'own', own);
check('the log says what was written', lab.row("SELECT after_json FROM audit_logs WHERE action = 'employee.create' AND entity_id = ?", [String(two.id)]).after_json.includes('"free_leave_days":2'));
const none = await card((await add({ free_leave_days: 0 })).id);
check('nought is a number of its own, not an empty field', none.own === 0 && none.days === 0 && none.source === 'own', none);
const before = people();
const refused = [];
for (const value of [8, -1, 1.5, 'كتير']) refused.push((await add({ free_leave_days: value })).status);
check('a wrong number adds nobody', refused.every((status) => status === 400) && people() === before, refused);
const rep = await add({ role: 'representative', shift_ids: undefined, free_leave_days: 3 });
check('a representative has none, whatever was sent', rep.status === 200 && lab.row('SELECT free_leave_days AS n FROM employees WHERE id = ?', [rep.id]).n === null, rep);

/* ------------------------------- on the card ------------------------------ */
console.log('\nOn the card');
check('HR sets it in one step', (await set(id.k1, 3)).status === 200 && (await card(id.k1)).days === 3);
check('and empties it in one', (await set(id.k1, null)).status === 200 && (await card(id.k1)).own === null && (await card(id.k1)).days === 0);
check('a representative’s card refuses it', (await set(rep.id, 2)).status === 400 && (await set(rep.id, null)).status === 200);
check('finance, a manager and the person himself do not change it', (await set(id.c1, 2, 'fin')).status === 403 && (await set(id.c1, 2, 'ma')).status === 403 && (await set(id.c1, 2, 'c1')).status === 403 && (await card(id.c1)).own === null);
const both = await as('hr', 'PATCH', `/api/employees/${id.c1}`, { free_leave_days: 2, weekly_off_days: [2], phone: '01000000001' });
check('the form saves it with the rest', both.status === 200 && (await card(id.c1)).own === 2);

/* ------------------------- two fields, two things ------------------------- */
console.log('\nApart from the fixed weekly day off');
let sat = addDays('2031-05-01', 0);
while (weekdayOf(sat) !== 6) sat = addDays(sat, 1);
const week = () => as('c1', 'GET', `/api/leaves/preview?leave_type_id=${type.regular}&start_date=${sat}&end_date=${addDays(sat, 4)}`);
let asked = await week();
check('a week of five days with Tuesday off: four asked for, two free', asked.days === 4 && asked.free === 2 && asked.balance === 2, asked);
await as('hr', 'PATCH', `/api/employees/${id.c1}`, { weekly_off_days: [] });
asked = await week();
check('without the day off: five, and still two free', asked.days === 5 && asked.free === 2 && asked.balance === 3, asked);
await set(id.c1, null);
asked = await week();
check('without his own number: five, and one free', asked.days === 5 && asked.free === 1, asked);

/* ------------------------------ what a form needs ------------------------- */
console.log('\nThe general number');
const rules = await as('hr', 'GET', '/api/leave-rules');
check('the form knows whose department is the chemists’', rules.chemistDepartments.includes(unit.chem) && !rules.chemistDepartments.includes(unit.call), rules.chemistDepartments);
await as('hr', 'PUT', '/api/leave-rules', { period: 'month', chemistDays: 3, otherDays: 1, excessFrom: 'balance' });
const monthly = await card(plain.id);
check('HR writes another, and whoever has none of his own follows it, by the month', monthly.days === 3 && monthly.period === 'month' && (await card(two.id)).days === 2, monthly);
check('by the month more than a week’s days may be written', (await set(two.id, 12)).status === 200 && (await set(two.id, 32)).status === 400);

lab.close();
finish();
