/**
 * A leave that used to freeze on a substitute with no login.
 *
 * The substitute step names a colleague. If that colleague has no account, the
 * step could never be signed: not by him, and not by the owner, who never signs
 * for a named person. The request sat at step 1 forever.
 *
 * Two things are guarded here:
 *   - the chain now skips such a step when it is built, and says why on the step;
 *   - a request that is already stuck (the substitute lost his account after the
 *     request was raised) can be moved on by the owner, and by nobody else.
 *
 * Run with: node tests/stuck-step.test.js
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const PORT = Number(process.env.TEST_PORT_STUCK || 4202);
const BASE = `http://127.0.0.1:${PORT}`;
const DB_FILE = process.env.TEST_DB_STUCK || path.join(ROOT, 'data', 'test-stuck-step.sqlite');

let passed = 0;
let failed = 0;
function check(name, condition, detail) {
  if (condition) {
    passed += 1;
    console.log(`  \x1b[32m✓\x1b[0m ${name}`);
  } else {
    failed += 1;
    console.log(`  \x1b[31m✗\x1b[0m ${name}${detail ? ` — ${JSON.stringify(detail).slice(0, 300)}` : ''}`);
  }
}

async function waitForServer(timeoutMs = 15000) {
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

async function signIn(email, password) {
  const client = new Client();
  const response = await client.post('/api/auth/login', { email, password });
  return { client, ok: response.status === 200, body: response.body };
}

/** The first two working days in a row at least `from` days ahead: Sunday to Thursday, and no public holiday. */
function workingPair(from, holidays) {
  const at = (offset) => new Date(Date.now() + offset * 864e5);
  const works = (day) => day.getUTCDay() <= 4 && !holidays.has(day.toISOString().slice(0, 10));
  let offset = from;
  while (!works(at(offset)) || !works(at(offset + 1))) offset += 1;
  return [at(offset), at(offset + 1)].map((day) => day.toISOString().slice(0, 10));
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
  let serverLog = '';
  server.stdout.on('data', (chunk) => (serverLog += chunk.toString()));
  server.stderr.on('data', (chunk) => (serverLog += chunk.toString()));

  if (!(await waitForServer())) {
    console.error('Server did not start:\n', serverLog);
    server.kill();
    process.exit(1);
  }

  try {
    const admin = await signIn('admin@smarthrm.local', 'Admin@12345');
    const employee = await signIn('employee@smarthrm.local', 'Employee@12345');
    const manager = await signIn('manager@smarthrm.local', 'Manager@12345');
    check('the three accounts sign in', admin.ok && employee.ok && manager.ok);
    const holidays = new Set(((await admin.client.get('/api/holidays')).body.items || []).map((item) => item.date));
    const firstLeave = workingPair(30, holidays);
    const secondLeave = workingPair(45, holidays);

    const meta = await employee.client.get('/api/meta');
    const typeId = Object.fromEntries((meta.body.leaveTypes || []).map((type) => [type.key, type.id]));

    console.log('\n\x1b[1mThe picker says who can sign\x1b[0m');
    const substitutes = await employee.client.get('/api/leaves/substitutes');
    const people = substitutes.body.items || [];
    check('the list answers', substitutes.status === 200 && people.length > 0, substitutes.body);
    check('every colleague carries the flag', people.every((person) => typeof person.hasAccount === 'boolean'), people[0]);
    const withAccount = people.find((person) => person.hasAccount && Number(person.id) !== Number(manager.body?.user?.employeeId));
    const withoutAccount = people.find((person) => person.hasAccount === false);
    check('the unit has a colleague with a login', Boolean(withAccount), people.map((p) => p.hasAccount));
    check('and one without', Boolean(withoutAccount), people.map((p) => p.hasAccount));
    const firstNoAccountAt = people.findIndex((person) => person.hasAccount === false);
    const lastWithAccountAt = people.map((person) => person.hasAccount).lastIndexOf(true);
    check(
      'the people who can sign are listed first',
      firstNoAccountAt === -1 || lastWithAccountAt < firstNoAccountAt,
      { firstNoAccountAt, lastWithAccountAt },
    );

    console.log('\n\x1b[1mA colleague with a login keeps his step\x1b[0m');
    const normal = await employee.client.post('/api/leaves', {
      leave_type_id: typeId.regular,
      start_date: firstLeave[0],
      end_date: firstLeave[1],
      reason: 'إجازة اعتيادية',
      substitute_employee_id: withAccount.id,
    });
    check('the request is created', normal.status === 200 && Boolean(normal.body.approvalRequestId), normal.body);
    const normalDetail = await admin.client.get(`/api/approvals/${normal.body.approvalRequestId}`);
    const normalFirst = (normalDetail.body.approval?.steps || [])[0];
    check('its first step is the substitute, waiting', normalFirst?.status === 'pending', normalFirst);
    check('and the request stands on that step', normalDetail.body.approval?.currentLevel === 1, normalDetail.body.approval?.currentLevel);

    console.log('\n\x1b[1mA colleague without a login no longer freezes it\x1b[0m');
    const frozenBefore = await employee.client.post('/api/leaves', {
      leave_type_id: typeId.regular,
      start_date: secondLeave[0],
      end_date: secondLeave[1],
      reason: 'إجازة اعتيادية',
      substitute_employee_id: withoutAccount.id,
    });
    check('the request is created anyway', frozenBefore.status === 200 && Boolean(frozenBefore.body.approvalRequestId), frozenBefore.body);
    const skippedDetail = await admin.client.get(`/api/approvals/${frozenBefore.body.approvalRequestId}`);
    const steps = skippedDetail.body.approval?.steps || [];
    const substituteStep = steps[0];
    check('the substitute step is marked skipped', substituteStep?.status === 'skipped', substituteStep);
    check(
      'the step says why in words',
      typeof substituteStep?.comment === 'string' && substituteStep.comment.includes('حساب دخول'),
      substituteStep?.comment,
    );
    check('the request does not stand on it', skippedDetail.body.approval?.currentLevel !== 1, skippedDetail.body.approval?.currentLevel);
    const landedOn = steps.find((step) => step.level === skippedDetail.body.approval?.currentLevel);
    check('it stands on the next step, which is pending', landedOn?.status === 'pending', landedOn);
    check(
      'and that step belongs to somebody who can sign',
      Boolean(landedOn?.approverEmployeeId) || Boolean(landedOn?.approverAccounts?.length),
      landedOn,
    );

    console.log('\n\x1b[1mAn already stuck step can be moved by the owner\x1b[0m');
    // The substitute on the first request loses his account after the request
    // was raised: the request is now standing on a step nobody can sign.
    const colleagueUser = (await admin.client.get('/api/users')).body.items.find(
      (row) => Number(row.employeeId) === Number(withAccount.id),
    );
    check('the substitute has an account to disable', Boolean(colleagueUser), withAccount);
    const disabled = await admin.client.patch(`/api/users/${colleagueUser.id}`, { is_active: false });
    check('his account is disabled', disabled.status === 200, disabled.body);

    const stuckDetail = await admin.client.get(`/api/approvals/${normal.body.approvalRequestId}`);
    check('the owner is offered the move', stuckDetail.body.canMoveStep === true, stuckDetail.body.canMoveStep);

    const managerMove = await manager.client.post(`/api/approvals/${normal.body.approvalRequestId}/skip-step`, {});
    check('a manager cannot move it', managerMove.status === 403, managerMove.body);

    const moved = await admin.client.post(`/api/approvals/${normal.body.approvalRequestId}/skip-step`, {
      comment: 'ماعندوش حساب دخول — اتخطت',
    });
    check('the owner moves it', moved.status === 200, moved.body);
    const afterMove = await admin.client.get(`/api/approvals/${normal.body.approvalRequestId}`);
    const movedStep = (afterMove.body.approval?.steps || [])[0];
    check('the step is recorded as skipped', movedStep?.status === 'skipped', movedStep);
    check('with the owner comment', movedStep?.comment === 'ماعندوش حساب دخول — اتخطت', movedStep?.comment);
    check('and the request advanced', afterMove.body.approval?.currentLevel === 2, afterMove.body.approval?.currentLevel);
    check('the owner no longer has a move to offer', afterMove.body.canMoveStep === false, afterMove.body.canMoveStep);

    const audit = await admin.client.get('/api/audit?limit=50');
    const auditRow = (audit.body.items || []).find((row) => row.action === 'approval.step.skipped');
    check('the move is in the audit log', Boolean(auditRow), (audit.body.items || []).slice(0, 5).map((r) => r.action));

    const notStuck = await admin.client.post(`/api/approvals/${normal.body.approvalRequestId}/skip-step`, {});
    check(
      'a step whose person has an account is never taken from him',
      notStuck.status === 409 && String(notStuck.body?.error?.message || '').includes('حساب دخول'),
      notStuck.body,
    );

    const frozenMove = await admin.client.post(`/api/approvals/${frozenBefore.body.approvalRequestId}/skip-step`, {});
    check(
      'a request that already moved on has no step to move',
      frozenMove.status === 409 || frozenMove.status === 403,
      frozenMove.body,
    );

    await admin.client.patch(`/api/users/${colleagueUser.id}`, { is_active: true });
  } finally {
    server.kill();
  }

  console.log('\n' + '─'.repeat(52));
  console.log(`\x1b[1mResult:\x1b[0m ${passed} passed, ${failed} failed`);
  if (failed) {
    console.error('\x1b[31mSome checks failed.\x1b[0m');
    process.exit(1);
  }
  console.log('\x1b[32mA leave no longer freezes on a colleague with no login.\x1b[0m');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
