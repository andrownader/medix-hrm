/**
 * A new employee: HR adds him without pay, finance is told at once and writes it,
 * and until then he is on the short list. Then his own number of leave days without
 * a deduction, and the pages each of the eight roles opens.
 *
 * Run with: node tests/new-employee-pay.test.js
 */
import { check, finish, startApp } from './helpers/app.js';
import { buildXlsx } from '../src/xlsx.js';
import { freeLeaveDays } from '../src/services/leave-rules.js';

const { db, as, close } = await startApp({ lab: true });
const one = (sql, ...values) => db.prepare(sql).get(...values);
const id = (name) => Number(one('SELECT employee_id AS id FROM users WHERE username = ?', name).id);
const [A, B] = db.prepare('SELECT id FROM shifts ORDER BY id').all().map((row) => Number(row.id));
const dept = (name) => Number(one('SELECT id FROM departments WHERE lower(name_en) = ?', name).id);

try {
  const hr = await as('hr');
  const finance = await as('fin');
  const owner = await as('owner');
  const bell = async (person) => (await person.json('GET', '/api/notifications')).body.items.filter((row) => row.type === 'employee_pay');
  const waiting = async () => (await finance.json('GET', '/api/employees/pay-waiting')).body.items;

  /* ------------------------------ one by one ---------------------------- */
  check('the lab starts with one new employee waiting', same(await waiting(), [id('new.employee')]), await waiting());
  const file = { first_name_ar: 'سلمى', last_name_ar: 'الجديدة', first_name_en: 'Salma', last_name_en: 'Newcomer', department_id: dept('chemistry'), branch_id: 1, hire_date: '2026-12-28' };
  const added = await hr.json('POST', '/api/employees', { ...file, shift_ids: [A, B] });
  check('HR adds him with no pay, and he is waiting', added.status === 200 && added.body.payPending === true, added.body);
  const told = (await bell(finance))[0];
  check('the finance manager is told at once', told?.title_ar === 'اكتب مرتب سلمى الجديدة' && told.link === `#/employees/${added.body.id}/pay`, told);
  check('and nobody else is', (await bell(hr)).length === 0 && (await bell(owner)).length === 0 && (await bell(await as('acc'))).length === 0);
  const path = `/api/employees/${added.body.id}`;
  check('his card says so to HR and to finance', (await hr.json('GET', path)).body.employee.payPending === true && (await finance.json('GET', path)).body.employee.payPending === true);
  check('and nothing about it to his manager', !('payPending' in (await (await as('chem.a')).json('GET', path)).body.employee));
  check('the short list is finance\'s, not HR\'s', (await waiting())[0].id === added.body.id && (await hr.json('GET', '/api/employees/pay-waiting')).status === 403);

  await finance.json('PATCH', path, { pay_basis: 'per_shift', shift_rates: { [A]: 400 } });
  check('one price of two is not enough', (await finance.json('GET', path)).body.employee.payPending === true);
  await finance.json('PATCH', path, { shift_rates: { [B]: 420 } });
  check('a price for each shift he works, and he is off the list', (await finance.json('GET', path)).body.employee.payPending === false && !(await waiting()).some((row) => row.id === added.body.id));
  for (const [basis, field] of [['monthly', 'monthly_salary'], ['hourly', 'hourly_rate']]) {
    const person = (await hr.json('POST', '/api/employees', { ...file, first_name_en: basis, shift_ids: [A] })).body;
    await finance.json('PATCH', `/api/employees/${person.id}`, { pay_basis: basis });
    const half = (await waiting()).some((row) => row.id === person.id);
    await finance.json('PATCH', `/api/employees/${person.id}`, { [field]: 9000 });
    check(`${basis}: waiting until the amount is written`, half && !(await waiting()).some((row) => row.id === person.id));
  }
  const before = (await bell(finance)).length;
  await hr.json('PATCH', path, { shift_ids: [A, B, B + 1] });
  check('a shift added later has no price, so finance is told again', (await bell(finance)).length === before + 1 && (await waiting()).some((row) => row.id === added.body.id));
  const complete = await (await as('admin')).json('POST', '/api/employees', { ...file, first_name_en: 'Whole', shift_ids: [A], shift_rates: { [A]: 410 } });
  check('the system manager may write it himself, and nobody is asked', complete.body.payPending === false && (await bell(finance)).length === before + 1, complete.body);
  check('a manager and finance add nobody', (await (await as('chem.a')).json('POST', '/api/employees', file)).status === 403 && (await finance.json('POST', '/api/employees', file)).status === 403);

  /* ------------------------------ from Excel ---------------------------- */
  const labels = ['الاسم الأول (عربي)', 'اسم العائلة (عربي)', 'الاسم الأول (إنجليزي)', 'اسم العائلة (إنجليزي)', 'كود الفرع', 'كود القسم', 'تاريخ التعيين', 'كود الشفت'];
  const rows = [1, 2, 3].map((n) => Object.fromEntries([['كود الموظف', ''], ...labels.map((label, i) => [label, [`اسم${n}`, 'ملف', `Name${n}`, 'Sheet', 'MAIN', 'CHEM', '2026-12-29', 'SH-A'][i]])]));
  const sheet = buildXlsx({ sheetName: 'x', columns: ['كود الموظف', ...labels].map((label) => ({ key: label, labelAr: label })), rows }).toString('base64');
  const preview = (await hr.json('POST', '/api/imports/employees/preview', { file: sheet })).body;
  await hr.json('POST', '/api/imports/employees/commit', { rows: preview.rows });
  const batch = await bell(finance);
  check('a file of three is one notice, not three, and opens the list', batch.length === before + 2 && /^3 /.test(batch[0].title_ar) && batch[0].link === '#/employees', batch[0]);
  check('and all three are on it', (await waiting()).filter((row) => /ملف/.test(row.nameAr)).length === 3);
  db.exec("UPDATE users SET is_active = 0 WHERE username = 'fin'");
  await hr.json('POST', '/api/employees', { ...file, first_name_en: 'Orphan', shift_ids: [A] });
  check('with no finance manager, the system manager is told', (await bell(await as('admin'))).length === 1);

  /* ----------------- leave days without a deduction ---------------------- */
  const days = async (name, person = hr) => (await person.json('GET', `/api/employees/${id(name)}`)).body.employee.freeLeave;
  const chemist = await days('employee');
  const agent = await days('agent');
  const own = await days('colleague');
  check('a chemist follows the chemists\' number', chemist.days === 1 && chemist.source === 'chemist' && chemist.own === null, chemist);
  check('anybody else follows the general one', agent.days === 0 && agent.source === 'everybody', agent);
  check('and a number of his own wins', own.days === 2 && own.source === 'own' && own.general === 1, own);
  await hr.json('PATCH', `/api/employees/${id('agent')}`, { free_leave_days: 4 });
  check('HR sets it, and the leave rules read it', (await days('agent')).days === 4 && freeLeaveDays(db, id('agent')) === 4);
  await owner.json('PATCH', `/api/employees/${id('agent')}`, { free_leave_days: null });
  check('the owner empties it, and he follows the rule again', (await days('agent')).source === 'everybody');
  const bad = [];
  for (const value of [-1, 8, 1.5, 'كتير']) bad.push((await hr.json('PATCH', `/api/employees/${id('agent')}`, { free_leave_days: value })).status);
  check('a number a week cannot hold is refused', bad.every((code) => code === 400), bad);
  check('finance and a manager do not change it', (await (await as('acc')).json('PATCH', `/api/employees/${id('agent')}`, { free_leave_days: 1 })).status === 403 && (await (await as('calls')).json('PATCH', `/api/employees/${id('agent')}`, { free_leave_days: 1 })).status === 403);
  check('he sees his own number', (await days('colleague', await as('colleague'))).days === 2);

  /* ------------------------- the pages of each role ---------------------- */
  const month = 'year=2026&month=12';
  const READS = {
    dashboard: '/api/dashboard', attendance: '/api/attendance', approvals: '/api/approvals/inbox', employees: '/api/employees', leaves: '/api/leaves',
    permits: '/api/permission-requests', loans: '/api/loans/mine', reports: '/api/reports/daily', departments: '/api/departments', payroll: '/api/payroll/runs',
    'bulk-incentives': `/api/payroll/incentives/bulk?${month}`, advances: `/api/payroll/advances?${month}`, deductions: `/api/deductions?${month}`,
    announcements: '/api/announcements', accounts: '/api/users', 'approval-chains': '/api/approval-policies', audit: '/api/audit', settings: '/api/settings',
  };
  db.exec("UPDATE users SET is_active = 1 WHERE username = 'fin'");
  for (const name of ['owner', 'admin', 'admin.manager', 'hr', 'fin', 'acc', 'chem.a', 'employee']) {
    const person = await as(name);
    const closed = [];
    for (const page of person.user.pages) if (READS[page] && (await person.json('GET', READS[page])).status !== 200) closed.push(page);
    check(`${person.user.role}: every page he has opens`, closed.length === 0, closed);
  }
  const has = async (name, page) => (await as(name)).user.pages.includes(page);
  check('HR has no pay page', !(await has('hr', 'payroll')) && !(await has('hr', 'pay-rules')) && !(await has('hr', 'advances')) && !(await has('hr', 'audit')));
  check('the owner has the pay, the accounts, the log and the departments', (await has('owner', 'payroll')) && (await has('owner', 'accounts')) && (await has('owner', 'audit')) && (await has('owner', 'departments')));
  check('the administrative manager has the requests and the people, and no pay', (await has('admin.manager', 'approvals')) && (await has('admin.manager', 'employees')) && !(await has('admin.manager', 'payroll')));
} finally {
  close();
}

function same(rows, ids) {
  return JSON.stringify(rows.map((row) => row.id)) === JSON.stringify(ids);
}

finish();
