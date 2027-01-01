/**
 * «المنصب»: one choice on the employee's card sets what he manages, his role and
 * his pages together, and every screen reads the same answer.
 *
 * Run with: node tests/positions.test.js
 */
import { check, finish, startApp } from './helpers/app.js';
import { managersFor, positionsOf, teamOf } from '../src/services/managers.js';

const { db, as, client, close } = await startApp({ lab: true });
const one = (sql, ...values) => db.prepare(sql).get(...values);
const all = (sql, ...values) => db.prepare(sql).all(...values);
const id = (name) => Number(one('SELECT employee_id AS id FROM users WHERE username = ?', name).id);
const unit = Object.fromEntries(all('SELECT id, lower(name_en) AS name FROM departments').map((row) => [row.name, Number(row.id)]));
const [A, B, C] = all('SELECT id FROM shifts ORDER BY id').map((row) => Number(row.id));
const roleOf = (employeeId) => one('SELECT r.key FROM users u JOIN roles r ON r.id = u.role_id WHERE u.employee_id = ?', employeeId)?.key;
const same = (got, want) => JSON.stringify([...got].map(Number).sort((a, b) => a - b)) === JSON.stringify([...want].map(Number).sort((a, b) => a - b));

try {
  const owner = await as('owner');
  const admin = await as('admin');
  const set = (person, name, body) => person.json('PUT', `/api/employees/${typeof name === 'number' ? name : id(name)}/position`, body);

  /* --------------------------- who may choose --------------------------- */
  const refused = [];
  for (const name of ['hr', 'fin', 'acc', 'admin.manager', 'chem.a', 'employee']) {
    refused.push((await set(await as(name), 'employee', { role: 'department_manager', seats: [{ shiftId: A }] })).status);
  }
  check('only the owner and the system manager choose', refused.every((code) => code === 403), refused);
  const offer = (await owner.json('GET', `/api/employees/${id('chem.a')}/position`)).body;
  check('the card opens on what he is now', offer.position.role === 'department_manager' && offer.position.seats[0].shiftId === A && offer.roles.length === 9, offer.position);

  /* ------------------------- a seat somebody holds ---------------------- */
  const karim = await as('employee');
  const asked = await set(owner, 'employee', { role: 'department_manager', seats: [{ shiftId: A }] });
  check('a seat with somebody in it is asked about first, by name', asked.status === 409 && asked.body.error.details.held[0].employeeId === id('chem.a') && asked.body.error.message.includes('حازم'), asked.body);
  check('and nothing changed', roleOf(id('employee')) === 'employee' && same(managersFor(db, { departmentId: unit.chemistry, shiftId: A }), [id('chem.a')]));
  const hazem = await as('chem.a');
  const given = await set(owner, 'employee', { role: 'department_manager', seats: [{ shiftId: A }], replace: true });
  check('with a yes, he takes it', given.status === 200 && roleOf(id('employee')) === 'department_manager', given.body);
  check('the one place says so for every chemist department', ['chemistry', 'culture', 'hormones'].every((name) => same(managersFor(db, { departmentId: unit[name], shiftId: A }), [id('employee')])));
  check('the last seat gone, the role goes with it', roleOf(id('chem.a')) === 'employee' && positionsOf(db, id('chem.a')).length === 0);
  check('both sign in again so it counts at once', (await karim.json('GET', '/api/auth/me')).status === 401 && (await hazem.json('GET', '/api/auth/me')).status === 401);
  const boss = await as('employee');
  check('the role brought its pages', boss.user.pages.includes('employees') && boss.user.pages.includes('approvals') && !boss.user.pages.includes('payroll'), boss.user.pages);
  check('and he opens the card of his people, not of others', (await boss.json('GET', `/api/employees/${id('colleague')}`)).status === 200 && (await boss.json('GET', `/api/employees/${id('agent')}`)).status === 403);
  const lines = all("SELECT * FROM audit_logs WHERE action = 'position.set' ORDER BY id");
  check('the log has both of them, in words', lines.length === 2 && lines.some((line) => /شفت A/.test(line.after_json) && Number(line.entity_id) === id('employee')) && lines.some((line) => /شفت A/.test(line.before_json) && Number(line.entity_id) === id('chem.a')), lines.map((line) => line.after_json));

  /* ----------------------- several seats, one person -------------------- */
  const two = await set(owner, 'employee', { role: 'department_manager', seats: [{ shiftId: A }, { shiftId: C }, { departmentId: unit.stores, shiftId: C }], replace: true });
  check('one manager holds several shifts, and a department beside them', two.body.position?.seats.length === 3, two.body);
  check('his team is the chemists of both shifts and the stores of one', (() => {
    const team = teamOf(db, id('employee'));
    return team.has(id('colleague')) && all('SELECT employee_id AS id FROM employee_shifts WHERE shift_id = ?', C).some((row) => team.has(Number(row.id))) && !team.has(id('agent'));
  })());
  const pcr = await set(owner, 'pcr.chemist', { role: 'department_manager', seats: [{ departmentId: unit.pcr, shiftId: null }] });
  check('PCR takes one more manager without asking anybody to leave', pcr.status === 200 && managersFor(db, { departmentId: unit.pcr, shiftId: B }).length === 2, managersFor(db, { departmentId: unit.pcr, shiftId: B }));
  const wrong = [];
  for (const seats of [[], [{ departmentId: unit.chemistry, shiftId: A }], [{ departmentId: unit.stores }], [{ departmentId: 9999 }], [{ shiftId: 9999 }]]) wrong.push((await set(owner, 'agent', { role: 'department_manager', seats })).status);
  check('a manager of nothing, or of a seat that is not there, is refused', wrong.every((code) => code === 400), wrong);

  /* ------------------------------- offices ------------------------------- */
  const office = await set(owner, 'employee', { role: 'finance_manager' });
  check('an office replaces what he managed', office.status === 200 && roleOf(id('employee')) === 'finance_manager' && positionsOf(db, id('employee')).length === 0, office.body);
  await set(owner, 'employee', { role: 'employee' });
  check('and he goes back to an employee', roleOf(id('employee')) === 'employee' && JSON.stringify((await as('employee')).user.pages.sort()) === JSON.stringify(['attendance-me', 'fellowship', 'holidays', 'leaves', 'loans', 'my-payslips', 'permits']));

  /* ----------------------- an account from the file --------------------- */
  const noAccount = Number(one('SELECT e.id FROM employees e WHERE NOT EXISTS (SELECT 1 FROM users u WHERE u.employee_id = e.id) ORDER BY e.id').id);
  const made = await set(owner, noAccount, { role: 'department_manager', seats: [{ departmentId: unit['not assigned'] }] });
  check('a manager with no account gets one, with a password shown once', made.status === 200 && made.body.account?.username && made.body.account?.password, made.body);
  const first = client();
  const entry = await first.login(made.body.account.username, made.body.account.password);
  check('he signs in with it and is asked for a password of his own', entry.body.user?.role === 'department_manager' && entry.body.user.mustChangePassword === true, entry.body);
  const alone = await admin.json('POST', '/api/users', { username: 'some.manager', role: 'department_manager' });
  check('the accounts page makes no manager with nobody behind him', alone.status === 400 && /كارته/.test(alone.body.error.message), alone.body);
  const second = await owner.json('POST', '/api/users', { username: 'second.system', role: 'super_admin' });
  check('a system manager may stand alone, and the owner can make one', second.status === 200 && Boolean(second.body.password), second.body);
  await admin.json('PATCH', `/api/users/${second.body.user.id}`, { is_active: false });

  /* ---------------------------- the last way in -------------------------- */
  const last = await set(owner, 'admin', { role: 'employee' });
  check('the owner cannot take the last system manager away', last.status === 409 && roleOf(id('admin')) === 'super_admin', last.body);
  const adminUser = one("SELECT id FROM users WHERE username = 'admin'").id;
  check('not from the accounts page either', (await owner.json('PATCH', `/api/users/${adminUser}`, { role: 'employee' })).status === 409 && (await owner.json('PATCH', `/api/users/${adminUser}`, { is_active: false })).status === 409);
  await owner.json('PATCH', `/api/users/${second.body.user.id}`, { is_active: true });
  check('nobody takes away his own way in, with another system manager there', (await set(admin, 'admin', { role: 'employee' })).status === 409);
  check('nor the owner his own', (await owner.json('PATCH', `/api/users/${owner.user.id}`, { role: 'employee' })).status >= 400 && (await owner.json('PATCH', `/api/users/${owner.user.id}`, { is_active: false })).status === 409);
  check('with a second system manager, the first can be changed', (await set(owner, 'admin', { role: 'hr_manager' })).status === 200 && roleOf(id('admin')) === 'hr_manager');

  /* ------------------- the departments and shifts pages ------------------ */
  const page = async () => (await owner.json('GET', '/api/departments')).body;
  const row = async (name) => (await page()).items.find((item) => item.id === unit[name]);
  await owner.json('PATCH', `/api/shifts/${B}`, { manager_employee_id: id('colleague') });
  check('the shift and every chemist department name the same person', (await row('culture')).shiftRows.find((shift) => shift.shiftId === B).manager.id === id('colleague') && (await owner.json('GET', '/api/shifts')).body.items.find((shift) => shift.id === B).managerEmployeeId === id('colleague'));
  check('naming him there gave him the role, and took it from the one before', roleOf(id('colleague')) === 'department_manager' && roleOf(id('chem.b')) === 'employee');
  check('his card says the same', (await owner.json('GET', `/api/employees/${id('colleague')}/position`)).body.position.seats[0]?.shiftId === B);
  await owner.json('PATCH', `/api/departments/${unit['call center']}`, { manager_scope: 'department_shift', shifts: [{ shift_id: A, manager_employee_id: id('agent') }] });
  const calls = await row('call center');
  check('changing how a department is managed empties the old seat', calls.manager === null && calls.shiftRows.find((shift) => shift.shiftId === A).manager.id === id('agent') && roleOf(id('calls')) === 'employee', calls);
  check('and the shift left without a manager is flagged, with how many people wait', calls.gaps.length === 1 && calls.gaps[0].shiftId === B && calls.gaps[0].why === 'no_manager' && calls.gaps[0].people === 1, calls.gaps);
  await owner.json('PATCH', `/api/departments/${unit['call center']}`, { manager_scope: 'team', team: [{ employee_id: id('agent') }, { employee_id: id('calls'), shift_id: B }] });
  check('a team is saved whole', (await row('call center')).team.length === 2 && roleOf(id('calls')) === 'department_manager' && (await row('call center')).gaps.length === 0, await row('call center'));
  check('somebody with an office of his own is not named by mistake', (await owner.json('PATCH', `/api/departments/${unit['data entry']}`, { manager_employee_id: id('fin') })).status === 400);
  const hr = await as('hr');
  check('HR edits a department and does not choose its manager', (await hr.json('PATCH', `/api/departments/${unit.services}`, { name_ar: 'الخدمات' })).status === 200
    && (await hr.json('PATCH', `/api/departments/${unit['data entry']}`, { manager_employee_id: id('agent') })).status === 403
    && (await hr.json('PATCH', `/api/departments/${unit['data entry']}`, { manager_scope: 'team' })).status === 403
    && (await hr.json('PATCH', `/api/shifts/${A}`, { manager_employee_id: id('agent') })).status === 403);
  check('the owner chooses managers and leaves the department itself to HR', (await owner.json('PATCH', `/api/departments/${unit.services}`, { name_ar: 'x' })).status === 403);
  const keeper = await hr.json('POST', `/api/employees/${id('no.manager')}/archive`, { reason: 'ساب الشغل' });
  check('somebody archived leaves no seat behind', keeper.status === 200 && positionsOf(db, id('no.manager')).length === 0, keeper.body);

  /* ------------------------- pages of one account ------------------------ */
  const users = async (name) => (await owner.json('GET', '/api/users')).body.items.find((item) => item.username === name);
  const acc = await users('acc');
  check('an account follows its role', acc.custom === false && acc.pages.includes('loans') && !acc.pages.includes('payroll'), acc);
  await owner.json('PATCH', `/api/users/${acc.id}/pages`, { pages: [...acc.pages, 'payroll'] });
  check('ticks of its own are marked as an exception', (await users('acc')).custom === true);
  await owner.json('PATCH', `/api/users/${acc.id}/pages`, { role: true });
  check('and one button gives the role back', (await users('acc')).custom === false && !(await users('acc')).pages.includes('payroll'));
  db.exec("UPDATE users SET role_id = (SELECT id FROM roles WHERE key = 'employee') WHERE username = 'data'");
  check('an old account whose role and seat disagree is pointed out', (await users('data')).mismatch === 'no_role' && (await users('acc')).mismatch === null);
  check('the role permissions page is the system manager\'s alone', (await owner.json('GET', '/api/access/matrix')).status === 403);
} finally {
  close();
}

finish();
