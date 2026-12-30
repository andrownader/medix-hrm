/**
 * Who manages whom: the four ways a department is managed, who answers while a
 * manager is away, and what each manager may read.
 *
 * Run with: node tests/managers.test.js
 */
import { check, finish, startApp } from './helpers/app.js';
import { allManagers, answeringManagers, managersFor, positionsOf, scopeFor, teamOf } from '../src/services/managers.js';

const { db, close } = await startApp();
const run = (sql, ...values) => db.prepare(sql).run(...values);
const one = (sql, ...values) => db.prepare(sql).get(...values);
const same = (got, want) => JSON.stringify([...got].map(Number).sort((a, b) => a - b)) === JSON.stringify([...want].map(Number).sort((a, b) => a - b));
const DAY = '2027-01-10';

try {
  const role = (key) => one('SELECT id FROM roles WHERE key = ?', key).id;
  const shifts = db.prepare('SELECT id FROM shifts WHERE is_active = 1 ORDER BY id').all().map((row) => row.id);
  const [A, B] = shifts;
  const person = (code, departmentId, works, roleKey = null) => {
    const id = Number(run(
      `INSERT INTO employees (company_id, employee_code, first_name_ar, last_name_ar, first_name_en, last_name_en, branch_id, department_id, hire_date, shift_id)
       VALUES (1, ?, 'تجربة', ?, 'Test', ?, 1, ?, '2026-01-01', ?)`, code, code, code, departmentId, works[0] ?? null).lastInsertRowid);
    for (const shift of works) run('INSERT INTO employee_shifts (employee_id, shift_id, is_primary) VALUES (?, ?, ?)', id, shift, shift === works[0] ? 1 : 0);
    if (roleKey) run('INSERT INTO users (company_id, username, role_id, employee_id) VALUES (1, ?, ?, ?)', code.toLowerCase(), role(roleKey), id);
    return id;
  };
  const unit = (code, scope) => Number(run(
    'INSERT INTO departments (company_id, branch_id, code, name_ar, name_en, manager_scope) VALUES (1, 1, ?, ?, ?, ?)', code, code, code, scope).lastInsertRowid);
  // Nobody from the demo runs a shift here.
  run('UPDATE shifts SET manager_employee_id = NULL');

  /* the chemists: the manager of the shift, over all their departments */
  const chemistry = unit('T-CHEM', 'shift'); const hormones = unit('T-HORM', 'shift');
  const boss = person('T-BOSS', chemistry, [A], 'department_manager');
  const c1 = person('T-C1', chemistry, [A]); const c2 = person('T-C2', hormones, [A, B]); const c3 = person('T-C3', hormones, [B]);
  run('UPDATE shifts SET manager_employee_id = ? WHERE id = ?', boss, A);
  check('the shift manager answers for every chemist department', same(managersFor(db, { departmentId: hormones, shiftId: A }), [boss]));
  check('and not for another shift', managersFor(db, { departmentId: hormones, shiftId: B }).length === 0);
  const team = teamOf(db, boss);
  check('his team is the chemists of his shift, a second shift included', team.has(c1) && team.has(c2) && !team.has(c3) && !team.has(boss));
  run('UPDATE shifts SET manager_employee_id = ? WHERE id = ?', boss, B);
  check('one manager can hold several shifts', teamOf(db, boss).has(c3) && positionsOf(db, boss).length === 2);

  /* one manager for a department, and one for each of its shifts */
  const calls = unit('T-CALL', 'department'); const callBoss = person('T-CALLB', calls, [A], 'department_manager'); const agent = person('T-AG', calls, [B]);
  run('UPDATE departments SET manager_employee_id = ? WHERE id = ?', callBoss, calls);
  check('one manager answers on any shift', same(managersFor(db, { departmentId: calls, shiftId: B }), [callBoss]) && same(teamOf(db, callBoss), [agent]));
  const stores = unit('T-STORE', 'department_shift'); const keeper = person('T-KEEP', stores, [B], 'department_manager'); const s1 = person('T-S1', stores, [A]); const s2 = person('T-S2', stores, [B]);
  run('INSERT INTO department_shifts (department_id, shift_id, is_open, manager_employee_id) VALUES (?, ?, 1, ?)', stores, B, keeper);
  check('a manager for each shift sees that shift only', same(teamOf(db, keeper), [s2]) && !teamOf(db, keeper).has(s1));
  check('a shift manager of the chemists has nothing to do with it', !teamOf(db, boss).has(s2));

  /* PCR: three managers who stand in for each other */
  const pcr = unit('T-PCR', 'team');
  const p1 = person('T-P1', pcr, [A], 'department_manager'); const p2 = person('T-P2', pcr, [B], 'department_manager'); const p3 = person('T-P3', pcr, [B], 'department_manager');
  const member = person('T-PM', pcr, [A]);
  run('INSERT INTO department_managers (department_id, shift_id, employee_id) VALUES (?, ?, ?)', pcr, A, p1);
  run('INSERT INTO department_managers (department_id, shift_id, employee_id) VALUES (?, ?, ?)', pcr, B, p2);
  run('INSERT INTO department_managers (department_id, shift_id, employee_id) VALUES (?, ?, ?)', pcr, B, p3);
  const ask = (more = {}) => answeringManagers(db, { departmentId: pcr, shiftId: A, exceptEmployeeId: member, date: DAY, ...more });
  check('at work, the manager of the shift answers', same(ask().people, [p1]));
  const type = one('SELECT id FROM leave_types ORDER BY id LIMIT 1').id;
  const leave = Number(run(
    `INSERT INTO leave_requests (employee_id, leave_type_id, start_date, end_date, days, status, substitute_employee_id) VALUES (?, ?, ?, ?, 1, 'approved', ?)`,
    p1, type, DAY, DAY, p3).lastInsertRowid);
  check('on leave, the colleague he named gets the requests', same(ask().people, [p3]), ask());
  check('and only while he is away', same(ask({ date: '2027-01-11' }).people, [p1]));
  run('UPDATE leave_requests SET substitute_employee_id = NULL WHERE id = ?', leave);
  check('naming nobody leaves it to the rest of the team', same(ask().people, [p2, p3]));

  /* nobody to ask: the system manager */
  run(`INSERT INTO leave_requests (employee_id, leave_type_id, start_date, end_date, days, status) VALUES (?, ?, ?, ?, 1, 'approved')`, boss, type, DAY, DAY);
  const away = answeringManagers(db, { departmentId: chemistry, shiftId: A, exceptEmployeeId: c1, date: DAY });
  check('another department has no stand-in: nobody answers, and it says he is away', !away.people.length && away.why === 'away', away);
  const none = answeringManagers(db, { departmentId: stores, shiftId: A, date: DAY });
  check('a shift without a manager says so', !none.people.length && none.why === 'none', none);

  /* what each one may read */
  const sees = (roleKey, employeeId) => scopeFor(db, { role: roleKey, employeeId });
  check('the owner, the system manager and HR see everybody', ['owner', 'super_admin', 'hr_manager'].every((key) => sees(key, null).all));
  check('a manager sees his people and himself', same(sees('department_manager', callBoss).peopleIds, [callBoss, agent]));
  const managers = allManagers(db); const admin = person('T-ADM', calls, [A], 'admin_manager');
  const under = sees('admin_manager', admin);
  check('the administrative manager sees every manager, not their teams', [boss, callBoss, keeper, p1, p2, p3].every((id) => managers.has(id) && under.peopleIds.includes(id)) && ![c1, agent, s1, member].some((id) => under.peopleIds.includes(id)));
  check('and an employee sees himself', sees('employee', c1).selfOnly === true);
} finally {
  close();
}

finish();
