/**
 * Editing an employee's identity details, and adding one from the screen.
 *
 * The screen was the gap: the API accepted every field but the card only ever
 * sent pay, shifts and bank details, so a name, phone, department or job title
 * that came in wrong through the Excel import could not be corrected in the app.
 *
 * This guards both halves: the endpoints the new screen calls, and the screen
 * itself (routes, the fields it sends, the button that opens it) so a later
 * refactor cannot quietly drop it.
 *
 * Run with: node tests/employee-edit.test.js
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const PORT = Number(process.env.TEST_PORT_EMPEDIT || 4199);
const BASE = `http://127.0.0.1:${PORT}`;
const DB_FILE = process.env.TEST_DB_EMPEDIT || path.join(ROOT, 'data', 'test-employee-edit.sqlite');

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
  let serverLog = '';
  server.stdout.on('data', (chunk) => (serverLog += chunk.toString()));
  server.stderr.on('data', (chunk) => (serverLog += chunk.toString()));

  if (!(await waitForServer())) {
    console.error('Server did not start:\n', serverLog);
    server.kill();
    process.exit(1);
  }

  try {
    const admin = new Client();
    check('admin signs in', (await admin.post('/api/auth/login', {
      email: 'admin@smarthrm.local',
      password: 'Admin@12345',
    })).status === 200);

    const departments = (await admin.get('/api/departments')).body.items;
    const branches = (await admin.get('/api/branches')).body.branches;
    const shifts = (await admin.get('/api/shifts')).body.items;

    /* ---------------------------- adding one ----------------------------- */

    console.log('\n\x1b[1mAdding an employee from the screen\x1b[0m');
    const created = await admin.post('/api/employees', {
      first_name_ar: 'هدى', last_name_ar: 'سالم', first_name_en: 'Hoda', last_name_en: 'Salem',
      email: 'hoda.salem@smarthrm.local',
      department_id: departments[0].id, branch_id: branches[0].id, hire_date: '2026-12-01',
      job_title_ar: 'فني مختبر', job_title_en: 'Lab technician',
      contract_type: 'full_time', employment_status: 'active',
      shift_ids: [shifts[0].id], pay_basis: 'per_shift',
    });
    check('the record is created', created.status === 200 && Number(created.body.id) > 0, created.body);
    check('it comes back with a code', /^EMP-\d{4}$/.test(created.body.code || ''), created.body.code);

    const createdId = created.body.id;
    const readBack = await admin.get(`/api/employees/${createdId}`);
    check('the job title saved', readBack.body?.employee?.jobTitleAr === 'فني مختبر', readBack.body?.employee?.jobTitleAr);
    check('the contract type saved', readBack.body?.employee?.contractType === 'full_time', readBack.body?.employee?.contractType);

    // A price sent straight after creation, the way the form does it: the shift
    // membership exists, so the price is accepted.
    const priced = await admin.patch(`/api/employees/${createdId}`, {
      shift_ids: [shifts[0].id],
      shift_rates: { [shifts[0].id]: 650 },
    });
    check('the shift price is accepted after the shift is set', priced.status === 200, priced.body);
    const afterPrice = await admin.get(`/api/employees/${createdId}`);
    check('the shift price reads back', Number(afterPrice.body?.employee?.shiftRate) === 650, afterPrice.body?.employee?.shiftRate);

    /* --------------------------- editing them ---------------------------- */

    console.log('\n\x1b[1mEditing the identity details\x1b[0m');
    const edited = await admin.patch(`/api/employees/${createdId}`, {
      first_name_ar: 'هدى',
      last_name_ar: 'سالم عبد الله',
      first_name_en: 'Hoda',
      last_name_en: 'Salem Abdallah',
      phone: '01000000001',
      email: 'hoda.abdallah@smarthrm.local',
      department_id: departments[1] ? departments[1].id : departments[0].id,
      branch_id: branches[0].id,
      job_title_ar: 'أخصائي تحاليل',
      job_title_en: 'Lab specialist',
      hire_date: '2026-11-15',
      contract_type: 'contract',
      employment_status: 'probation',
      gender: 'female',
      birth_date: '1996-04-02',
      national_id: '29604021234567',
      address: 'القاهرة، المعادي',
    });
    check('the edit is accepted', edited.status === 200, edited.body);

    const record = (await admin.get(`/api/employees/${createdId}`)).body.employee;
    check('the Arabic name changed', record.lastNameAr === 'سالم عبد الله', record.lastNameAr);
    check('the English name changed', record.lastNameEn === 'Salem Abdallah', record.lastNameEn);
    check('the phone changed', record.phone === '01000000001', record.phone);
    check('the email changed', record.email === 'hoda.abdallah@smarthrm.local', record.email);
    check('the department changed', Number(record.departmentId) === Number(departments[1] ? departments[1].id : departments[0].id), record.departmentId);
    check('the job title changed', record.jobTitleAr === 'أخصائي تحاليل', record.jobTitleAr);
    check('the hire date changed', record.hireDate === '2026-11-15', record.hireDate);
    check('the contract type changed', record.contractType === 'contract', record.contractType);
    check('the status changed', record.employmentStatus === 'probation', record.employmentStatus);
    check('the national ID changed', record.nationalId === '29604021234567', record.nationalId);

    const cleared = await admin.patch(`/api/employees/${createdId}`, { phone: '' });
    check('clearing the phone is allowed', cleared.status === 200, cleared.body);
    const afterClear = (await admin.get(`/api/employees/${createdId}`)).body.employee;
    check('the cleared phone reads back empty', afterClear.phone == null, afterClear.phone);

    /* ----------------------------- refusals ------------------------------ */

    console.log('\n\x1b[1mWhat must be refused\x1b[0m');
    const other = await admin.post('/api/employees', {
      first_name_ar: 'سامي', last_name_ar: 'فؤاد', first_name_en: 'Samy', last_name_en: 'Fouad',
      email: 'samy.fouad@smarthrm.local',
      department_id: departments[0].id, branch_id: branches[0].id, hire_date: '2026-12-01',
    });
    const duplicate = await admin.patch(`/api/employees/${createdId}`, { email: 'samy.fouad@smarthrm.local' });
    check('a duplicate email is refused with a readable message',
      duplicate.status === 409 && /مستخدم|exists/i.test(duplicate.body?.error?.message || ''), duplicate.body);

    // A blank email clears the address: the record keeps no placeholder, and the
    // login is the username.
    const blank = await admin.patch(`/api/employees/${createdId}`, { email: '   ' });
    check('a blank email clears the address', blank.status === 200 && (blank.body?.employee?.email ?? null) === null, blank.body?.employee?.email);

    const empty = await admin.patch(`/api/employees/${createdId}`, {});
    check('an empty edit is refused', empty.status === 400, empty.body);

    const missing = await admin.patch('/api/employees/999999', { phone: '01000000002' });
    check('an unknown employee is a 404', missing.status === 404, missing.body);

    const manager = new Client();
    check('the manager signs in', (await manager.post('/api/auth/login', {
      email: 'manager@smarthrm.local',
      password: 'Manager@12345',
    })).status === 200);
    const managerEdit = await manager.patch(`/api/employees/${createdId}`, { phone: '01000000003' });
    check('a manager cannot edit an employee record', managerEdit.status === 403, managerEdit.body);
    const managerCreate = await manager.post('/api/employees', {
      first_name_ar: 'لا', last_name_ar: 'يصح', first_name_en: 'No', last_name_en: 'Way',
      email: 'no.way@smarthrm.local', department_id: departments[0].id, branch_id: branches[0].id, hire_date: '2026-12-01',
    });
    check('a manager cannot create one', managerCreate.status === 403, managerCreate.body);

    /* ------------------------------ the trail ---------------------------- */

    const audit = await admin.get('/api/audit?limit=200');
    const entries = audit.body?.items || [];
    const updateEntry = entries.find((row) => row.action === 'employee.update' && String(row.entity_id) === String(createdId));
    check('the edit is written to the audit log', Boolean(updateEntry), entries.slice(0, 3).map((r) => r.action));
    check('the audit entry keeps the before and after',
      Boolean(updateEntry?.before_json && updateEntry?.after_json), updateEntry && Object.keys(updateEntry));

    /* ------------------------------ the screen --------------------------- */

    console.log('\n\x1b[1mThe screen that sends this\x1b[0m');
    const app = fs.readFileSync(path.join(ROOT, 'public', 'js', 'app.js'), 'utf8');
    const form = fs.readFileSync(path.join(ROOT, 'public', 'js', 'views', 'employee-form.js'), 'utf8');
    const list = fs.readFileSync(path.join(ROOT, 'public', 'js', 'views', 'employees.js'), 'utf8');
    const api = fs.readFileSync(path.join(ROOT, 'public', 'js', 'api.js'), 'utf8');

    check('the add route exists', /#\\\/employees\\\/new\$/.test(app), app.includes('#/employees/new'));
    check('the edit route exists', app.includes('#\\/employees\\/(\\d+)\\/edit'), 'edit route missing');
    check('the list offers an add button', list.includes("ctx.navigate('#/employees/new')"), 'add button missing');
    check('the card offers an edit button', list.includes('/edit`'), 'edit button missing');
    check('the form posts a new employee', form.includes('api.createEmployee('), 'no create call');
    check('the form patches an existing one', form.includes('api.updateEmployee('), 'no patch call');
    check('the api client has createEmployee', api.includes('createEmployee:'), 'missing client method');
    for (const field of ['first_name_ar', 'last_name_ar', 'phone', 'email', 'department_id', 'job_title_ar', 'hire_date', 'contract_type']) {
      check(`the form sends ${field}`, form.includes(`${field}:`), field);
    }
    check('the form refuses to save with a field missing', form.includes('emp.needFields'), 'no client-side required check');
    check('the PIN is shown once after creating', form.includes('created.account.pin'), 'no PIN slip');
  } finally {
    server.kill();
  }

  console.log('\n' + '─'.repeat(52));
  console.log(`\x1b[1mResult:\x1b[0m ${passed} passed, ${failed} failed`);
  if (failed) {
    console.error('\x1b[31mSome checks failed.\x1b[0m');
    process.exit(1);
  }
  console.log('\x1b[32mAdding and editing an employee works.\x1b[0m');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
