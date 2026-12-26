/**
 * Resetting a password for an email login.
 *
 * An employee's PIN can be re-issued from the employee card; an email account
 * (the owner, the finance manager, the accounts manager, HR) had no way back in
 * once the password was forgotten. This guards the path: a one-time temporary
 * password, shown once, never stored in the clear, and a forced change at the
 * next sign-in so the temporary one cannot quietly become permanent.
 *
 * Run with: node tests/password-reset.test.js
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const PORT = Number(process.env.TEST_PORT_PWRESET || 4203);
const BASE = `http://127.0.0.1:${PORT}`;
const DB_FILE = process.env.TEST_DB_PWRESET || path.join(ROOT, 'data', 'test-password-reset.sqlite');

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
    const owner = new Client();
    check('the owner signs in', (await owner.post('/api/auth/login', {
      email: 'admin@smarthrm.local',
      password: 'Admin@12345',
    })).status === 200);

    const users = await owner.get('/api/users');
    // An account that signs in with an email, which is the kind that had no way
    // back in once its password was forgotten.
    const taha = (users.body.items || []).find((row) => row.email === 'finance.manager@smarthrm.local');
    check('the finance account is there', Boolean(taha), (users.body.items || []).map((r) => r.email));

    console.log('\n\x1b[1mThe owner resets it\x1b[0m');
    const reset = await owner.post(`/api/users/${taha.id}/reset-password`, {});
    check('the reset answers', reset.status === 200, reset.body);
    const temp = reset.body?.password;
    check('it hands back a temporary password', typeof temp === 'string' && temp.length >= 8, reset.body);
    check('it says the person must change it', reset.body?.mustChangePassword === true, reset.body);
    check('the temporary password has no look-alike characters', /^[a-hj-km-np-zA-HJ-NP-Z2-9]+$/.test(temp || ''), temp);
    check('it names the account it belongs to', reset.body?.email === 'finance.manager@smarthrm.local', reset.body);

    console.log('\n\x1b[1mHe gets in with it, and is made to change it\x1b[0m');
    const tahaClient = new Client();
    const signIn = await tahaClient.post('/api/auth/login', { email: 'finance.manager@smarthrm.local', password: temp });
    check('the temporary password signs in', signIn.status === 200, signIn.body);
    check('the session is flagged for a password change', signIn.body?.user?.mustChangePassword === true, signIn.body?.user);
    const oldPassword = await new Client().post('/api/auth/login', {
      email: 'finance.manager@smarthrm.local',
      password: 'Manager@12345',
    });
    check('the old password no longer works', oldPassword.status === 401, oldPassword.body);

    const changed = await tahaClient.post('/api/auth/change-password', {
      currentPassword: temp,
      newPassword: 'Taha@2026new',
    });
    check('he sets his own password', changed.status === 200, changed.body);
    const afterChange = await new Client().post('/api/auth/login', {
      email: 'finance.manager@smarthrm.local',
      password: 'Taha@2026new',
    });
    check('the new password signs in', afterChange.status === 200, afterChange.body);
    check('and the flag is cleared', afterChange.body?.user?.mustChangePassword === false, afterChange.body?.user);

    console.log('\n\x1b[1mWhat must be refused\x1b[0m');
    const again = await owner.post(`/api/users/${taha.id}/reset-password`, {});
    check('a second reset makes a different password', again.body?.password !== temp, { first: temp, second: again.body?.password });

    const hr = new Client();
    check('HR signs in', (await hr.post('/api/auth/login', { email: 'hr@smarthrm.local', password: 'Hr@12345' })).status === 200);
    const hrReset = await hr.post(`/api/users/${taha.id}/reset-password`, {});
    check('HR cannot reset a password', hrReset.status === 403, hrReset.body);

    const manager = new Client();
    check('the manager signs in', (await manager.post('/api/auth/login', {
      email: 'manager@smarthrm.local',
      password: 'Manager@12345',
    })).status === 200);
    const managerReset = await manager.post(`/api/users/${taha.id}/reset-password`, {});
    check('a manager cannot reset a password', managerReset.status === 403, managerReset.body);

    const missing = await owner.post('/api/users/999999/reset-password', {});
    check('an unknown account is a 404', missing.status === 404, missing.body);

    console.log('\n\x1b[1mThe reset is on the record\x1b[0m');
    const audit = await owner.get('/api/audit?limit=100');
    const rows = (audit.body.items || []).filter((row) => row.action === 'account.password.reset');
    check('each reset is audited', rows.length >= 2, rows.length);
    check('and the audit row does not contain the password', !JSON.stringify(rows).includes(temp), 'password leaked into audit');

    const usersAfter = await owner.get('/api/users');
    check(
      'the account itself is untouched',
      (usersAfter.body.items || []).find((row) => row.id === taha.id)?.isActive === true,
      (usersAfter.body.items || []).find((row) => row.id === taha.id),
    );

    console.log('\n\x1b[1mThe screen offers it\x1b[0m');
    const settings = fs.readFileSync(path.join(ROOT, 'public', 'js', 'views', 'settings.js'), 'utf8');
    const api = fs.readFileSync(path.join(ROOT, 'public', 'js', 'api.js'), 'utf8');
    check('the users table has a reset button', settings.includes("t('set.resetPassword')"), 'no button');
    check('it calls the reset endpoint', settings.includes('api.resetUserPassword('), 'no call');
    check('the client method exists', api.includes('resetUserPassword:'), 'missing client method');
    check('the temporary password is shown once in a printable slip', settings.includes('showPasswordSlip'), 'no slip');
    check('it asks before resetting', settings.includes('confirmDialog({'), 'no confirm');
  } finally {
    server.kill();
  }

  console.log('\n' + '─'.repeat(52));
  console.log(`\x1b[1mResult:\x1b[0m ${passed} passed, ${failed} failed`);
  if (failed) {
    console.error('\x1b[31mSome checks failed.\x1b[0m');
    process.exit(1);
  }
  console.log('\x1b[32mPassword reset works, once, and forces a change.\x1b[0m');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
