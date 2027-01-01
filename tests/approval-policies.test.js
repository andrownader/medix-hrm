/**
 * The approval chain the owner edits.
 *
 * The rule from the owner, in his words: he is the final approver, so the last
 * step is his and no role can take it away. Everything before it is his to
 * change. A chain change must also never rewrite an approval already in flight.
 *
 * Run with: node tests/approval-policies.test.js
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const PORT = Number(process.env.TEST_PORT_CHAIN || 4227);
const BASE = `http://127.0.0.1:${PORT}`;
const DB_FILE = process.env.TEST_DB_CHAIN || path.join(ROOT, 'data', 'test-approval-chain.sqlite');

let passed = 0;
let failed = 0;
function check(name, condition, detail) {
  if (condition) {
    passed += 1;
    console.log(`  \x1b[32m✓\x1b[0m ${name}`);
  } else {
    failed += 1;
    console.log(`  \x1b[31m✗\x1b[0m ${name}${detail ? ` — ${JSON.stringify(detail).slice(0, 500)}` : ''}`);
  }
}

async function waitForServer(timeoutMs = 20000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      const response = await fetch(`${BASE}/api/health`);
      if (response.ok) return true;
    } catch {
      /* not up yet */
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  return false;
}

class Client {
  constructor() {
    this.cookie = null;
  }

