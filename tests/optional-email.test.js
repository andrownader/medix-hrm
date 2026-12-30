/**
 * A person does not need an email to exist or to sign in.
 *
 * The owner does not have addresses for everyone he hires, and the login is the
 * username. This boots the real server on a fresh database and checks the whole
 * path: an employee with no address, an account with no address, a sign-in by
 * username, and an import sheet with two people who both have none.
 *
 * Run with: node tests/optional-email.test.js
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { previewRows } from '../src/imports.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const PORT = Number(process.env.TEST_PORT_EMAIL || 4261);
const BASE = `http://127.0.0.1:${PORT}`;
const DB_FILE = process.env.TEST_DB_EMAIL || path.join(ROOT, 'data', 'test-optional-email.sqlite');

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
}

async function main() {
  for (const suffix of ['', '-wal', '-shm']) {
    if (fs.existsSync(DB_FILE + suffix)) fs.rmSync(DB_FILE + suffix);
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
    console.log('\n\x1b[1mA person with no email\x1b[0m');
    const owner = new Client();
    await owner.post('/api/auth/login', { email: 'admin@smarthrm.local', password: 'Admin@12345' });

    const branches = await owner.get('/api/branches');
    const departments = await owner.get('/api/departments');
    const branchId = (branches.body.branches || branches.body.items || [])[0]?.id;
    const departmentId = (departments.body.departments || departments.body.items || [])[0]?.id;

    // An employee with no address at all.
    const created = await owner.post('/api/employees', {
      employee_code: 'EMP-9101',
      first_name_ar: 'بلا', last_name_ar: 'بريد',
      first_name_en: 'No', last_name_en: 'Mail',
      branch_id: branchId,
      department_id: departmentId,
      hire_date: '2027-01-01',
      pay_basis: 'monthly',
      monthly_salary: 9000,
    });
    check('an employee can be created with no email', created.status === 200 || created.status === 201, created.body);
    const employeeId = created.body?.employee?.id || created.body?.id;
    check('and the record stores nothing in its place', (created.body?.employee?.email ?? null) === null, created.body?.employee?.email);

    // Creating the employee opened his account: a PIN account with no address.
    const accountOf = await owner.get(`/api/employees/${employeeId}/account`);
    check('his account exists with no email on it', accountOf.body?.account && accountOf.body.account.email === null, accountOf.body?.account);

    // A username-and-password account with no address, for a file with none.
    const file = await owner.post('/api/employees', {
      first_name_ar: 'بلا', last_name_ar: 'عنوان', first_name_en: 'Without', last_name_en: 'Address',
      department_id: 1, branch_id: 1, hire_date: '2026-12-01', create_user: false,
    });
    const account = await owner.post('/api/users', {
      employee_id: file.body.id,
      username: 'no.mail.user',
      role: 'employee',
      password: 'Temp@12345',
    });
    check('an account can be created with a username alone', account.status === 200 || account.status === 201, account.body);
    check('and its email is empty, not invented', (account.body?.user?.email ?? null) === null, account.body?.user?.email);

    // It signs in by that username.
    const signIn = new Client();
    const login = await signIn.post('/api/auth/login', { email: 'no.mail.user', password: 'Temp@12345' });
    check('and it signs in with the username', login.status === 200, login.body);
    const me = await signIn.get('/api/auth/me');
    check('the session knows who it is', me.body?.user?.username === 'no.mail.user' || me.body?.user?.login === 'no.mail.user', me.body?.user?.login);

    // Two people with no address in one import file are not duplicates.
    const db = (await import('node:sqlite')).DatabaseSync;
    const raw = new db(DB_FILE);
    const company = raw.prepare('SELECT id FROM companies ORDER BY id LIMIT 1').get();
    const branchCode = raw.prepare('SELECT code FROM branches WHERE company_id = ? ORDER BY id LIMIT 1').get(company.id).code;
    const deptCode = raw.prepare('SELECT code FROM departments WHERE company_id = ? ORDER BY id LIMIT 1').get(company.id).code;
    const base = {
      first_name_ar: 'بلا', last_name_ar: 'بريد', first_name_en: 'No', last_name_en: 'Mail',
      branch_code: branchCode, department_code: deptCode, hire_date: '2027-01-01',
      employment_status: 'active', contract_type: 'full_time', pay_basis: 'monthly', monthly_salary: '9000',
    };
    const preview = previewRows(raw, company.id, [
      { ...base, employee_code: 'EMP-9201', email: '', line: 3 },
      { ...base, employee_code: 'EMP-9202', email: '', line: 4 },
    ]);
    raw.close();
    check('two import rows with no email are both accepted', preview.rows.every((row) => row.status === 'new'), preview.rows.map((row) => row.errors));
    check('neither is called a duplicate of the other', !preview.rows.some((row) => row.errors.some((error) => error.includes('مكرر'))), preview.rows.map((row) => row.errors));
  } finally {
    server.kill();
  }

  console.log(`\nResult: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
