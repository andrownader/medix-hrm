/**
 * A payroll run cannot be approved while a line has no price for a shift, and
 * cannot be approved for a monthly employee with neither a salary nor a priced
 * assigned shift. The refusal is server-side; a fully priced run still approves.
 *
 * Run with: node tests/payroll-block.test.js
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const PORT = Number(process.env.TEST_PORT_BLOCK || 4199);
const BASE = `http://127.0.0.1:${PORT}`;
const DB_FILE = process.env.TEST_DB_BLOCK || path.join(ROOT, 'data', 'test-payroll-block.sqlite');
const YEAR = 2027;
const MONTH = 9;

let passed = 0;
let failed = 0;
function check(name, condition, detail) {
  if (condition) {
    passed += 1;
    console.log(`  \x1b[32m✓\x1b[0m ${name}`);
  } else {
    failed += 1;
    console.log(`  \x1b[31m✗\x1b[0m ${name}${detail ? ` — ${JSON.stringify(detail).slice(0, 600)}` : ''}`);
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

  patch(url, body = {}) {
    return this.request('PATCH', url, body);
  }

  delete(url) {
    return this.request('DELETE', url);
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
  let serverLog = '';
  server.stdout.on('data', (chunk) => (serverLog += chunk.toString()));
  server.stderr.on('data', (chunk) => (serverLog += chunk.toString()));
  if (!(await waitForServer())) {
    console.error('Server did not start:\n', serverLog);
    server.kill();
    process.exit(1);
  }

  try {
    console.log('\n\x1b[1mPayroll approval block\x1b[0m');
    const admin = new Client();
    check('admin signs in', (await admin.post('/api/auth/login', {
      email: 'admin@smarthrm.local',
      password: 'Admin@12345',
    })).status === 200);

    const department = (await admin.get('/api/departments')).body.items[0];
    const shift = (await admin.get('/api/shifts')).body.items[0];

    async function createEmployee(nameAr, email, extra = {}) {
      const created = await admin.post('/api/employees', {
        first_name_ar: nameAr, last_name_ar: 'اختبار', first_name_en: 'Test', last_name_en: 'Test',
        email, department_id: department.id, branch_id: 1, hire_date: `${YEAR}-09-01`,
        job_title_ar: 'فني', job_title_en: 'Technician', shift_id: shift.id,
        ...extra,
      });
      if (created.status !== 200) throw new Error(`could not create ${nameAr}: ${JSON.stringify(created.body)}`);
      return created.body;
    }

    const priced = await createEmployee('مدفوع', 'block.priced@smarthrm.local', { shift_rate: 500 });
    const unpriced = await createEmployee('من غير سعر', 'block.unpriced@smarthrm.local');
    const monthlyBare = await createEmployee('شهري بلا راتب', 'block.monthly@smarthrm.local', { pay_basis: 'monthly' });
    check('three test employees created', Boolean(priced.id && unpriced.id && monthlyBare.id));

    async function days(employeeId, dates) {
      for (const date of dates) {
        const made = await admin.post('/api/attendance/records', {
          employee_id: employeeId, work_date: date, status: 'present', shift_id: shift.id,
        });
        if (made.status !== 200) throw new Error(`record failed: ${JSON.stringify(made.body)}`);
      }
    }
    await days(priced.id, [`${YEAR}-09-07`, `${YEAR}-09-08`]);
    await days(unpriced.id, [`${YEAR}-09-07`, `${YEAR}-09-08`]);

    const created = await admin.post('/api/payroll/runs', { year: YEAR, month: MONTH });
    check('a run was prepared', created.status === 200 && created.body.run?.id > 0, created.body);
    const runId = created.body.run.id;

    const detail = await admin.get(`/api/payroll/runs/${runId}`);
    check('the run screen is told what is missing', detail.body.priceGaps?.count >= 1, detail.body.priceGaps);
    const gapLine = (detail.body.priceGaps?.lines || []).find((line) => line.employeeCode === (unpriced.code || unpriced.employee_code));
    check('the unpriced employee is named with their shift', Boolean(gapLine) && gapLine.shiftNames.length > 0, gapLine);
    // A per-shift line with no price configured anywhere is a gap on its own, even
    // in a month the person has no day in: otherwise a run prepared before any
    // attendance exists would approve as a month of zeros and lock it.
    const noPriceGap = (detail.body.priceGaps?.lines || []).find((line) => line.reason === 'no-price-configured');
    check(
      'a per-shift line with no price configured is named as such',
      Boolean(noPriceGap) && noPriceGap.noPrice === true,
      detail.body.priceGaps?.lines,
    );

    const refused = await admin.post(`/api/payroll/runs/${runId}/approve`, {});
    check('approval is refused', refused.status === 409, refused.body);
    check(
      'the refusal is in Arabic and names the employee and the shift',
      /مينفعش يتعمد/.test(refused.body?.error?.message || '') && (refused.body?.error?.message || '').includes('من غير سعر'),
      refused.body?.error?.message,
    );
    const stillDraft = await admin.get(`/api/payroll/runs/${runId}`);
    check('the run stays a draft he can fix', stillDraft.body.run.status === 'draft', stillDraft.body.run.status);

    // A monthly employee with no salary and no priced assigned shift blocks too.
    await days(monthlyBare.id, [`${YEAR}-09-09`]);
    await admin.delete(`/api/payroll/runs/${runId}`);
    const second = await admin.post('/api/payroll/runs', { year: YEAR, month: MONTH });
    const secondGaps = (await admin.get(`/api/payroll/runs/${second.body.run.id}`)).body.priceGaps;
    const monthlyGap = (secondGaps?.lines || []).find((line) => line.employeeCode === (monthlyBare.code || monthlyBare.employee_code));
    check('a monthly employee with no salary and no price blocks the run', Boolean(monthlyGap) && monthlyGap.monthlyNoSalary === true, monthlyGap);
    const refusedAgain = await admin.post(`/api/payroll/runs/${second.body.run.id}/approve`, {});
    check('that refusal is refused as well', refusedAgain.status === 409, refusedAgain.body?.error?.message);

    // Fix the prices, then the same run approves.
    await admin.patch(`/api/employees/${unpriced.id}`, { shift_rates: { [shift.id]: 400 } });
    await admin.patch(`/api/employees/${monthlyBare.id}`, { monthly_salary: 9000 });
    await admin.delete(`/api/payroll/runs/${second.body.run.id}`);
    const third = await admin.post('/api/payroll/runs', { year: YEAR, month: MONTH });
    const thirdGaps = (await admin.get(`/api/payroll/runs/${third.body.run.id}`)).body.priceGaps;
    check('nothing is missing once the prices are set', thirdGaps.count === 0, thirdGaps);
    const approved = await admin.post(`/api/payroll/runs/${third.body.run.id}/approve`, {});
    check('a fully priced run still approves', approved.status === 200 && approved.body.status === 'approved', approved.body);

    // ---- the block is narrow: a shift the employee is not on is not in play ----
    const allShifts = (await admin.get('/api/shifts')).body.items;
    const others = allShifts.filter((item) => item.id !== shift.id).slice(0, 2);
    check('there are at least three shifts to test with', others.length >= 2, allShifts.map((item) => item.code));

    const narrow = await createEmployee('شفتان مقفولتان', 'block.narrow@smarthrm.local');
    // Tick all three, store a price on each, then untick two of them: their
    // prices stay stored but they are out of play.
    await admin.patch(`/api/employees/${narrow.id}`, { shift_ids: [shift.id, ...others.map((item) => item.id)] });
    await admin.patch(`/api/employees/${narrow.id}`, {
      shift_rates: { [shift.id]: 500, [others[0].id]: 700, [others[1].id]: 800 },
    });
    await admin.patch(`/api/employees/${narrow.id}`, { shift_ids: [shift.id] });
    const narrowDetail = await admin.get(`/api/employees/${narrow.id}`);
    const storedPrices = (narrowDetail.body.employee.shiftRates || []).filter((row) => row.rate != null);
    check('the unticked shifts still carry their stored prices', storedPrices.length === 3, storedPrices);
    check(
      'but only one shift is ticked for the employee',
      (narrowDetail.body.employee.shifts || []).length === 1,
      narrowDetail.body.employee.shifts,
    );
    await days(narrow.id, [`${YEAR}-09-14`]);

    // A month where nobody has a day on an unticked shift: it must approve.
    const clean = await admin.post('/api/payroll/runs', { year: YEAR, month: 10 });
    const cleanGaps = (await admin.get(`/api/payroll/runs/${clean.body.run.id}`)).body.priceGaps;
    check('unticked shifts with stored prices and no days block nothing', cleanGaps.count === 0, cleanGaps);
    const cleanApprove = await admin.post(`/api/payroll/runs/${clean.body.run.id}/approve`, {});
    check(
      'a run with two unpriced unticked shifts still approves cleanly',
      cleanApprove.status === 200 && cleanApprove.body.status === 'approved',
      cleanApprove.body,
    );

    // A monthly employee whose assigned shift is unticked but still carries a
    // stored price is NOT priced by it: the shift is out of play.
    const monthlyUnticked = await createEmployee('شهري بشفت مقفول', 'block.monthly2@smarthrm.local', {
      pay_basis: 'monthly',
    });
    await admin.patch(`/api/employees/${monthlyUnticked.id}`, { shift_ids: [shift.id, ...others.map((item) => item.id)] });
    await admin.patch(`/api/employees/${monthlyUnticked.id}`, { shift_rates: { [shift.id]: 900 } });
    await admin.patch(`/api/employees/${monthlyUnticked.id}`, { shift_ids: [others[0].id] });
    await days(monthlyUnticked.id, [`${YEAR}-11-03`]);
    // Somebody with a salary has no shift price to type: a day of his is the salary
    // over thirty, so an absent day costs him that and never holds the month back.
    const salaried = await createEmployee('شهري براتب', 'block.salaried@smarthrm.local', { pay_basis: 'monthly', monthly_salary: 9000 });
    const absent = await admin.post('/api/attendance/records', {
      employee_id: salaried.id, work_date: `${YEAR}-11-04`, status: 'absent', shift_id: shift.id,
    });
    check('an absent day of a salaried employee is recorded', absent.status === 200, absent.body);
    const blockedMonth = await admin.post('/api/payroll/runs', { year: YEAR, month: 11 });
    const blockedGaps = (await admin.get(`/api/payroll/runs/${blockedMonth.body.run.id}`)).body.priceGaps;
    const codeOf = (person) => person.code || person.employee_code;
    const salariedLine = (await admin.get(`/api/payroll/runs/${blockedMonth.body.run.id}`)).body.lines.find((line) => line.employeeCode === codeOf(salaried));
    check('a salary with no shift price does not block the month', !blockedGaps.lines.some((line) => line.employeeCode === codeOf(salaried)), blockedGaps.lines);
    check('his absent day costs three days of salary over thirty', salariedLine?.ruleRows.absence[0]?.amount === 900, salariedLine?.ruleRows);
    const monthlyLine = (blockedGaps.lines || []).find(
      (line) => line.employeeCode === (monthlyUnticked.code || monthlyUnticked.employee_code),
    );
    check(
      'a stored price on an unticked assigned shift does not make a monthly line priced',
      Boolean(monthlyLine) && monthlyLine.monthlyNoSalary === true,
      monthlyLine || blockedGaps,
    );
    await admin.delete(`/api/payroll/runs/${blockedMonth.body.run.id}`);

    // The refusal never names a shift that is not in play.
    const monthNine = await admin.get('/api/payroll/runs/1');
    const message = monthNine.body.priceGaps.lines.flatMap((line) => line.shiftNames).join(' ');
    check(
      'the refusal names only shifts that actually have days',
      !others.some((item) => message.includes(item.nameAr)),
      message,
    );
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
