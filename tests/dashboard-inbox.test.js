/**
 * The dashboard's approval count must be the approver's own inbox.
 *
 * It used to count every pending request in the company for a super_admin while
 * the approvals screen listed only his own step: the dashboard said two were
 * waiting, the inbox said none, and the owner concluded the app had lost them.
 * The same pass fixed the notification cards, which rendered as an empty box with
 * a date because the view read titleAr while the API returns title_ar.
 *
 * Run with: node tests/dashboard-inbox.test.js
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const PORT = Number(process.env.TEST_PORT_DASH || 4201);
const BASE = `http://127.0.0.1:${PORT}`;
const DB_FILE = process.env.TEST_DB_DASH || path.join(ROOT, 'data', 'test-dashboard-inbox.sqlite');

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
    console.log('\n\x1b[1mThe owner sees his own step, not the whole company\x1b[0m');
    const owner = await signIn('admin@smarthrm.local', 'Admin@12345');
    check('the owner signs in', owner.ok);

    const ownerDash = await owner.client.get('/api/dashboard');
    const ownerInbox = await owner.client.get('/api/approvals/inbox');
    check('the dashboard answers', ownerDash.status === 200, ownerDash.body);
    check(
      'the dashboard count equals the inbox count',
      Number(ownerDash.body.kpis.pendingApprovals) === Number(ownerInbox.body.count),
      { dashboard: ownerDash.body.kpis.pendingApprovals, inbox: ownerInbox.body.count },
    );
    check(
      'the dashboard list is exactly the inbox list',
      JSON.stringify((ownerDash.body.pendingApprovals || []).map((row) => row.id).sort()) ===
        JSON.stringify((ownerInbox.body.items || []).map((row) => row.id).sort()),
      { dashboard: ownerDash.body.pendingApprovals, inbox: ownerInbox.body.items },
    );
    // Everything pending in the company, so the split can be checked as an
    // invariant rather than against the seed's exact numbers.
    const allPending = await owner.client.get('/api/approvals?status=pending');
    const pendingTotal = Number(allPending.body.items?.length || 0);
    check(
      'mine plus in progress adds up to everything pending',
      Number(ownerDash.body.kpis.pendingApprovals) + Number(ownerDash.body.kpis.inProgressApprovals) === pendingTotal,
      { kpis: ownerDash.body.kpis, pendingTotal },
    );
    check(
      'nothing at somebody else step is listed as his',
      (ownerDash.body.pendingApprovals || []).every((row) =>
        (ownerInbox.body.items || []).some((item) => item.id === row.id),
      ),
      ownerDash.body.pendingApprovals,
    );

    console.log('\n\x1b[1mThe substitute sees the step that is his\x1b[0m');
    const colleague = await signIn('colleague@smarthrm.local', 'Colleague@12345');
    check('the substitute signs in', colleague.ok, colleague.body);
    const colleagueDash = await colleague.client.get('/api/dashboard');
    const colleagueInbox = await colleague.client.get('/api/approvals/inbox');
    check('his inbox holds the request at his step', Number(colleagueInbox.body.count) >= 1, colleagueInbox.body);
    // An employee account gets the self dashboard (his own requests), so the
    // approval card there is not an inbox; the inbox screen is where his step is.
    check(
      'his own dashboard counts his own requests, not the queue',
      colleagueDash.body.scope === 'self' && Number(colleagueDash.body.pendingApprovals) === 0,
      { scope: colleagueDash.body.scope, pending: colleagueDash.body.pendingApprovals },
    );
    const inboxId = colleagueInbox.body.items[0]?.id;
    check('his home page lists the request that waits on him',
      colleagueDash.body.waitingForMe.map((row) => row.id).join() === colleagueInbox.body.items.map((row) => row.id).join(), colleagueDash.body.waitingForMe);

    console.log('\n\x1b[1mIt follows the chain\x1b[0m');
    const manager = await signIn('manager@smarthrm.local', 'Manager@12345');
    check('the manager signs in', manager.ok);
    const managerBefore = await manager.client.get('/api/dashboard');
    check('the manager has nothing while the step is not his', Number(managerBefore.body.kpis.pendingApprovals) === 0,
      managerBefore.body.kpis);

    const decided = await colleague.client.post(`/api/approvals/${inboxId}/decide`, { decision: 'approve' });
    check('the substitute approves his step', decided.status === 200, decided.body);

    // Substitute, manager, owner: the count follows the step.
    const managerAfter = await manager.client.get('/api/dashboard');
    check('the manager has it next', Number(managerAfter.body.kpis.pendingApprovals) === 1
      && managerAfter.body.pendingApprovals.some((row) => row.id === inboxId), managerAfter.body.kpis);
    const signed = await manager.client.post(`/api/approvals/${inboxId}/decide`, { decision: 'approve' });
    check('the manager approves his step', signed.status === 200, signed.body);
    const ownerAfter = await owner.client.get('/api/dashboard');
    const ownerInboxAfter = await owner.client.get('/api/approvals/inbox');
    check(
      'the request reaches the owner step',
      (ownerInboxAfter.body.items || []).some((item) => item.id === inboxId),
      ownerInboxAfter.body,
    );
    check(
      'the owner dashboard agrees with his inbox after the move',
      Number(ownerAfter.body.kpis.pendingApprovals) === Number(ownerInboxAfter.body.count),
      { dashboard: ownerAfter.body.kpis.pendingApprovals, inbox: ownerInboxAfter.body.count },
    );
    check(
      'and it lists that same request',
      (ownerAfter.body.pendingApprovals || []).some((row) => row.id === inboxId),
      { id: inboxId, list: (ownerAfter.body.pendingApprovals || []).map((row) => row.id) },
    );
    const managerDone = await manager.client.get('/api/dashboard');
    check('and the manager has nothing left', Number(managerDone.body.kpis.pendingApprovals) === 0, managerDone.body.kpis);

    console.log('\n\x1b[1mThe notification cards have words in them\x1b[0m');
    const notifications = await owner.client.get('/api/notifications');
    const first = (notifications.body.items || [])[0];
    check('the owner has a notification', Boolean(first), notifications.body);
    check('it carries title_ar', Boolean(first?.title_ar), first && Object.keys(first));
    check('it carries title_en', Boolean(first?.title_en), first && Object.keys(first));

    const view = fs.readFileSync(path.join(ROOT, 'public', 'js', 'views', 'notifications.js'), 'utf8');
    check('the card reads title_ar, not titleAr', view.includes('n.title_ar') && !view.includes("pick(n, 'title')"), 'view still reads titleAr');
    check('the card reads body_ar too', view.includes('n.body_ar'), 'body not read');
    const dashView = fs.readFileSync(path.join(ROOT, 'public', 'js', 'views', 'dashboard.js'), 'utf8');
    check('the dashboard shows the in-progress count', dashView.includes('inProgressApprovals'), 'no in-progress label');
  } finally {
    server.kill();
  }

  console.log('\n' + '─'.repeat(52));
  console.log(`\x1b[1mResult:\x1b[0m ${passed} passed, ${failed} failed`);
  if (failed) {
    console.error('\x1b[31mSome checks failed.\x1b[0m');
    process.exit(1);
  }
  console.log('\x1b[32mThe dashboard count is the approver inbox, and notifications read.\x1b[0m');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
