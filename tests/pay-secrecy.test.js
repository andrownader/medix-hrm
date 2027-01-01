/**
 * Nobody but the owner, the system manager and the finance manager sees pay.
 *
 * Every route of the pay screens is called as every role. The routes are read from
 * the code itself, so one added later and not placed in the table below fails here.
 * Every employee carries prices nobody else has, so a price that leaks anywhere, in
 * a field, a title or a message, is recognised by its number.
 *
 * Run with: node tests/pay-secrecy.test.js
 */
import { check, finish, startApp } from './helpers/app.js';
import { ROLE_KEYS, signInRoles } from './helpers/roles.js';
import { registerBonusRoutes } from '../src/api/bonuses.js';
import { registerDeductionRoutes } from '../src/api/deductions.js';
import { registerFellowshipRoutes } from '../src/api/fellowship.js';
import { registerLoanRoutes } from '../src/api/loans.js';
import { registerMonthWorkRoutes } from '../src/api/month-work.js';
import { registerPayRuleRoutes } from '../src/api/pay-rules.js';
import { registerPayrollReadinessRoutes } from '../src/api/payroll-readiness.js';
import { registerPayrollRoutes } from '../src/api/payroll.js';
import { registerPayrollSheetRoutes } from '../src/api/payroll-sheets.js';
import { registerPenaltyRoutes } from '../src/api/penalties.js';
import { registerReportRoutes } from '../src/api/reports.js';

const app = await startApp();
const { db } = app;
const MONEY = ['owner', 'super_admin', 'finance_manager'];
const PREPARE = ['super_admin', 'finance_manager'];
const DECIDE = ['owner', 'super_admin'];
const LOANS = [...MONEY, 'accountant'];
const ASK = ['super_admin', 'admin_manager', 'department_manager'];
const HR_TOO = [...MONEY, 'hr_manager'];

