/**
 * The sign-in sheet HR hands out.
 *
 * One page, one line per active employee: code, name, username and a temporary
 * password that is different for every person, stored only as a hash, and forced
 * to change at first sign-in. Asking for the sheet again replaces the old one, so
 * a sheet left on a desk stops working.
 *
 * Run with: node tests/credentials-sheet.test.js
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const PORT = Number(process.env.TEST_PORT_CREDSHEET || 4262);
const BASE = `http://127.0.0.1:${PORT}`;
const DB_FILE = process.env.TEST_DB_CREDSHEET || path.join(ROOT, 'data', 'test-credential-sheet.sqlite');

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
}

async function main() {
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
    console.log('\n\x1b[1mEmployee sign-in sheet\x1b[0m');
    const owner = new Client();
    await owner.post('/api/auth/login', { email: 'admin@smarthrm.local', password: 'Admin@12345' });

    const sheet = await owner.post('/api/users/credential-sheet', {});
    const items = sheet.body?.items || [];
    check('the owner gets a sheet', sheet.status === 200 && items.length > 0, sheet.body);
    check(
      'every line carries a code, a name, a username and a password',
      items.every((row) => row.code && (row.nameAr || row.nameEn) && row.username && row.password),
      items.slice(0, 2),
    );
    check(
      'every password is different',
      new Set(items.map((row) => row.password)).size === items.length,
      items.length,
    );
    check(
      'and long enough to be worth something',
      items.every((row) => String(row.password).length >= 10),
      items.slice(0, 3).map((row) => String(row.password).length),
    );
    check(
      'no look-alike characters that get misread on paper',
      items.every((row) => !/[0O1lI]/.test(String(row.password))),
      items.slice(0, 3).map((row) => row.password),
    );

    // The password is stored as a hash, never in clear.
    const db = new DatabaseSync(DB_FILE);
    const first = items[0];
    const stored = db.prepare('SELECT password_hash, must_change_password FROM users WHERE lower(username) = lower(?) OR lower(email) = lower(?)').get(first.username, first.username);
    check('the password is not stored in clear text', stored && stored.password_hash !== first.password, stored);
    check('and the account is marked for a change at first sign-in', Number(stored?.must_change_password) === 1, stored);
    db.close();

    // A real sign-in with the printed password, and the app asks for a new one.
    const person = new Client();
    const login = await person.post('/api/auth/login', { email: first.username, password: first.password });
    check('the printed password signs the person in', login.status === 200, login.body);
    check('and the session says a new password is required', login.body?.user?.mustChangePassword === true, login.body?.user);
    const me = await person.get('/api/auth/me');
    check('the app is told the same thing on the next screen', me.body?.user?.mustChangePassword === true, me.body?.user);

    // Changing it is what clears the flag.
    const changed = await person.post('/api/auth/change-password', {
      currentPassword: first.password,
      newPassword: 'MyOwnPass123',
    });
    check('the person can set their own password', changed.status === 200, changed.body);
    check(
      'and the flag clears',
      (await person.get('/api/auth/me')).body?.user?.mustChangePassword === false,
      (await person.get('/api/auth/me')).body?.user,
    );
    const oldOne = new Client();
    check(
      'the temporary password stops working after the change',
      (await oldOne.post('/api/auth/login', { email: first.username, password: first.password })).status === 401,
    );

    // A second sheet replaces the first: the old lines stop working.
    const second = await owner.post('/api/users/credential-sheet', {});
    const secondItems = second.body?.items || [];
    const again = new Client();
    check(
      'a fresh sheet replaces the old passwords',
      (await again.post('/api/auth/login', { email: first.username, password: first.password })).status === 401,
    );
    const latest = secondItems.find((row) => row.username === first.username);
    const withLatest = new Client();
    const latestLogin = latest
      ? await withLatest.post('/api/auth/login', { email: latest.username, password: latest.password })
      : { status: 0, body: null };
    check('and the new line works', latestLogin.status === 200, { latest, status: latestLogin.status, body: latestLogin.body });

    // Nobody but the owner may pull a sheet of every password.
    const usersResp = await owner.get('/api/users');
    console.log('DEBUG users status', usersResp.status, JSON.stringify(Object.keys(usersResp.body || {})), JSON.stringify(usersResp.body).slice(0, 300));
    console.log('DEBUG first', JSON.stringify(first), 'secondItems', secondItems.length, JSON.stringify(secondItems[0]));
    const users = usersResp.body?.items || [];
    const hrRow = users.find((user) => user.role === 'hr_manager');
    check('the demo has an HR account to test with', Boolean(hrRow), users.map((user) => user.role));
    if (hrRow) {
      await owner.json('PATCH', `/api/users/${hrRow.id}`, { password: 'HrSheet@12345' });
      const hr = new Client();
      const hrLogin = await hr.post('/api/auth/login', { email: hrRow.email || hrRow.username, password: 'HrSheet@12345' });
      check('HR signs in', hrLogin.status === 200, hrLogin.body);
      check('HR cannot print the sheet', (await hr.post('/api/users/credential-sheet', {})).status === 403);
    }

    const employeeRow = users.find((user) => user.role === 'employee' && user.employeeId);
    if (employeeRow) {
      await owner.json('PATCH', `/api/users/${employeeRow.id}`, { password: 'EmpSheet@12345' });
      const employee = new Client();
      await employee.post('/api/auth/login', { email: employeeRow.email || employeeRow.username, password: 'EmpSheet@12345' });
      check('an employee cannot print the sheet', (await employee.post('/api/users/credential-sheet', {})).status === 403);
    }
  } finally {
    server.kill();
    await new Promise((resolve) => server.once('exit', resolve));
  }

  console.log(`\nResult: ${passed} passed, ${failed} failed\n`);
  process.exit(failed ? 1 : 0);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
