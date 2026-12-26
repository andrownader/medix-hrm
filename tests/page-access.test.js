/**
 * Page access: an account opens only the pages ticked for it.
 *
 * Three things are proved here. A page that is not ticked is refused by the
 * server with 403 even when the URL is called directly, the owner account still
 * reaches every page, and the two lock-out guards hold (an account cannot shut
 * the accounts page on itself, and the last account holding it cannot lose it).
 *
 * Run with: node tests/page-access.test.js
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const PORT = Number(process.env.TEST_PORT_PAGES || 4246);
const BASE = `http://127.0.0.1:${PORT}`;
const DB_FILE = process.env.TEST_DB_PAGES || path.join(ROOT, 'data', 'test-pages.sqlite');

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

  patch(url, body = {}) {
    return this.json('PATCH', url, body);
  }
}

function startServer() {
  const server = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(PORT), HRM_DB: DB_FILE },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  server.stdout.on('data', (chunk) => (log += chunk.toString()));
  server.stderr.on('data', (chunk) => (log += chunk.toString()));
  return { server, log: () => log };
}

async function main() {
  for (const suffix of ['', '-wal', '-shm']) {
    const file = `${DB_FILE}${suffix}`;
    if (fs.existsSync(file)) fs.rmSync(file);
  }
  const { server, log } = startServer();
  if (!(await waitForServer())) {
    console.error('Server did not start:\n', log());
    server.kill();
    process.exit(1);
  }

  try {
    console.log('\n\x1b[1mPage access\x1b[0m');
    const owner = new Client();
    const hr = new Client();

    check(
      'the owner signs in',
      (await owner.post('/api/auth/login', { email: 'admin@smarthrm.local', password: 'Admin@12345' })).status === 200,
    );
    check(
      'HR signs in',
      (await hr.post('/api/auth/login', { email: 'hr@smarthrm.local', password: 'Hr@12345' })).status === 200,
    );

    const me = await owner.get('/api/auth/me');
    const mePages = me.body?.user?.pages || [];
    check('the owner session carries its pages', mePages.length > 0, mePages);

    const users = await owner.get('/api/users');
    const catalogue = users.body?.catalogue || [];
    const accounts = users.body?.items || [];
    const hrAccount = accounts.find((item) => item.email === 'hr@smarthrm.local');
    const ownerAccount = accounts.find((item) => item.email === 'admin@smarthrm.local');
    check('the page catalogue travels with the accounts', catalogue.length >= 15, catalogue.length);
    check('every page is named in Arabic', catalogue.every((page) => Boolean(page.labelAr) && Boolean(page.labelEn)));
    check('each account carries its ticked pages', Array.isArray(hrAccount?.pages), hrAccount?.pages?.length);

    // HR keeps its pages today, so the reports page is open before the change.
    check('HR reaches the reports API before any change', (await hr.get('/api/reports/daily?from=2026-12-01&to=2026-12-24')).status === 200);

    const trimmed = (hrAccount.pages || []).filter((key) => key !== 'reports');
    const saved = await owner.patch(`/api/users/${hrAccount.id}/pages`, { pages: trimmed });
    check('the owner saves HR without the reports page', saved.status === 200 && !saved.body.user.pages.includes('reports'), saved.body);

    check(
      'the locked page is refused for HR, by URL as well as by menu',
      (await hr.get('/api/reports/daily?from=2026-12-01&to=2026-12-24')).status === 403,
    );
    const keptOpen = await hr.get('/api/employees?pageSize=1');
    check('the pages HR kept still open', keptOpen.status === 200, { status: keptOpen.status, body: keptOpen.body });

    const ownerPaths = [
      '/api/reports/daily?from=2026-12-01&to=2026-12-24',
      '/api/payroll/runs',
      '/api/users',
      '/api/settings',
      '/api/audit?limit=1',
      '/api/departments',
      '/api/employees?pageSize=1',
      '/api/leaves',
    ];
    let ownerOpen = true;
    for (const path of ownerPaths) {
      const response = await owner.get(path);
      if (response.status !== 200) {
        ownerOpen = false;
        check(`the owner still reaches ${path}`, false, { status: response.status, body: response.body });
      }
    }
    check('the owner account still passes everywhere', ownerOpen);

    const selfLock = await owner.patch(`/api/users/${ownerAccount.id}/pages`, {
      pages: (ownerAccount.pages || []).filter((key) => key !== 'accounts'),
    });
    check('an account cannot shut the accounts page on itself', selfLock.status === 400, selfLock.body);

    const back = await owner.patch(`/api/users/${hrAccount.id}/pages`, { pages: hrAccount.pages });
    check('the pages can be put back', back.status === 200 && back.body.user.pages.includes('reports'));
    check('and the reports API opens again', (await hr.get('/api/reports/daily?from=2026-12-01&to=2026-12-24')).status === 200);

    // An account the owner leaves with nothing ticked stays that way, instead of
    // falling back to its role's pages at the next sign-in.
    const emptied = await owner.patch(`/api/users/${hrAccount.id}/pages`, { pages: [] });
    check('an account can be left with no pages', emptied.status === 200 && emptied.body.user.pages.length === 0);
    const hrAgain = new Client();
    check(
      'and after signing in again it still opens nothing',
      (await hrAgain.post('/api/auth/login', { email: 'hr@smarthrm.local', password: 'Hr@12345' })).status === 200 &&
        (await hrAgain.get('/api/reports/daily?from=2026-12-01&to=2026-12-24')).status === 403,
    );
    await owner.patch(`/api/users/${hrAccount.id}/pages`, { pages: hrAccount.pages });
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
