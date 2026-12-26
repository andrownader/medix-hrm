/**
 * Who is allowed to do what.
 *
 * The role/permission map is data, not code, so the owner can change it from a
 * screen. These checks prove three things: the owner reads and writes it, nobody
 * else can, and a restart does not quietly put back a permission he took away.
 *
 * Run with: node tests/access.test.js
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const PORT = Number(process.env.TEST_PORT_ACCESS || 4226);
const BASE = `http://127.0.0.1:${PORT}`;
const DB_FILE = process.env.TEST_DB_ACCESS || path.join(ROOT, 'data', 'test-access.sqlite');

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

function startServer() {
  const server = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(PORT), HRM_DB: DB_FILE },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  server.stdout.on('data', (chunk) => (log += chunk.toString()));
  server.stderr.on('data', (chunk) => (log += chunk.toString()));
  return { server, log: () => log };
}

async function stopServer(server) {
  server.kill();
  await new Promise((resolve) => server.once('exit', resolve));
}

async function main() {
  for (const suffix of ['', '-wal', '-shm']) {
    const file = `${DB_FILE}${suffix}`;
    if (fs.existsSync(file)) fs.rmSync(file);
  }
  let { server, log } = startServer();
  if (!(await waitForServer())) {
    console.error('Server did not start:\n', log());
    server.kill();
    process.exit(1);
  }

  try {
    console.log('\n\x1b[1mAccess matrix\x1b[0m');
    const owner = new Client();
    check(
      'the owner signs in',
      (await owner.post('/api/auth/login', { email: 'admin@smarthrm.local', password: 'Admin@12345' })).status === 200,
    );

    const matrix = await owner.get('/api/access/matrix');
    check('the owner reads the matrix', matrix.status === 200, matrix.body);
    const roles = matrix.body.roles || [];
    const permissions = matrix.body.permissions || [];
    check('every role is in it', ['super_admin', 'hr_manager', 'finance_manager', 'accountant', 'department_manager', 'employee']
      .every((key) => roles.some((role) => role.key === key)), roles.map((role) => role.key));
    check('every permission is in it', permissions.length >= 30, permissions.length);
    check('each permission is named in Arabic', permissions.every((perm) => Boolean(perm.nameAr) && Boolean(perm.nameEn)));
    const hrRole = roles.find((role) => role.key === 'hr_manager');
    check('HR starts with attendance and no payroll', hrRole.permissions.includes('attendance.manage') && !hrRole.permissions.includes('payroll.view'), hrRole.permissions);

    // An HR account to prove the edit reaches a real request.
    const users = await owner.get('/api/users');
    const hrRow = (users.body.items || []).find((user) => user.role === 'hr_manager');
    check('the HR account exists', Boolean(hrRow));
    await owner.patch(`/api/users/${hrRow.id}`, { password: 'HrAccess@12345' });
    const hr = new Client();
    check('HR signs in', (await hr.post('/api/auth/login', { email: hrRow.email, password: 'HrAccess@12345' })).status === 200);
    check('HR cannot read the matrix', (await hr.get('/api/access/matrix')).status === 403);
    check('HR cannot change a role', (await hr.put('/api/access/roles/employee', { permissions: ['payroll.view'] })).status === 403);
    check('HR cannot open payroll', (await hr.get('/api/payroll/runs')).status === 403);

    // Give HR payroll.view, and the very next request must pass.
    const granted = await owner.put('/api/access/roles/hr_manager', {
      permissions: [...hrRole.permissions, 'payroll.view'],
    });
    check('the owner grants payroll to HR', granted.status === 200 && granted.body.permissions.includes('payroll.view'), granted.body);
    check('the grant shows as added', (granted.body.added || []).includes('payroll.view'), granted.body.added);
    check('HR now opens payroll', (await hr.get('/api/payroll/runs')).status === 200);

    // Take it back: the same session loses it without signing in again.
    const revoked = await owner.put('/api/access/roles/hr_manager', { permissions: hrRole.permissions });
    check('the owner takes it back', revoked.status === 200 && !revoked.body.permissions.includes('payroll.view'), revoked.body);
    check('HR is refused again', (await hr.get('/api/payroll/runs')).status === 403);

    check('an unknown permission is refused', (await owner.put('/api/access/roles/employee', { permissions: ['payroll.view', 'nonsense.key'] })).status === 400);
    check('an empty role is refused', (await owner.put('/api/access/roles/employee', { permissions: [] })).status === 400);
    check('an unknown role is refused', (await owner.put('/api/access/roles/ghost', { permissions: ['payroll.view'] })).status === 404);
    check('the owner role cannot be emptied', (await owner.put('/api/access/roles/super_admin', { permissions: ['payroll.view'] })).status === 400);

    // A restart must not put the permission back.
    await owner.put('/api/access/roles/hr_manager', { permissions: [...hrRole.permissions, 'payroll.view'] });
    await stopServer(server);
    ({ server, log } = startServer());
    if (!(await waitForServer())) {
      console.error('Server did not come back:\n', log());
      process.exit(1);
    }
    const ownerAgain = new Client();
    check(
      'the owner signs in again',
      (await ownerAgain.post('/api/auth/login', { email: 'admin@smarthrm.local', password: 'Admin@12345' })).status === 200,
    );
    const afterRestart = await ownerAgain.get('/api/access/matrix');
    const hrAfter = (afterRestart.body.roles || []).find((role) => role.key === 'hr_manager');
    check('the grant survives a restart', hrAfter.permissions.includes('payroll.view'), hrAfter.permissions);
    const employeeAfter = (afterRestart.body.roles || []).find((role) => role.key === 'employee');
    check('and untouched roles keep their defaults', employeeAfter.permissions.includes('leaves.request'), employeeAfter.permissions);
  } finally {
    await stopServer(server);
  }

  console.log(`\nResult: ${passed} passed, ${failed} failed`);
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
