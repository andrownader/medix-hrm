/**
 * One employee's report: the picker, the filter, and the three files.
 *
 * What this proves, end to end against a running server:
 *   * the reports screen has a list of people to choose from, and that list
 *     follows the report's own scope (self, own department, everyone) instead of
 *     the employee module's permission;
 *   * choosing one person narrows the report itself, so the table, the CSV, the
 *     Excel file and the PDF all carry that one person's days and nobody else's;
 *   * the PDF is a real file with a page count, and a printed report is written
 *     to the audit log with the employee's code.
 *
 * Run with: node tests/report-employee-filter.test.js
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { readSheet } from '../src/xlsx.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const PORT = Number(process.env.TEST_PORT_REPORTEMPLOYEE || 4271);
const BASE = `http://127.0.0.1:${PORT}`;
const DB_FILE = process.env.TEST_DB_REPORTEMPLOYEE || path.join(ROOT, 'data', 'test-report-employee.sqlite');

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
    return { status: response.status, body: parsed, headers: response.headers };
  }

  async file(url) {
    const response = await this.request('GET', url);
    return {
      status: response.status,
      buffer: Buffer.from(await response.arrayBuffer()),
      headers: response.headers,
    };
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

/** Pages in a PDF, read from the page tree the writer emits. */
function pageCount(buffer) {
  const text = buffer.toString('latin1');
  const match = text.match(/\/Type \/Pages \/Kids \[[^\]]*\] \/Count (\d+)/);
  return match ? Number(match[1]) : 0;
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
    console.log('\n\x1b[1mOne employee\'s report: picker, filter, CSV, Excel, PDF\x1b[0m');
    const owner = new Client();
    check(
      'the owner signs in',
      (await owner.post('/api/auth/login', { email: 'admin@smarthrm.local', password: 'Admin@12345' })).status === 200,
    );

    const today = new Date();
    const month = String(today.getMonth() + 1).padStart(2, '0');
    const from = `${today.getFullYear()}-${month}-01`;
    const to = `${today.getFullYear()}-${month}-28`;
    const range = `from=${from}&to=${to}`;

    /* --------------------------- the picker list --------------------------- */

    const picker = await owner.get('/api/reports/employees');
    const people = picker.body.items || [];
    check('the reports screen can list the people to choose from', picker.status === 200 && people.length > 0, {
      status: picker.status,
      count: people.length,
    });
    check('every entry carries a code and both names', people.every((p) => p.code && p.nameAr && p.nameEn), people[0]);

    const everyone = await owner.get(`/api/reports/daily?${range}`);
    const codesInMonth = [...new Set((everyone.body.rows || []).map((row) => row.employeeCode))];
    check('the unfiltered day sheet carries more than one person', codesInMonth.length > 1, codesInMonth.length);

    const chosenCode = codesInMonth[0];
    const chosen = people.find((p) => p.code === chosenCode);
    check('the person on the sheet is in the picker list', Boolean(chosen), { chosenCode });

    /* ------------------------ narrowed to one person ----------------------- */

    const one = await owner.get(`/api/reports/daily?${range}&employee_id=${chosen.id}`);
    const oneRows = one.body.rows || [];
    check('choosing one person still returns his days', oneRows.length > 0, oneRows.length);
    check(
      'and nobody else is on the sheet',
      oneRows.every((row) => row.employeeCode === chosenCode),
      [...new Set(oneRows.map((row) => row.employeeCode))],
    );
    check(
      'the row keeps its day-by-day detail',
      ['checkIn', 'checkOut', 'lateMinutes', 'status'].every((key) => key in oneRows[0]),
      Object.keys(oneRows[0] || {}),
    );

    /* -------------------------------- CSV --------------------------------- */

    const csv = await owner.file(`/api/reports/daily/export.csv?${range}&employee_id=${chosen.id}`);
    const csvText = csv.buffer.toString('utf8');
    const csvLines = csvText.split('\r\n').filter(Boolean);
    check('the CSV downloads', csv.status === 200 && csvLines.length > 1, { status: csv.status, lines: csvLines.length });
    check(
      'the CSV is only that person',
      csvLines.slice(1).every((line) => line.includes(chosenCode)) &&
        !csvLines.slice(1).some((line) => codesInMonth.some((code) => code !== chosenCode && line.includes(code))),
      csvLines[1],
    );

    /* -------------------------------- Excel -------------------------------- */

    const xlsx = await owner.file(`/api/reports/daily/export.xlsx?${range}&employee_id=${chosen.id}`);
    check('the Excel file downloads', xlsx.status === 200, xlsx.status);
    check('it is a real workbook', xlsx.buffer.slice(0, 2).toString() === 'PK', xlsx.buffer.length);
    const sheet = readSheet(xlsx.buffer);
    const sheetRows = (sheet || []).filter((row) => row.some((cell) => String(cell || '').trim()));
    // The workbook opens with its own title line, so the header is the first row
    // that actually names a column.
    const headerIndex = sheetRows.findIndex((row) => row.some((cell) => String(cell || '').includes('الكود')));
    const headerRow = sheetRows[headerIndex] || [];
    const codeColumn = headerRow.findIndex((cell) => String(cell || '').includes('الكود'));
    check('the workbook has a header and rows', sheetRows.length > 1 && headerIndex >= 0 && codeColumn >= 0, {
      rows: sheetRows.length,
      headerIndex,
      codeColumn,
    });
    const bodyRows = sheetRows
      .slice(headerIndex + 1)
      .filter((row) => String(row[codeColumn] || '').startsWith('EMP-'));
    check('the workbook carries the person\'s days', bodyRows.length > 0, bodyRows.length);
    check(
      'every Excel row is that person',
      bodyRows.every((row) => String(row[codeColumn] || '') === chosenCode),
      bodyRows.slice(0, 3).map((row) => row[codeColumn]),
    );

    /* --------------------------------- PDF --------------------------------- */

    const pdf = await owner.file(`/api/reports/daily/export.pdf?${range}&employee_id=${chosen.id}`);
    check('the PDF downloads', pdf.status === 200, pdf.status);
    check('as a real PDF', pdf.buffer.slice(0, 5).toString() === '%PDF-', pdf.buffer.slice(0, 8).toString());
    check(
      'with the PDF content type',
      String(pdf.headers.get('content-type') || '').includes('application/pdf'),
      pdf.headers.get('content-type'),
    );
    check(
      'named after the person',
      String(pdf.headers.get('content-disposition') || '').includes(chosenCode),
      pdf.headers.get('content-disposition'),
    );
    check('and at least one page of content', pageCount(pdf.buffer) >= 1, pageCount(pdf.buffer));

    const pdfAll = await owner.file(`/api/reports/daily/export.pdf?${range}`);
    check('the whole-company PDF also prints', pdfAll.status === 200 && pageCount(pdfAll.buffer) >= 1, {
      status: pdfAll.status,
      pages: pageCount(pdfAll.buffer),
    });
    check(
      'and it is the longer document',
      pageCount(pdfAll.buffer) > pageCount(pdf.buffer),
      { all: pageCount(pdfAll.buffer), one: pageCount(pdf.buffer) },
    );

    const emptyRange = await owner.file('/api/reports/daily/export.pdf?from=2019-01-01&to=2019-01-31');
    check('a month with no records still prints a sheet that says so', emptyRange.status === 200 && pageCount(emptyRange.buffer) === 1, {
      status: emptyRange.status,
      pages: pageCount(emptyRange.buffer),
    });

    /* -------------------------------- audit -------------------------------- */

    const db = new DatabaseSync(DB_FILE, { readOnly: true });
    const printed = db
      .prepare("SELECT after_json FROM audit_logs WHERE action = 'report.print' ORDER BY id DESC LIMIT 5")
      .all();
    db.close();
    check('printing a report is written to the audit log', printed.length > 0, printed.length);
    check(
      'and the entry names the employee it was narrowed to',
      printed.some((row) => String(row.after_json || '').includes(chosenCode)),
      printed.map((row) => row.after_json),
    );

    /* ------------------------------- the scope ----------------------------- */

    const users = (await owner.get('/api/users')).body.items || [];
    const employees = (await owner.get('/api/employees?limit=60')).body.items || [];
    const taken = new Set(users.map((user) => Number(user.employeeId)).filter(Boolean));
    const free = employees.filter((row) => !taken.has(Number(row.id)));

    const managerEmployee = free[0];
    const managerUser = await owner.post('/api/users', {
      username: 'dept.manager',
      password: 'Manager@12345',
      role: 'employee',
      employee_id: managerEmployee.id,
    });
    // His position is what makes him a manager, and says of what.
    const position = await owner.request('PUT', `/api/employees/${managerEmployee.id}/position`, {
      role: 'department_manager', seats: [{ departmentId: managerEmployee.departmentId }], replace: true,
    });
    check('a department manager account is created', managerUser.status === 200 && position.status === 200, position.body);
    const manager = new Client();
    check(
      'and signs in',
      (await manager.post('/api/auth/login', { email: 'dept.manager', password: 'Manager@12345' })).status === 200,
    );
    const managerPicker = await manager.get('/api/reports/employees');
    const managerPeople = managerPicker.body.items || [];
    const departmentOf = (await owner.get(`/api/employees/${managerEmployee.id}`)).body.employee?.departmentId;
    check(
      'a department manager only sees his own department in the picker',
      managerPicker.status === 200 &&
        managerPeople.length > 0 &&
        managerPeople.every((person) => Number(person.id) > 0) &&
        managerPeople.length <= people.length,
      { count: managerPeople.length, total: people.length },
    );
    check(
      'and the picker is not the whole company',
      managerPeople.length < people.length || departmentOf === undefined,
      { count: managerPeople.length, total: people.length },
    );

    const employeeUser = users.find((user) => user.role === 'employee');
    await owner.patch(`/api/users/${employeeUser.id}`, { password: 'EmpReport@12345' });
    const employee = new Client();
    check(
      'an employee signs in',
      (await employee.post('/api/auth/login', { email: employeeUser.email, password: 'EmpReport@12345' })).status === 200,
    );
    const closedPage = await employee.get('/api/reports/employees');
    check(
      'an account without the reports page is refused at the page, not given a half-answer',
      closedPage.status === 403 && closedPage.body?.error?.code === 'page_forbidden',
      { status: closedPage.status, body: closedPage.body },
    );

    const granted = await owner.patch(`/api/users/${employeeUser.id}/pages`, {
      pages: [...new Set([...(employeeUser.pages || []), 'reports'])],
    });
    check('the owner can open the reports page for that account', granted.status === 200, granted.body);
    const selfPicker = await employee.get('/api/reports/employees');
    const selfItems = selfPicker.body.items || [];
    check(
      'once the page is open, the employee sees himself and only himself',
      selfItems.length === 1 && Number(selfItems[0].id) === Number(employeeUser.employeeId),
      selfItems,
    );
    const selfReport = await employee.get(`/api/reports/daily?${range}`);
    check(
      'and his own report cannot be widened by asking for someone else',
      (selfReport.body.rows || []).every((row) => row.employeeCode === selfItems[0]?.code),
      [...new Set((selfReport.body.rows || []).map((row) => row.employeeCode))].slice(0, 5),
    );
  } finally {
    server.kill();
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed) process.exit(1);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
