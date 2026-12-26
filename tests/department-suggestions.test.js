/**
 * The suggested units row: the two administrative suggestions are offered, and
 * a suggestion whose department already exists is marked as added instead of
 * letting a second «الإدارة» or a second «حسابات» be created.
 *
 * Run with: node tests/department-suggestions.test.js
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const PORT = Number(process.env.TEST_PORT_DEPT || 4195);
const BASE = `http://127.0.0.1:${PORT}`;
const DB_FILE = process.env.TEST_DB_DEPT || path.join(ROOT, 'data', 'test-departments.sqlite');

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
    console.log('\n\x1b[1mSuggested units\x1b[0m');
    const admin = new Client();
    check('admin signs in', (await admin.post('/api/auth/login', {
      email: 'admin@smarthrm.local',
      password: 'Admin@12345',
    })).status === 200);

    // The real company already has الإدارة and الحسابات, so the test recreates
    // that state first and then checks what the row does with it.
    await admin.post('/api/departments', { name_ar: 'الإدارة', name_en: 'Administration' });
    await admin.post('/api/departments', { name_ar: 'الحسابات', name_en: 'Accounts' });

    const suggestions = (await admin.get('/api/departments/suggestions')).body.items || [];
    const adminUnit = suggestions.find((unit) => unit.nameAr === 'إداريين');
    const accountsUnit = suggestions.find((unit) => unit.nameAr === 'حسابات');
    check('the administrative unit is suggested', Boolean(adminUnit), suggestions.map((u) => u.nameAr));
    check('the accounts unit is suggested', Boolean(accountsUnit), suggestions.map((u) => u.nameAr));
    check('the administrative unit is marked as already added', adminUnit?.exists === true, adminUnit);
    check('the accounts unit is marked as already added', accountsUnit?.exists === true, accountsUnit);
    check('a unit that does not exist is offered for adding',
      suggestions.some((unit) => unit.exists === false), suggestions.map((u) => [u.nameAr, u.exists]));

    const duplicateAr = await admin.post('/api/departments', { name_ar: 'إداريين', name_en: 'Administration' });
    check('pressing the administrative suggestion would be refused as a duplicate',
      duplicateAr.status === 409, duplicateAr.body);
    const duplicateEn = await admin.post('/api/departments', { name_ar: 'حسابات', name_en: 'Accounts' });
    check('pressing the accounts suggestion would be refused as a duplicate',
      duplicateEn.status === 409, duplicateEn.body);

    const fresh = suggestions.find((unit) => unit.exists === false);
    const added = await admin.post('/api/departments', { name_ar: fresh.nameAr, name_en: fresh.nameEn });
    check('a fresh suggestion can be added', added.status === 200, added.body);
    const after = (await admin.get('/api/departments/suggestions')).body.items || [];
    check('it is then marked as already added',
      after.find((unit) => unit.nameAr === fresh.nameAr)?.exists === true, after);
    const again = await admin.post('/api/departments', { name_ar: fresh.nameAr, name_en: fresh.nameEn });
    check('adding it a second time is refused', again.status === 409, again.body);
  } finally {
    server.kill();
  }

  console.log('\n' + '─'.repeat(52));
  console.log(`\x1b[1mResult:\x1b[0m ${passed} passed, ${failed} failed`);
  if (failed) {
    console.error('\x1b[31mSome checks failed.\x1b[0m');
    process.exit(1);
  }
  console.log('\x1b[32mSuggestions behave.\x1b[0m');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