  async request(method, url, body) {
    const headers = { 'x-requested-with': 'fetch' };
    if (this.cookie) headers.cookie = this.cookie;
    if (body !== undefined) headers['content-type'] = 'application/json';
    const response = await fetch(`${BASE}${url}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    for (const cookie of response.headers.getSetCookie?.() || []) {
      const pair = cookie.split(';')[0];
      if (pair.startsWith('hrm_session=')) this.cookie = pair;
    }
    return response;
  }

  async json(method, url, body) {
    const response = await this.request(method, url, body);
    const text = await response.text();
    let parsed = null;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      parsed = { raw: text };
    }
    return { status: response.status, body: parsed };
  }

  get(url) {
    return this.json('GET', url);
  }

  post(url, body = {}) {
    return this.json('POST', url, body);
  }

  put(url, body = {}) {
    return this.json('PUT', url, body);
  }

  patch(url, body = {}) {
    return this.json('PATCH', url, body);
  }
}

function cairoDate(offsetDays = 0) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Cairo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
  if (offsetDays === 0) return parts;
  const [y, m, d] = parts.split('-').map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  date.setUTCDate(date.getUTCDate() + offsetDays);
  return date.toISOString().slice(0, 10);
}

/** Two consecutive working days from tomorrow, skipping weekends and holidays. */
function leaveRange(holidays = new Set(), count = 2, fromOffset = 1) {
  const cursor = new Date(`${cairoDate(fromOffset)}T00:00:00Z`);
  for (let guard = 0; guard < 60; guard += 1) {
    const days = [];
    for (let i = 0; i < count; i += 1) {
      const day = new Date(cursor);
      day.setUTCDate(day.getUTCDate() + i);
      days.push(day);
    }
    const ok = days.every((day) => day.getUTCDay() <= 4 && !holidays.has(day.toISOString().slice(0, 10)));
    if (ok) {
      return { start: days[0].toISOString().slice(0, 10), end: days[days.length - 1].toISOString().slice(0, 10) };
    }
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return { start: cairoDate(fromOffset), end: cairoDate(fromOffset + count - 1) };
}

async function main() {
  for (const suffix of ['', '-wal', '-shm']) {
    const file = `${DB_FILE}${suffix}`;
    if (fs.existsSync(file)) fs.rmSync(file);
  }
  const server = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(PORT), HRM_DB: DB_FILE },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  server.stdout.on('data', (chunk) => (log += chunk.toString()));
  server.stderr.on('data', (chunk) => (log += chunk.toString()));
  if (!(await waitForServer())) {
    console.error('Server did not start:\n', log);
    server.kill();
    process.exit(1);
  }

  try {
    console.log('\n\x1b[1mApproval chains\x1b[0m');
    const owner = new Client();
    check(
      'the owner signs in',
      (await owner.post('/api/auth/login', { email: 'admin@smarthrm.local', password: 'Admin@12345' })).status === 200,
    );

    const read = await owner.get('/api/approval-policies');
    check('the owner reads the chains', read.status === 200, read.body);
    const types = read.body.requestTypes || [];
    check('leave, permission and attendance are all there', ['leave', 'permission', 'attendance'].every((key) => types.some((type) => type.key === key)), types.map((type) => type.key));
    const leave = types.find((type) => type.key === 'leave');
    check('each chain ends with the owner step', leave.levels[leave.levels.length - 1].role === 'owner', leave.levels);
    check('the seats are named in Arabic', (read.body.roles || []).every((role) => Boolean(role.nameAr) && Boolean(role.nameEn)));
    const roles = (type) => type.levels.map((lvl) => lvl.role).join('>');
    check('the chain is the one the customer signed', leave.isCustom === false && roles(leave) === 'substitute>department_manager>owner', leave.levels);
    check('and every seat of it is marked fixed', leave.levels.every((lvl) => lvl.fixed === true), leave.levels);
    check('a permit and an attendance day are the manager alone', ['permission', 'attendance'].every((key) => roles(types.find((type) => type.key === key)) === 'department_manager'));
    check("the managers' own chains are shown beside them", read.body.managers.map((row) => `${row.who}:${row.leave.map((step) => step.role).join('>')}`).join(' ') ===
      'manager:admin_manager>owner team_manager:substitute>admin_manager>owner admin_manager:owner owner:super_admin', read.body.managers);

    // Nobody but the owner writes it.
    const users = await owner.get('/api/users');
    const hrRow = (users.body.items || []).find((user) => user.role === 'hr_manager');
    await owner.patch(`/api/users/${hrRow.id}`, { password: 'HrChain@12345' });
    const hr = new Client();
    check('HR signs in', (await hr.post('/api/auth/login', { email: hrRow.email, password: 'HrChain@12345' })).status === 200);
    check('HR may read the chains', (await hr.get('/api/approval-policies')).status === 200);
    check('HR cannot change a chain', (await hr.put('/api/approval-policies/leave', { levels: [{ role: 'owner' }] })).status === 403);

    const financeRow = (users.body.items || []).find((user) => user.role === 'finance_manager');
    let finance = null;
    if (financeRow) {
      await owner.patch(`/api/users/${financeRow.id}`, { password: 'FinChain@12345' });
      finance = new Client();
      check('the finance manager signs in', (await finance.post('/api/auth/login', { email: financeRow.email, password: 'FinChain@12345' })).status === 200);
      check('the finance manager cannot change a chain', (await finance.put('/api/approval-policies/leave', { levels: [{ role: 'owner' }] })).status === 403);
    }

    // The owner step is not removable and not movable.
    const noOwner = await owner.put('/api/approval-policies/leave', { levels: [{ role: 'substitute' }] });
    check('a chain saved without the manager and the owner keeps both', noOwner.status === 200 && roles(noOwner.body) === 'substitute>department_manager>owner', noOwner.body);
    const movedOwner = await owner.put('/api/approval-policies/leave', {
      levels: [{ role: 'substitute' }, { role: 'owner' }, { role: 'hr_manager' }],
    });
    check('a chain that moves the owner out of last place is refused', movedOwner.status === 400, movedOwner.body);
    const empty = await owner.put('/api/approval-policies/leave', { levels: [] });
    check('an empty chain is still the signed one', empty.status === 200 && roles(empty.body) === 'substitute>department_manager>owner', empty.body);
    const unknownSeat = await owner.put('/api/approval-policies/leave', { levels: [{ role: 'the_king' }, { role: 'owner' }] });
    check('an unknown seat is refused', unknownSeat.status === 400, unknownSeat.body);

    const oldName = await owner.put('/api/approval-policies/leave', {
      levels: [{ role: 'substitute' }, { role: 'shift_manager' }, { role: 'owner' }],
    });
    check("the manager's old name is the same seat", oldName.status === 200 && roles(oldName.body) === 'substitute>department_manager>owner', oldName.body);

    // A real leave request, before the chain changes.
    const me = await owner.get('/api/auth/me');
    const meta = await owner.get('/api/meta');
    const typeId = Object.fromEntries((meta.body.leaveTypes || []).map((type) => [type.key, type.id]));
    const holidays = new Set(((await owner.get('/api/holidays')).body.items || []).map((item) => item.date));
    const range = leaveRange(holidays, 2);

    const employee = new Client();
    const employeeRow = (users.body.items || []).find((user) => user.role === 'employee');
    check('an employee account exists', Boolean(employeeRow));
    await owner.patch(`/api/users/${employeeRow.id}`, { password: 'EmpChain@12345' });
    check('the employee signs in', (await employee.post('/api/auth/login', { email: employeeRow.email, password: 'EmpChain@12345' })).status === 200);
    const subs = await employee.get('/api/leaves/substitutes');
    const substitute = (subs.body.items || [])[0];

    const firstLeave = await employee.post('/api/leaves', {
      leave_type_id: typeId.regular,
      start_date: range.start,
      end_date: range.end,
      reason: 'اختبار السلسلة',
      substitute_employee_id: substitute?.id,
    });
    check('the first leave request opens', firstLeave.status === 200 && firstLeave.body.approvalRequestId > 0, firstLeave.body);
    const firstApproval = await owner.get(`/api/approvals/${firstLeave.body.approvalRequestId}`);
    check('the owner can read the approval', firstApproval.status === 200, firstApproval.body);
    const beforeSteps = (firstApproval.body.approval?.steps || firstApproval.body.steps || []).map((step) => ({
      level: step.level ?? step.step_order,
      role: step.approverRole ?? step.approver_role ?? step.role,
      approver: step.approver_employee_id ?? step.approverEmployeeId ?? null,
    }));
    check('the request was born with more than one step', beforeSteps.length >= 2, beforeSteps);
    check('and its last step is the owner', beforeSteps[beforeSteps.length - 1]?.role === 'owner', beforeSteps);

    // Change the chain: HR signs too, between the manager and the owner.
    const changed = await owner.put('/api/approval-policies/leave', { levels: [{ role: 'hr_manager' }, { role: 'owner' }] });
    check('a signature is added between the manager and the owner', changed.status === 200 && roles(changed.body) === 'substitute>department_manager>hr_manager>owner', changed.body);
    check('it is the only one that is not fixed', changed.body.levels.filter((lvl) => !lvl.fixed).map((lvl) => lvl.role).join() === 'hr_manager', changed.body.levels);

    const sameApproval = await owner.get(`/api/approvals/${firstLeave.body.approvalRequestId}`);
    const afterSteps = (sameApproval.body.approval?.steps || sameApproval.body.steps || []).map((step) => ({
      level: step.level ?? step.step_order,
      role: step.approverRole ?? step.approver_role ?? step.role,
      approver: step.approver_employee_id ?? step.approverEmployeeId ?? null,
    }));
    check('the in-flight approval keeps every step it was born with',
      JSON.stringify(afterSteps) === JSON.stringify(beforeSteps), { beforeSteps, afterSteps });

    // A new request follows the new chain.
    const secondLeave = await employee.post('/api/leaves', {
      leave_type_id: typeId.regular,
      start_date: leaveRange(holidays, 2, 12).start,
      end_date: leaveRange(holidays, 2, 12).end,
      reason: 'اختبار السلسلة الجديدة',
      substitute_employee_id: substitute?.id,
    });
    check('a second leave request opens', secondLeave.status === 200 && secondLeave.body.approvalRequestId > 0, secondLeave.body);
    const secondApproval = await owner.get(`/api/approvals/${secondLeave.body.approvalRequestId}`);
    const newSteps = (secondApproval.body.approval?.steps || secondApproval.body.steps || []).map((step) => ({
      role: step.approverRole ?? step.approver_role ?? step.role,
      approver: step.approver_employee_id ?? step.approverEmployeeId ?? null,
    }));
    check('the new request follows the new chain', newSteps.map((step) => step.role).join('>') === 'substitute>department_manager>hr_manager>owner', newSteps);
    const backAgain = await owner.put('/api/approval-policies/leave', { levels: [{ role: 'owner' }] });
    check('and the added signature can be taken away again', backAgain.body.isCustom === false && roles(backAgain.body) === 'substitute>department_manager>owner', backAgain.body);
    const permitOwner = await owner.put('/api/approval-policies/permission', { levels: [{ role: 'department_manager' }, { role: 'owner' }] });
    check('a permit may be given a second signature', permitOwner.status === 200 && roles(permitOwner.body) === 'department_manager>owner', permitOwner.body);
  } finally {
    server.kill();
    await new Promise((resolve) => server.once('exit', resolve));
  }

  console.log(`\nResult: ${passed} passed, ${failed} failed`);
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
