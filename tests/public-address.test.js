/**
 * Search, sign-in and new-account passwords for a public address.
 *
 * Run with: node tests/public-address.test.js
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const PORT = 4313;
const BASE = `http://127.0.0.1:${PORT}`;
const DB_FILE = path.join(ROOT, 'data', 'test-public-address.sqlite');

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
  env: {
    ...process.env,
    PORT: String(PORT),
    HRM_DB: DB_FILE,
    HRM_DEMO: '1',
    HRM_RANDOM_TEMP_PASSWORDS: '1',
  },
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
  await owner.login('admin@smarthrm.local', 'Admin@12345');
  const departments = await owner.get('/api/departments');
  const department = (departments.body.items || [])[0];

  const longName = 'عبدالرحمنمحمدعليحسنالشافعيالمحمدي';
  const roster = await owner.post('/api/employees/roster', {
    department_id: department.id,
    rows: [
      { name_ar: longName, name_en: 'Long Arabic Sample', account: '200000000001' },
      { name_ar: 'موظف كلمة سر أولى', name_en: 'Password Sample One', account: '200000000002' },
      { name_ar: 'موظف كلمة سر ثانية', name_en: 'Password Sample Two', account: '200000000003' },
    ],
  });

  const found = await owner.get(`/api/employees?search=${encodeURIComponent(longName)}`);
  check('a long Arabic name is found', found.body.total === 1, found.body);

  const sample = await owner.get('/api/employees?pageSize=5');
  const latin = (sample.body.items || []).find((row) => /[A-Za-z]{3,}/.test(row.nameEn || row.firstNameEn || ''));
  const needle = String(latin?.nameEn || latin?.firstNameEn || 'Ahmed').split(' ')[0];
  const upper = await owner.get(`/api/employees?search=${encodeURIComponent(needle.toUpperCase())}`);
  const lower = await owner.get(`/api/employees?search=${encodeURIComponent(needle.toLowerCase())}`);
  check('latin search ignores case', upper.body.total === lower.body.total, {
    needle,
    upper: upper.body.total,
    lower: lower.body.total,
  });

  const created = roster.body?.created || [];
  const passwords = created.map((row) => row.password);
  const first = created[0];
  const old = first ? await new Client().login(first.username, '12345') : { status: 0 };
  check('12345 signs nobody new in', old.status === 401, { status: old.status, roster: roster.status });
  check('each new account gets its own password', passwords.length > 1 && new Set(passwords).size === passwords.length, {
    count: passwords.length,
  });

  const login = first?.password ? await new Client().login(first.username, first.password) : { status: 0, body: {} };
  check(
    'the temporary password signs in and must be changed',
    login.body?.user?.mustChangePassword === true,
    { status: login.status, mustChangePassword: login.body?.user?.mustChangePassword },
  );
} finally {
  server.kill();
}

console.log('');
console.log(`Result: ${passed} passed, ${failed} failed`);
if (failed) process.exitCode = 1;
