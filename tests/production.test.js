/**
 * Production-mode test: a real install that starts empty.
 *
 *   node tests/production.test.js
 *
 * Verifies the first-run setup screen's API, that no demo account or demo
 * password exists, that production cookies are secure, and that the backup
 * script produces a restorable copy.
 */
import { spawn } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const PORT = Number(process.env.TEST_PORT_PROD || 4198);
const BASE = `http://127.0.0.1:${PORT}`;
const DATA_DIR = path.join(ROOT, 'data', 'prod-test');
const DB_FILE = path.join(DATA_DIR, 'hrm.sqlite');

let passed = 0;
let failed = 0;
const failures = [];

function check(name, condition, detail) {
  if (condition) {
    passed += 1;
    console.log(`  \x1b[32m✓\x1b[0m ${name}`);
  } else {
    failed += 1;
    failures.push({ name, detail });
    console.log(`  \x1b[31m✗\x1b[0m ${name}${detail ? ` — ${JSON.stringify(detail)}` : ''}`);
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitForServer(timeout = 15000) {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    try {
      const response = await fetch(`${BASE}/api/health`);
      if (response.ok) return true;
    } catch {
      /* retry */
    }
    await sleep(150);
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
    for (const raw of response.headers.getSetCookie?.() || []) {
      const pair = raw.split(';')[0];
      if (pair.startsWith('hrm_session=')) {
        this.cookie = pair;
        this.lastSetCookie = raw;
      }
    }
    const text = await response.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = { raw: text };
    }
    return { status: response.status, body: json, headers: response.headers };
  }

  get(url) {
    return this.request('GET', url);
  }

  post(url, body = {}) {
    return this.request('POST', url, body);
  }
}

