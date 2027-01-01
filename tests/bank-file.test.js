/**
 * The bank's salary transfer sheet.
 *
 * Alex Bank takes one sheet: PAYEE_NAME, ACCOUNT_NUMBER, AMOUNT, PAYMENT_TYPE.
 * This test reads the produced workbook back cell by cell and compares it with
 * the payroll report, so the file the treasury sends and the report the owner
 * checks can never drift apart. The treasury CSV stays available beside it.
 *
 * Run with: node tests/bank-file.test.js
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { readSheet, readZipEntries } from '../src/xlsx.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const PORT = Number(process.env.TEST_PORT_BANKFILE || 4250);
const BASE = `http://127.0.0.1:${PORT}`;
const DB_FILE = process.env.TEST_DB_BANKFILE || path.join(ROOT, 'data', 'test-bank-file.sqlite');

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

  async login(email, password) {
    return this.post('/api/auth/login', { email, password });
  }
}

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
    console.log('\n\x1b[1mAlex Bank transfer sheet\x1b[0m');
    const owner = new Client();
    await owner.login('admin@smarthrm.local', 'Admin@12345');

    const run = await owner.post('/api/payroll/runs', { year: 2026, month: 12 });
    const runId = run.body?.run?.id;
    check('a run exists for the month', Boolean(runId), run.body);

    const draft = await owner.request('GET', `/api/payroll/runs/${runId}/bank-file`);
    await draft.arrayBuffer();
    check('a draft month has no bank file', draft.status === 409, draft.status);

    await owner.post(`/api/payroll/runs/${runId}/approve`, {});

    // The demo staff arrive without accounts: the file is refused, by name.
    const missing = await owner.request('GET', `/api/payroll/runs/${runId}/bank-file`);
    const missingBody = await missing.json();
    const missingList = missingBody?.error?.details?.missing || [];
    const totalLines = missingBody?.error?.details?.total || 0;
    check('without account numbers the file is refused', missing.status === 409, missingBody);
    check(
      'the refusal counts who is missing out of the run',
      missingList.length > 0 && missingBody.error.details.missingCount === missingList.length && totalLines >= missingList.length,
      missingBody.error?.details,
    );
    check(
      'and it names every one of them',
      missingList.every((row) => row.name && row.code),
      missingList.slice(0, 3),
    );
    check(
      'the sentence says how many are missing',
      String(missingBody?.error?.message || '').includes(String(missingList.length)),
      missingBody?.error?.message,
    );

    // Give every line an account and a bank, then the file appears.
    const db = new DatabaseSync(DB_FILE);
    db.prepare(
      "UPDATE employees SET bank_name = 'Alex Bank', bank_account = '152007' || printf('%06d', id) WHERE archived_at IS NULL",
    ).run();
    const staffCount = Number(db.prepare('SELECT COUNT(*) AS c FROM employees WHERE archived_at IS NULL').get().c);
    db.close();

    const response = await owner.request('GET', `/api/payroll/runs/${runId}/bank-file`);
    const bytes = Buffer.from(await response.arrayBuffer());
    check('the file is produced once every line has an account', response.status === 200, bytes.toString('utf8').slice(0, 200));
    check(
      'it is sent as an Excel download with a real name',
      String(response.headers.get('content-type') || '').includes('spreadsheetml.sheet') &&
        String(response.headers.get('content-disposition') || '').includes('.xlsx'),
      response.headers.get('content-disposition'),
    );
    check(
      'the format is stated on the file itself',
      String(response.headers.get('x-bank-file-format') || '').startsWith('alexbank-xlsx'),
      response.headers.get('x-bank-file-format'),
    );

    const entries = readZipEntries(bytes);
    const workbookXml = entries.get('xl/workbook.xml').toString('utf8');
    const sheetName = (workbookXml.match(/<sheet name="([^"]+)"/) || [])[1];
    check('the sheet is called Sheet1, as the bank’s template is', sheetName === 'Sheet1', sheetName);
    check('the workbook is a real zip', bytes.slice(0, 2).toString() === 'PK', bytes.slice(0, 2).toString());
    check(
      'the strings live in a shared-strings part, like the template',
      entries.has('xl/sharedStrings.xml'),
      [...entries.keys()],
    );

    const sheet = readSheet(bytes);
    check(
      'the header row is exactly the bank’s four columns',
      JSON.stringify(sheet[0]) === JSON.stringify(['PAYEE_NAME', 'ACCOUNT_NUMBER', 'AMOUNT', 'PAYMENT_TYPE']),
      sheet[0],
    );
    check('one header row and nothing else above it', sheet[0][0] === 'PAYEE_NAME');
    check(
      'every row is a salary line',
      sheet.slice(1).every((row) => row[3] === 'Salary'),
      sheet.slice(1, 3).map((row) => row[3]),
    );

    // The amount is the report's net, not a number computed a second time.
    const report = await owner.get('/api/reports/payroll?year=2026&month=12');
    // Somebody whose deductions took the whole month has nothing to be sent.
    const lines = (report.body.rows || []).filter((row) => row.payableAmount > 0);
    check('everybody with money to receive is one row', report.body.rows.length === staffCount && sheet.length === lines.length + 1, { rows: sheet.length - 1, paid: lines.length });
    // Both lists are ordered by employee code, so they line up row for row.
    const sorted = [...lines].sort((a, b) => String(a.employeeCode).localeCompare(String(b.employeeCode)));
    const fileRows = sheet.slice(1);
    let nameMismatch = [];
    let amountMismatch = [];
    fileRows.forEach((row, index) => {
      const line = sorted[index];
      if (!line) return;
      if (String(line.employee || '').trim() !== String(row[0]).trim()) {
        nameMismatch.push({ file: row[0], report: line.employee, code: line.employeeCode });
      }
      if (!near(line.netAmount, row[2])) {
        amountMismatch.push({ name: row[0], file: row[2], report: line.netAmount });
      }
    });
    check('each row carries the report’s name for that employee', nameMismatch.length === 0, nameMismatch.slice(0, 3));
    check('and the amount is the report’s net for that person', amountMismatch.length === 0, amountMismatch.slice(0, 3));

    const fileTotal = sheet.slice(1).reduce((sum, row) => sum + Number(row[2] || 0), 0);
    const reportTotal = lines.reduce((sum, row) => sum + Number(row.netAmount || 0), 0);
    check('the whole file adds up to the report total', near(fileTotal, reportTotal), { file: fileTotal, report: reportTotal });

    const accounts = sheet.slice(1).map((row) => String(row[1]));
    check(
      'every account is the stored number, in full',
      accounts.every((account) => /^\d{12}$/.test(account)) && new Set(accounts).size === accounts.length,
      accounts.slice(0, 3),
    );

    // The account is a number in the sheet, as the bank's own template has it.
    const sheetXml = entries.get('xl/worksheets/sheet1.xml').toString('utf8');
    check(
      'the account column is numeric, not text',
      /<c r="B2" s="2"><v>\d+<\/v><\/c>/.test(sheetXml),
      (sheetXml.match(/<c r="B2"[^/]*\/>/) || [])[0],
    );
    check(
      'the amount column is numeric with two decimals',
      /<c r="C2" s="3"><v>[\d.]+<\/v><\/c>/.test(sheetXml),
      (sheetXml.match(/<c r="C2"[^/]*\/>/) || [])[0],
    );

    // A malformed account is refused by name instead of being sent as zero.
    const db2 = new DatabaseSync(DB_FILE);
    const victim = db2.prepare('SELECT id, employee_code FROM employees WHERE archived_at IS NULL LIMIT 1').get();
    db2.prepare("UPDATE employees SET bank_account = 'EG380019000500000000' WHERE id = ?").run(victim.id);
    db2.close();
    const malformed = await owner.request('GET', `/api/payroll/runs/${runId}/bank-file`);
    const malformedBody = await malformed.json();
    check('an account that is not a number stops the file', malformed.status === 409, malformedBody);
    check(
      'and the refusal names that employee',
      (malformedBody?.error?.details?.invalid || []).some((row) => row.code === victim.employee_code),
      malformedBody?.error?.details,
    );

    const db3 = new DatabaseSync(DB_FILE);
    db3.prepare("UPDATE employees SET bank_account = '152007999999' WHERE id = ?").run(victim.id);
    db3.close();

    // The treasury CSV is still there, unchanged.
    const csv = await owner.request('GET', `/api/payroll/runs/${runId}/bank-file?format=csv`);
    const csvBytes = Buffer.from(await csv.arrayBuffer());
    const csvText = csvBytes.toString('utf8');
    check('the CSV is still produced', csv.status === 200, csvText.slice(0, 120));
    check('as a CSV download', String(csv.headers.get('content-disposition') || '').includes('.csv'));
    check('with the UTF-8 BOM', csvBytes[0] === 0xef && csvBytes[1] === 0xbb && csvBytes[2] === 0xbf);
    check(
      'with the treasury’s five columns',
      ['كود الموظف', 'اسم الموظف', 'البنك', 'رقم الحساب', 'الصافي'].every((header) => csvText.split('\r\n')[0].includes(header)),
      csvText.split('\r\n')[0],
    );

    // A person paid in cash is not in the transfer file at all: leaving him in it
    // would pay him twice - once by transfer, once by hand.
    const db4 = new DatabaseSync(DB_FILE);
    const cash = db4
      .prepare(
        "SELECT id, first_name_ar || ' ' || last_name_ar AS name FROM employees WHERE archived_at IS NULL ORDER BY employee_code LIMIT 1",
      )
      .get();
    db4.prepare("UPDATE employees SET pay_method = 'manual', bank_account = '152007888888' WHERE id = ?").run(cash.id);
    const cashNoAccount = db4
      .prepare(
        "SELECT id, first_name_ar || ' ' || last_name_ar AS name FROM employees WHERE archived_at IS NULL ORDER BY employee_code DESC LIMIT 1",
      )
      .get();
    db4.prepare("UPDATE employees SET pay_method = 'manual', bank_account = NULL WHERE id = ?").run(cashNoAccount.id);
    // The month keeps the choice it was approved with, so the lines say it too,
    // as they would had both been paid in cash before the approval.
    db4.prepare("UPDATE payroll_lines SET pay_method = 'manual' WHERE run_id = ? AND employee_id IN (?, ?)").run(runId, cash.id, cashNoAccount.id);
    db4.close();

    const withCash = await owner.request('GET', `/api/payroll/runs/${runId}/bank-file`);
    const cashBytes = Buffer.from(await withCash.arrayBuffer());
    check('the file is still produced while two people are paid in cash', withCash.status === 200, cashBytes.toString('utf8').slice(0, 200));
    const cashSheet = readSheet(cashBytes);
    const cashNames = cashSheet.slice(1).map((row) => String(row[0]).trim());
    check(
      'a cash-paid employee with an account is not in the transfer sheet',
      !cashNames.includes(String(cash.name).trim()),
      { name: cash.name, first: cashNames.slice(0, 3) },
    );
    check(
      'a cash-paid employee with no account does not hold the file back',
      !cashNames.includes(String(cashNoAccount.name).trim()),
      { name: cashNoAccount.name },
    );
    const byBank = (await owner.get('/api/reports/payroll?year=2026&month=12&pay_method=bank')).body.rows.filter((row) => row.payableAmount > 0);
    check(
      'and the sheet carries only the bank-paid lines',
      byBank.length < lines.length && cashSheet.length === byBank.length + 1,
      { rows: cashSheet.length - 1, byBank: byBank.length },
    );

    // The payroll report's own Excel and CSV exports are untouched.
    const reportXlsx = await owner.request('GET', '/api/reports/payroll/export.xlsx?year=2026&month=12');
    const reportBytes = Buffer.from(await reportXlsx.arrayBuffer());
    check('the payroll report still exports as Excel', reportXlsx.status === 200 && reportBytes.slice(0, 2).toString() === 'PK');
    const reportCsv = await owner.request('GET', '/api/reports/payroll/export.csv?year=2026&month=12');
    const reportCsvText = Buffer.from(await reportCsv.arrayBuffer()).toString('utf8');
    check('and still exports as CSV', reportCsv.status === 200 && reportCsvText.includes('الصافي'));

    // Nobody outside payroll gets the file.
    const employee = new Client();
    await employee.login('employee@smarthrm.local', 'Employee@12345');
    const employeeTry = await employee.request('GET', `/api/payroll/runs/${runId}/bank-file`);
    await employeeTry.arrayBuffer();
    check('an employee cannot download the transfer file', employeeTry.status === 403, employeeTry.status);
  } finally {
    server.kill();
    await new Promise((resolve) => server.once('exit', resolve));
  }

  console.log(`\nResult: ${passed} passed, ${failed} failed\n`);
  process.exit(failed ? 1 : 0);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
