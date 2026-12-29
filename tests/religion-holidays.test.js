/**
 * Religion on the employee, scope on the holiday.
 *
 * What this proves, end to end against a running server:
 *   * every holiday carries a scope, the seven national ones are «all», and an
 *     unknown scope is refused;
 *   * a holiday's scope can be moved, and the move is in the audit log;
 *   * the employee's religion is one of two or empty, anything else is refused,
 *     and the change lands in the audit log with the record;
 *   * payroll reads the calendar per person: a religious holiday is a paid closed
 *     day for its own people, and for everybody else it is a normal working day -
 *     so an absence on it costs three shifts;
 *   * the monthly attendance report agrees with payroll;
 *   * «جاهزية المرتبات» warns when the religion is not set.
 *
 * Run with: node tests/religion-holidays.test.js
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const PORT = Number(process.env.TEST_PORT_RELIGION || 4281);
const BASE = `http://127.0.0.1:${PORT}`;
const DB_FILE = process.env.TEST_DB_RELIGION || path.join(ROOT, 'data', 'test-religion-holidays.sqlite');

let passed = 0;
let failed = 0;
function check(name, condition, detail) {
  if (condition) {
    passed += 1;
    console.log(`  \x1b[32m✓\x1b[0m ${name}`);
  } else {
    failed += 1;
    console.log(`  \x1b[31m✗\x1b[0m ${name}${detail !== undefined ? ` — ${JSON.stringify(detail).slice(0, 400)}` : ''}`);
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
    console.log('\n\x1b[1mReligion and the holiday calendar\x1b[0m');
    const owner = new Client();
    check(
      'the owner signs in',
      (await owner.post('/api/auth/login', { email: 'admin@smarthrm.local', password: 'Admin@12345' })).status === 200,
    );

    // 1. The calendar ships with a scope on every day.
    const list = await owner.get('/api/holidays');
    const items = list.body.items || [];
    check('every holiday carries a scope', items.length > 0 && items.every((item) => item.scope), items[0]);
    check(
      'the fixed national days are for everyone',
      items.filter((item) => item.scope === 'all').length >= 7,
      items.map((item) => `${item.nameAr}:${item.scope}`),
    );

    const badScope = await owner.post('/api/holidays', {
      date: '2026-05-20',
      name_ar: 'عيد',
      name_en: 'Feast',
      scope: 'everyone',
    });
    check('an unknown scope is refused', badScope.status === 400, badScope.body);

    const muslimFeast = await owner.post('/api/holidays', {
      date: '2026-05-20',
      name_ar: 'عيد الفطر',
      name_en: 'Eid al-Fitr',
      scope: 'muslim',
    });
    check('the owner adds a holiday for one religion', muslimFeast.status === 200, muslimFeast.body);
    check('and it comes back with that scope', muslimFeast.body?.holiday?.scope === 'muslim', muslimFeast.body);

    const moved = await owner.patch(`/api/holidays/${muslimFeast.body.holiday.id}`, { scope: 'christian' });
    check('the scope can be moved', moved.status === 200 && moved.body?.holiday?.scope === 'christian', moved.body);
    const backToMuslim = await owner.patch(`/api/holidays/${muslimFeast.body.holiday.id}`, { scope: 'muslim' });
    check('and moved back', backToMuslim.body?.holiday?.scope === 'muslim', backToMuslim.body);

    const auditHoliday = (await owner.get('/api/audit?limit=60')).body;
    const holidayAudit = (auditHoliday.items || auditHoliday.rows || []).filter((row) => row.action === 'holiday.scope');
    check('every move of the scope is in the audit log', holidayAudit.length >= 2, holidayAudit.length);

    // 2. Two employees, one of each religion.
    const employees = (await owner.get('/api/employees?limit=10')).body.items || [];
    check('there are employees to test with', employees.length >= 2, employees.length);
    const muslim = employees[0];
    const christian = employees[1];

    const setMuslim = await owner.patch(`/api/employees/${muslim.id}`, { religion: 'muslim' });
    check('the owner sets a religion', setMuslim.status === 200, setMuslim.body);
    const setChristian = await owner.patch(`/api/employees/${christian.id}`, { religion: 'christian' });
    check('and a different one on the next person', setChristian.status === 200, setChristian.body);

    const badReligion = await owner.patch(`/api/employees/${muslim.id}`, { religion: 'other' });
    check('a religion outside the two is refused', badReligion.status === 400, badReligion.body);

    const cleared = await owner.patch(`/api/employees/${christian.id}`, { religion: '' });
    check('and it can be cleared', cleared.status === 200, cleared.body);
    const clearedRecord = (await owner.get(`/api/employees/${christian.id}`)).body;
    check('the cleared record says so', (clearedRecord.employee || clearedRecord).religion === null, clearedRecord.employee?.religion);
    await owner.patch(`/api/employees/${christian.id}`, { religion: 'christian' });

    const auditEmployee = (await owner.get('/api/audit?limit=60')).body;
    const religionAudit = (auditEmployee.items || auditEmployee.rows || []).filter(
      (row) => row.action === 'employee.update' && /religion/.test(JSON.stringify(row)),
    );
    check('the religion change is in the audit log with the record', religionAudit.length >= 1, religionAudit.length);

    // 3. The same day, both marked absent. For one it is a holiday, for the other
    //    it is a working day he missed.
    const db = new DatabaseSync(DB_FILE);
    const insert = db.prepare(
      `INSERT INTO attendance_records (employee_id, work_date, shift_id, status, approval_status)
       VALUES (?, ?, ?, 'absent', 'auto_approved')`,
    );
    insert.run(muslim.id, '2026-05-20', muslim.shiftId || 1);
    insert.run(christian.id, '2026-05-20', christian.shiftId || 1);
    db.close();

    const run = await owner.post('/api/payroll/runs', { year: 2026, month: 5 });
    check('a May run is prepared', run.status === 200, run.body);
    const lines = (await owner.get(`/api/payroll/runs/${run.body.run.id}`)).body.lines || [];
    const muslimLine = lines.find((row) => row.employeeId === muslim.id);
    const christianLine = lines.find((row) => row.employeeId === christian.id);

    check(
      'the holiday is a closed paid day for the person whose holiday it is',
      (muslimLine?.breakdown?.holidayPay || []).some((day) => day.date === '2026-05-20'),
      muslimLine?.breakdown?.holidayPay,
    );
    check(
      'and the absence on it is not charged to him',
      Math.abs(Number(muslimLine?.breakdown?.absenceDeduction || 0)) < 0.011 ||
        Number(muslimLine?.absentShifts) === 0,
      { absentShifts: muslimLine?.absentShifts, deduction: muslimLine?.breakdown?.absenceDeduction },
    );
    check(
      'the same day is a working day for the other one',
      !(christianLine?.breakdown?.holidayPay || []).some((day) => day.date === '2026-05-20'),
      christianLine?.breakdown?.holidayPay,
    );
    const christianRate = Number(christianLine?.shiftRate || 0);
    check(
      'so missing it costs him three shifts',
      christianRate > 0 && Math.abs(Number(christianLine?.breakdown?.absenceDeduction || 0) - christianRate * 3) < 0.011,
      { rate: christianRate, deduction: christianLine?.breakdown?.absenceDeduction },
    );

    // 4. The monthly report agrees with payroll.
    const monthly = await owner.get('/api/reports/monthly?from=2026-05-01&to=2026-05-31');
    const codeOf = (row) => row.employeeCode || row.employee_code || row.code;
    const muslimCode = muslim.code || muslim.employeeCode;
    const christianCode = christian.code || christian.employeeCode;
    const muslimRow = (monthly.body.rows || []).find((row) => codeOf(row) === muslimCode);
    const christianRow = (monthly.body.rows || []).find((row) => codeOf(row) === christianCode);
    check('both people are in the monthly report', Boolean(muslimRow) && Boolean(christianRow), {
      status: monthly.status,
      codes: (monthly.body.rows || []).map(codeOf).slice(0, 5),
      looking: [muslimCode, christianCode],
    });
    check('the report does not count the holiday as an absence', Number(muslimRow?.absent || 0) === 0, muslimRow?.absent);
    check('and does count it for the other one', Number(christianRow?.absent || 0) === 1, christianRow?.absent);

    // 5. Readiness warns about a person with no religion.
    await owner.patch(`/api/employees/${muslim.id}`, { religion: '' });
    const readiness = await owner.get('/api/payroll/readiness');
    const row = (readiness.body.items || []).find((item) => item.employeeId === muslim.id);
    check(
      'readiness warns when the religion is not set',
      (row?.issues || []).some((issue) => issue.code === 'no_religion'),
      row?.issues,
    );
    check(
      'and it is a warning, not a block',
      (row?.issues || []).every((issue) => issue.code !== 'no_religion' || issue.severity === 'warn'),
      row?.issues,
    );
  } finally {
    server.kill();
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed > 0) process.exitCode = 1;
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
