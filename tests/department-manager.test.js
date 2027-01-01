/**
 * Who is responsible for a department, and who approves for its people.
 *
 * The owner runs two shapes side by side: the chemists have a manager on each of
 * the three shifts, while administration, accounts and sample collection each
 * have one manager covering all three shifts - and each of those is a different
 * person. The unit's own manager must never leak between units.
 *
 * Run with: node tests/department-manager.test.js
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const PORT = Number(process.env.TEST_PORT_DEPTMGR || 4199);
const BASE = `http://127.0.0.1:${PORT}`;
const DB_FILE = process.env.TEST_DB_DEPTMGR || path.join(ROOT, 'data', 'test-dept-manager.sqlite');

let passed = 0;
let failed = 0;
function check(name, condition, detail) {
  if (condition) {
    passed += 1;
    console.log(`  \x1b[32m✓\x1b[0m ${name}`);
  } else {
    failed += 1;
    console.log(`  \x1b[31m✗\x1b[0m ${name}${detail ? ` — ${JSON.stringify(detail)}` : ''}`);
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
    const text = await response.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = { raw: text };
    }
    return { status: response.status, body: json };
  }

  get(url) {
    return this.request('GET', url);
  }

  post(url, body = {}) {
    return this.request('POST', url, body);
  }

  patch(url, body = {}) {
    return this.request('PATCH', url, body);
  }
}

async function startServer() {
  const server = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(PORT), HRM_DB: DB_FILE },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stdout.on('data', () => {});
  server.stderr.on('data', () => {});
  if (!(await waitForServer())) {
    server.kill();
    throw new Error('server did not start');
  }
  return server;
}

async function main() {
  for (const suffix of ['', '-wal', '-shm']) {
    const file = `${DB_FILE}${suffix}`;
    if (fs.existsSync(file)) fs.rmSync(file);
  }
  let server = await startServer();

  try {
    console.log('\n\x1b[1mDepartment managers: per shift or one for all\x1b[0m');
    const admin = new Client();
    check(
      'admin signs in',
      (
        await admin.post('/api/auth/login', {
          email: 'admin@smarthrm.local',
          password: 'Admin@12345',
        })
      ).status === 200,
    );

    const first = (await admin.get('/api/departments')).body;
    const people = (await admin.get('/api/employees', { pageSize: 200 })).body.items || [];
    check('the units are there', first.items.length > 0, first.items.length);
    check(
      'every unit of the demo starts with one manager of its own',
      first.items.every((unit) => unit.managerScope === 'department'),
      first.items.map((unit) => [unit.id, unit.managerScope]),
    );

    const unit = first.items[0];
    const other = first.items[1];
    const managerA = people.find((person) => person.id !== unit.manager?.id);
    const managerB = people.find((person) => person.id !== managerA.id && person.id !== other.manager?.id);

    const toSingle = await admin.patch(`/api/departments/${unit.id}`, {
      manager_scope: 'department',
      manager_employee_id: managerA.id,
    });
    check('a unit can be given one manager for all shifts', toSingle.status === 200, toSingle.body);

    let reread = (await admin.get('/api/departments')).body.items.find((item) => item.id === unit.id);
    check('the unit reports the single-manager setup', reread.managerScope === 'department', reread.managerScope);
    check('the responsible manager is the one chosen', reread.manager?.id === managerA.id, reread.manager);

    // A second unit keeps its own person: the two never share a manager.
    await admin.patch(`/api/departments/${other.id}`, {
      manager_scope: 'department',
      manager_employee_id: managerB.id,
    });
    reread = (await admin.get('/api/departments')).body.items;
    check(
      'each unit keeps its own manager',
      reread.find((item) => item.id === unit.id).manager?.id === managerA.id &&
        reread.find((item) => item.id === other.id).manager?.id === managerB.id,
      reread.map((item) => [item.id, item.manager?.id]),
    );

    // The change has to survive a restart, not just a reload.
    server.kill();
    await new Promise((resolve) => setTimeout(resolve, 700));
    server = await startServer();
    const again = new Client();
    await again.post('/api/auth/login', { email: 'admin@smarthrm.local', password: 'Admin@12345' });
    const afterRestart = (await again.get('/api/departments')).body.items.find((item) => item.id === unit.id);
    check('the manager survives a restart', afterRestart.manager?.id === managerA.id, afterRestart.manager);

    // A unit can be set up before its manager is known: the seat stays empty and
    // the chain falls back, so nothing is left without an approver.
    const empty = await again.patch(`/api/departments/${unit.id}`, {
      manager_scope: 'department',
      manager_employee_id: null,
    });
    check('a single-manager unit may wait for its manager', empty.status === 200, empty.body);
    const emptyRead = (await again.get('/api/departments')).body.items.find((item) => item.id === unit.id);
    check(
      'an empty seat shows no manager',
      emptyRead.managerScope === 'department' && emptyRead.manager === null,
      { scope: emptyRead.managerScope, manager: emptyRead.manager },
    );
    await again.patch(`/api/departments/${unit.id}`, {
      manager_scope: 'department',
      manager_employee_id: managerA.id,
    });

    const badScope = await again.patch(`/api/departments/${unit.id}`, { manager_scope: 'whoever' });
    check('an unknown setup is refused', badScope.status === 400, badScope.body);

    const badPerson = await again.patch(`/api/departments/${unit.id}`, { manager_employee_id: 999999 });
    check('an unknown manager is refused', badPerson.status === 400, badPerson.body);

    const back = await again.patch(`/api/departments/${unit.id}`, { manager_scope: 'shift' });
    check('a unit can go back to per-shift managers', back.status === 200, back.body);
    const backRead = (await again.get('/api/departments')).body.items.find((item) => item.id === unit.id);
    check('the per-shift unit follows its shift again', backRead.managerScope === 'shift', backRead.managerScope);
    const shiftsNow = (await again.get('/api/shifts')).body.items;
    check(
      'and shows the manager of each shift',
      backRead.manager === null && backRead.shiftRows.some((row) => row.manager) &&
        backRead.shiftRows.every((row) => (row.manager?.id ?? null) === (shiftsNow.find((shift) => shift.id === row.shiftId)?.managerEmployeeId ?? null)),
      backRead.shiftRows,
    );

    const employee = new Client();
    await employee.post('/api/auth/login', { email: 'employee@smarthrm.local', password: 'Employee@12345' });
    const forbidden = await employee.patch(`/api/departments/${other.id}`, { manager_scope: 'shift' });
    check('an employee cannot change a unit manager', forbidden.status === 403, forbidden.body);

    server.kill();
    await new Promise((resolve) => setTimeout(resolve, 500));

    // The approval chain, read straight from the database the server just wrote.
    const { openDatabase } = await import('../src/db.js');
    const { chainFor } = await import('../src/services/approval-policy.js');
    const { whoSigns } = await import('../src/services/approvals.js');
    const db = openDatabase(DB_FILE);
    try {
      const shifts = db.prepare('SELECT id FROM shifts WHERE is_active = 1 ORDER BY id').all().map((row) => row.id);
      // An ordinary employee of a unit: somebody who manages nothing.
      const memberOf = (unitId) =>
        db
          .prepare(
            `SELECT * FROM employees e WHERE department_id = ? AND archived_at IS NULL
               AND NOT EXISTS (SELECT 1 FROM users u WHERE u.employee_id = e.id)
               AND NOT EXISTS (SELECT 1 FROM shifts s WHERE s.manager_employee_id = e.id)
               AND NOT EXISTS (SELECT 1 FROM departments d WHERE d.manager_employee_id = e.id) LIMIT 1`,
          )
          .get(unitId);
      const chain = (unitId, shiftIds) =>
        chainFor(db, { companyId: 1, requestType: 'leave', requester: memberOf(unitId), shiftIds, substituteEmployeeId: 1 });
      const roles = (steps) => steps.map((step) => step.role).join('>');

      const singleChain = chain(other.id, shifts);
      check('a single-manager unit approves once, then the owner', roles(singleChain) === 'substitute>department_manager>owner', singleChain);

      const perShiftChain = chain(unit.id, shifts);
      const managers = new Set(db.prepare('SELECT manager_employee_id AS id FROM shifts WHERE is_active = 1').all().map((row) => row.id));
      check(
        'a per-shift unit has a step for each manager of the shifts',
        perShiftChain.filter((step) => step.role === 'department_manager').length === managers.size && perShiftChain.at(-1).role === 'owner',
        perShiftChain,
      );

      // A shift with nobody in the manager seat still has its step: it waits on the
      // system manager, and is never lost in silence.
      const managerless = shifts[0];
      const had = db.prepare('SELECT manager_employee_id AS id FROM shifts WHERE id = ?').get(managerless).id;
      db.prepare('UPDATE shifts SET manager_employee_id = NULL WHERE id = ?').run(managerless);
      const emptySeat = chain(unit.id, [managerless]);
      const step = { approver_role: 'department_manager', shift_id: managerless };
      const signs = whoSigns(db, step, memberOf(unit.id));
      check('a shift with no manager keeps its step', roles(emptySeat) === 'substitute>department_manager>owner', emptySeat);
      check(
        'and it waits on the system manager',
        signs.standIn && signs.why === 'none' && db.prepare('SELECT r.key FROM users u JOIN roles r ON r.id = u.role_id WHERE u.id = ?').get(signs.accounts[0].userId).key === 'super_admin',
        signs,
      );
      db.prepare('UPDATE shifts SET manager_employee_id = ? WHERE id = ?').run(had, managerless);
    } finally {
      db.close();
    }
  } finally {
    server.kill();
  }

  console.log('\n' + '─'.repeat(52));
  console.log(`\x1b[1mResult:\x1b[0m ${passed} passed, ${failed} failed`);
  if (failed) {
    console.error('\x1b[31mSome checks failed.\x1b[0m');
    process.exit(1);
  }
  console.log('\x1b[32mBoth shapes of responsibility hold, and the chain follows them.\x1b[0m');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
