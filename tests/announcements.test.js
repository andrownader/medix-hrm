/**
 * A message to a department, or to everybody.
 *
 * Checks that it lands in the bell of every person in the audience and nobody
 * else, that the count is the number it actually reached, that the send is in
 * the audit log with its audience, and that only someone who manages employees
 * can send at all.
 *
 * Run with: node tests/announcements.test.js
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const PORT = Number(process.env.TEST_PORT_ANN || 4254);
const BASE = `http://127.0.0.1:${PORT}`;
const DB_FILE = process.env.TEST_DB_ANN || path.join(ROOT, 'data', 'test-announcements.sqlite');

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
    console.log('\n\x1b[1mAnnouncement to a department\x1b[0m');
    const owner = new Client();
    await owner.login('admin@smarthrm.local', 'Admin@12345');

    const list = await owner.get('/api/announcements');
    check('the screen has an empty log to start with', list.status === 200 && Array.isArray(list.body.items), list.body);
    check('and it carries the departments to pick from', (list.body.departments || []).length > 0, list.body.departments?.length);
    // The audience is the department the employee we sign in as actually sits in,
    // so "he got it" and "nobody outside got it" are both real checks.
    const member = new Client();
    const memberLogin = await member.login('employee@smarthrm.local', 'Employee@12345');
    check('a member of the department signs in', memberLogin.status === 200, memberLogin.body);
    const meId = memberLogin.body.user.employeeId;
    const employees = await owner.get('/api/employees?pageSize=200');
    const me = (employees.body.items || []).find((item) => Number(item.id) === Number(meId));
    check('the test employee has a department', Boolean(me?.departmentId), me?.departmentId);
    const department = list.body.departments.find((row) => Number(row.id) === Number(me.departmentId));

    // Who is in that department, and which of them have an account.
    const db = new DatabaseSync(DB_FILE);
    const inDepartment = db
      .prepare(
        "SELECT COUNT(*) AS c FROM employees WHERE department_id = ? AND archived_at IS NULL AND employment_status <> 'terminated'",
      )
      .get(department.id);
    const withAccounts = db
      .prepare(
        `SELECT COUNT(*) AS c FROM employees e JOIN users u ON u.employee_id = e.id AND u.is_active = 1
         WHERE e.department_id = ? AND e.archived_at IS NULL AND e.employment_status <> 'terminated'`,
      )
      .get(department.id);
    db.close();
    check('the department has employees in it', Number(inDepartment.c) > 0, inDepartment);

    const sent = await owner.post('/api/announcements', {
      message: 'اجتماع لكل الفريق بكرة الساعة ١٠ الصبح في قاعة الاجتماعات',
      department_id: department.id,
    });
    check('the announcement is sent', sent.status === 200, sent.body);
    check(
      'the count is the number of accounts it actually reached',
      sent.body.recipients === Number(withAccounts.c),
      { reported: sent.body.recipients, withAccounts: Number(withAccounts.c) },
    );
    check('and it names the audience', sent.body.audienceAr === department.nameAr, sent.body.audienceAr);
    check(
      'the people in that department who have no account are listed, not hidden',
      Array.isArray(sent.body.withoutAccount) &&
        sent.body.recipients + sent.body.withoutAccount.length === sent.body.employees,
      sent.body,
    );

    // It is in the bell of a member of that department, with the message.
    const bell = await member.get('/api/notifications');
    const items = bell.body.items || [];
    const mine = items.find(
      (item) => item.type === 'department_announcement' && String(item.body_ar || '').includes('اجتماع لكل الفريق'),
    );
    check('the announcement is in his bell', Boolean(mine), items.slice(0, 4).map((item) => item.type));
    check('with the message as it was written', Boolean(mine) && String(mine.body_ar).includes('قاعة الاجتماعات'), mine?.body_ar);
    check('and it is unread', Boolean(mine) && !mine.read_at, mine?.read_at);

    // Nobody outside the department got it.
    const db2 = new DatabaseSync(DB_FILE);
    const outside = db2
      .prepare(
        `SELECT COUNT(*) AS c FROM notifications n JOIN users u ON u.id = n.user_id
         JOIN employees e ON e.id = u.employee_id
         WHERE n.type = 'department_announcement' AND e.department_id <> ?`,
      )
      .get(department.id);
    db2.close();
    check('nobody outside the department got it', Number(outside.c) === 0, outside);

    // The log shows it: sender, audience, message, count.
    const after = await owner.get('/api/announcements');
    const entry = (after.body.items || [])[0];
    check('the send is in the log', Boolean(entry), after.body.items?.length);
    check('with the message', entry?.message?.includes('اجتماع لكل الفريق'), entry?.message);
    check('with the audience', entry?.audienceAr === department.nameAr, entry?.audienceAr);
    check('with the sender', Boolean(entry?.senderName), entry?.senderName);
    check('with the count it reached', entry?.recipients === Number(withAccounts.c), entry?.recipients);
    check('and with the time', Boolean(entry?.at), entry?.at);

    // Everybody: a second message with no department named.
    const everyone = await owner.post('/api/announcements', { message: 'الكشف الشهري هيتقفل يوم ٢٨' });
    check('a message to every department is sent', everyone.status === 200, everyone.body);
    check('it says the audience is all departments', everyone.body.audienceAr === 'كل الأقسام', everyone.body.audienceAr);
    check('and reaches at least as many as the department did', everyone.body.recipients >= sent.body.recipients, {
      all: everyone.body.recipients,
      one: sent.body.recipients,
    });

    // A message with nothing in it is refused.
    const empty = await owner.post('/api/announcements', { message: '   ' });
    check('an empty message is refused', empty.status === 400, empty.body);
    const unknown = await owner.post('/api/announcements', { message: 'تجربة', department_id: 999999 });
    check('an unknown department is refused', unknown.status === 400, unknown.body);

    // HR may send; a plain employee may not.
    const hr = new Client();
    await hr.login('hr@smarthrm.local', 'Hr@12345');
    const byHr = await hr.post('/api/announcements', { message: 'إشعار من الموارد البشرية للتجربة' });
    check('HR may send an announcement', byHr.status === 200, byHr.body);
    const employeeClient = new Client();
    await employeeClient.login('employee@smarthrm.local', 'Employee@12345');
    const byEmployee = await employeeClient.post('/api/announcements', { message: 'أنا مش من حقي' });
    check('an employee may not send one', byEmployee.status === 403, byEmployee.status);
    const employeeLog = await employeeClient.get('/api/announcements');
    check('nor read the log', employeeLog.status === 403, employeeLog.status);

    // The audit log carries the line, which is what the owner asked to see.
    const audit = await owner.get('/api/audit?limit=50');
    const line = (audit.body.items || []).find((row) => row.action === 'announcement.send');
    check('the audit log holds an announcement line', Boolean(line), (audit.body.items || []).map((row) => row.action).slice(0, 5));
    const payload = line ? JSON.parse(line.after_json || '{}') : {};
    check('with the audience and the count inside it', payload.audienceAr && typeof payload.recipients === 'number', payload);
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
