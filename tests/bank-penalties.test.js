/**
 * The bank payment file and the penalty catalogue.
 *
 * Run with: node tests/bank-penalties.test.js
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const PORT = Number(process.env.TEST_PORT_BANK || 4223);
const BASE = `http://127.0.0.1:${PORT}`;
const DB_FILE = process.env.TEST_DB_BANK || path.join(ROOT, 'data', 'test-bank-penalties.sqlite');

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
    const text = await response.text();
    let parsed = null;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      parsed = { raw: text };
    }
    return { status: response.status, body: parsed, headers: response.headers };
  }

  get(url) {
    return this.request('GET', url);
  }

  post(url, body = {}) {
    return this.request('POST', url, body);
  }

  patch(url, body = {}) {
    return this.request('PATCH', url, body);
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
    console.log('\n\x1b[1mBank file and penalties\x1b[0m');
    const owner = new Client();
    check('owner signs in', (await owner.post('/api/auth/login', {
      email: 'admin@smarthrm.local',
      password: 'Admin@12345',
    })).status === 200);

    // --- the penalty catalogue ---
    const catalogue = await owner.get('/api/penalties');
    check('the catalogue ships with a starter list', catalogue.status === 200 && catalogue.body.items.length >= 3, catalogue.body.count);

    const created = await owner.post('/api/penalties', {
      name_ar: 'تلف عهدة — جهاز',
      name_en: 'Damaged device',
      kind: 'fixed',
      amount: 300,
      max_amount: 500,
    });
    check('the owner can add a penalty', created.status === 200, created.body);
    const penalty = created.body.penalty;
    check('it carries its ceiling', penalty.maxAmount === 500, penalty);
    const duplicate = await owner.post('/api/penalties', {
      name_ar: 'تلف عهدة — جهاز', name_en: 'x', kind: 'fixed', amount: 10, max_amount: 10,
    });
    check('the same name cannot be added twice', duplicate.status === 409, duplicate.body);

    const shiftPenalty = await owner.post('/api/penalties', {
      name_ar: 'غياب بدون إذن', name_en: 'Unexcused absence', kind: 'shift', amount: 0, max_amount: 400,
    });
    check('a shift-based penalty can be defined', shiftPenalty.status === 200, shiftPenalty.body);

    // --- a deduction raised from the catalogue ---
    // The owner raises the deduction himself, so he has to manage the unit the
    // employee sits in — scope is checked on the server, not by role.
    const me = await owner.get('/api/auth/me');
    const ownerEmployeeId = Number(me.body.user.employeeId);
    const departments = await owner.get('/api/departments');
    const department = departments.body.items.find((row) => Number(row.id) !== 0);
    await owner.patch(`/api/departments/${department.id}`, {
      manager_employee_id: ownerEmployeeId,
      shifts: [{ shift_id: 1, manager_employee_id: ownerEmployeeId }],
    });
    const employees = await owner.get('/api/employees?limit=200');
    const employee = employees.body.items.find(
      (row) => Number(row.departmentId) === Number(department.id) && Number(row.id) !== ownerEmployeeId,
    );
    check('there is an employee in the owner\'s unit for the deduction', Boolean(employee), {
      department: department.id,
      ownerEmployeeId,
    });

    const asOwner = owner;
    const fromCatalogue = await asOwner.post('/api/deductions', {
      employee_id: employee.id,
      penalty_id: penalty.id,
      reason_ar: 'تلف عهدة — جهاز',
      year: 2026,
      month: 12,
    });
    check('a deduction can be raised from the catalogue', fromCatalogue.status === 200, fromCatalogue.body);
    check('and it takes the catalogue amount', Number(fromCatalogue.body?.deduction?.amount) === 300, fromCatalogue.body?.deduction);

    // The ceiling bites: a shift worth more than it is held to it, and whoever asks is
    // not told, because that would tell him what the shift is worth.
    const ceilingDb = new DatabaseSync(DB_FILE);
    ceilingDb.prepare('UPDATE employees SET shift_rate = 900 WHERE id = ?').run(employee.id);
    ceilingDb.prepare('UPDATE employee_shift_rates SET rate = 900 WHERE employee_id = ?').run(employee.id);
    const overCeiling = await asOwner.post('/api/deductions', {
      employee_id: employee.id,
      penalty_id: shiftPenalty.body.penalty.id,
      reason_ar: 'غياب من غير إذن',
      year: 2026,
      month: 12,
    });
    const held = ceilingDb.prepare('SELECT amount, max_amount FROM deduction_requests ORDER BY id DESC LIMIT 1').get();
    ceilingDb.close();
    check('a penalty above its ceiling is held to it', overCeiling.status === 200 && held.amount === 400 && held.max_amount === 400, { status: overCeiling.status, held });

    // --- the bank file ---
    const run = await owner.post('/api/payroll/runs', { year: 2026, month: 12 });
    const runId = run.body.run.id;
    const beforeApprove = await owner.request('GET', `/api/payroll/runs/${runId}/bank-file`);
    check('a draft month has no bank file', beforeApprove.status === 409, beforeApprove.body);

    await owner.post(`/api/payroll/runs/${runId}/approve`, {});
    const missing = await owner.request('GET', `/api/payroll/runs/${runId}/bank-file`);
    check('without accounts the file is refused, not silently short', missing.status === 409, missing.body);
    check('and the refusal names who is missing', Array.isArray(missing.body?.error?.details?.missing), missing.body);

    // Give every employee an account, then the file appears.
    const accountsDb = new DatabaseSync(DB_FILE);
    const employeesWithAccounts = accountsDb
      .prepare("SELECT COUNT(*) AS c FROM employees WHERE archived_at IS NULL")
      .get();
    accountsDb
      .prepare("UPDATE employees SET bank_name = 'بنك مصر', bank_account = '3800190005' || printf('%010d', id) WHERE archived_at IS NULL")
      .run();
    accountsDb.close();
    check('the accounts are on the employee cards', Number(employeesWithAccounts.c) > 0, employeesWithAccounts);

    const anyEmployee = (await owner.get('/api/employees?limit=1')).body.items[0];
    const card = await owner.get(`/api/employees/${anyEmployee.id}`);
    check('the card returns the bank account', Boolean(card.body.employee?.bankAccount), card.body.employee?.bankAccount);

    const fileResponse = await fetch(`${BASE}/api/payroll/runs/${runId}/bank-file?format=csv`, {
      headers: { cookie: owner.cookie },
    });
    const fileBytes = Buffer.from(await fileResponse.arrayBuffer());
    const fileText = fileBytes.toString('utf8');
    check('the bank file is produced once every line has an account', fileResponse.status === 200, fileText.slice(0, 200));
    check('it is a CSV download', String(fileResponse.headers.get('content-disposition') || '').includes('.csv'));
    check('with the UTF-8 BOM so Excel keeps the Arabic', fileBytes[0] === 0xef && fileBytes[1] === 0xbb && fileBytes[2] === 0xbf);
    check('the columns are code, name, bank, account, net', fileText.includes('كود الموظف') && fileText.includes('رقم الحساب') && fileText.includes('الصافي'), fileText.split('\r\n')[0]);
    const paid = (await owner.get('/api/reports/payroll?year=2026&month=12')).body.rows.filter((row) => row.payableAmount > 0);
    check('everybody with money to receive is a line', fileText.trimEnd().split('\r\n').length === paid.length + 2, {
      lines: fileText.trimEnd().split('\r\n').length,
      paid: paid.length,
    });
    check('and it ends with the total the treasury pays', fileText.trimEnd().split('\r\n').pop().includes('الإجمالي'), fileText.trimEnd().split('\r\n').pop()?.slice(0, 90));
    check('the format is stated on the file itself', String(fileResponse.headers.get('x-bank-file-format') || '').includes('code,name,bank,account,net'));

    // An employee cannot download the bank file.
    const employeeClient = new Client();
    await employeeClient.post('/api/auth/login', { email: 'employee@smarthrm.local', password: 'Employee@12345' });
    const employeeTry = await fetch(`${BASE}/api/payroll/runs/${runId}/bank-file`, { headers: { cookie: employeeClient.cookie } });
    check('an employee cannot download the bank file', employeeTry.status === 403);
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