async function main() {
  fs.rmSync(DATA_DIR, { recursive: true, force: true });
  fs.mkdirSync(DATA_DIR, { recursive: true });

  const server = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env: {
      ...process.env,
      NODE_ENV: 'production',
      PORT: String(PORT),
      HRM_DB: DB_FILE,
      HRM_DEMO: '0',
      COOKIE_SECURE: '1',
      SESSION_SECRET: 'test-secret-that-is-long-enough-for-production-use-1234',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  server.stdout.on('data', (chunk) => {
    log += chunk.toString();
  });
  server.stderr.on('data', (chunk) => {
    log += chunk.toString();
  });
  let running = server;

  if (!(await waitForServer())) {
    console.error('Server did not start:\n', log);
    server.kill();
    process.exit(1);
  }

  const client = new Client();
  const admin = { email: 'owner@company.example', password: 'Nile-HRM-2026!x' };

  try {
    console.log('\n\x1b[1mFresh production install\x1b[0m');
    const status = await client.get('/api/setup/status');
    check('setup is required on a fresh database', status.status === 200 && status.body.required === true, status.body);
    check('no demo install is reported', status.body.demoInstall === false);

    const blocked = await client.get('/api/dashboard');
    check('other endpoints are closed before setup', blocked.status === 409 && blocked.body.error.code === 'setup_required', blocked.body);

    const demoLoginBeforeSetup = await client.post('/api/auth/login', {
      email: 'employee@smarthrm.local',
      password: 'Employee@12345',
    });
    check(
      'nothing can sign in before setup',
      demoLoginBeforeSetup.status === 409 && demoLoginBeforeSetup.body.error.code === 'setup_required',
      demoLoginBeforeSetup.body,
    );

    console.log('\n\x1b[1mSetup validation\x1b[0m');
    const shortPassword = await client.post('/api/setup', {
      companyNameAr: 'شركة النيل للتقنية',
      fullName: 'أحمد النادي',
      email: admin.email,
      password: 'short1',
    });
    check('a weak password is refused', shortPassword.status === 400, shortPassword.body);

    const demoPassword = await client.post('/api/setup', {
      companyNameAr: 'شركة النيل للتقنية',
      fullName: 'أحمد النادي',
      email: admin.email,
      password: 'Admin@12345',
    });
    check('a shipped demo password is refused', demoPassword.status === 400, demoPassword.body);

    const badEmail = await client.post('/api/setup', {
      companyNameAr: 'شركة النيل للتقنية',
      fullName: 'أحمد النادي',
      email: 'not-an-email',
      password: admin.password,
    });
    check('an invalid email is refused', badEmail.status === 400, badEmail.body);

    console.log('\n\x1b[1mCreating the admin account\x1b[0m');
    const created = await client.post('/api/setup', {
      companyNameAr: 'شركة النيل للتقنية',
      companyNameEn: 'Nile Technology',
      fullName: 'أحمد النادي',
      email: admin.email,
      password: admin.password,
      timezone: 'Africa/Cairo',
    });
    check('setup succeeds', created.status === 200, created.body);
    check('the account is a super admin', created.body.user?.role === 'super_admin');
    check('the session cookie is HttpOnly', /HttpOnly/i.test(client.lastSetCookie || ''));
    check('the session cookie is Secure in production', /Secure/i.test(client.lastSetCookie || ''));

    const again = await new Client().post('/api/setup', {
      companyNameAr: 'شركة أخرى',
      fullName: 'شخص آخر',
      email: 'second@company.example',
      password: 'Another-Pass-2026',
    });
    check('setup cannot run twice', again.status === 409, again.body);

    console.log('\n\x1b[1mThe new install works\x1b[0m');
    const dashboard = await client.get('/api/dashboard');
    check('dashboard is reachable after setup', dashboard.status === 200, dashboard.body);
    check('the install starts with one employee (the admin)', dashboard.body.kpis?.totalEmployees === 1, dashboard.body.kpis);

    const employees = await client.get('/api/employees');
    check('the employee directory holds only the admin', employees.status === 200 && employees.body.total === 1, employees.body);

    const meta = await client.get('/api/meta');
    check('company name is the one entered at setup', meta.body.company?.nameAr === 'شركة النيل للتقنية');
    check('a default shift exists for attendance', meta.body.shifts.length >= 1);
    check('leave types are seeded', meta.body.leaveTypes.length >= 3);

    const settings = await client.get('/api/settings');
    check('settings are readable by the new admin', settings.status === 200);

    const relogin = await new Client().post('/api/auth/login', admin);
    check('the new admin can sign in again', relogin.status === 200 && relogin.body.user.role === 'super_admin', relogin.body);

    const wrongPassword = await new Client().post('/api/auth/login', { email: admin.email, password: 'wrong-password-1' });
    check('a wrong password is refused', wrongPassword.status === 401);

    const demoLogin = await new Client().post('/api/auth/login', {
      email: 'employee@smarthrm.local',
      password: 'Employee@12345',
    });
    check('demo accounts do not exist in production', demoLogin.status === 401, demoLogin.body);

    const afterSetup = await new Client().get('/api/setup/status');
    check('setup is closed once an admin exists', afterSetup.body.required === false);

    console.log('\n\x1b[1mSession storage and backups\x1b[0m');
    const db = new DatabaseSync(DB_FILE);
    const rawToken = (client.cookie || '').split('=')[1];
    const { createHash } = await import('node:crypto');
    const expectedHash = createHash('sha256')
      .update(`test-secret-that-is-long-enough-for-production-use-1234:${rawToken}`)
      .digest('hex');
    const session = db.prepare('SELECT token_hash FROM sessions WHERE token_hash = ?').get(expectedHash);
    const rawStored = db.prepare('SELECT COUNT(*) AS c FROM sessions WHERE token_hash = ?').get(rawToken);
    check('session tokens are stored as a hash, not raw', Number(rawStored.c) === 0);
    check('the stored hash is peppered with the server secret', Boolean(session), { expectedHash: expectedHash.slice(0, 12) });
    db.close();

    const backup = spawn(process.execPath, ['deploy/backup.mjs', '--keep', '5'], {
      cwd: ROOT,
      env: { ...process.env, HRM_DB: DB_FILE },
      stdio: 'pipe',
    });
    let backupOut = '';
    backup.stdout.on('data', (chunk) => {
      backupOut += chunk.toString();
    });
    await new Promise((resolve) => backup.on('close', resolve));
    check('the backup script reports success', /تم إنشاء نسخة احتياطية/.test(backupOut), backupOut.slice(0, 200));

    const backupDir = path.join(DATA_DIR, 'backups');
    const files = fs.existsSync(backupDir) ? fs.readdirSync(backupDir).filter((f) => f.endsWith('.sqlite')) : [];
    check('a backup file exists', files.length === 1, files);

    if (files.length) {
      const copy = new DatabaseSync(path.join(backupDir, files[0]));
      const count = copy.prepare('SELECT COUNT(*) AS c FROM employees').get();
      const users = copy.prepare('SELECT COUNT(*) AS c FROM users').get();
      copy.close();
      check('the backup opens and holds the data', Number(count.c) === 1 && Number(users.c) === 1, { count, users });
    }
    /* ------------------- Railway-style operations ------------------- */
    console.log('\n\x1b[1mBrowser backup and restore (platform without a shell)\x1b[0m');

    const backupDownload = await fetch(`${BASE}/api/admin/backup`, { headers: { cookie: client.cookie } });
    const backupBytes = new Uint8Array(await backupDownload.arrayBuffer());
    const magic = new TextDecoder().decode(backupBytes.slice(0, 15));
    check('the owner can download a backup from the browser', backupDownload.status === 200, backupDownload.status);
    check('the download is a real SQLite database', magic === 'SQLite format 3', magic);

    const anonymousBackup = await fetch(`${BASE}/api/admin/backup`);
    check('an anonymous visitor cannot download the database', anonymousBackup.status === 401);

    const noConfirm = await fetch(`${BASE}/api/admin/restore`, {
      method: 'POST',
      headers: { cookie: client.cookie, 'content-type': 'application/octet-stream' },
      body: backupBytes,
    });
    check('restore refuses to run without an explicit confirmation', noConfirm.status === 400, noConfirm.status);

    const junk = await fetch(`${BASE}/api/admin/restore`, {
      method: 'POST',
      headers: { cookie: client.cookie, 'content-type': 'application/octet-stream', 'x-confirm-restore': 'RESTORE' },
      body: new TextEncoder().encode('this is not a database'),
    });
    check('a file that is not a database is rejected', junk.status === 400, junk.status);

    const staged = await fetch(`${BASE}/api/admin/restore`, {
      method: 'POST',
      headers: { cookie: client.cookie, 'content-type': 'application/octet-stream', 'x-confirm-restore': 'RESTORE' },
      body: backupBytes,
    });
    const stagedBody = await staged.json();
    check('a valid backup is staged', staged.status === 200 && stagedBody.staged === true, stagedBody);
    check('the response says a restart is required', stagedBody.restartRequired === true);

    const stagedStatus = await client.get('/api/admin/restore');
    check('the staged backup can be inspected before restarting', stagedStatus.body.staged === true && stagedStatus.body.employees === 1, stagedStatus.body);

    /* ------------------- cold start and restart -------------------- */
    console.log('\n\x1b[1mCold start, restart and the staged restore\x1b[0m');
    running.kill('SIGTERM');
    await sleep(600);

    const startedAt = Date.now();
    running = spawn(process.execPath, ['server.js'], {
      cwd: ROOT,
      env: {
        ...process.env,
        NODE_ENV: 'production',
        PORT: String(PORT),
        HRM_DB: DB_FILE,
        HRM_DEMO: '0',
        COOKIE_SECURE: '1',
        SESSION_SECRET: 'test-secret-that-is-long-enough-for-production-use-1234',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let restartLog = '';
    running.stdout.on('data', (chunk) => {
      restartLog += chunk.toString();
    });
    running.stderr.on('data', (chunk) => {
      restartLog += chunk.toString();
    });

    const up = await waitForServer();
    const coldMs = Date.now() - startedAt;
    check('the server comes back up (cold start)', up === true);
    check('cold start is fast enough for a sleeping free tier', coldMs < 6000, { coldMs });
    console.log(`      cold start: ${coldMs} ms`);

    check('the staged restore is applied at boot', /staged restore applied|restored from a staged backup/.test(restartLog), restartLog.slice(-200));

    const afterRestart = await client.get('/api/dashboard');
    check('the session survives a restart (nothing breaks on wake)', afterRestart.status === 200, afterRestart.body);
    check('data is intact after the restore', afterRestart.body.kpis?.totalEmployees === 1, afterRestart.body.kpis);
  } catch (error) {
    failed += 1;
    failures.push({ name: 'uncaught error', detail: error.message });
    console.error('\n\x1b[31mUncaught error:\x1b[0m', error);
  } finally {
    running.kill('SIGTERM');
    await sleep(300);
  }

  console.log(`\n${'─'.repeat(52)}`);
  console.log(`\x1b[1mResult:\x1b[0m ${passed} passed, ${failed} failed`);
  if (failed) {
    for (const failure of failures) console.log(` - ${failure.name}: ${JSON.stringify(failure.detail)}`);
    if (log.trim()) console.log('\nServer log:\n', log.slice(-2000));
    process.exit(1);
  }
  console.log('\x1b[32mAll production checks passed.\x1b[0m');
  process.exit(0);
}

main();
