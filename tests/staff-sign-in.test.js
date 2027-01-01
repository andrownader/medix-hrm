/**
 * The sign-in page has one form for every role. It takes what the person was
 * handed: a code or a sign-in name, with a PIN or a password.
 *
 * Run with: node tests/staff-sign-in.test.js
 */
import { check, finish, startApp } from './helpers/app.js';
import { hashPassword, hashPin } from '../src/auth.js';

const app = await startApp();
const { db, owner, client } = app;
const staff = async (name, secret) => (await client().json('POST', '/api/auth/login', { employee_code: name, pin: secret }));

try {
  const person = db.prepare("SELECT u.id, e.employee_code AS code, e.id AS employeeId FROM users u JOIN employees e ON e.id = u.employee_id WHERE u.email = 'employee@smarthrm.local'").get();
  const set = (values) => db.prepare('UPDATE users SET username = ?, password_hash = ?, pin_hash = ?, failed_attempts = 0, locked_until = NULL WHERE id = ?').run('mona.ali', values.password ? hashPassword(values.password) : null, values.pin ? hashPin(values.pin) : null, person.id);

  // How the Excel import and the printed sheet leave an account: no PIN.
  set({ password: 'Lab7kPq2x' });
  check('a name and a password', (await staff('mona.ali', 'Lab7kPq2x')).status === 200);
  check('the name in capitals, as a phone writes it', (await staff('Mona.Ali', 'Lab7kPq2x')).status === 200);
  check('the employee code and the password', (await staff(person.code, 'Lab7kPq2x')).status === 200);
  check('the email and the password', (await staff('employee@smarthrm.local', 'Lab7kPq2x')).status === 200);
  check('a wrong password is refused', (await staff('mona.ali', 'nothing')).status === 401);

  set({ pin: '482915' });
  check('the employee code and the PIN, as before', (await staff(person.code, '482915')).status === 200);
  check('the name and the PIN', (await staff('mona.ali', '482915')).status === 200);
  check('a wrong PIN is refused', (await staff(person.code, '111222')).status === 401);

  set({ password: 'Lab7kPq2x' });
  for (let i = 0; i < 5; i += 1) await staff(person.code, 'nothing');
  const locked = await staff(person.code, 'Lab7kPq2x');
  check('five wrong tries lock the account', locked.status === 401 && locked.body.error.code === 'too_many_attempts', locked);
  set({ password: 'Lab7kPq2x' });

  // A code is easy to guess, so it never leads to a manager's password.
  const manager = db.prepare("SELECT u.id, e.employee_code AS code FROM users u JOIN employees e ON e.id = u.employee_id WHERE u.email = 'admin@smarthrm.local'").get();
  db.prepare('UPDATE users SET pin_hash = NULL WHERE id = ?').run(manager.id);
  check('a manager is not reached by code and password', (await staff(manager.code, 'Admin@12345')).status === 401);
  check('nor locked out by somebody guessing codes', db.prepare('SELECT failed_attempts AS n FROM users WHERE id = ?').get(manager.id).n === 0);
  const unknown = await staff('nobody', 'nothing');
  check('an unknown name is refused', unknown.status === 401);
  const saysTheSame = (answer) => answer.status === unknown.status && JSON.stringify(answer.body) === JSON.stringify(unknown.body);
  check('a wrong password gets the same answer as an unknown name', saysTheSame(await staff('mona.ali', 'nothing')));
  check('the older body, a name or an email with a password, still works', (await client().login('mona.ali', 'Lab7kPq2x')).status === 200 && (await client().login('admin@smarthrm.local', 'Admin@12345')).status === 200);

  /* ---- one form, whatever the role ---- */
  const everyRole = db.prepare('SELECT id, key FROM roles ORDER BY rank').all();
  for (const role of everyRole) {
    db.prepare('UPDATE users SET role_id = ? WHERE id = ?').run(role.id, person.id);
    const byName = await staff('mona.ali', 'Lab7kPq2x');
    check(`${role.key}: the username and the password`, byName.status === 200 && byName.body.user.role === role.key, byName);
    const byCode = await staff(person.code, 'Lab7kPq2x');
    if (['employee', 'representative'].includes(role.key)) check(`${role.key}: the code and the password`, byCode.status === 200, byCode);
    else check(`${role.key}: the code and the password are refused, like an unknown name`, saysTheSame(byCode), byCode);
  }
  db.prepare("UPDATE users SET role_id = (SELECT id FROM roles WHERE key = 'employee') WHERE id = ?").run(person.id);

  /* ---- the role filter of the directory ---- */
  const list = async (query) => (await owner.json('GET', `/api/employees?pageSize=200&${query}`)).body;
  const roles = (await owner.json('GET', '/api/meta')).body.roles;
  check('the page is told the roles', roles.length === 9 && roles.every((role) => role.name_ar && role.name_en), roles);
  const managers = await list('role=department_manager');
  const expected = db.prepare("SELECT COUNT(*) AS n FROM employees e JOIN users u ON u.employee_id = e.id AND u.is_active = 1 JOIN roles r ON r.id = u.role_id WHERE r.key = 'department_manager' AND e.archived_at IS NULL").get().n;
  check('department managers only', managers.total === expected && expected > 0 && managers.items.length === expected, [managers.total, expected]);
  const all = (await list('')).total;
  const parts = await Promise.all([...roles.map((role) => role.key), 'none'].map(async (role) => (await list(`role=${role}`)).total));
  check('every employee is under one role or has no account', parts.reduce((sum, n) => sum + n, 0) === all, { parts, all });
  check('the role joins the other filters', (await list(`role=employee&search=${person.code}`)).total === 1 && (await list(`role=super_admin&search=${person.code}`)).total === 0);
} finally {
  app.close();
}

finish();
