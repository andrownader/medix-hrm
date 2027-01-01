/**
 * Every role against every list: who appears in what each one is sent.
 *
 * The roles sign in on the same made-up company, where every employee has a
 * recognisable salary, bank account, national ID and pending request. Pay is seen by
 * the owner, the system manager and the finance manager; a national ID by HR, the
 * owner and the system manager.
 *
 * Run with: node tests/role-isolation.test.js
 */
import { all, get, openDatabase, run } from '../src/db.js';
import { seedDatabase } from '../src/seed.js';
import { createApi } from '../src/app.js';
import { hashPassword } from '../src/auth.js';
import { runNodeHandler } from '../cloudflare/node-bridge.js';

let passed = 0;
let failed = 0;
function check(name, condition, detail) {
  if (condition) {
    passed += 1;
    console.log(`  \x1b[32m✓\x1b[0m ${name}`);
  } else {
    failed += 1;
    console.log(`  \x1b[31m✗\x1b[0m ${name}${detail ? ` — ${JSON.stringify(detail).slice(0, 400)}` : ''}`);
  }
}

const PASSWORD = 'Roles@1234567';
const db = openDatabase(':memory:');
seedDatabase(db);
run(db, 'UPDATE users SET password_hash = ?', [hashPassword(PASSWORD)]);
run(
  db,
  `UPDATE employees SET shift_rate = 500, monthly_salary = 7777,
     bank_account = '9988' || printf('%08d', id), national_id = '2990' || printf('%010d', id)`,
);
const spare = all(db, 'SELECT id FROM employees WHERE id NOT IN (SELECT employee_id FROM users WHERE employee_id IS NOT NULL) ORDER BY id DESC LIMIT 2');
['finance_manager', 'accountant'].forEach((role, i) =>
  run(
    db,
    'INSERT INTO users (company_id, username, password_hash, role_id, employee_id, is_active) VALUES (1, ?, ?, (SELECT id FROM roles WHERE key = ?), ?, 1)',
    [role, hashPassword(PASSWORD), role, spare[i].id],
  ),
);
const people = all(db, 'SELECT id, department_id AS department, employee_code AS code FROM employees ORDER BY id');
const today = new Date().toISOString().slice(0, 10);
for (const person of people) {
  // One request waiting on the person's own department manager, and one loan.
  const manager = get(db, 'SELECT manager_employee_id AS id FROM departments WHERE id = ?', [person.department]).id;
  for (const [type, role, named] of [['permission', 'department_manager', manager], ['loan', 'owner', null]]) {
    const request = run(
      db,
      `INSERT INTO approval_requests (company_id, request_type, request_id, requester_employee_id, title_ar, title_en, status, current_level, total_levels)
       VALUES (1, ?, 1, ?, ?, ?, 'pending', 1, 1)`,
      [type, person.id, `${type}-${person.id}-`, `${type}-${person.id}-`],
    ).lastInsertRowid;
    run(db, "INSERT INTO approval_steps (approval_request_id, level, approver_role, approver_employee_id, status) VALUES (?, 1, ?, ?, 'pending')", [request, role, named]);
  }
  run(db, 'DELETE FROM attendance_records WHERE employee_id = ? AND work_date = ?', [person.id, today]);
}
const api = createApi(db);
function client() {
  let cookie = null;
  return async (method, path, body) => {
    const response = await runNodeHandler(
      api,
      new Request(`https://hrm.test${path}`, {
        method,
        headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
      { ip: '203.0.113.20' },
    );
    const set = response.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0];
    const text = Buffer.from(await response.arrayBuffer()).toString('utf8');
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {
      /* a file */
    }
    return { status: response.status, text, json };
  };
}
const signIn = {
  super_admin: 'admin@smarthrm.local',
  hr_manager: 'hr@smarthrm.local',
  finance_manager: 'finance_manager',
  accountant: 'accountant',
  department_manager: 'manager@smarthrm.local',
  employee: 'employee@smarthrm.local',
};
const roles = {};
for (const [role, name] of Object.entries(signIn)) {
  const call = client();
  const answer = await call('POST', '/api/auth/login', { email: name, password: PASSWORD });
  const self = people.find((person) => person.id === answer.json.user.employeeId);
  roles[role] = { call, self };
}
const runId = (await roles.super_admin.call('POST', '/api/payroll/runs', { year: Number(today.slice(0, 4)), month: Number(today.slice(5, 7)) })).json.run.id;
await roles.super_admin.call('POST', `/api/payroll/runs/${runId}/approve`, {});
// The latest arrivals today are people from every department, never the viewer's own first.
people.forEach((person, i) =>
  run(db, "INSERT INTO attendance_records (employee_id, work_date, shift_id, status, check_in_at) VALUES (?, ?, 1, 'present', ?)", [
    person.id,
    today,
    new Date(Date.now() - ((i * 7) % people.length) * 1000).toISOString(),
  ]),
);
const lineOf = (id) => get(db, 'SELECT id FROM payroll_lines WHERE employee_id = ?', [id]).id;

const LISTS = [
  '/api/dashboard', '/api/meta', '/api/employees?pageSize=200', '/api/attendance?pageSize=200', '/api/attendance-missing',
  '/api/leaves', '/api/leaves/balances', '/api/permission-requests', '/api/loans', '/api/loans/mine', '/api/approvals',
  '/api/approvals?type=loan', '/api/approvals/inbox', '/api/deductions', '/api/payroll/runs', `/api/payroll/runs/${runId}`,
  `/api/payroll/runs/${runId}/bank-file`, '/api/payroll/my-payslips', '/api/reports/daily', '/api/reports/monthly',
  '/api/reports/late', '/api/reports/absence', '/api/reports/leave-balance', '/api/notifications', '/api/users', '/api/audit',
];
const named = (text) => people.filter((p) => text.includes(p.code) || text.includes(`permission-${p.id}-`) || text.includes(`loan-${p.id}-`));
const others = (text, prefix, self) => [...text.matchAll(new RegExp(`${prefix}(\\d{8,10})`, 'g'))].filter((m) => Number(m[1]) !== self?.id).length;

/** What each role may be sent about somebody else. */
const RULES = {
  employee: { sees: (self, p) => p.id === self.id },
  department_manager: { sees: (self, p) => p.department === self.department },
  // Finance and accounts pick people for loans and payroll, so they get names and nothing private.
  accountant: { sees: (self, p) => p.id === self.id, directory: ['/api/employees?pageSize=200'] },
  // Finance reads and writes pay, so it is the one role here that is sent bank accounts.
  finance_manager: { pay: true, sees: (self, p) => p.id === self.id, directory: ['/api/employees?pageSize=200', `/api/payroll/runs/${runId}`, `/api/payroll/runs/${runId}/bank-file`] },
};
// Finance and accounts hold «عرض كل التقارير», and an attendance report has no money in it.
for (const role of ['accountant', 'finance_manager']) RULES[role].directory.push(...LISTS.filter((path) => path.startsWith('/api/reports/')));
// Finance makes a deduction on anybody, so its form offers everybody's name.
RULES.finance_manager.directory.push('/api/deductions');
for (const [role, rule] of Object.entries(RULES)) {
  const { call, self } = roles[role];
  const strangers = {};
  const secrets = {};
  for (const path of LISTS) {
    const answer = await call('GET', path);
    if (answer.status >= 500) strangers[path] = answer.status;
    if (answer.status !== 200) continue;
    if (!rule.directory?.includes(path)) {
      const extra = named(answer.text).filter((person) => !rule.sees(self, person)).length;
      if (extra) strangers[path] = extra;
    }
    if (!path.includes('bank-file') && ((!rule.pay && others(answer.text, '9988', self)) || others(answer.text, '2990', self))) secrets[path] = true;
  }
  check(`${role}: no list shows anybody outside the role's reach`, Object.keys(strangers).length === 0, strangers);
  check(`${role}: nobody else's ${rule.pay ? '' : 'bank account or '}national ID`, Object.keys(secrets).length === 0, secrets);
}

for (const role of ['employee', 'department_manager', 'accountant', 'finance_manager', 'hr_manager']) {
  const { call, self } = roles[role];
  const other = people.find((person) => person.department !== self.department && person.id !== self.id);
  const mate = people.find((person) => person.department === self.department && person.id !== self.id);
  const slips = [];
  for (const person of [other, mate]) slips.push((await call('GET', `/api/payslips/${lineOf(person.id)}/pdf`)).status);
  const prints = role === 'finance_manager';
  check(`${role}: other people's payslips ${prints ? 'print' : 'are refused'}`, slips.every((status) => status === (prints ? 200 : 403)), slips);
  check(`${role}: his own payslip opens`, (await call('GET', `/api/payslips/${lineOf(self.id)}/pdf`)).status === 200);
  const file = await call('GET', `/api/employees/${other.id}`);
  const hidden = { hr_manager: /7777|9988\d{8}/, finance_manager: /2990\d{10}/ }[role] || /7777|9988\d{8}|2990\d{10}/;
  check(`${role}: nothing in another person's file that is not his to see`, file.status === 403 || !hidden.test(file.text), file.status);
  if (role === 'finance_manager') check('finance_manager: the pay is there', /7777/.test(file.text) && /9988\d{8}/.test(file.text));
  if (role === 'hr_manager') check('hr_manager: the national ID is there', /2990\d{10}/.test(file.text));
}
const manager = roles.department_manager;
for (const type of ['department', 'branch']) {
  const report = await manager.call('GET', `/api/reports/${type}?from=${today}&to=${today}`);
  const total = (report.json.rows || []).reduce((sum, row) => sum + row.employees, 0);
  check(`department manager: the ${type} report counts only his own people`, total === people.filter((p) => p.department === manager.self.department).length, total);
}
const ownerOnly = ['/api/users', '/api/audit', '/api/settings', '/api/access/matrix', '/api/payroll/incentives'];
for (const role of ['employee', 'department_manager', 'accountant', 'hr_manager']) {
  const statuses = [];
  for (const path of [...ownerOnly, '/api/payroll/runs']) statuses.push((await roles[role].call('GET', path)).status);
  check(`${role}: accounts, settings, audit log and payroll are refused`, statuses.every((status) => status === 403), statuses);
}
const owner = await roles.super_admin.call('GET', '/api/dashboard');
check('the owner still sees everyone on the dashboard', owner.json.recentActivity.length === 8);
const mine = await manager.call('GET', '/api/dashboard');
check('a manager still sees his own people there', mine.json.recentActivity.length > 0 && mine.json.pendingApprovals.length > 0);
const loans = await manager.call('GET', '/api/approvals?type=loan');
check('a manager is not sent his staff\'s loan amounts', loans.status === 200 && !/loan-\d+-/.test(loans.text.replaceAll(`loan-${manager.self.id}-`, '')), loans.status);

console.log('');
console.log(`Result: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
