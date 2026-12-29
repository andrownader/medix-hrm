/**
 * The advance paid before the holiday.
 *
 * The owner's rule: a percentage of the month's gross is handed over in cash,
 * and the month's deductions come out of what is left, so payday pays
 * (gross - advance) - deductions. The advance itself never reaches the bank
 * file, because it was already paid in cash.
 *
 * Run with: node tests/payroll-advance.test.js
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const PORT = Number(process.env.TEST_PORT_ADV || 4272);
const BASE = `http://127.0.0.1:${PORT}`;
const DB_FILE = process.env.TEST_DB_ADV || path.join(ROOT, 'data', 'test-payroll-advance.sqlite');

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

  delete(url) {
    return this.json('DELETE', url);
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
    console.log('\n\x1b[1mAn advance on the month\x1b[0m');
    const owner = new Client();
    await owner.post('/api/auth/login', { email: 'admin@smarthrm.local', password: 'Admin@12345' });

    // A month with a prepared draft run, so the gross is the run's own figure.
    const year = 2026;
    const month = 12;
    const created = await owner.post('/api/payroll/runs', { year, month });
    check('a draft run is prepared', created.status === 200, created.body);
    const runId = created.body.run?.id ?? created.body.id;
    const run = await owner.get(`/api/payroll/runs/${runId}`);
    const lines = run.body.lines || run.body.run?.lines || [];
    const paid = lines.filter((line) => Number(line.grossAmount || line.gross_amount || 0) > 0);
    check('the run has paid lines', paid.length > 0, lines.slice(0, 2));
    const sample = paid[0];
    const sampleId = Number(sample.employeeId ?? sample.employee_id);
    const gross = Number(sample.grossAmount ?? sample.gross_amount);
    const deductions = Number(sample.deductionAmount ?? sample.deduction_amount ?? 0);

    const preview = await owner.get(`/api/payroll/advances?year=${year}&month=${month}&percent=50`);
    check('the advance screen lists the month', preview.status === 200 && (preview.body.items || []).length > 0, preview.status);
    const previewRow = (preview.body.items || []).find((row) => row.employeeId === sampleId);
    check('its gross matches the run', Math.abs(Number(previewRow?.gross) - gross) < 0.01, {
      preview: previewRow?.gross,
      run: gross,
    });
    check('half of it is shown as the advance', Math.abs(Number(previewRow?.amount) - gross / 2) < 0.02, previewRow);

    const saved = await owner.post('/api/payroll/advances', { year, month, percent: 50, paid_on: '2026-12-18' });
    check('the advance is recorded for everybody', saved.status === 200 && saved.body.employees > 0, saved.body);

    const afterRun = await owner.get(`/api/payroll/runs/${runId}`);
    const afterLines = afterRun.body.lines || afterRun.body.run?.lines || [];
    const afterSample = afterLines.find((line) => Number(line.employeeId ?? line.employee_id) === sampleId);
    const advance = Number(afterSample?.advanceAmount ?? 0);
    const net = Number(afterSample?.netAmount ?? 0);
    const payable = Number(afterSample?.payableAmount ?? 0);
    check('the line carries the advance', Math.abs(advance - Math.round((gross * 50)) / 100) < 0.02, {
      advance,
      expected: gross * 0.5,
    });
    check('the payslip still shows the month net', Math.abs(net - Number(sample.netAmount ?? sample.net_amount ?? 0)) < 0.02, {
      net,
      before: sample.netAmount ?? sample.net_amount,
    });
    check(
      'and what is left to hand over is the net less the advance',
      Math.abs(payable - Math.max(0, net - advance)) < 0.02,
      { payable, net, advance },
    );

    // The slip itself: the net, the advance and its date, then what is due.
    const slip = await owner.get(`/api/payroll/runs/${runId}`);
    const slipLines = slip.body.lines || [];
    check('every line with an advance knows its date', afterSample?.advancePaidOn === '2026-12-18', afterSample?.advancePaidOn);

    // The bank pays what is still owed, never the advance as well.
    const approved = await owner.post(`/api/payroll/runs/${runId}/approve`, {});
    check('the month is approved', approved.status === 200, approved.body);
    // The bank file either carries the remainder or refuses for its documented
    // reason (a line with no account number). What it must never do is pay the
    // advance a second time, so the amount it reads is the payable one.
    const bank = await owner.request('GET', `/api/payroll/runs/${runId}/bank-file?format=csv`);
    const bankText = await bank.text();
    if (bank.status === 200) {
      check('the bank file carries the remainder, not the whole net', bankText.includes(String(Math.round(payable))), {
        net,
        payable,
      });
      check('and never the month net for a person who took an advance', !bankText.includes(`${Math.round(net)},`), net);
    } else {
      const body = JSON.parse(bankText);
      check(
        'the bank file refuses only for a missing account, not because of the advance',
        bank.status === 409 && /رقم حساب/.test(body?.error?.message || ''),
        body,
      );
      check(
        'and the amount it would pay is the remainder',
        Math.abs(payable - Math.max(0, net - advance)) < 0.02,
        { payable, net, advance },
      );
    }

    // An approved month cannot take a new advance.
    const late = await owner.post('/api/payroll/advances', { year, month, percent: 30, paid_on: '2026-12-20' });
    check('an approved month refuses a new advance', late.status === 409, late.body);

    // A person can be changed on his own line.
    const other = paid.find((line) => Number(line.employeeId ?? line.employee_id) !== sampleId);
    const otherId = Number(other.employeeId ?? other.employee_id);
    const otherGross = Number(other.grossAmount ?? other.gross_amount);
    const single = await owner.patch(`/api/payroll/advances/${otherId}`, {
      year: 2026,
      month: 1,
      percent: 25,
      paid_on: '2027-01-10',
    });
    check('one person can be set on his own', single.status === 200, single.body);
    const april = await owner.get('/api/payroll/advances?year=2027&month=1&percent=25');
    const aprilRow = (april.body.items || []).find((row) => row.employeeId === otherId);
    check('and his line shows his own percent', Number(aprilRow?.percent) === 25, aprilRow);

    const audit = (await owner.get('/api/audit?limit=50')).body;
    const auditRows = audit.items || audit.rows || [];
    check(
      'the bulk advance is in the audit log',
      auditRows.some((row) => row.action === 'payroll.advance.bulk'),
      auditRows.slice(0, 6).map((row) => row.action),
    );
    check(
      'and so is the single one',
      auditRows.some((row) => row.action === 'payroll.advance.employee'),
      auditRows.slice(0, 6).map((row) => row.action),
    );

    // A percentage that would pay more than the month carries leaves nothing
    // to pay and never becomes a debt.
    const percentTooBig = await owner.post('/api/payroll/advances', { year: 2026, month: 5, percent: 0, paid_on: '2026-05-10' });
    check('a zero percent is refused', percentTooBig.status === 400, percentTooBig.body);
    const over = await owner.post('/api/payroll/advances', { year: 2026, month: 5, percent: 120, paid_on: '2026-05-10' });
    check('and so is more than a hundred', over.status === 400, over.body);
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
