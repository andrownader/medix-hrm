import { hashPassword } from '../../src/auth.js';

export const ROLE_KEYS = ['owner', 'super_admin', 'admin_manager', 'hr_manager', 'finance_manager', 'accountant', 'department_manager', 'employee', 'representative'];
const PASSWORD = 'Roles@1234567';

/**
 * One signed-in account for each role over the demo of helpers/app.js, each on an
 * employee of its own. `manager` runs the first department and `employee` works in
 * it, so a request from one about the other is a real one.
 */
export async function signInRoles(app) {
  const { db } = app;
  const one = (sql, ...params) => db.prepare(sql).get(...params);
  const run = (sql, ...params) => db.prepare(sql).run(...params);
  const department = one('SELECT id FROM departments ORDER BY id LIMIT 1').id;
  const free = db
    .prepare('SELECT id FROM employees WHERE archived_at IS NULL AND id NOT IN (SELECT employee_id FROM users WHERE employee_id IS NOT NULL) ORDER BY id')
    .all()
    .map((row) => row.id);
  const manager = free.pop();
  const employee = free.pop();
  run('UPDATE employees SET department_id = ? WHERE id IN (?, ?)', department, manager, employee);
  run("UPDATE departments SET manager_scope = 'department', manager_employee_id = ? WHERE id = ?", manager, department);
  const hash = hashPassword(PASSWORD);
  const roles = {};
  for (const key of ROLE_KEYS) {
    const employeeId = key === 'department_manager' ? manager : key === 'employee' ? employee : free.pop();
    const userId = Number(
      run(
        'INSERT INTO users (company_id, username, password_hash, role_id, employee_id, is_active) VALUES (1, ?, ?, (SELECT id FROM roles WHERE key = ?), ?, 1)',
        `role.${key}`, hash, key, employeeId,
      ).lastInsertRowid,
    );
    const client = app.client();
    const login = await client.login(`role.${key}`, PASSWORD);
    if (login.status !== 200) throw new Error(`${key} cannot sign in: ${JSON.stringify(login.body)}`);
    const told = () => db.prepare('SELECT type, title_ar, title_en, body_ar, body_en, link FROM notifications WHERE user_id = ? ORDER BY id').all(userId);
    roles[key] = { key, userId, employeeId, told, get: (url) => client.json('GET', url), post: (url, body = {}) => client.json('POST', url, body),
      patch: (url, body = {}) => client.json('PATCH', url, body), del: (url) => client.json('DELETE', url), send: client.send };
  }
  // A representative has no attendance, so a shift price cannot pay him: he has a salary.
  run("UPDATE employees SET pay_basis = 'monthly', monthly_salary = 6000 WHERE id = ?", roles.representative.employeeId);
  return roles;
}
