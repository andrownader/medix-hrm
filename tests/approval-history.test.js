/**
 * Decision history, and the audit log on screen.
 *
 * Two gaps this guards:
 *   - the approvals screen only ever showed what was waiting for you, so a
 *     decided request vanished and nobody could answer "who approved this?";
 *   - every change was written to audit_logs from the first day, but no screen
 *     read it, so "who changed that?" had no answer in the app.
 *
 * Run with: node tests/approval-history.test.js
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const PORT = Number(process.env.TEST_PORT_HISTORY || 4204);
const BASE = `http://127.0.0.1:${PORT}`;
const DB_FILE = process.env.TEST_DB_HISTORY || path.join(ROOT, 'data', 'test-approval-history.sqlite');

let passed = 0;
let failed = 0;
function check(name, condition, detail) {
  if (condition) {
    passed += 1;
    console.log(`  \x1b[32m✓\x1b[0m ${name}`);
  } else {
    failed += 1;
    console.log(`  \x1b[31m✗\x1b[0m ${name}${detail ? ` — ${JSON.stringify(detail).slice(0, 300)}` : ''}`);
  }
}

async function waitForServer(timeoutMs = 15000) {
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
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = { raw: text };
    }
    return { status: response.status, body: json };
  }

  get(url) {
    return this.request('GET', url);
  }

  post(url, body = {}) {
    return this.request('POST', url, body);
  }
}

async function signIn(email, password) {
  const client = new Client();
  const response = await client.post('/api/auth/login', { email, password });
  return { client, ok: response.status === 200, body: response.body };
}

/** A two-day range that lands on working days, so the leave is accepted. */
function workingRange(fromOffset) {
  const cursor = new Date();
  cursor.setUTCDate(cursor.getUTCDate() + fromOffset);
  for (let guard = 0; guard < 30; guard += 1) {
    const start = new Date(cursor);
    const end = new Date(cursor);
    end.setUTCDate(end.getUTCDate() + 1);
    if (start.getUTCDay() <= 4 && end.getUTCDay() <= 4) {
      return { start: start.toISOString().slice(0, 10), end: end.toISOString().slice(0, 10) };
    }
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return { start: cursor.toISOString().slice(0, 10), end: cursor.toISOString().slice(0, 10) };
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
  let serverLog = '';
  server.stdout.on('data', (chunk) => (serverLog += chunk.toString()));
  server.stderr.on('data', (chunk) => (serverLog += chunk.toString()));

  if (!(await waitForServer())) {
    console.error('Server did not start:\n', serverLog);
    server.kill();
    process.exit(1);
  }

  try {
    const owner = await signIn('admin@smarthrm.local', 'Admin@12345');
    const employee = await signIn('employee@smarthrm.local', 'Employee@12345');
    const colleague = await signIn('colleague@smarthrm.local', 'Colleague@12345');
    const manager = await signIn('manager@smarthrm.local', 'Manager@12345');
    check('the four accounts sign in', owner.ok && employee.ok && colleague.ok && manager.ok);

    const meta = await employee.client.get('/api/meta');
    const typeId = Object.fromEntries((meta.body.leaveTypes || []).map((type) => [type.key, type.id]));
    const substitutes = (await employee.client.get('/api/leaves/substitutes')).body.items || [];
    // The substitute we pick has to be the account we are signed in as, so the
    // decision can actually be made by him.
    const withAccount = substitutes.find(
      (person) => Number(person.id) === Number(colleague.body?.user?.employeeId),
    );
    check('the substitute has a login of his own', Boolean(withAccount?.hasAccount), withAccount);

    console.log('\n\x1b[1mThree lists, not one\x1b[0m');
    const pending = await owner.client.get('/api/approvals?status=pending');
    const inbox = await owner.client.get('/api/approvals/inbox');
    const approved = await owner.client.get('/api/approvals?status=approved');
    const rejected = await owner.client.get('/api/approvals?status=rejected');
    check('pending answers', pending.status === 200 && Array.isArray(pending.body.items), pending.body);
    check('decided answers for approved and rejected', approved.status === 200 && rejected.status === 200);
    const inboxIds = new Set((inbox.body.items || []).map((item) => item.id));
    const inFlight = (pending.body.items || []).filter((item) => !inboxIds.has(item.id));
    check('there is at least one request in flight at somebody else step', inFlight.length > 0, {
      pending: pending.body.items?.length,
      inbox: inbox.body.items?.length,
    });

    console.log('\n\x1b[1mA decision moves the request into history\x1b[0m');
    const firstRange = workingRange(40);
    const leave = await employee.client.post('/api/leaves', {
      leave_type_id: typeId.regular,
      start_date: firstRange.start,
      end_date: firstRange.end,
      reason: 'إجازة اعتيادية',
      substitute_employee_id: withAccount.id,
    });
    check('the leave is raised', leave.status === 200 && Boolean(leave.body.approvalRequestId), leave.body);
    const approvalId = leave.body.approvalRequestId;

    const colleagueInbox = await colleague.client.get('/api/approvals/inbox');
    check(
      'it sits with the substitute',
      (colleagueInbox.body.items || []).some((item) => item.id === approvalId),
      colleagueInbox.body.items?.map((i) => i.id),
    );
    const step1 = await colleague.client.post(`/api/approvals/${approvalId}/decide`, { decision: 'approve' });
    check('the substitute approves', step1.status === 200, step1.body);
    // The leave chain is substitute, then the shift manager, then the owner: each
    // step has to be taken by its own person.
    const afterStep1 = await owner.client.get(`/api/approvals/${approvalId}`);
    const currentLevel = afterStep1.body.approval?.currentLevel;
    const currentStep = (afterStep1.body.approval?.steps || []).find((step) => step.level === currentLevel);
    check('the request moved to the next step', currentLevel === 2, { currentLevel, currentStep });
    if (currentStep?.approverRole === 'owner') {
      const ownerDecision = await owner.client.post(`/api/approvals/${approvalId}/decide`, { decision: 'approve' });
      check('the owner approves', ownerDecision.status === 200, ownerDecision.body);
    } else {
      const managerDecision = await manager.client.post(`/api/approvals/${approvalId}/decide`, { decision: 'approve' });
      check('the manager approves his step', managerDecision.status === 200, managerDecision.body);
      const ownerDecision = await owner.client.post(`/api/approvals/${approvalId}/decide`, { decision: 'approve' });
      check('the owner approves the last step', ownerDecision.status === 200, ownerDecision.body);
    }

    const approvedAfter = await owner.client.get('/api/approvals?status=approved');
    const settled = (approvedAfter.body.items || []).find((item) => item.id === approvalId);
    check('it is in the approved history', Boolean(settled), approvedAfter.body.items?.map((i) => i.id));
    check('the history carries the decision time', Boolean(settled?.decidedAt), settled);
    const pendingAfter = await owner.client.get('/api/approvals?status=pending');
    check(
      'and it is no longer pending',
      !(pendingAfter.body.items || []).some((item) => item.id === approvalId),
      pendingAfter.body.items?.map((i) => i.id),
    );

    console.log('\n\x1b[1mA rejection is history too\x1b[0m');
    const secondRange = workingRange(60);
    const second = await employee.client.post('/api/leaves', {
      leave_type_id: typeId.regular,
      start_date: secondRange.start,
      end_date: secondRange.end,
      reason: 'إجازة اعتيادية',
      substitute_employee_id: withAccount.id,
    });
    check('the second leave is raised', second.status === 200, second.body);
    const rejectedStep = await colleague.client.post(`/api/approvals/${second.body.approvalRequestId}/decide`, {
      decision: 'reject',
      comment: 'الغطاء مش متظبط',
    });
    check('the substitute rejects it', rejectedStep.status === 200, rejectedStep.body);
    const rejectedAfter = await owner.client.get('/api/approvals?status=rejected');
    const rejectedRow = (rejectedAfter.body.items || []).find((item) => item.id === second.body.approvalRequestId);
    check('it is in the rejected history', Boolean(rejectedRow), rejectedAfter.body.items?.map((i) => i.id));

    console.log('\n\x1b[1mThe audit log answers who did what\x1b[0m');
    const audit = await owner.client.get('/api/audit?limit=200');
    check('the owner can read the log', audit.status === 200 && Array.isArray(audit.body.items), audit.body);
    const decisions = (audit.body.items || []).filter((row) => row.action === 'approval.decide');
    check('the decisions are in it', decisions.length >= 3, decisions.length);
    check(
      'with the person who made them',
      decisions.every((row) => row.actor_user_id != null),
      decisions.slice(0, 2),
    );
    check(
      'and the request they were about',
      decisions.some((row) => String(row.entity_id) === String(approvalId)),
      decisions.map((row) => row.entity_id),
    );
    const employeeReadsAudit = await employee.client.get('/api/audit?limit=5');
    check('an employee cannot read it', employeeReadsAudit.status === 403, employeeReadsAudit.body);
    const hr = await signIn('hr@smarthrm.local', 'Hr@12345');
    const hrReadsAudit = await hr.client.get('/api/audit?limit=5');
    check('HR cannot read it either', hrReadsAudit.status === 403, hrReadsAudit.body);

    console.log('\n\x1b[1mThe screens exist\x1b[0m');
    const approvalsView = fs.readFileSync(path.join(ROOT, 'public', 'js', 'views', 'approvals.js'), 'utf8');
    check('the approvals screen has the three tabs', ["'inbox'", "'progress'", "'done'"].every((key) => approvalsView.includes(key)), 'tabs missing');
    check('it asks for approved requests', approvalsView.includes('status=approved'), 'no approved query');
    check('it asks for rejected requests', approvalsView.includes('status=rejected'), 'no rejected query');
    check('in progress is everything pending that is not the inbox', approvalsView.includes('!mineIds.has'), 'no in-flight filter');
    const auditView = fs.readFileSync(path.join(ROOT, 'public', 'js', 'views', 'audit.js'), 'utf8');
    check('the audit screen reads the log', auditView.includes('api.audit('), 'no audit call');
    check('and names the actions in Arabic', auditView.includes("'approval.decide'") && auditView.includes("'employee.update'"), 'labels missing');
    const app = fs.readFileSync(path.join(ROOT, 'public', 'js', 'app.js'), 'utf8');
    check('the audit route is registered with its permission', app.includes("#\\/audit$") && app.includes("perm: 'audit.view'"), 'route missing');
    check('and it is in the sidebar', app.includes("route: '#/audit'"), 'nav missing');
  } finally {
    server.kill();
  }

  console.log('\n' + '─'.repeat(52));
  console.log(`\x1b[1mResult:\x1b[0m ${passed} passed, ${failed} failed`);
  if (failed) {
    console.error('\x1b[31mSome checks failed.\x1b[0m');
    process.exit(1);
  }
  console.log('\x1b[32mDecisions have a history, and the log is readable.\x1b[0m');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
