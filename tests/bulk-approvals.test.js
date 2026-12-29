/**
 * Bulk approval: the selection and the per-type quick actions commit through
 * the same guarded path as a single decision, so a batch can never skip a level,
 * re-decide something, or hide who approved what.
 *
 * Run with: node tests/bulk-approvals.test.js
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const PORT = Number(process.env.TEST_PORT_BULK || 4194);
const BASE = `http://127.0.0.1:${PORT}`;
const DB_FILE = process.env.TEST_DB_BULK || path.join(ROOT, 'data', 'test-bulk.sqlite');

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

async function main() {
  for (const suffix of ['', '-wal', '-shm']) {
    const file = `${DB_FILE}${suffix}`;
    if (fs.existsSync(file)) fs.rmSync(file);
  }
  const server = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    // The owner may sign for finance only while nobody holds that seat.
    env: { ...process.env, PORT: String(PORT), HRM_DB: DB_FILE, HRM_DEMO_FINANCE: '0' },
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
    console.log('\n\x1b[1mBulk approval\x1b[0m');
    const employee = new Client();
    const manager = new Client();
    const hr = new Client();
    const admin = new Client();
    check('employee signs in', (await employee.post('/api/auth/login', {
      email: 'employee@smarthrm.local', password: 'Employee@12345',
    })).status === 200);
    check('manager signs in', (await manager.post('/api/auth/login', {
      email: 'manager@smarthrm.local', password: 'Manager@12345',
    })).status === 200);
    check('hr signs in', (await hr.post('/api/auth/login', {
      email: 'hr@smarthrm.local', password: 'Hr@12345',
    })).status === 200);
    check('admin signs in', (await admin.post('/api/auth/login', {
      email: 'admin@smarthrm.local', password: 'Admin@12345',
    })).status === 200);

    // Three permission requests: two levels, department manager then HR.
    const approvalIds = [];
    for (const day of ['2026-08-03', '2026-08-04', '2026-08-05']) {
      const made = await employee.post('/api/permission-requests', {
        kind: 'late_arrival', request_date: day, minutes: 30, reason: 'bulk test',
      });
      if (made.status !== 200) throw new Error(`permission failed: ${JSON.stringify(made.body)}`);
      approvalIds.push(made.body.approvalId ?? made.body.approvalRequestId ?? made.body.id);
    }
    check('three permission requests are waiting', approvalIds.filter(Boolean).length === 3, approvalIds);

    const asManager = await manager.post('/api/approvals/bulk', { ids: approvalIds, decision: 'approve' });
    check('the manager approves the batch at their level', asManager.status === 200 && asManager.body.approved === 3, asManager.body);
    check('nothing is finished after one level',
      (asManager.body.results || []).every((item) => item.ok && item.status === 'pending'), asManager.body.results);

    const againAsManager = await manager.post('/api/approvals/bulk', { ids: approvalIds, decision: 'approve' });
    check('the same batch at the next level is refused, not skipped',
      againAsManager.body.approved === 0 &&
        (againAsManager.body.results || []).every((item) => item.reason === 'not_your_level'),
      againAsManager.body.results);

    const asHr = await hr.post('/api/approvals/bulk', { ids: approvalIds, decision: 'approve' });
    check('hr finishes the same batch', asHr.body.approved === 3, asHr.body);
    check('the requests are approved at the end of the chain',
      (asHr.body.results || []).every((item) => item.status === 'approved'), asHr.body.results);

    const thirdTime = await hr.post('/api/approvals/bulk', { ids: approvalIds, decision: 'approve' });
    check('an already approved request is never approved twice',
      thirdTime.body.approved === 0 &&
        (thirdTime.body.results || []).every((item) => item.reason === 'already_decided'),
      thirdTime.body.results);

    // A mixed batch reports what went through and what did not.
    const mixed = await hr.post('/api/approvals/bulk', { ids: [approvalIds[0], 999999], decision: 'approve' });
    check('a mixed batch reports each request separately',
      mixed.body.approved === 0 && mixed.body.skipped === 2 &&
        mixed.body.results.some((item) => item.reason === 'already_decided') &&
        mixed.body.results.some((item) => item.reason === 'not_found'),
      mixed.body.results);

    // Every decision is its own audit row, with its own actor.
    const db = new DatabaseSync(DB_FILE, { readOnly: true });
    const rows = db
      .prepare("SELECT actor_user_id, after_json FROM audit_logs WHERE action = 'approval.decide' ORDER BY id")
      .all();
    db.close();
    check('every approved request has its own audit entry', rows.length === 6, rows.length);
    check('the audit entries name two different approvers',
      new Set(rows.map((row) => row.actor_user_id)).size === 2,
      rows.map((row) => row.actor_user_id));
    check('the audit entries carry the level and the request type',
      rows.every((row) => {
        const after = JSON.parse(row.after_json);
        return after.level && after.requestType === 'permission' && after.batchId;
      }), rows.map((row) => JSON.parse(row.after_json)));

    // Loans: three levels, and a batch must not skip one.
    const loan = await employee.post('/api/loans', { amount: 4000, months: 4, reason: 'bulk loan test' });
    check('a loan request is waiting at the owner level', loan.status === 200, loan.body);
    const loanApprovalId = loan.body.approvalId;
    const ownerStep = await admin.post('/api/approvals/bulk', { ids: [loanApprovalId], decision: 'approve' });
    check('the owner step advances the loan by one level only',
      ownerStep.body.approved === 1 && ownerStep.body.results[0].status === 'pending' &&
        ownerStep.body.results[0].level === 1 && ownerStep.body.results[0].totalLevels === 3,
      ownerStep.body.results);
    // This demo company has nobody holding the finance role, so the owner may
    // clear that unresolvable step. What must never happen is jumping two levels
    // at once or landing on approved: each call moves exactly one step.
    const ownerAgain = await admin.post('/api/approvals/bulk', { ids: [loanApprovalId], decision: 'approve' });
    check('a second batch moves exactly one more level',
      ownerAgain.body.approved === 1 && ownerAgain.body.results[0].level === 2 &&
        ownerAgain.body.results[0].status === 'pending',
      ownerAgain.body.results);
    const loanNow = await admin.get(`/api/approvals/${loanApprovalId}`);
    const loanApproval = loanNow.body.approval || {};
    const loanLevel = loanApproval.currentLevel ?? loanApproval.current_level;
    check('two of three levels never lands the loan on approved',
      loanApproval.status === 'pending' && Number(loanLevel) === 3,
      { status: loanApproval.status, level: loanLevel, keys: Object.keys(loanApproval).slice(0, 20) });

    const badDecision = await hr.post('/api/approvals/bulk', { ids: [approvalIds[0]], decision: 'reject' });
    check('bulk is limited to approval', badDecision.status === 400, badDecision.body);
    const empty = await hr.post('/api/approvals/bulk', { decision: 'approve' });
    check('an empty bulk action is refused', empty.status === 400, empty.body);
  } finally {
    server.kill();
  }

  console.log('\n' + '─'.repeat(52));
  console.log(`\x1b[1mResult:\x1b[0m ${passed} passed, ${failed} failed`);
  if (failed) {
    console.error('\x1b[31mSome checks failed.\x1b[0m');
    process.exit(1);
  }
  console.log('\x1b[32mBulk approval is safe.\x1b[0m');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
