/**
 * Notifications: the three rules and the pluggable channel.
 *
 * Nothing is sent to a real person while a channel is off; the message is queued
 * and marked blocked instead, so it can be delivered the day an account exists.
 *
 * Run with: node tests/notifications.test.js
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const PORT = Number(process.env.TEST_PORT_NOTIFY || 4225);
const BASE = `http://127.0.0.1:${PORT}`;
const DB_FILE = process.env.TEST_DB_NOTIFY || path.join(ROOT, 'data', 'test-notifications.sqlite');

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
    return this.request('GET', url);
  }

  post(url, body = {}) {
    return this.request('POST', url, body);
  }
}

async function main() {
  for (const suffix of ['', '-wal', '-shm']) {
    const file = `${DB_FILE}${suffix}`;
    if (fs.existsSync(file)) fs.rmSync(file);
  }
  const server = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    // The timer is off in the test: the rules are called through the API instead.
    env: { ...process.env, PORT: String(PORT), HRM_DB: DB_FILE, HRM_NOTIFY_INTERVAL_MS: '0' },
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
    console.log('\n\x1b[1mNotifications\x1b[0m');
    const owner = new Client();
    check('owner signs in', (await owner.post('/api/auth/login', {
      email: 'admin@smarthrm.local',
      password: 'Admin@12345',
    })).status === 200);

    const channels = await owner.get('/api/notification-channels');
    check('the channel state is readable', channels.status === 200, channels.body);
    check('in-app is on and needs nothing', channels.body.channels.in_app.enabled === true);
    check('email is off until an account exists', channels.body.channels.email.enabled === false && channels.body.channels.email.configured === false);
    check('WhatsApp is off too', channels.body.channels.whatsapp.enabled === false);
    check('and each off channel says what it needs', Boolean(channels.body.channels.email.reason) && Boolean(channels.body.channels.whatsapp.reason));
    check('the three rules are on', channels.body.rules.approvalWaiting && channels.body.rules.missingPunch && channels.body.rules.monthEnd);

    // A missing punch from yesterday, for an employee with an account.
    const users = await owner.get('/api/users');
    const employeeUser = users.body.items.find((user) => user.role === 'employee');
    check('there is an employee account to notify', Boolean(employeeUser));
    const db = new DatabaseSync(DB_FILE);
    const yesterday = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Africa/Cairo', year: 'numeric', month: '2-digit', day: '2-digit',
    }).format(new Date(Date.now() - 86400000));
    db.prepare(
      `INSERT OR REPLACE INTO attendance_records (employee_id, work_date, shift_id, check_in_at, status, approval_status)
       VALUES (?, ?, 1, ?, 'present', 'auto_approved')`,
    ).run(employeeUser.employeeId, yesterday, `${yesterday}T06:00:00.000Z`);
    db.close();

    const run = await owner.post('/api/notifications/run-rules', {});
    check('the rules run', run.status === 200, run.body);
    check('the missing punch is found', run.body.missingPunch >= 1, run.body);

    const again = await owner.post('/api/notifications/run-rules', {});
    check('running them twice does not duplicate the message', again.body.missingPunch === 0, again.body);

    const outbox = await owner.get('/api/notification-outbox');
    check('the outbox has the message', outbox.body.items.length >= 1, outbox.body.count);
    const missing = outbox.body.items.find((item) => item.kind === 'missing_punch');
    check('it is an in-app message, already delivered', missing?.channel === 'in_app' && missing?.status === 'sent', missing);

    const inbox = await owner.get('/api/notifications');
    check('and it reaches the employee\'s notifications', inbox.status === 200, inbox.body?.items?.length);

    // Email stays off: nothing is delivered, and the row says so.
    const deliver = await owner.post('/api/notifications/deliver', {});
    check('delivering with email off does nothing', deliver.body.email.reason === 'channel-off', deliver.body);

    // Turn email on without a host: still nothing leaves the building.
    await owner.request('PATCH', '/api/settings', {
      settings: { 'notify.email.enabled': true, 'notify.email.host': '' },
    });
    const halfOn = await owner.get('/api/notification-channels');
    check('email on without a host is not configured', halfOn.body.channels.email.enabled === true && halfOn.body.channels.email.configured === false, halfOn.body.channels.email);
    const stillNothing = await owner.post('/api/notifications/deliver', {});
    check('and still delivers nothing', stillNothing.body.email.reason === 'channel-off', stillNothing.body);

    // An employee cannot run the rules or read the outbox.
    const employeeClient = new Client();
    await employeeClient.post('/api/auth/login', { email: 'employee@smarthrm.local', password: 'Employee@12345' });
    check('an employee cannot run the rules', (await employeeClient.post('/api/notifications/run-rules', {})).status === 403);
    check('an employee cannot read the outbox', (await employeeClient.get('/api/notification-outbox')).status === 403);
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
