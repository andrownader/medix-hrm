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
  const created = await hr.post('/api/employees', {
    first_name_ar: 'موظف',
    last_name_ar: 'دور',
    first_name_en: 'Role',
    last_name_en: 'Sample',
    department_id: department.id,
    branch_id: 1,
    hire_date: '2026-12-01',
    role: 'super_admin',
    pin: '482915',
  });
  const account = created.body?.id ? await hr.get(`/api/employees/${created.body.id}/account`) : { body: {} };
  check('HR sending a role gets an employee', account.body?.account?.role === 'employee', {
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

  const taha = await owner.post('/api/users', {
    username: 'mr.taha',
    password: 'Taha@12345',
    role: 'finance_manager',
  });
  const ramy = await owner.post('/api/users', {
    username: 'dr.ramy',
    password: 'Ramy@12345',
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

  const runCreated = await owner.post('/api/payroll/runs', { year: 2026, month: 12 });
  const runId = runCreated.body?.run?.id;
  if (runId) await owner.post(`/api/payroll/runs/${runId}/approve`, {});
  const detail = runId ? await owner.get(`/api/payroll/runs/${runId}`) : { body: {} };
  const lineId = (detail.body.lines || [])[0]?.id;

  const tahaClient = new Client();
  const ramyClient = new Client();
  const namedOwnerClient = new Client();
  await tahaClient.login('mr.taha', 'Taha@12345');
  await ramyClient.login('dr.ramy', 'Ramy@12345');
  await namedOwnerClient.login('andrownader@gmail.com', 'Owner@12345');
  const tahaPrint = lineId ? await tahaClient.file(`/api/payslips/${lineId}/pdf`) : { status: 0 };
  const ramyPrint = lineId ? await ramyClient.file(`/api/payslips/${lineId}/pdf`) : { status: 0 };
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
    email: 'dr.ramy',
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
} finally {
  server.kill();
}

console.log('');
console.log(`Result: ${passed} passed, ${failed} failed`);
if (failed) process.exitCode = 1;
