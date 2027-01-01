/**
 * Whole-system check on the local Cloudflare build, with demo data.
 *
 * Run with: node tests/cloud-flow.test.js
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../src/db.js';
import { seedDatabase } from '../src/seed.js';
import { exportDatabase, importDatabase } from '../src/portable.js';
import { ensureReferenceData } from '../src/install.js';
import { startCloud } from './helpers/wrangler.js';

const PORT = 4314;
const PORT_B = 4315;
const IMPORT_KEY = 'cloud-flow-test-key-not-a-real-secret';

let passed = 0;
let failed = 0;
function check(name, condition, detail) {
  if (condition) {
    passed += 1;
    console.log(`  \x1b[32m✓\x1b[0m ${name}`);
  } else {
    failed += 1;
    console.log(`  \x1b[31m✗\x1b[0m ${name}${detail ? ` — ${JSON.stringify(detail).slice(0, 500)}` : ''}`);
  }
}

function cairoDate(offsetDays = 0) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Cairo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
  if (offsetDays === 0) return parts;
  const [y, m, d] = parts.split('-').map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  date.setUTCDate(date.getUTCDate() + offsetDays);
  return date.toISOString().slice(0, 10);
}

function leaveRange(holidays = new Set(), count = 2, fromOffset = 1) {
  const cursor = new Date(`${cairoDate(fromOffset)}T00:00:00Z`);
  for (let guard = 0; guard < 60; guard += 1) {
    const dates = [];
    for (let i = 0; i < count; i += 1) {
      const day = new Date(cursor);
      day.setUTCDate(day.getUTCDate() + i);
      dates.push(day);
    }
    const ok = dates.every((day) => day.getUTCDay() <= 4 && !holidays.has(day.toISOString().slice(0, 10)));
    if (ok) {
      return {
        start: dates[0].toISOString().slice(0, 10),
        end: dates[dates.length - 1].toISOString().slice(0, 10),
      };
    }
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return { start: cairoDate(fromOffset), end: cairoDate(fromOffset + count - 1) };
}

class Client {
  constructor(base) {
    this.base = base;
    this.cookie = null;
  }

  async request(method, url, body) {
    const headers = { 'x-requested-with': 'fetch' };
    if (this.cookie) headers.cookie = this.cookie;
    if (body !== undefined) headers['content-type'] = 'application/json';
    const response = await fetch(`${this.base}${url}`, {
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

  login(email, password) {
    return this.post('/api/auth/login', { email, password });
  }
}

function stripLoginStamp(table) {
  if (!table?.columns || !table?.rows) return table;
  const index = table.columns.indexOf('last_login_at');
  if (index === -1) return table;
  return {
    columns: table.columns,
    rows: table.rows.map((row) => row.map((cell, i) => (i === index ? null : cell))),
  };
}

function tableDiff(left, right, { ignore = [] } = {}) {
  const names = new Set([...Object.keys(left.tables || {}), ...Object.keys(right.tables || {})]);
  const diffs = [];
  for (const name of [...names].sort()) {
    if (ignore.includes(name)) continue;
    const leftTable = name === 'users' ? stripLoginStamp(left.tables?.[name]) : left.tables?.[name];
    const rightTable = name === 'users' ? stripLoginStamp(right.tables?.[name]) : right.tables?.[name];
    if (JSON.stringify(leftTable ?? null) !== JSON.stringify(rightTable ?? null)) diffs.push(name);
  }
  return diffs;
}

const source = openDatabase(':memory:');
seedDatabase(source);
const dump = exportDatabase(source);
source.close();

const cloud = await startCloud({ port: PORT, vars: { IMPORT_KEY } });
let backupDump = null;
try {
  const imported = await fetch(`${cloud.base}/api/admin/import`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-import-key': IMPORT_KEY },
    body: JSON.stringify(dump),
  });
  check('demo data imports', imported.status === 200, { status: imported.status });

  const owner = new Client(cloud.base);
  const ownerLogin = await owner.login('admin@smarthrm.local', 'Admin@12345');
  check('the owner signs in', ownerLogin.status === 200, ownerLogin.body);

  const departments = await owner.get('/api/departments');
  const department = (departments.body.items || [])[0];
  const longName = 'عبدالرحمنمحمدعليحسنالشافعيالمحمدي';
  const roster = await owner.post('/api/employees/roster', {
    department_id: department.id,
    rows: [{ name_ar: longName, name_en: 'Cloud Flow Sample', account: '300000000001' }],
  });
  const newbie = roster.body?.created?.[0];
  check('a new employee is created with a temporary password', Boolean(newbie?.password), roster.body);

  const fresh = new Client(cloud.base);
  const firstLogin = await fresh.login(newbie.username, newbie.password);
  check('the new account must change its password', firstLogin.body?.user?.mustChangePassword === true, firstLogin.body);
  const changed = await fresh.post('/api/auth/change-password', {
    currentPassword: newbie.password,
    newPassword: 'CloudFlow@2026',
  });
  check('forced password change succeeds', changed.status === 200, changed.body);

  const found = await owner.get(`/api/employees?search=${encodeURIComponent(longName)}`);
  check('search finds the long Arabic name', found.body?.total === 1, found.body);

  const employee = new Client(cloud.base);
  await employee.login('employee@smarthrm.local', 'Employee@12345');
  const checkIn = await employee.post('/api/attendance/check-in', {
    method: 'gps',
    latitude: 30.0444,
    longitude: 31.2357,
    accuracy: 12,
  });
  check('check-in succeeds', checkIn.status === 200, checkIn.body);

  const meta = await employee.get('/api/meta');
  const typeId = Object.fromEntries((meta.body.leaveTypes || []).map((type) => [type.key, type.id]));
  const holidayDates = new Set(((await owner.get('/api/holidays')).body.items || []).map((item) => item.date));
  const leaveDates = leaveRange(holidayDates, 2);
  const substitutes = await employee.get('/api/leaves/substitutes');
  const colleaguePerson = (substitutes.body.items || []).find((person) => person.code === 'EMP-0005');
  const leave = await employee.post('/api/leaves', {
    leave_type_id: typeId.regular,
    start_date: leaveDates.start,
    end_date: leaveDates.end,
    reason: 'إجازة اعتيادية',
    substitute_employee_id: colleaguePerson?.id,
  });
  check('leave request is created', leave.status === 200 && Boolean(leave.body.approvalRequestId), leave.body);
  const approvalId = leave.body.approvalRequestId;

  const colleague = new Client(cloud.base);
  await colleague.login('colleague@smarthrm.local', 'Colleague@12345');
  const manager = new Client(cloud.base);
  await manager.login('manager@smarthrm.local', 'Manager@12345');
  const step1 = await colleague.post(`/api/approvals/${approvalId}/decide`, { decision: 'approve' });
  const step2 = await manager.post(`/api/approvals/${approvalId}/decide`, { decision: 'approve' });
  const step3 = await owner.post(`/api/approvals/${approvalId}/decide`, { decision: 'approve' });
  check(
    'leave passes every approval level',
    step1.status === 200 && step2.status === 200 && step3.status === 200 && step3.body.status === 'approved',
    { step1: step1.body, step2: step2.body, step3: step3.body },
  );

  // A holiday on the first day of that leave: tried and taken back, then really added and deleted.
  const leaveDays = async () => (await employee.get('/api/leaves')).body.items.find((item) => item.id === leave.body.id).days;
  const tried = await owner.post('/api/holidays/preview', { action: 'add', date: leaveDates.start, scope: 'all' });
  check('a holiday is tried without being written', tried.body.approved?.length === 1 && (await leaveDays()) === 2, tried.body);
  const feast = await owner.post('/api/holidays', { date: leaveDates.start, name_ar: 'عيد', name_en: 'Feast' });
  check('added, it gives the day of leave back', feast.status === 200 && (await leaveDays()) === 1, feast.body);
  const gone = await owner.request('DELETE', `/api/holidays/${feast.body.holiday?.id}`);
  check('deleted, it takes the day again', gone.status === 200 && (await leaveDays()) === 2);

  const now = new Date();
  const year = now.getFullYear();
  const month = now.getMonth() + 1;
  // A run with an unpriced person cannot be approved.
  await owner.request('PATCH', `/api/employees/${newbie.employee_id}`, { shift_rate: 100 });
  const runCreated = await owner.post('/api/payroll/runs', { year, month });
  check('a payroll run is prepared', runCreated.status === 200 && Boolean(runCreated.body.run?.id), runCreated.body);
  const runId = runCreated.body.run.id;
  const approve = await owner.post(`/api/payroll/runs/${runId}/approve`, {});
  check('the payroll run is approved', approve.status === 200 && approve.body.status === 'approved', approve.body);
  const recompute = await owner.post(`/api/payroll/runs/${runId}/recompute`, {});
  check('recompute after approval is refused', recompute.status === 409, recompute.body);

  const runDetail = await owner.get(`/api/payroll/runs/${runId}`);
  const me = await employee.get('/api/auth/me');
  const ownLine = (runDetail.body.lines || []).find((line) => line.employeeId === me.body.user.employeeId);
  const pdf = await employee.request('GET', `/api/payslips/${ownLine?.id}/pdf`);
  const pdfBytes = Buffer.from(await pdf.arrayBuffer());
  check('payslip PDF starts with %PDF', pdf.status === 200 && pdfBytes.subarray(0, 4).toString() === '%PDF', {
    status: pdf.status,
    head: pdfBytes.subarray(0, 8).toString(),
  });

  const xlsx = await owner.request('GET', `/api/reports/payroll/export.xlsx?year=${year}&month=${month}`);
  const xlsxBytes = Buffer.from(await xlsx.arrayBuffer());
  check('Excel export opens', xlsx.status === 200 && xlsxBytes.subarray(0, 2).toString() === 'PK', {
    status: xlsx.status,
    size: xlsxBytes.length,
  });

  const employeeId = (await owner.get('/api/employees?pageSize=5')).body.items?.[0]?.id;
  const sixMb = Buffer.alloc(6 * 1024 * 1024, 0x42);
  const uploaded = await owner.post(`/api/employees/${employeeId}/documents`, {
    docType: 'other',
    filename: 'cloud-flow.pdf',
    mimeType: 'application/pdf',
    data: sixMb.toString('base64'),
  });
  const docId = uploaded.body?.document?.id;
  const downloaded = await owner.request('GET', `/api/employees/${employeeId}/documents/${docId}/file`);
  const downBytes = Buffer.from(await downloaded.arrayBuffer());
  check(
    'a 6 MB document uploads and downloads byte-for-byte',
    uploaded.status === 200 && downloaded.status === 200 && downBytes.equals(sixMb),
    { upload: uploaded.status, download: downloaded.status, size: downBytes.length },
  );

  const balances = await owner.get(`/api/employees/${newbie.employee_id}`);
  check(
    'a new employee has leave balances',
    Array.isArray(balances.body?.balances) && balances.body.balances.length > 0,
    balances.body?.balances,
  );

  for (let i = 0; i < 2; i += 1) {
    await owner.post(`/api/employees/${employeeId}/documents`, {
      docType: 'other',
      filename: `cloud-flow-${i + 2}.pdf`,
      mimeType: 'application/pdf',
      data: sixMb.toString('base64'),
    });
  }

  const backup = await owner.request('GET', '/api/admin/backup');
  backupDump = JSON.parse(await backup.text());
  check('backup holds every table', backup.status === 200 && backupDump.format === 'medix-export', {
    status: backup.status,
    format: backupDump?.format,
  });
} finally {
  await cloud.stop();
}

const cloudB = await startCloud({
  port: PORT_B,
  vars: { IMPORT_KEY, HRM_OBJECT_NAME: 'second' },
});
try {
  const imported = await fetch(`${cloudB.base}/api/admin/import`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-import-key': IMPORT_KEY },
    body: JSON.stringify(backupDump),
  });
  const importedBody = await imported.json().catch(() => ({}));
  check('the backup imports into a second object', imported.status === 200, {
    status: imported.status,
    body: importedBody,
  });
  const ownerB = new Client(cloudB.base);
  await ownerB.login('admin@smarthrm.local', 'Admin@12345');
  const backupB = await ownerB.request('GET', '/api/admin/backup');
  const dumpB = JSON.parse(await backupB.text());
  const diffs = tableDiff(backupDump, dumpB, { ignore: ['audit_logs', 'sessions'] });
  check('the second object holds identical tables', diffs.length === 0, { diffs });
} finally {
  await cloudB.stop();
}

const nodeFile = path.join(os.tmpdir(), `medix-cloud-flow-${process.pid}.sqlite`);
for (const suffix of ['', '-wal', '-shm']) {
  try {
    fs.rmSync(nodeFile + suffix, { force: true });
  } catch {
    /* ignore */
  }
}
const nodeDb = openDatabase(nodeFile);
importDatabase(nodeDb, backupDump);
ensureReferenceData(nodeDb);
const afterNode = exportDatabase(nodeDb);
nodeDb.close();
const nodeDiffs = tableDiff(backupDump, afterNode);
const allowed = new Set(['role_permissions', 'approval_policies', 'holidays', 'branches', 'settings']);
const unexpected = nodeDiffs.filter((name) => !allowed.has(name));
check('Node startup changes only the differences part 4 allows', unexpected.length === 0, {
  nodeDiffs,
  unexpected,
});

console.log('');
console.log(`Result: ${passed} passed, ${failed} failed`);
if (failed) process.exitCode = 1;
