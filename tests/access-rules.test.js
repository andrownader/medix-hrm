/**
 * Account, payslip, approval, page and session rules on a demo server.
 *
 * Run with: node tests/access-rules.test.js
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const PORT = 4316;
const BASE = `http://127.0.0.1:${PORT}`;
const DB_FILE = path.join(ROOT, 'data', 'test-access-rules.sqlite');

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

  async json(method, url, body) {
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

  patch(url, body = {}) {
    return this.json('PATCH', url, body);
  }

  async file(url) {
    const headers = { 'x-requested-with': 'fetch' };
    if (this.cookie) headers.cookie = this.cookie;
    const response = await fetch(`${BASE}${url}`, { headers });
    return { status: response.status };
  }

  login(email, password) {
    return this.post('/api/auth/login', { email, password });
  }

  loginPin(employeeCode, pin) {
    return this.post('/api/auth/login', { employee_code: employeeCode, pin });
  }
}

for (const suffix of ['', '-wal', '-shm']) {
  const file = `${DB_FILE}${suffix}`;
  if (fs.existsSync(file)) fs.rmSync(file);
}

const server = spawn(process.execPath, ['server.js'], {
  cwd: ROOT,
  env: { ...process.env, PORT: String(PORT), HRM_DB: DB_FILE, HRM_DEMO: '1' },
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
  const owner = new Client();
  const hr = new Client();
  await owner.login('admin@smarthrm.local', 'Admin@12345');
  await hr.login('hr@smarthrm.local', 'Hr@12345');

  const departments = await owner.get('/api/departments');
  const department = (departments.body.items || [])[0];
  const newcomer = {
    first_name_ar: 'موظف',
    last_name_ar: 'دور',
    first_name_en: 'Role',
    last_name_en: 'Sample',
    department_id: department.id,
    branch_id: 1,
    hire_date: '2026-12-01',
    pin: '482915',
  };
  const raised = await hr.post('/api/employees', { ...newcomer, role: 'super_admin' });
  const added = await hr.get('/api/employees?search=Sample');
  check('HR sending a role that is not hers to give is refused, and nobody is added', raised.status === 400 && added.body.total === 0, {
    status: raised.status,
    added: added.body.total,
  });
  const created = await hr.post('/api/employees', newcomer);
  const account = created.body?.id ? await hr.get(`/api/employees/${created.body.id}/account`) : { body: {} };
  check('and whoever HR adds is an employee', account.body?.account?.role === 'employee', {
    status: created.status,
    role: account.body?.account?.role,
  });

  const ownerMe = await owner.get('/api/auth/me');
  const ownerEmployeeId = ownerMe.body?.user?.employeeId;
  const pin = await hr.post(`/api/employees/${ownerEmployeeId}/account/pin`, {});
  const active = await hr.post(`/api/employees/${ownerEmployeeId}/account/active`, { is_active: false });
  const archive = await hr.post(`/api/employees/${ownerEmployeeId}/archive`, { reason: 'owner account check' });
  check('HR gets 403 on the owner PIN route', pin.status === 403, { status: pin.status });
  check('HR gets 403 on the owner active route', active.status === 403, { status: active.status });
  check('HR gets 403 on the owner archive route', archive.status === 403, { status: archive.status });

  // An account of a manager belongs to an employee's file.
  const accounts = (await owner.get('/api/users')).body.items.map((row) => Number(row.employeeId));
  const spare = (await owner.get('/api/employees?pageSize=200')).body.items.filter((row) => !accounts.includes(Number(row.id)));
  const taha = await owner.post('/api/users', {
    employee_id: spare[0].id,
    username: 'lab.finance',
    password: 'Lab1@12345',
    role: 'finance_manager',
  });
  const ramy = await owner.post('/api/users', {
    employee_id: spare[1].id,
    username: 'lab.owner',
    password: 'Lab2@12345',
    role: 'finance_manager',
  });
  const namedOwner = await owner.post('/api/users', {
    email: 'andrownader@gmail.com',
    password: 'Owner@12345',
    role: 'super_admin',
  });
  check('the three named printer accounts are created', taha.status === 200 && ramy.status === 200 && namedOwner.status === 200, {
    taha: taha.status,
    ramy: ramy.status,
    owner: namedOwner.status,
  });

  // A run with an unpriced person cannot be approved.
  await owner.patch(`/api/employees/${created.body?.id}`, { shift_rate: 100 });
  const runCreated = await owner.post('/api/payroll/runs', { year: 2026, month: 12 });
  const runId = runCreated.body?.run?.id;
  if (runId) await owner.post(`/api/payroll/runs/${runId}/approve`, {});
  const detail = runId ? await owner.get(`/api/payroll/runs/${runId}`) : { body: {} };
  const lineId = (detail.body.lines || [])[0]?.id;

  const financeClient = new Client();
  const ownerClient = new Client();
  const namedOwnerClient = new Client();
  await financeClient.login('lab.finance', 'Lab1@12345');
  await ownerClient.login('lab.owner', 'Lab2@12345');
  await namedOwnerClient.login('andrownader@gmail.com', 'Owner@12345');
  const tahaPrint = lineId ? await financeClient.file(`/api/payslips/${lineId}/pdf`) : { status: 0 };
  const ramyPrint = lineId ? await ownerClient.file(`/api/payslips/${lineId}/pdf`) : { status: 0 };
  const ownerPrint = lineId ? await namedOwnerClient.file(`/api/payslips/${lineId}/pdf`) : { status: 0 };
  check('the three named accounts still print', tahaPrint.status === 200 && ramyPrint.status === 200 && ownerPrint.status === 200, {
    taha: tahaPrint.status,
    ramy: ramyPrint.status,
    owner: ownerPrint.status,
    lineId,
  });

  const usernameEmail = await hr.post('/api/employees', {
    first_name_ar: 'موظف',
    last_name_ar: 'بريد',
    first_name_en: 'Mail',
    last_name_en: 'Sample',
    department_id: department.id,
    branch_id: 1,
    hire_date: '2026-12-01',
    email: 'lab.owner',
    pin: '482916',
  });
  const bareEmail = await hr.post('/api/employees', {
    first_name_ar: 'موظف',
    last_name_ar: 'بدون',
    first_name_en: 'Bare',
    last_name_en: 'Mail',
    department_id: department.id,
    branch_id: 1,
    hire_date: '2026-12-01',
    email: 'not-an-email',
    pin: '482917',
  });
  check('a new employee with such an email is refused', usernameEmail.status >= 400 && bareEmail.status >= 400, {
    usernameEmail: usernameEmail.status,
    bareEmail: bareEmail.status,
  });

  const employee = new Client();
  await employee.login('employee@smarthrm.local', 'Employee@12345');
  const permission = await employee.post('/api/permission-requests', {
    kind: 'late_arrival',
    request_date: '2026-12-16',
    minutes: 20,
    reason: 'named seat check',
  });
  const approvalId = permission.body?.approvalRequestId;
  const otherManager = new Client();
  const namedManager = new Client();
  await otherManager.login('finance.manager@smarthrm.local', 'Manager@12345');
  await namedManager.login('manager@smarthrm.local', 'Manager@12345');
  const otherInbox = await otherManager.get('/api/approvals/inbox');
  const otherIds = (otherInbox.body.items || []).map((item) => item.id);
  const otherDecide = approvalId
    ? await otherManager.post(`/api/approvals/${approvalId}/decide`, { decision: 'approve' })
    : { status: 0 };
  check(
    "another department's manager gets 403 and an empty inbox",
    otherDecide.status === 403 && !otherIds.includes(approvalId),
    { status: otherDecide.status, inbox: otherIds, approvalId, permission: permission.status },
  );
  const namedDecide = approvalId
    ? await namedManager.post(`/api/approvals/${approvalId}/decide`, { decision: 'approve' })
    : { status: 0 };
  check('the named one signs', namedDecide.status === 200, { status: namedDecide.status, body: namedDecide.body });

  const users = await owner.get('/api/users');
  const hrAccount = (users.body.items || []).find((item) => item.email === 'hr@smarthrm.local');
  const trimmed = (hrAccount?.pages || []).filter((key) => key !== 'employees');
  const saved = await owner.patch(`/api/users/${hrAccount.id}/pages`, { pages: trimmed });
  const hrAgain = new Client();
  await hrAgain.login('hr@smarthrm.local', 'Hr@12345');
  const plain = await hrAgain.get('/api/employees');
  const doubled = await hrAgain.get('/api//employees');
  check(
    'with a page unticked, both /api/employees and /api//employees are refused',
    saved.status === 200 && plain.status >= 400 && doubled.status >= 400,
    { saved: saved.status, plain: plain.status, doubled: doubled.status },
  );

  const colleagueA = new Client();
  const colleagueB = new Client();
  await colleagueA.login('colleague@smarthrm.local', 'Colleague@12345');
  await colleagueB.login('colleague@smarthrm.local', 'Colleague@12345');
  const passwordChanged = await colleagueA.post('/api/auth/change-password', {
    currentPassword: 'Colleague@12345',
    newPassword: 'Colleague@67890',
  });
  const afterPassword = await colleagueB.get('/api/auth/me');
  check('a second session gets 401 after a password change', passwordChanged.status === 200 && afterPassword.status === 401, {
    changed: passwordChanged.status,
    second: afterPassword.status,
  });

  const pinPerson = await owner.post('/api/employees', {
    first_name_ar: 'موظف',
    last_name_ar: 'جلسة',
    first_name_en: 'Session',
    last_name_en: 'Pin',
    department_id: department.id,
    branch_id: 1,
    hire_date: '2026-12-01',
    pin: '482915',
  });
  const pinCode = pinPerson.body?.code || pinPerson.body?.employeeCode;
  const pinFirst = new Client();
  await pinFirst.loginPin(pinCode, '482915');
  await pinFirst.post('/api/auth/pin', { current_pin: '482915', new_pin: '482916' });
  const pinA = new Client();
  const pinB = new Client();
  await pinA.loginPin(pinCode, '482916');
  await pinB.loginPin(pinCode, '482916');
  const pinChanged = await pinA.post('/api/auth/pin', { current_pin: '482916', new_pin: '482917' });
  const pinKept = await pinA.get('/api/auth/me');
  const pinSecond = await pinB.get('/api/auth/me');
  check(
    'a second session gets 401 after a PIN change',
    pinChanged.status === 200 && pinKept.status === 200 && pinSecond.status === 401,
    { changed: pinChanged.status, kept: pinKept.status, second: pinSecond.status, code: pinCode },
  );

  const resetPerson = await owner.post('/api/users', {
    employee_id: spare[2].id,
    email: 'session.reset@smarthrm.local',
    password: 'Reset@12345',
    role: 'hr_manager',
  });
  const resetA = new Client();
  const resetB = new Client();
  await resetA.login('session.reset@smarthrm.local', 'Reset@12345');
  await resetB.login('session.reset@smarthrm.local', 'Reset@12345');
  const reset = await owner.post(`/api/users/${resetPerson.body?.user?.id || resetPerson.body?.id}/reset-password`, {});
  const afterReset = await resetB.get('/api/auth/me');
  check('a second session gets 401 after a password reset', reset.status === 200 && afterReset.status === 401, {
    reset: reset.status,
    second: afterReset.status,
    created: resetPerson.status,
    id: resetPerson.body?.user?.id || resetPerson.body?.id,
  });

  const pinResetA = new Client();
  const pinResetB = new Client();
  await pinResetA.loginPin(pinCode, '482917');
  await pinResetB.loginPin(pinCode, '482917');
  const pinReset = await owner.post(`/api/employees/${pinPerson.body.id}/account/pin`, { pin: '482918' });
  const afterPinReset = await pinResetB.get('/api/auth/me');
  check('a second session gets 401 after a PIN reset', pinReset.status === 200 && afterPinReset.status === 401, {
    reset: pinReset.status,
    second: afterPinReset.status,
  });

  const offPerson = await owner.post('/api/employees', {
    first_name_ar: 'موظف',
    last_name_ar: 'ايقاف',
    first_name_en: 'Session',
    last_name_en: 'Off',
    department_id: department.id,
    branch_id: 1,
    hire_date: '2026-12-01',
    pin: '482919',
  });
  const offCode = offPerson.body?.code || offPerson.body?.employeeCode;
  const offFirst = new Client();
  await offFirst.loginPin(offCode, '482919');
  await offFirst.post('/api/auth/pin', { current_pin: '482919', new_pin: '482920' });
  const offA = new Client();
  const offB = new Client();
  await offA.loginPin(offCode, '482920');
  await offB.loginPin(offCode, '482920');
  const deactivated = await owner.post(`/api/employees/${offPerson.body.id}/account/active`, { is_active: false });
  const afterOff = await offB.get('/api/auth/me');
  check('a second session gets 401 after deactivation', deactivated.status === 200 && afterOff.status === 401, {
    deactivated: deactivated.status,
    second: afterOff.status,
  });

  const archivePerson = await owner.post('/api/employees', {
    first_name_ar: 'موظف',
    last_name_ar: 'ارشيف',
    first_name_en: 'Session',
    last_name_en: 'Archive',
    department_id: department.id,
    branch_id: 1,
    hire_date: '2026-12-01',
    pin: '482921',
  });
  const archiveCode = archivePerson.body?.code || archivePerson.body?.employeeCode;
  const archiveFirst = new Client();
  await archiveFirst.loginPin(archiveCode, '482921');
  await archiveFirst.post('/api/auth/pin', { current_pin: '482921', new_pin: '482922' });
  const archiveA = new Client();
  const archiveB = new Client();
  await archiveA.loginPin(archiveCode, '482922');
  await archiveB.loginPin(archiveCode, '482922');
  const archived = await owner.post(`/api/employees/${archivePerson.body.id}/archive`, { reason: 'session archive check' });
  const afterArchive = await archiveB.get('/api/auth/me');
  check('a second session gets 401 after archive', archived.status === 200 && afterArchive.status === 401, {
    archived: archived.status,
    second: afterArchive.status,
  });
} finally {
  server.kill();
}

console.log('');
console.log(`Result: ${passed} passed, ${failed} failed`);
if (failed) process.exitCode = 1;