/** Who gets an answer. Everybody else gets a refusal. */
const WHO = {
  'GET /api/payroll/runs': MONEY,
  'GET /api/payroll/runs/:id': MONEY,
  'GET /api/payroll/runs/:id/bank-file': MONEY,
  'GET /api/payroll/runs/:id/sheet.pdf': MONEY,
  'GET /api/payroll/cash': MONEY,
  'GET /api/payroll/cash/sheet.pdf': MONEY,
  'GET /api/payroll/cash/export.xlsx': MONEY,
  'GET /api/payroll/work': MONEY,
  // What the owner gives is his own page; finance reads it on the month, and nobody else knows.
  'GET /api/bonuses': DECIDE,
  'GET /api/bonuses/people': DECIDE,
  'GET /api/payroll/advances': PREPARE,
  'GET /api/payroll/bank-template': MONEY,
  'GET /api/payroll/bank-template/file': MONEY,
  'GET /api/payroll/incentives': MONEY,
  'GET /api/payroll/incentives/bulk': PREPARE,
  'GET /api/payroll/my-payslips': ROLE_KEYS,
  'GET /api/payroll/my-payslips/:id': [],
  'GET /api/payroll/readiness': HR_TOO,
  'GET /api/payroll/readiness/:employeeId': HR_TOO,
  'GET /api/payslips/:id/pdf': MONEY,
  'GET /api/payslips/run/:id/pdf': MONEY,
  'GET /api/deductions': [...HR_TOO, 'admin_manager', 'department_manager'],
  'GET /api/penalties': [...HR_TOO, 'admin_manager', 'department_manager'],
  'GET /api/pay-rules': MONEY,
  'GET /api/loans': LOANS,
  'GET /api/loans/mine': ROLE_KEYS,
  'GET /api/loans/:id': LOANS,
  'GET /api/loans/:id/payments/:paymentId/receipt.pdf': LOANS,
  'GET /api/fellowship': LOANS,
  'GET /api/fellowship/mine': ROLE_KEYS,
  'GET /api/fellowship/:id': LOANS,
  'GET /api/fellowship/:id/receipt.pdf': LOANS,
  'GET /api/reports': null, 'GET /api/reports/employees': null, 'GET /api/reports/:type': null,
  'GET /api/reports/:type/export.pdf': null, 'GET /api/reports/:type/export.csv': null, 'GET /api/reports/:type/export.xlsx': null,
  'POST /api/payroll/runs': PREPARE,
  'POST /api/payroll/runs/:id/recompute': PREPARE,
  'POST /api/payroll/runs/:id/submit': PREPARE,
  'POST /api/payroll/runs/:id/approve': DECIDE,
  'DELETE /api/payroll/runs/:id': PREPARE,
  'POST /api/payroll/work': PREPARE,
  'POST /api/bonuses': DECIDE,
  'PATCH /api/bonuses/:id': DECIDE,
  'POST /api/bonuses/take-back': DECIDE,
  'POST /api/payroll/advances': PREPARE,
  'PATCH /api/payroll/advances/:employeeId': PREPARE,
  'DELETE /api/payroll/advances/:employeeId': PREPARE,
  'POST /api/payroll/bank-template': PREPARE,
  'POST /api/payroll/incentives': PREPARE,
  'DELETE /api/payroll/incentives/:id': PREPARE,
  'POST /api/payroll/incentives/bulk': PREPARE,
  'PATCH /api/payroll/incentives/bulk/:employeeId': PREPARE,
  'POST /api/deductions': ASK,
  'POST /api/deductions/direct': PREPARE,
  'POST /api/deductions/:id/take-back': PREPARE,
  'POST /api/deductions/:id/approve': DECIDE,
  'POST /api/deductions/:id/reject': DECIDE,
  'POST /api/penalties': MONEY,
  'PATCH /api/penalties/:id': MONEY,
  'DELETE /api/penalties/:id': MONEY,
  'POST /api/pay-rules': MONEY,
  'POST /api/loans': ROLE_KEYS,
  'POST /api/loans/:id/adjust': DECIDE,
  'POST /api/loans/:id/cancel': [],
  'POST /api/loans/:id/schedule': PREPARE,
  'POST /api/loans/:id/payments': [...PREPARE, 'accountant'],
  'POST /api/loans/:id/payments/:paymentId/void': [...PREPARE, 'accountant'],
  'POST /api/fellowship': ROLE_KEYS,
  'POST /api/fellowship/:id/amount': ['accountant', 'super_admin'],
  'POST /api/fellowship/:id/pay': ['accountant', 'super_admin'],
  'POST /api/fellowship/:id/cancel': [],
};

const MONEY_KEY = /amount|salary|percent|price(?!d)|gross|payable|bank|installment|remaining|insurance|(^|shift|hourly|assigned)rate$|^net|^was$/i;
/** Every field of an answer that holds money, with its path. */
function moneyIn(value, path = '') {
  if (Array.isArray(value)) return value.flatMap((item, i) => moneyIn(item, `${path}[${i}]`));
  if (!value || typeof value !== 'object') return [];
  return Object.entries(value).flatMap(([key, inner]) => {
    if (inner && typeof inner === 'object') return moneyIn(inner, `${path}.${key}`);
    return MONEY_KEY.test(key) && inner != null && inner !== '' && inner !== 0 ? [`${path}.${key}=${inner}`] : [];
  });
}

