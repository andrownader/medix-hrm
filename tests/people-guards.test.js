/**
 * The back doors: every way round the rule that only the owner and the system
 * manager make or unmake a manager, changes that are refused leave nothing half
 * done, and a wrong value gets an answer instead of a crash.
 *
 * Run with: node tests/people-guards.test.js
 */
import { check, finish, startApp } from './helpers/app.js';
import { buildXlsx } from '../src/xlsx.js';
import { positionsOf } from '../src/services/managers.js';

const { db, as, close } = await startApp({ lab: true });
const one = (sql, ...values) => db.prepare(sql).get(...values);
const id = (name) => Number(one('SELECT employee_id AS id FROM users WHERE username = ?', name).id);
const role = (name) => one('SELECT r.key FROM users u JOIN roles r ON r.id = u.role_id WHERE u.username = ?', name).key;
const dept = (name) => Number(one('SELECT id FROM departments WHERE lower(name_en) = ?', name).id);
const count = (table) => Number(one(`SELECT COUNT(*) AS c FROM ${table}`).c);

try {
  const hr = await as('hr');
  const owner = await as('owner');
  const admin = await as('admin');

  /* --------------------- HR makes and unmakes nobody --------------------- */
  check('HR cannot close a shift that has a manager', (await hr.json('PATCH', '/api/shifts/1', { is_active: false })).status === 403 && role('chem.a') === 'department_manager');
  check('nor archive a department that has one, emptied first', await (async () => {
    db.prepare('UPDATE employees SET department_id = ? WHERE department_id = ?').run(dept('data entry'), dept('call center'));
    const archive = await hr.json('POST', `/api/departments/${dept('call center')}/archive`);
    const patch = await hr.json('PATCH', `/api/departments/${dept('call center')}`, { is_active: false });
    return archive.status === 403 && patch.status === 403 && role('calls') === 'department_manager';
  })());
  check('a department with people in it is not switched off by a plain edit either', (await admin.json('PATCH', `/api/departments/${dept('chemistry')}`, { is_active: false })).status === 409);
  db.prepare("UPDATE users SET role_id = (SELECT id FROM roles WHERE key = 'employee') WHERE username = 'data'").run();
  check('HR issues no PIN to somebody in a manager\'s place, whatever his account says', (await hr.json('POST', `/api/employees/${id('data')}/account/pin`, {})).status === 403
    && (await hr.json('POST', `/api/employees/${id('data')}/account/active`, { is_active: false })).status === 403);
  const nobody = Number(one('SELECT e.id FROM employees e WHERE NOT EXISTS (SELECT 1 FROM users u WHERE u.employee_id = e.id) ORDER BY e.id').id);
  await owner.json('PATCH', '/api/shifts/3', { manager_employee_id: nobody });
  const made = await hr.json('POST', '/api/imports/employees/accounts', { employee_ids: [nobody] });
  check('nor makes the account of one who has none yet', (await hr.json('POST', `/api/employees/${nobody}/account/pin`, {})).status === 403 && made.body.createdCount === 0 && made.body.skipped.length === 1, made.body);
  check('the owner closes a shift, and its manager leaves the place for good', await (async () => {
    await owner.json('PATCH', '/api/shifts/1', { manager_employee_id: id('chem.a') });
    const closed = await admin.json('PATCH', '/api/shifts/1', { is_active: false });
    await admin.json('PATCH', '/api/shifts/1', { is_active: true });
    return closed.status === 200 && role('chem.a') === 'employee' && positionsOf(db, id('chem.a')).length === 0;
  })());
  check('the accounts page gives no manager role to somebody with no place', (await admin.json('POST', '/api/users', { username: 'x.manager', role: 'department_manager', employee_id: nobody - 1 })).status >= 400
    && (await admin.json('PATCH', `/api/users/${one("SELECT id FROM users WHERE username = 'agent'").id}`, { role: 'department_manager' })).status === 400);
  const seat = one('SELECT manager_employee_id AS id FROM shifts WHERE id = 2').id;
  check('a manager that is not a person is refused, and the place keeps its name', (await owner.json('PATCH', '/api/shifts/2', { manager_employee_id: 'abc' })).status === 400 && one('SELECT manager_employee_id AS id FROM shifts WHERE id = 2').id === seat);

  /* ------------------------ all of it, or none --------------------------- */
  const agent = one("SELECT id FROM users WHERE username = 'agent'").id;
  const calls = one("SELECT id FROM users WHERE username = 'calls'").id;
  check('an account change with one wrong part changes nothing', await (async () => {
    const a = await admin.json('PATCH', `/api/users/${agent}`, { is_active: false, role: 'nope' });
    const b = await admin.json('PATCH', `/api/users/${calls}`, { role: 'employee', password: '123' });
    return a.status === 400 && b.status === 400 && one('SELECT is_active FROM users WHERE id = ?', agent).is_active === 1 && role('calls') === 'department_manager' && positionsOf(db, id('calls')).length === 1;
  })());
  const before = [count('shifts'), count('departments'), count('employees')];
  const file = { first_name_ar: 'سلمى', last_name_ar: 'تجربة', first_name_en: 'Salma', last_name_en: 'Trial', department_id: 1, branch_id: 1, hire_date: '2026-12-28', shift_ids: [1] };
  await hr.json('POST', '/api/shifts', { name_ar: 'شفت د', start_time: '10:00', end_time: '18:00', manager_employee_id: id('agent') });
  await hr.json('POST', '/api/departments', { name_ar: 'قسم جديد', manager_scope: 'department', manager_employee_id: id('agent') });
  await hr.json('POST', '/api/employees', { ...file, pin: '12' });
  await hr.json('POST', '/api/employees', { ...file, email: 'agent@smarthrm.local' });
  check('and a refused new shift, department or employee leaves no row behind', JSON.stringify([count('shifts'), count('departments'), count('employees')]) === JSON.stringify(before), before);

  /* --------------------------- wrong values ------------------------------ */
  const path = `/api/employees/${id('agent')}`;
  const answers = {};
  const wrong = async (name, person, method, url, body) => { answers[name] = (await person.json(method, url, body)).status; };
  for (const [key, value] of Object.entries({ shift_ids: 'abc', department_id: 9999, branch_id: 'x', employment_status: 'gone', first_name_ar: ' ', hire_date: 'nonsense', birth_date: '2020-02-31', contract_type: null })) await wrong(key, hr, 'PATCH', path, { [key]: value });
  await wrong('unknown shift', hr, 'PATCH', path, { shift_ids: [9999] });
  await wrong('code taken', hr, 'POST', '/api/employees', { ...file, employee_code: 'EMP-0001' });
  await wrong('code is a sign-in name', hr, 'POST', '/api/employees', { ...file, employee_code: 'chem.b' });
  for (const value of [-100, 'abc']) await wrong(`shift_rate ${value}`, admin, 'PATCH', path, { shift_rate: value });
  await wrong('price for a shift he is not on', admin, 'PATCH', path, { pay_basis: 'per_shift', shift_rates: [{ shift_id: 3, rate: 5 }] });
  await wrong('null rows', hr, 'POST', '/api/employees/roster', { department_id: 1, rows: [null] });
  await wrong('null import', hr, 'POST', '/api/imports/employees/commit', { rows: [null] });
  await wrong('null team', owner, 'PATCH', `/api/departments/${dept('pcr')}`, { team: [null] });
  check('a wrong value is refused with a reason, never a crash', Object.values(answers).every((code) => code >= 400 && code < 500), answers);
  check('a page number that is not one opens the first page', (await hr.json('GET', '/api/employees?page=abc&pageSize=x')).body.items.length === 20);

  /* ------------------ a sheet that says nothing about pay ---------------- */
  const labels = ['كود الموظف', 'الاسم الأول (عربي)', 'اسم العائلة (عربي)', 'الاسم الأول (إنجليزي)', 'اسم العائلة (إنجليزي)', 'الموبايل', 'كود الفرع', 'كود القسم', 'تاريخ التعيين', 'أساس الأجر', 'الراتب الشهري'];
  const row = ['EMP-0004', 'فريد', 'الدالي', 'Farid', 'Eldaly', '01055500000', 'MAIN', 'OFF', '2020-04-15', '', ''];
  const sheet = buildXlsx({ sheetName: 'x', columns: labels.map((label) => ({ key: label, labelAr: label })), rows: [Object.fromEntries(labels.map((label, i) => [label, row[i]]))] }).toString('base64');
  const { rows } = (await admin.json('POST', '/api/imports/employees/preview', { file: sheet })).body;
  await admin.json('POST', '/api/imports/employees/commit', { rows, decisions: { 'EMP-0004': 'update' } });
  const farid = one("SELECT phone, pay_basis, monthly_salary FROM employees WHERE employee_code = 'EMP-0004'");
  check('blank pay cells leave a person\'s pay as it was', farid.phone === '01055500000' && farid.pay_basis === 'monthly' && farid.monthly_salary === 17000, farid);
  const card = (await hr.json('GET', path)).body.employee;
  check('and HR is told nothing about how anybody is paid', card.shifts.every((shift) => !('priced' in shift) && !('departmentId' in shift)), card.shifts);
} finally {
  close();
}

finish();
