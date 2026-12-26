/**
 * An approved month never moves.
 *
 * The owner's rule: a new shift price applies from the coming month on, and a
 * month he already approved stays exactly as it is. That has to be a guarantee,
 * not a coincidence of when the lines happen to be read: this test approves a
 * month, doubles a shift price afterwards, and proves the approved month's
 * payslip, report and bank file come back identical while the next month is
 * priced at the new rate.
 *
 * Run with: node tests/approved-month-frozen.test.js
 */
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const PORT = Number(process.env.TEST_PORT_FROZEN || 4205);
const BASE = `http://127.0.0.1:${PORT}`;
const DB_FILE = process.env.TEST_DB_FROZEN || path.join(ROOT, 'data', 'test-approved-month.sqlite');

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
    const buffer = Buffer.from(await response.arrayBuffer());
    let json = null;
    try {
      json = buffer.length ? JSON.parse(buffer.toString('utf8')) : null;
    } catch {
      json = { raw: buffer.toString('utf8') };
    }
    return { status: response.status, body: json, buffer };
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

const sha = (buffer) => crypto.createHash('sha256').update(buffer).digest('hex');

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
    console.log('\n\x1b[1mAn approved month stays as approved\x1b[0m');
    const owner = new Client();
    await owner.post('/api/auth/login', { email: 'admin@smarthrm.local', password: 'Admin@12345' });

    // Every employee is on a per-shift price of 1000, so a month is priced from
    // days worked and a price change has one obvious effect.
    const db = new DatabaseSync(DB_FILE);
    db.exec('DELETE FROM attendance_records');
    // No public holiday in the two months, so the price of the days is the whole story.
    db.exec("DELETE FROM holidays WHERE holiday_date BETWEEN '2026-10-01' AND '2026-11-30'");
    db.exec("UPDATE employees SET pay_basis = 'per_shift', shift_rate = 1000, bank_name = 'Alex Bank' WHERE archived_at IS NULL");
    // The owner account may print a payslip: it is one of the named printers.
    db.prepare(
      "INSERT INTO settings (key, value_json) VALUES ('payroll.payslip_printers', ?) ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json",
    ).run(JSON.stringify('admin@smarthrm.local'));
    db.exec("UPDATE employees SET bank_account = '152007' || printf('%06d', id) WHERE archived_at IS NULL");
    db.exec(`INSERT INTO employee_shift_rates (employee_id, shift_id, rate)
             SELECT e.id, e.shift_id, 1000 FROM employees e
             WHERE e.archived_at IS NULL AND e.shift_id IS NOT NULL
             ON CONFLICT(employee_id, shift_id) DO UPDATE SET rate = 1000`);
    const insuranceRow = db.prepare("SELECT value_json FROM settings WHERE key = 'payroll.insurance_enabled'").get();
    const insuranceMonthly = db.prepare("SELECT value_json FROM settings WHERE key = 'payroll.insurance_monthly'").get();
    const insurance = JSON.parse(insuranceRow?.value_json || 'false')
      ? Number(JSON.parse(insuranceMonthly?.value_json || '10'))
      : 0;
    const subject = db.prepare("SELECT * FROM employees WHERE employee_code = 'EMP-0001'").get();
    const subjectId = Number(subject.id);
    // Six days of work: three in the month that gets approved, three in the next.
    for (const date of ['2026-10-13', '2026-10-14', '2026-10-15', '2026-11-10', '2026-11-11', '2026-11-12']) {
      db.prepare(
        `INSERT INTO attendance_records (employee_id, work_date, shift_id, status, check_in_at, check_out_at, worked_minutes)
         VALUES (?, ?, ?, 'present', ?, ?, 480)`,
      ).run(
        subjectId,
        date,
        subject.shift_id,
        `${date}T06:00:00.000Z`,
        `${date}T14:00:00.000Z`,
      );
    }
    db.close();

    /* ---- the month that will be approved ---- */
    const october = await owner.post('/api/payroll/runs', { year: 2026, month: 10 });
    const runId = october.body?.run?.id;
    check('a run is prepared for October', Boolean(runId), october.body);
    const approved = await owner.post(`/api/payroll/runs/${runId}/approve`, {});
    check('and the owner approves it', approved.status === 200, approved.body);

    const linesOf = async (id) => {
      const response = await owner.get(`/api/payroll/runs/${id}`);
      return response.body?.lines || response.body?.run?.lines || [];
    };
    const reportOf = async (year, month) => {
      const response = await owner.get(`/api/reports/payroll?year=${year}&month=${month}`);
      return response.body;
    };
    const bankOf = async (id) => {
      const response = await owner.get(`/api/payroll/runs/${id}/bank-file`);
      return { status: response.status, hash: sha(response.buffer), size: response.buffer.length };
    };
    const payslipOf = async (lineId) => {
      const response = await owner.get(`/api/payslips/${lineId}/pdf`);
      return { status: response.status, size: response.buffer.length };
    };

    const octLines = await linesOf(runId);
    const subjectLine = octLines.find((line) => Number(line.employeeId ?? line.employee_id) === subjectId);
    check('the approved run has a line for the subject', Boolean(subjectLine), octLines.length);
    const subjectNet = Number(subjectLine?.netAmount);
    check('three worked days at 1000 are priced at 3000 before deductions', Number(subjectLine?.grossAmount) === 3000, subjectLine);
    check(
      'and the month\'s flat insurance is the only thing taken off',
      subjectNet === 3000 - insurance,
      { net: subjectNet, insurance, line: subjectLine },
    );

    const octReport = await reportOf(2026, 10);
    const octReportRow = (octReport?.rows || []).find(
      (row) => String(row.employeeCode || row.employee_code || '') === 'EMP-0001',
    );
    check(
      'the report shows the same net',
      Number(octReportRow?.netAmount) === subjectNet,
      { report: octReportRow, net: subjectNet },
    );
    const octTotal = octReport?.totals?.net ?? octReport?.totalNet ?? octReport?.totals;
    const octBank = await bankOf(runId);
    check('the bank file exists for the approved month', octBank.status === 200, octBank);
    const octPayslip = await payslipOf(subjectLine.id);
    check('and the payslip prints', octPayslip.status === 200, octPayslip);

    /* ---- the price doubles after the approval ---- */
    const raise = await owner.patch(`/api/employees/${subjectId}`, { shift_rate: 2000 });
    check('the shift price is raised to 2000', raise.status === 200, raise.body);
    const raised = await owner.get(`/api/employees/${subjectId}`);
    check('and the new price is stored', Number(raised.body?.employee?.shiftRate) === 2000, raised.body?.employee?.shiftRate);

    /* ---- the approved month does not move ---- */
    const octLinesAfter = await linesOf(runId);
    const subjectLineAfter = octLinesAfter.find((line) => Number(line.employeeId ?? line.employee_id) === subjectId);
    check(
      'the approved payslip line keeps its net',
      Number(subjectLineAfter?.netAmount) === subjectNet,
      { before: subjectNet, after: Number(subjectLineAfter?.netAmount) },
    );
    check(
      'and every other line of the month is untouched too',
      JSON.stringify(octLinesAfter.map((line) => [line.id, line.netAmount, line.grossAmount])) ===
        JSON.stringify(octLines.map((line) => [line.id, line.netAmount, line.grossAmount])),
      { before: octLines.length, after: octLinesAfter.length },
    );
    const octReportAfter = await reportOf(2026, 10);
    check(
      'the report of the approved month is unchanged',
      JSON.stringify(octReportAfter?.rows) === JSON.stringify(octReport?.rows) &&
        JSON.stringify(octReportAfter?.totals ?? octReportAfter?.totalNet ?? null) ===
          JSON.stringify(octTotal ?? null),
      { before: octReport?.totals, after: octReportAfter?.totals },
    );
    const octBankAfter = await bankOf(runId);
    check(
      'the bank file of the approved month is byte-identical',
      octBankAfter.hash === octBank.hash,
      { before: octBank.hash.slice(0, 12), after: octBankAfter.hash.slice(0, 12) },
    );
    const octPayslipAfter = await payslipOf(subjectLine.id);
    check(
      'and the payslip still prints the same size for the same month',
      octPayslipAfter.status === 200 && octPayslipAfter.size === octPayslip.size,
      { before: octPayslip.size, after: octPayslipAfter.size },
    );

    /* ---- the next month is priced at the new rate ---- */
    const november = await owner.post('/api/payroll/runs', { year: 2026, month: 11 });
    const novRunId = november.body?.run?.id;
    check('a run is prepared for November', Boolean(novRunId), november.body);
    const novLines = await linesOf(novRunId);
    const novLine = novLines.find((line) => Number(line.employeeId ?? line.employee_id) === subjectId);
    check('November is priced at the new rate: 3 days at 2000', Number(novLine?.grossAmount) === 6000, novLine);
    check('so its net is 3000 more than the approved month', Number(novLine?.netAmount) === subjectNet + 3000, {
      october: subjectNet,
      november: Number(novLine?.netAmount),
    });

    /* ---- and the approved month still does not move ---- */
    const octLinesFinal = await linesOf(runId);
    check(
      'preparing the next month leaves the approved one alone',
      JSON.stringify(octLinesFinal.map((line) => [line.id, line.netAmount])) ===
        JSON.stringify(octLines.map((line) => [line.id, line.netAmount])),
    );
    const recompute = await owner.post(`/api/payroll/runs/${runId}/recompute`, {});
    check('recomputing an approved month is refused', recompute.status === 409, recompute.body);

    /* ---- every change names the account that made it ---- */
    const audit = await owner.get('/api/audit?limit=20');
    const items = audit.body?.items || [];
    const priceChange = items.find((row) => row.action === 'employee.update');
    check('the price change is in the log', Boolean(priceChange), items.slice(0, 3).map((row) => row.action));
    check(
      'and the log names the account, not "the system"',
      Boolean(priceChange && (priceChange.actor_email || priceChange.actor_username || priceChange.actor_name_ar)),
      priceChange,
    );

    /* ---- penalties and the holiday calendar are logged too ---- */
    const holiday = await owner.post('/api/holidays', { date: '2027-03-01', name_ar: 'اختبار', name_en: 'Test' });
    const holidayId = holiday.body?.holiday?.id;
    check('a holiday can be added', Boolean(holidayId), holiday.body);
    const penalty = await owner.post('/api/penalties', {
      name_ar: 'جزاء اختبار السجل',
      name_en: 'Log test penalty',
      kind: 'fixed',
      amount: 100,
    });
    const penaltyId = penalty.body?.penalty?.id;
    check('a penalty can be added', Boolean(penaltyId), penalty.body);
    await owner.patch(`/api/penalties/${penaltyId}`, { amount: 250, reason: 'اختبار' });
    await owner.request('DELETE', `/api/holidays/${holidayId}`);

    const logAfter = (await owner.get('/api/audit?limit=20')).body?.items || [];
    const created = logAfter.find((row) => row.action === 'holiday.create' && row.entity_id === String(holidayId));
    const removed = logAfter.find((row) => row.action === 'holiday.delete' && row.entity_id === String(holidayId));
    const edited = logAfter.find((row) => row.action === 'penalty.update' && row.entity_id === String(penaltyId));
    check('adding a holiday is logged with its date', Boolean(created) && String(created.after_json).includes('2027-03-01'), created);
    check(
      'deleting it is logged with the value before it went',
      Boolean(removed) && String(removed.before_json).includes('2027-03-01'),
      removed,
    );
    check(
      'editing a penalty is logged with the old and the new amount',
      Boolean(edited) && String(edited.before_json).includes('100') && String(edited.after_json).includes('250'),
      edited,
    );
    check(
      'and the reason travels with it',
      Boolean(edited) && String(edited.after_json).includes('اختبار'),
      edited?.after_json,
    );
  } finally {
    server.kill();
  }

  console.log('\n' + '─'.repeat(52));
  console.log(`\x1b[1mResult:\x1b[0m ${passed} passed, ${failed} failed`);
  if (failed) {
    console.error('\x1b[31mSome checks failed.\x1b[0m');
    process.exit(1);
  }
  console.log('\x1b[32mA new price starts next month; an approved month never moves.\x1b[0m');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
