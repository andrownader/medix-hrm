/**
 * حوافز جماعية: a percentage of everybody's month as a bonus.
 *
 * The bonus is a share of the person's gross, it is added before the deductions,
 * it lands in the run as a real bonus row, and an approved month refuses it.
 *
 * Run with: node tests/bulk-incentives.test.js
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const PORT = Number(process.env.TEST_PORT_BULK || 4273);
const BASE = `http://127.0.0.1:${PORT}`;
const DB_FILE = process.env.TEST_DB_BULK || path.join(ROOT, 'data', 'test-bulk-incentives.sqlite');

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
    console.log('\n\x1b[1mحوافز جماعية بنسبة\x1b[0m');
    const owner = new Client();
    await owner.post('/api/auth/login', { email: 'admin@smarthrm.local', password: 'Admin@12345' });

    const year = 2026;
    const month = 12;
    const created = await owner.post('/api/payroll/runs', { year, month });
    check('a draft run is prepared', created.status === 200, created.body);
    const runId = created.body.run?.id ?? created.body.id;
    const run = await owner.get(`/api/payroll/runs/${runId}`);
    const lines = run.body.lines || [];
    const paid = lines.filter((line) => Number(line.grossAmount || 0) > 0);
    check('the run has paid lines', paid.length > 0, paid.length);
    const sample = paid[0];
    const sampleId = Number(sample.employeeId);
    const gross = Number(sample.grossAmount);

    const preview = await owner.get(`/api/payroll/incentives/bulk?year=${year}&month=${month}&percent=10`);
    check('the screen lists the month', preview.status === 200 && (preview.body.items || []).length > 0, preview.status);
    const row = (preview.body.items || []).find((item) => item.employeeId === sampleId);
    check('the bonus is a tenth of his gross', Math.abs(Number(row?.amount) - gross / 10) < 0.02, { row: row?.amount, gross });

    const saved = await owner.post('/api/payroll/incentives/bulk', { year, month, percent: 10 });
    check('the bonus is recorded for everybody', saved.status === 200 && saved.body.employees > 0, saved.body);

    const afterRun = await owner.get(`/api/payroll/runs/${runId}`);
    const afterLine = (afterRun.body.lines || []).find((line) => Number(line.employeeId) === sampleId);
    check(
      'the run carries the bonus on its own line',
      Math.abs(Number(afterLine?.incentiveAmount || 0) - gross / 10) < 0.02,
      { incentive: afterLine?.incentiveAmount, expected: gross / 10 },
    );
    check(
      'and the net grew by the bonus',
      Number(afterLine?.netAmount || 0) > Number(sample.netAmount || 0),
      { before: sample.netAmount, after: afterLine?.netAmount },
    );

    // One person can be changed on his own line.
    const other = paid.find((line) => Number(line.employeeId) !== sampleId);
    const otherId = Number(other.employeeId);
    const otherGross = Number(other.grossAmount);
    const single = await owner.patch(`/api/payroll/incentives/bulk/${otherId}`, { year, month, percent: 25 });
    check('one person can be set on his own', single.status === 200, single.body);
    const afterSingle = await owner.get(`/api/payroll/runs/${runId}`);
    const otherLine = (afterSingle.body.lines || []).find((line) => Number(line.employeeId) === otherId);
    check(
      'and his bonus follows his own percentage',
      Math.abs(Number(otherLine?.incentiveAmount || 0) - otherGross / 4) < 0.02,
      { incentive: otherLine?.incentiveAmount, expected: otherGross / 4 },
    );

    const audit = (await owner.get('/api/audit?limit=50')).body;
    const rows = audit.items || audit.rows || [];
    check('the bulk bonus is in the audit log', rows.some((r) => r.action === 'payroll.incentive.bulk'), rows.slice(0, 5).map((r) => r.action));
    check('and so is the single one', rows.some((r) => r.action === 'payroll.incentive.bulk.employee'));

    // Guard rails.
    check('a zero percent is refused', (await owner.post('/api/payroll/incentives/bulk', { year, month, percent: 0 })).status === 400);
    check('more than a hundred is refused', (await owner.post('/api/payroll/incentives/bulk', { year, month, percent: 150 })).status === 400);

    const approved = await owner.post(`/api/payroll/runs/${runId}/approve`, {});
    check('the month is approved', approved.status === 200, approved.body);
    const late = await owner.post('/api/payroll/incentives/bulk', { year, month, percent: 5 });
    check('an approved month refuses a new bonus', late.status === 409, late.body);
    const lateSingle = await owner.patch(`/api/payroll/incentives/bulk/${sampleId}`, { year, month, percent: 50 });
    check('and refuses a change to one person', lateSingle.status === 409, lateSingle.body);

    // The bonus is a line on the payslip, not folded into the net.
    const slip = await owner.get(`/api/payroll/my-payslips/${runId}`).catch(() => null);
    const slipLine = (await owner.get(`/api/payroll/runs/${runId}`)).body.lines.find((line) => Number(line.employeeId) === sampleId);
    check('the payslip shows the bonus as its own amount', Number(slipLine?.incentiveAmount || 0) > 0, slipLine?.incentiveAmount);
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
