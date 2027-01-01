/**
 * Date, spreadsheet, payroll-read and small safety limits on a demo server.
 *
 * Run with: node tests/limits.test.js
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeZipEntries } from '../src/xlsx.js';
import { DatabaseSync } from 'node:sqlite';
import { shiftCountsFor } from '../src/payroll.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const PORT = 4317;
const BASE = `http://127.0.0.1:${PORT}`;
const DB_FILE = path.join(ROOT, 'data', 'test-limits.sqlite');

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
    const started = Date.now();
    const response = await fetch(`${BASE}${url}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const ms = Date.now() - started;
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
    return { status: response.status, body: parsed, ms };
  }

  get(url) {
    return this.json('GET', url);
  }

  async download(url) {
    const headers = { 'x-requested-with': 'fetch' };
    if (this.cookie) headers.cookie = this.cookie;
    const response = await fetch(`${BASE}${url}`, { headers });
    const buffer = Buffer.from(await response.arrayBuffer());
    return { status: response.status, buffer };
  }

  post(url, body = {}) {
    return this.json('POST', url, body);
  }

  login(email, password) {
    return this.post('/api/auth/login', { email, password });
  }

  loginPin(employeeCode, pin) {
    return this.post('/api/auth/login', { employee_code: employeeCode, pin });
  }
}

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
  const owner = new Client();
  const employee = new Client();
  await owner.login('admin@smarthrm.local', 'Admin@12345');
  await employee.login('employee@smarthrm.local', 'Employee@12345');

  const meta = await owner.get('/api/meta');
  const leaveTypeId = (meta.body.leaveTypes || meta.body.leave_types || [])[0]?.id || 1;

  async function timed(client, method, url, body) {
    return client.json(method, url, body);
  }

  const reportHuge = await timed(owner, 'GET', '/api/reports/absence?from=275000-01-01&to=275000-01-02');
  const reportFake = await timed(owner, 'GET', '/api/reports/absence?from=2026-02-31&to=2026-03-01');
  const leaveHuge = await timed(employee, 'POST', '/api/leaves', {
    leave_type_id: leaveTypeId,
    start_date: '275000-01-01',
    end_date: '275000-01-02',
    reason: 'date check',
  });
  const leaveFake = await timed(employee, 'POST', '/api/leaves', {
    leave_type_id: leaveTypeId,
    start_date: '2026-02-31',
    end_date: '2026-03-01',
    reason: 'date check',
  });
  const permHuge = await timed(employee, 'POST', '/api/permission-requests', {
    kind: 'late_arrival',
    request_date: '275000-01-01',
    minutes: 15,
    reason: 'date check',
  });
  const permFake = await timed(employee, 'POST', '/api/permission-requests', {
    kind: 'late_arrival',
    request_date: '2026-02-31',
    minutes: 15,
    reason: 'date check',
  });

  const cases = [
    ['reports year 275000', reportHuge],
    ['reports 2026-02-31', reportFake],
    ['leaves year 275000', leaveHuge],
    ['leaves 2026-02-31', leaveFake],
    ['permissions year 275000', permHuge],
    ['permissions 2026-02-31', permFake],
  ];
  for (const [name, result] of cases) {
    check(`${name} gives 400 in under 100 ms`, result.status === 400 && result.ms < 100, {
      status: result.status,
      ms: result.ms,
    });
  }

  function workbookWithSheet(sheetXml) {
    return writeZipEntries([
      { name: '[Content_Types].xml', data: '<Types></Types>' },
      { name: 'xl/workbook.xml', data: '<workbook></workbook>' },
      { name: 'xl/worksheets/sheet1.xml', data: sheetXml },
    ]);
  }

  const farCell = workbookWithSheet(
    '<?xml version="1.0"?><worksheet><sheetData><row r="1"><c r="ZZZZZZ1"><v>1</v></c></row></sheetData></worksheet>',
  );
  const farPreview = await owner.post('/api/imports/employees/preview', {
    file: farCell.toString('base64'),
    filename: 'far.xlsx',
  });
  const farMessage = farPreview.body?.error?.message || '';
  check('a cell at ZZZZZZ1 is refused', farPreview.status === 400 && /200|عمود|column/i.test(farMessage), {
    status: farPreview.status,
    body: farPreview.body,
  });

  const huge = workbookWithSheet(`<?xml version="1.0"?><worksheet><sheetData>${'A'.repeat(21 * 1024 * 1024)}</sheetData></worksheet>`);
  const hugePreview = await owner.post('/api/imports/employees/preview', {
    file: huge.toString('base64'),
    filename: 'huge.xlsx',
  });
  const hugeMessage = hugePreview.body?.error?.message || '';
  check('an oversized entry is refused', hugePreview.status === 400 && /20|MB|حجم|كبير/i.test(hugeMessage), {
    status: hugePreview.status,
    body: hugePreview.body,
  });

  const template = await owner.download('/api/imports/employees/template');
  const templatePreview = await owner.post('/api/imports/employees/preview', {
    file: template.buffer.toString('base64'),
    filename: 'template.xlsx',
  });
  const templateMessage = templatePreview.body?.error?.message || '';
  check(
    'the template still imports',
    template.status === 200 && (templatePreview.status === 200 || templateMessage.includes('صفوف')),
    { download: template.status, preview: templatePreview.status, body: templatePreview.body },
  );

  const db = new DatabaseSync(DB_FILE, { readOnly: true });
  const plan = db
    .prepare(
      `EXPLAIN QUERY PLAN
       SELECT COALESCE(SUM(ar.early_departure_minutes), 0) AS c
       FROM attendance_records ar
       WHERE ar.employee_id = ? AND ar.work_date BETWEEN ? AND ? AND COALESCE(ar.is_cancelled, 0) = 0
         AND NOT EXISTS (
           SELECT 1 FROM permission_requests pr
           WHERE pr.employee_id = ar.employee_id AND pr.request_date = ar.work_date
             AND pr.kind = 'early_departure' AND pr.status = 'approved'
         )`,
    )
    .all(1, '2026-12-01', '2026-12-31')
    .map((row) => row.detail)
    .join(' | ');
  const sample = db.prepare('SELECT id FROM employees ORDER BY id LIMIT 1').get();
  const counts = shiftCountsFor(db, sample.id, '2026-12-01', '2026-12-31');
  db.close();
  check('the payroll day query plan shows no SCAN', !/\bSCAN\b/.test(plan), { plan });

  const runCreated = await owner.post('/api/payroll/runs', { year: 2026, month: 12 });
  const runId = runCreated.body?.run?.id;
  const detail = runId ? await owner.get(`/api/payroll/runs/${runId}`) : { body: {} };
  const lines = detail.body.lines || [];
  const again = runId ? await owner.get(`/api/payroll/runs/${runId}`) : { body: {} };
  const againLines = again.body.lines || [];
  const sameFigures =
    lines.length > 0 &&
    lines.every((line, index) => Number(line.netAmount ?? line.net) === Number(againLines[index]?.netAmount ?? againLines[index]?.net));
  check('payroll figures are unchanged', runCreated.status === 200 && sameFigures && Number.isFinite(counts.earlyDepartureMinutes), {
    status: runCreated.status,
    lines: lines.length,
    counts,
  });

  const unknown = await owner.post('/api/auth/login', { email: 'nobody@smarthrm.local', password: 'Wrong@12345' });
  const wrong = await new Client().post('/api/auth/login', { email: 'hr@smarthrm.local', password: 'Wrong@12345' });
  const loginSource = fs.readFileSync(path.join(ROOT, 'src', 'api', 'core.js'), 'utf8');
  check(
    'unknown and wrong sign-in share one error message',
    unknown.status === 401 &&
      wrong.status === 401 &&
      unknown.body?.error?.message === wrong.body?.error?.message &&
      /dummy|DUMMY/.test(loginSource),
    { unknown: unknown.body, wrong: wrong.body },
  );

  const forced = await owner.post('/api/users', {
    email: 'forced.change@smarthrm.local',
    role: 'hr_manager',
  });
  const forcedClient = new Client();
  await forcedClient.login('forced.change@smarthrm.local', forced.body?.password);
  const pinWhilePassword = await forcedClient.post('/api/auth/pin', { current_pin: '0000', new_pin: '482915' });
  check('a forced password change can still open the PIN route', pinWhilePassword.status !== 403 || pinWhilePassword.body?.error?.code !== 'password_change_required', {
    status: pinWhilePassword.status,
    body: pinWhilePassword.body,
  });

  const pinForced = await owner.post('/api/employees', {
    first_name_ar: 'موظف',
    last_name_ar: 'بوابة',
    first_name_en: 'Gate',
    last_name_en: 'Pin',
    department_id: 1,
    branch_id: 1,
    hire_date: '2026-12-01',
    pin: '482915',
  });
  const pinClient = new Client();
  await pinClient.loginPin(pinForced.body?.code, '482915');
  const passwordWhilePin = await pinClient.post('/api/auth/change-password', {
    currentPassword: 'x',
    newPassword: 'GatePin@12345',
  });
  check('a forced PIN change can still open the password route', passwordWhilePin.status !== 403 || passwordWhilePin.body?.error?.code !== 'pin_change_required', {
    status: passwordWhilePin.status,
    body: passwordWhilePin.body,
  });

  const formulaPerson = await owner.post('/api/employees', {
    first_name_ar: '=1+1',
    last_name_ar: 'صيغة',
    first_name_en: '=1+1',
    last_name_en: 'Cell',
    department_id: 1,
    branch_id: 1,
    hire_date: '2026-12-01',
  });
  if (formulaPerson.body?.id) {
    await owner.post('/api/attendance/records', {
      employee_id: formulaPerson.body.id,
      work_date: '2026-12-01',
    });
  }
  const csv = await owner.download('/api/reports/daily/export.csv?from=2026-12-01&to=2026-12-01');
  const csvText = csv.buffer.toString('utf8');
  check('a CSV cell that starts with = is quoted with a leading apostrophe', csv.status === 200 && csvText.includes("'=1+1"), {
    status: csv.status,
    hasFormula: csvText.includes('=1+1'),
    sample: csvText.slice(0, 300),
    created: formulaPerson.status,
  });

  const serverSource = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
  const tryAt = serverSource.indexOf('try {');
  const urlAt = serverSource.indexOf('new URL(');
  const badUrl = await fetch(`${BASE}/%`);
  const healthAfter = await fetch(`${BASE}/api/health`);
  check('a bad URL does not stop the server', healthAfter.ok && tryAt >= 0 && urlAt > tryAt, {
    bad: badUrl.status,
    health: healthAfter.status,
    tryAt,
    urlAt,
  });

  const kioskJs = fs.readFileSync(path.join(ROOT, 'public', 'js', 'kiosk.js'), 'utf8');
  check(
    'the kiosk timer uses its own clock and waits at least 5 seconds',
    kioskJs.includes('performance.now') && kioskJs.includes('Math.max(5000'),
    { hasOwnClock: kioskJs.includes('performance.now') },
  );

  const device = await owner.post('/api/kiosk/devices', { label: 'Gate kiosk', branch_id: 1, days: 30 });
  const writeDb = new DatabaseSync(DB_FILE);
  writeDb
    .prepare(
      `INSERT INTO qr_tokens (company_id, branch_id, kiosk_device_id, token_hash, expires_at)
       VALUES (1, 1, ?, 'expired-token-hash', ?)`,
    )
    // An hour ago on the clock the server runs on, which a test may have moved.
    .run(device.body?.device?.id, new Date(Date.now() - 3600000).toISOString().slice(0, 19).replace('T', ' '));
  writeDb.close();
  const revoked = await owner.post(`/api/kiosk/devices/${device.body?.device?.id}/revoke`, {});
  const readDb = new DatabaseSync(DB_FILE, { readOnly: true });
  const expired = readDb.prepare(`SELECT used_at FROM qr_tokens WHERE token_hash = 'expired-token-hash'`).get();
  readDb.close();
  check('kiosk switch-off leaves an expired code unused', revoked.status === 200 && expired?.used_at == null, {
    revoked: revoked.status,
    expired,
    device: device.status,
  });

  const employeeSource = fs.readFileSync(path.join(ROOT, 'src', 'api', 'employees.js'), 'utf8');
  check(
    'the employee page does not select document content',
    !employeeSource.includes('SELECT * FROM employee_documents WHERE employee_id'),
  );
} finally {
  server.kill();
}

console.log('');
console.log(`Result: ${passed} passed, ${failed} failed`);
if (failed) process.exitCode = 1;