try {
  const roles = await signInRoles(app);
  // Prices with a mark of their own: 7<id>.13 a shift, 8<id>.17 a month, account 9988<id>.
  const mark = (id) => String(id).padStart(3, '0');
  for (const { id, shift_id: main } of db.prepare('SELECT id, shift_id FROM employees').all()) {
    db.prepare('UPDATE employees SET shift_rate = ?, monthly_salary = ?, bank_account = ? WHERE id = ?').run(Number(`7${mark(id)}.13`), Number(`8${mark(id)}.17`), `9988${mark(id)}000`, id);
    db.prepare('DELETE FROM employee_shift_rates WHERE employee_id = ?').run(id);
    for (const { shift_id: shift } of db.prepare('SELECT shift_id FROM employee_shifts WHERE employee_id = ? UNION SELECT ? AS shift_id').all(id, main)) {
      if (shift) db.prepare('INSERT INTO employee_shift_rates (employee_id, shift_id, rate) VALUES (?, ?, ?)').run(id, shift, Number(`7${mark(id)}.13`));
    }
  }
  const PRICE = /(?<!\d)7,?\d{3}\.13|(?<!\d)8,?\d{3}\.17|9988\d{6}/g;
  const target = roles.employee.employeeId;
  const other = db.prepare("SELECT id FROM employees WHERE id NOT IN (SELECT employee_id FROM users WHERE employee_id IS NOT NULL) ORDER BY id LIMIT 1").get().id;

  // A month approved, a month being prepared, a loan, a deduction and a bonus.
  const approved = (await roles.finance_manager.post('/api/payroll/runs', { year: 2026, month: 10 })).body.run.id;
  await roles.super_admin.post(`/api/payroll/runs/${approved}/approve`);
  const draft = (await roles.finance_manager.post('/api/payroll/runs', { year: 2026, month: 11 })).body.run.id;
  db.prepare("INSERT INTO loans (company_id, employee_id, amount, months, installment, remaining_amount, status) VALUES (1, ?, 6111, 3, 2037, 6111, 'pending')").run(other);
  const loan = db.prepare('SELECT MAX(id) AS id FROM loans').get().id;
  db.prepare("INSERT INTO loan_payments (loan_id, amount, paid_on) VALUES (?, 611, '2026-11-02')").run(loan);
  db.prepare("INSERT INTO fellowship_requests (company_id, employee_id, reason, amount, status) VALUES (1, ?, 'death', 7222, 'pending')").run(other);
  const fund = db.prepare('SELECT MAX(id) AS id FROM fellowship_requests').get().id;
  for (const kind of ['shift', 'half_shift']) await roles.department_manager.post('/api/deductions', { employee_id: target, kind, reason_ar: 'سبب للاختبار', year: 2026, month: 11 });
  await roles.department_manager.post('/api/deductions', { employee_id: target, kind: 'fixed', amount: 321, reason_ar: 'سبب للاختبار', year: 2026, month: 11 });
  const deduction = db.prepare('SELECT MIN(id) AS id FROM deduction_requests').get().id;
  await roles.finance_manager.post('/api/payroll/incentives', { employee_id: other, year: 2026, month: 11, amount: 500, reason_ar: 'حافز' });
  const bonus = db.prepare("SELECT id FROM payroll_adjustments WHERE kind = 'incentive'").get().id;
  // And what the owner gave, for somebody paid a share of his work.
  await roles.owner.post('/api/bonuses', { year: 2026, month: 11, kind: 'greeting', reason: 'عيد', items: [{ employee_id: other, amount: 640 }] });
  const gift = db.prepare("SELECT id FROM payroll_adjustments WHERE source = 'greeting'").get().id;
  db.prepare("UPDATE employees SET pay_basis = 'monthly', pay_by_percent = 1, work_percent = 12.5, pay_method = 'manual' WHERE id = ?").run(other);
  await roles.finance_manager.post('/api/payroll/work', { year: 2026, month: 11, items: [{ employee_id: other, work_amount: 5000 }] });
  await roles.hr_manager.get('/api/penalties');

  const routes = [];
  const collect = Object.fromEntries(['get', 'post', 'patch', 'put', 'delete'].map((verb) => [verb, (path) => routes.push(`${verb.toUpperCase()} ${path}`)]));
  for (const register of [registerPayrollRoutes, registerPayrollSheetRoutes, registerMonthWorkRoutes, registerBonusRoutes, registerPayrollReadinessRoutes, registerDeductionRoutes, registerPenaltyRoutes, registerPayRuleRoutes, registerLoanRoutes, registerFellowshipRoutes, registerReportRoutes]) register(collect);
  const unplaced = routes.filter((route) => !(route in WHO));
  check('every route of the pay screens has a place in the table', unplaced.length === 0, unplaced);

  const line = db.prepare('SELECT id FROM payroll_lines WHERE run_id = ? AND employee_id = ?').get(approved, other).id;
  const ids = (route) => {
    if (route.includes('/payslips/run/') || route.endsWith('bank-file') || route.endsWith('/sheet.pdf') || route === 'GET /api/payroll/runs/:id') return approved;
    if (route.includes('payslips/')) return line;
    if (route.includes('/runs/')) return draft;
    if (route.includes('/loans/')) return loan;
    if (route.includes('/fellowship/')) return fund;
    if (route.includes('/deductions/')) return deduction;
    if (route.includes('/incentives/')) return bonus;
    if (route.includes('/bonuses/')) return gift;
    return 1;
  };
  const urlOf = (route, type = 'daily') =>
    route.split(' ')[1].replace(':employeeId', other).replace(':type', type).replace(':paymentId', '1').replace(/:id/, ids(route))
    + (route.startsWith('GET /api/payroll/advances') || route.includes('incentives') || /^GET .*\/(work|bonuses|cash.*)$/.test(route) ? '?year=2026&month=11&percent=10' : route.includes('/reports/') ? '?from=2026-11-01&to=2026-11-30&year=2026&month=10' : route.includes('advances') ? '?year=2026&month=11' : '');

  for (const key of ROLE_KEYS) {
    const me = roles[key];
    const wrong = [];
    const leaks = [];
    const read = async (route, url, allowed) => {
      const response = await me.send('GET', url);
      const bytes = Buffer.from(await response.arrayBuffer());
      if (response.status >= 500) wrong.push(`${url} ${response.status}`);
      if (allowed && (response.status === 200) !== allowed.includes(key) && !(allowed.includes(key) && [404, 409].includes(response.status))) wrong.push(`${url} ${response.status}`);
      if (MONEY.includes(key)) return;
      const text = bytes.toString('utf8');
      if (route === 'GET /api/payroll/my-payslips') {
        const own = db.prepare('SELECT employee_code FROM employees WHERE id = ?').get(me.employeeId).employee_code;
        const strangers = JSON.parse(text).items.filter((slip) => slip.employeeCode !== own);
        if (strangers.length || !JSON.parse(text).items.length) leaks.push(`${url}: ${strangers.length} of other people`);
        return;
      }
      const mine = mark(me.employeeId);
      const prices = (text.match(PRICE) || []).filter((found) => !found.replace(/\D/g, '').includes(mine));
      if (prices.length) leaks.push(`${url}: ${prices[0]}`);
      if (response.status !== 200 || !String(response.headers.get('content-type')).includes('json')) return;
      let fields = moneyIn(JSON.parse(text));
      // His own loan is his; the accountant signs loans and the fund, and reads their reports.
      if (/(loans|fellowship)\/mine$/.test(route) || (key === 'accountant' && /\/(loans|fellowship)/.test(url))) return;
      // The fixed amount a manager typed himself, and the fixed amounts of the list he picks from.
      if (key === 'department_manager' && route === 'GET /api/deductions') fields = fields.filter((field) => !field.endsWith('.amount=321'));
      if (route === 'GET /api/penalties' && ASK.includes(key)) fields = [];
      if (fields.length) leaks.push(`${url}: ${fields.slice(0, 2).join(' ')}`);
    };
    for (const route of routes.filter((item) => item.startsWith('GET'))) {
      if (route.includes(':type')) {
        for (const type of ['daily', 'monthly', 'late', 'absence', 'leave-balance', 'department', 'branch', 'payroll', 'loans', 'fellowship']) await read(route, urlOf(route, type), { payroll: MONEY, loans: LOANS, fellowship: LOANS }[type] || null);
      } else if (route !== 'GET /api/reports') await read(route, urlOf(route), WHO[route]);
    }
    check(`${key}: every list and file answers him or refuses him as it should`, wrong.length === 0, wrong);
    if (!MONEY.includes(key)) check(`${key}: no pay, price, bank account or total anywhere`, leaks.length === 0, leaks);
  }
  const seen = JSON.stringify((await roles.finance_manager.get(`/api/payroll/runs/${approved}`)).body);
  check('and the same search does find prices where they belong', (seen.match(PRICE) || []).length > 10 && moneyIn(JSON.parse(seen)).length > 100);

  // Writing. A refused role is tried on the real thing, so a missing check would show.
  const before = () => ['payroll_runs', 'payroll_lines', 'payroll_adjustments', 'employee_month_work', 'payroll_advances', 'deduction_requests', 'pay_rules', 'penalty_catalogue', 'bank_templates', 'loan_month_changes', 'loan_payments', 'fellowship_requests'].map((name) => db.prepare(`SELECT COUNT(*) AS c FROM ${name}`).get().c).join();
  const counts = before();
  const body = { year: 2026, month: 12, percent: 10, amount: 100, employee_id: target, reason_ar: 'سبب للاختبار', paid_on: '2026-12-01', values: { late: 9 }, name_ar: 'جديد', kind: 'fixed', max_amount: 5, months: 2, reason: 'سبب للاختبار', items: [{ employee_id: target, amount: 5, work_amount: 5 }], ids: [1] };
  for (const key of ROLE_KEYS) {
    const wrong = [];
    for (const route of routes.filter((item) => !item.startsWith('GET') && !/^POST \/api\/(loans|fellowship)(\/:id\/(adjust|cancel))?$/.test(item))) {
      const [method, path] = route.split(' ');
      if (WHO[route].includes(key)) continue;
      const answer = await roles[key].send(method, urlOf(route), method === 'DELETE' ? undefined : JSON.parse(JSON.stringify(body)));
      if (![403, 404].includes(answer.status)) wrong.push(`${method} ${path} ${answer.status}`);
    }
    check(`${key}: every change that is not his is refused`, wrong.length === 0, wrong);
  }
  check('and nothing was written', before() === counts, { counts, now: before() });
  const reach = [];
  for (const route of routes.filter((item) => !item.startsWith('GET'))) {
    for (const key of WHO[route]) {
      const answer = await roles[key].send(route.split(' ')[0], route.split(' ')[1].replace(/:\w+/, '999999'), route.startsWith('DELETE') ? undefined : {});
      if (answer.status === 403) reach.push(`${key} ${route}`);
    }
  }
  check('and every change that is his reaches him', reach.length === 0, reach);

  console.log('\nA loan nobody else knows of, and a request to the fund');
  for (const key of ['hr_manager', 'admin_manager', 'department_manager', 'employee']) {
    const real = await roles[key].get(`/api/loans/${loan}`);
    const invented = await roles[key].get('/api/loans/999999');
    check(`${key}: a real loan answers exactly like one that never was`, real.status === 404 && JSON.stringify(real.body) === JSON.stringify(invented.body), [real.status, invented.status]);
    const gift = await roles[key].get(`/api/fellowship/${fund}`);
    check(`${key}: and so does a real request to the fund`, gift.status === 404 && JSON.stringify(gift.body) === JSON.stringify((await roles[key].get('/api/fellowship/999999')).body), gift);
  }
  const told = ['hr_manager', 'admin_manager', 'department_manager'].flatMap((key) => roles[key].told()).filter((row) => /سلف|loan/i.test(`${row.title_ar} ${row.body_ar} ${row.title_en}`));
  check('and no notification of theirs mentions one', told.length === 0, told);

  console.log('\nThe price is not in a message either');
  await roles.finance_manager.post('/api/penalties', { name_ar: 'جزاء بحد أقصى', kind: 'shift', max_amount: 200 });
  const penalty = db.prepare('SELECT MAX(id) AS id FROM penalty_catalogue').get().id;
  const capped = await roles.department_manager.post('/api/deductions', { employee_id: target, penalty_id: penalty, reason_ar: 'سبب للاختبار', year: 2026, month: 11 });
  check('a shift above the ceiling is accepted without saying its price', capped.status === 200 && capped.body.deduction.amount === null, capped.body);
  const probe = await roles.department_manager.post('/api/deductions', { employee_id: target, kind: 'shift', max_amount: 1, reason_ar: 'سبب للاختبار', year: 2026, month: 11 });
  check('and a ceiling sent by hand tells him nothing', probe.status === 200 && probe.body.deduction.amount === null, probe.body);
  const said = ROLE_KEYS.filter((key) => !MONEY.includes(key)).flatMap((key) => roles[key].told()).filter((row) => JSON.stringify(row).match(PRICE) || /\d+(\.\d+)? جنيه/.test(row.body_ar));
  check('no notification to anybody carries an amount', said.length === 0, said);
} finally {
  app.close();
}

finish();
