/**
 * The payroll report: the month's run as a sheet, with a real Excel export.
 *
 * Run with: node tests/payroll-report.test.js
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const PORT = Number(process.env.TEST_PORT_PAYREPORT || 4213);
const BASE = `http://127.0.0.1:${PORT}`;
const DB_FILE = process.env.TEST_DB_PAYREPORT || path.join(ROOT, 'data', 'test-payroll-report.sqlite');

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
    console.log('\n\x1b[1mPayroll report\x1b[0m');
    const admin = new Client();
    check('owner signs in', (await admin.post('/api/auth/login', {
      email: 'admin@smarthrm.local',
      password: 'Admin@12345',
    })).status === 200);

    const run = await admin.post('/api/payroll/runs', { year: 2026, month: 12 });
    check('a run exists for the month', run.status === 200, run.body);
    const runId = run.body.run.id;
    const detail = await admin.get(`/api/payroll/runs/${runId}`);
    const lines = detail.body.lines;

    const report = await admin.get('/api/reports/payroll?year=2026&month=12');
    check('the payroll report answers', report.status === 200, report.body);
    check('it lists every line of the run', report.body.rows.length === lines.length, {
      rows: report.body.rows.length,
      lines: lines.length,
    });
    check('it carries the sheet columns', report.body.columns.some((column) => column.key === 'netAmount'));
    check('it names the run it read', report.body.meta.runId === runId, report.body.meta);
    const netTotal = lines.reduce((sum, line) => sum + Number(line.netAmount || 0), 0);
    check('the totals row adds up the net', near(report.body.totals[0].values.netAmount, netTotal), {
      totals: report.body.totals[0].values.netAmount,
      expected: netTotal,
    });
    check('and the approved deductions', near(
      report.body.totals[0].values.deductionAmount,
      lines.reduce((sum, line) => sum + Number(line.deductionAmount || 0), 0),
    ));

    // The treasury figure: one number, with the components that explain it.
    const grand = report.body.grandTotal;
    check('the report carries a disbursement total', Boolean(grand) && grand.labelAr.includes('الخزنة'), grand);
    check('it equals the net of every line', near(grand.net, netTotal), { grand: grand.net, expected: netTotal });
    check('it counts the employees', grand.employees === lines.length);
    const componentKeys = grand.components.map((item) => item.key);
    check(
      'with the four components the owner named',
      ['deductionAmount', 'loanAmount', 'insuranceAmount', 'incentiveAmount'].every((key) => componentKeys.includes(key)),
      componentKeys,
    );

    const emptyMonth = await admin.get('/api/reports/payroll?year=2027&month=2');
    check('a month with no run says so instead of an empty sheet', emptyMonth.status === 200
      && emptyMonth.body.rows.length === 0
      && Boolean(emptyMonth.body.meta.noteAr), emptyMonth.body.meta);

    const csv = await admin.request('GET', '/api/reports/payroll/export.csv?year=2026&month=12');
    const csvBytes = Buffer.from(await csv.arrayBuffer());
    const csvText = csvBytes.toString('utf8');
    check('the CSV is sent as a download', String(csv.headers.get('content-disposition') || '').includes('attachment'));
    check(
      'the CSV starts with the UTF-8 BOM',
      csvBytes[0] === 0xef && csvBytes[1] === 0xbb && csvBytes[2] === 0xbf,
      csvBytes.slice(0, 6),
    );
    check('the CSV carries the Arabic headers', csvText.includes('الصافي') && csvText.includes('الجزاءات'));
    check('the CSV ends with the totals row', csvText.trimEnd().split('\r\n').pop().includes('الإجمالي'), csvText.trimEnd().split('\r\n').pop()?.slice(0, 80));

    const xlsx = await admin.request('GET', '/api/reports/payroll/export.xlsx?year=2026&month=12');
    const xlsxBuffer = Buffer.from(await xlsx.arrayBuffer());
    check('the Excel file is sent as a download', String(xlsx.headers.get('content-disposition') || '').includes('.xlsx'));
    check('it is a real zip workbook', xlsxBuffer.slice(0, 2).toString() === 'PK' && xlsxBuffer.length > 1500, xlsxBuffer.length);
    check('with the Excel content type', String(xlsx.headers.get('content-type')).includes('spreadsheetml.sheet'));

    // Employees must never read payroll, even through the report engine.
    const employee = new Client();
    check('employee signs in', (await employee.post('/api/auth/login', {
      email: 'employee@smarthrm.local',
      password: 'Employee@12345',
    })).status === 200);
    const employeeTry = await employee.get('/api/reports/payroll?year=2026&month=12');
    check('an employee cannot read the payroll report', employeeTry.status === 403, employeeTry.body);
    const employeeXlsx = await employee.request('GET', '/api/reports/payroll/export.xlsx?year=2026&month=12');
    check('nor download it as Excel', employeeXlsx.status === 403);
    const employeeCsv = await employee.request('GET', '/api/reports/payroll/export.csv?year=2026&month=12');
    check('nor as CSV', employeeCsv.status === 403);

    // HR is not payroll: only the owner, the system manager and finance read it.
    const users = await admin.get('/api/users');
    const hrRow = users.body.items.find((user) => user.role === 'hr_manager');
    check('there is an HR account to test with', Boolean(hrRow), users.body.items.map((u) => u.role));
    if (hrRow) {
      await admin.request('PATCH', `/api/users/${hrRow.id}`, { password: 'HrUser@12345' });
      const hr = new Client();
      const hrLogin = await hr.post('/api/auth/login', { email: hrRow.email, password: 'HrUser@12345' });
      check('HR signs in', hrLogin.status === 200, hrLogin.body);
      const hrReport = await hr.get('/api/reports/payroll?year=2026&month=12');
      check('HR cannot read the payroll report', hrReport.status === 403, hrReport.body);
      const hrXlsx = await hr.request('GET', '/api/reports/payroll/export.xlsx?year=2026&month=12');
      check('HR cannot export it as Excel', hrXlsx.status === 403);
    }

    // The print rules that keep the wide sheet on one landscape page.
    const css = fs.readFileSync(path.join(ROOT, 'public', 'css', 'app.css'), 'utf8');
    check('the print view is A4 landscape', css.includes('@page report-landscape') && css.includes('size: A4 landscape'));
    check('and it lets the table grow instead of clipping', css.includes('body:has(.report-payroll) .report-sheet .table-wrap'));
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
