/**
 * Deleting an account that was created by mistake.
 *
 * The rule the endpoint keeps: an account that has done anything keeps its
 * history, so it is deactivated and never deleted; an account that never acted
 * can be removed, and its sessions with it.
 *
 * Run with: node tests/account-delete.test.js
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const PORT = Number(process.env.TEST_PORT_ACCDEL || 4263);
const BASE = `http://127.0.0.1:${PORT}`;
const DB_FILE = process.env.TEST_DB_ACCDEL || path.join(ROOT, 'data', 'test-account-delete.sqlite');

let passed = 0;
let failed = 0;
function check(name, condition, detail) {
  if (condition) {
    passed += 1;
    console.log(`  \x1b[32m✓\x1b[0m ${name}`);
  } else {
    failed += 1;
    console.log(`  \x1b[31m✗\x1b[0m ${name}${detail !== undefined ? ` — ${JSON.stringify(detail).slice(0, 300)}` : ''}`);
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

  patch(url, body = {}) {
    return this.json('PATCH', url, body);
  }

  delete(url) {
    return this.json('DELETE', url);
  }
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
    console.log('\n\x1b[1mAccounts: delete a mistake, keep the history\x1b[0m');
    const owner = new Client();
    check(
      'the owner signs in',
      (await owner.post('/api/auth/login', { email: 'admin@smarthrm.local', password: 'Admin@12345' })).status === 200,
    );

    const nobody = await owner.post('/api/users', { username: 'nobody.behind', password: 'Temp@12345', role: 'hr_manager' });
    check('a manager account with no employee behind it is refused', nobody.status === 400, nobody.body);
    const made = await owner.post('/api/users', {
      username: 'temp.delete.me',
      password: 'Temp@12345',
      role: 'owner',
    });
    check('a temporary account is created', made.status === 200, made.body);
    const userId = made.body.user.id;

    const temp = new Client();
    check(
      'it signs in',
      (await temp.post('/api/auth/login', { email: 'temp.delete.me', password: 'Temp@12345' })).status === 200,
    );
    check('and its session works', (await temp.get('/api/dashboard')).status === 200);

    const whileActive = await owner.delete(`/api/users/${userId}`);
    check('an account that is still switched on is not deleted', whileActive.status === 409, whileActive.body);

    await owner.patch(`/api/users/${userId}`, { is_active: false });
    check('switched off, its session is refused', (await temp.get('/api/dashboard')).status === 401);

    const removed = await owner.delete(`/api/users/${userId}`);
    check('the account is deleted', removed.status === 200 && removed.body.deleted === userId, removed.body);
    const users = (await owner.get('/api/users')).body.items || [];
    check('and it is gone from the list', !users.some((user) => Number(user.id) === Number(userId)));
    const loginAgain = await new Client().post('/api/auth/login', { email: 'temp.delete.me', password: 'Temp@12345' });
    check('it cannot sign in any more', loginAgain.status === 401, loginAgain.status);

    // An account that has acted keeps its history: the audit log has to keep
    // naming who did what.
    const worked = (await owner.get('/api/users')).body.items.find((user) => user.role === 'employee');
    await owner.patch(`/api/users/${worked.id}`, { password: 'Worked@12345' });
    const worker = new Client();
    await worker.post('/api/auth/login', { email: worked.email, password: 'Worked@12345' });
    // Something that lands in the audit log: a loan request. A sign-in does not.
    const acted = await worker.post('/api/loans', { amount: 1000, months: 4, reason: 'اختبار' });
    check('the employee does something recorded', acted.status === 200, acted.body);
    await owner.patch(`/api/users/${worked.id}`, { is_active: false });
    const kept = await owner.delete(`/api/users/${worked.id}`);
    check('an account that acted is refused deletion', kept.status === 409, kept.body);
    const still = (await owner.get('/api/users')).body.items || [];
    check('and it stays, switched off', still.some((user) => Number(user.id) === Number(worked.id)));
  } finally {
    server.kill();
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed) process.exitCode = 1;
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
