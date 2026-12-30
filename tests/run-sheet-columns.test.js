/**
 * The run sheet: overtime and lateness columns that let the net be reconciled by hand.
 *
 * Run with: node tests/payroll-report.test.js
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const PORT = Number(process.env.TEST_PORT_RUNSHEET || 4214);
const BASE = `http://127.0.0.1:${PORT}`;
const DB_FILE = process.env.TEST_DB_RUNSHEET || path.join(ROOT, 'data', 'test-run-sheet.sqlite');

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
const near = (a, b) => Math.abs(Number(a || 0) - Number(b || 0)) < 0.011;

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
    return { status: response.status, body: parsed, headers: response.headers };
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
    console.log('\n\x1b[1mRun sheet: overtime and lateness\x1b[0m');
    const admin = new Client();
    check('owner signs in', (await admin.post('/api/auth/login', {
      email: 'admin@smarthrm.local',
      password: 'Admin@12345',
    })).status === 200);

    const run = await admin.post('/api/payroll/runs', { year: 2026, month: 12 });
    check('a run exists for the month', run.status === 200, run.body);
    const detail = await admin.get(`/api/payroll/runs/${run.body.run.id}`);
    const lines = detail.body.lines || [];
    check('the run lists lines', lines.length > 0, { count: lines.length });

    // The two columns read these fields, so they have to be on every line.
    const withFields = lines.filter((line) =>
      ['overtimeAmount', 'overtimeHours', 'latenessAmount', 'lateHours'].every(
        (key) => typeof line[key] === 'number' && Number.isFinite(line[key]),
      ),
    );
    check('every line carries overtime and lateness as numbers', withFields.length === lines.length, {
      lines: lines.length,
      withFields: withFields.length,
    });

    // Each line's figure is the sum of its own shifts, not a month-wide number
    // dropped on the line: the sheet and the payslip have to agree.
    const summed = lines.every((line) => {
      const buckets = line.shiftBreakdown || [];
      const overtime = buckets.reduce((sum, bucket) => sum + Number(bucket.overtimeAmount || 0), 0);
      const lateness = buckets.reduce((sum, bucket) => sum + Number(bucket.latenessDeduction || 0), 0);
      return near(overtime, line.overtimeAmount) && near(lateness, line.latenessAmount);
    });
    check('the overtime and lateness figures are the sum of the line\'s shifts', summed);

    // A column that is always a dash proves nothing: the month has both.
    const withOvertime = lines.filter((line) => Number(line.overtimeAmount || 0) > 0);
    const withLateness = lines.filter((line) => Number(line.latenessAmount || 0) > 0);
    check('the month has overtime to show', withOvertime.length > 0, { count: withOvertime.length });
    check('the month has lateness to show', withLateness.length > 0, { count: withLateness.length });

    // The point of the two columns: gross + overtime - lateness - the rest = net.
    const reconciling = lines.every((line) => {
      const breakdown = line.breakdown || {};
      const deductions =
        Number(breakdown.absenceDeduction || 0) +
        Number(line.latenessAmount || 0) +
        Number(breakdown.earlyDepartureDeduction || 0) +
        Number(line.insuranceAmount || 0) +
        Number(line.loanAmount || 0) +
        Number(line.deductionAmount || 0);
      const expected = Math.max(
        0,
        Number(line.grossAmount || 0) + Number(line.incentiveAmount || 0) + Number(line.overtimeAmount || 0) - deductions,
      );
      return near(expected, line.netAmount);
    });
    check('gross + overtime − lateness − the rest = net on every line', reconciling);

    // One worked example, spelled out, so the arithmetic is visible in the log.
    const sample = withOvertime[0];
    if (sample) {
      const breakdown = sample.breakdown || {};
      console.log(
        `    ${sample.employeeCode}: ${sample.grossAmount} gross + ${sample.overtimeAmount} overtime ` +
          `− ${sample.latenessAmount} lateness − ${breakdown.absenceDeduction || 0} absence ` +
          `− ${breakdown.earlyDepartureDeduction || 0} early − ${sample.insuranceAmount || 0} insurance ` +
          `− ${sample.loanAmount || 0} loan − ${sample.deductionAmount || 0} approved = ${sample.netAmount}`,
      );
    }

    // The screen itself: both columns are in the run sheet, in Arabic.
    const view = fs.readFileSync(path.join(ROOT, 'public', 'js', 'views', 'payroll.js'), 'utf8');
    check('the run sheet has an overtime column', view.includes("label: t('pay.overtime')"));
    check('the run sheet has a lateness column', view.includes("label: t('pay.lateness')"));
    // A line with no days to price is not a missing price: the owner's sheet
    // must not carry a false alarm on employees who had no shifts.
    const zeroLines = lines.filter(
      (line) => Number(line.scheduledShifts || 0) + Number(line.paidShifts || 0) + Number(line.absentShifts || 0) === 0,
    );
    check('a line with no shifts is not flagged as missing a price', zeroLines.every((line) => line.missingRate !== true), {
      zeroLines: zeroLines.map((line) => ({ code: line.employeeCode, missingRate: line.missingRate })),
    });
    const priced = lines.filter((line) => line.shiftRate != null);
    check('the priced lines are not flagged either', priced.every((line) => line.missingRate !== true));
    check('the run sheet has an absence-money column', view.includes("label: t('pay.absenceDeduction')"));
    check('the paid-shift column is relabelled so it cannot be confused with worked', view.includes("t('pay.paidShiftsSplit')"));
    check('the code and name columns are pinned', /label: t\('common\.code'\), sticky: true/.test(view) && /label: t\('common\.employee'\), sticky: true/.test(view));
    check('the table can render a totals row', fs.readFileSync(path.join(ROOT, 'public', 'js', 'ui.js'), 'utf8').includes("'tfoot'"));
    check('the sheet carries the shared print letterhead and footline', view.includes('printLetterhead(') && view.includes('printFootline('));
    const uiSource = fs.readFileSync(path.join(ROOT, 'public', 'js', 'ui.js'), 'utf8');
    check(
      'the letterhead carries the lab logo and the MEDIX mark',
      uiSource.includes("src: '/assets/logo-print.png'") && uiSource.includes('plh-medix'),
    );
    check('the letterhead names who printed it', uiSource.includes('printActor(user)') && uiSource.includes("print.printedBy"));
    const printViews = ['reports.js', 'payslips.js', 'employees.js', 'employee-form.js', 'employee-position.js', 'accounts.js', 'payroll.js'];
    const missing = printViews.filter((file) => {
      const source = fs.readFileSync(path.join(ROOT, 'public', 'js', 'views', file), 'utf8');
      return !(source.includes('printLetterhead(') && source.includes('printFootline('));
    });
    check('every print view uses the shared letterhead and footline', missing.length === 0, { missing });
    const css = fs.readFileSync(path.join(ROOT, 'public', 'css', 'app.css'), 'utf8');
    check('print uses a landscape page for the run sheet', css.includes('body:has(.payroll-run-sheet)') && css.includes('page: report-landscape'));
    check('the print repeats the header and totals rows', css.includes('thead { display: table-header-group; }') && css.includes('tfoot { display: table-footer-group; }'));
    const netSum = lines.reduce((total, line) => total + Number(line.netAmount || 0), 0);
    const report = await admin.get('/api/reports/payroll?year=2026&month=12');
    const reportNet = report.body?.totals?.[0]?.values?.netAmount;
    check('the sheet total equals the report total', reportNet == null ? false : near(netSum, reportNet), { netSum, reportNet });
    // The dictionary lives in its own module now, because the server reads it too.
    const i18nSource = fs.readFileSync(path.join(ROOT, 'public', 'js', 'dict.js'), 'utf8');
    check('the lateness column is labelled in Arabic', /'pay\.lateness':\s*\['تأخير'/.test(i18nSource));
    check('the overtime column is labelled in Arabic', /'pay\.overtime':\s*\['الإضافي'/.test(i18nSource));
  } finally {
    server.kill();
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
