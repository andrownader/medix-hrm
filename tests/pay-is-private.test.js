/**
 * Pay is seen by the owner, the system manager and the finance manager, and by
 * nobody else on any route of the people part: the card, the list, the form, the
 * Excel sheet, its preview, the log and the refusals.
 *
 * Run with: node tests/pay-is-private.test.js
 */
import { check, finish, startApp } from './helpers/app.js';
import { readSheet, buildXlsx } from '../src/xlsx.js';

const { db, as, close } = await startApp({ lab: true });
const one = (sql, ...values) => db.prepare(sql).get(...values);
const id = (name) => Number(one('SELECT employee_id AS id FROM users WHERE username = ?', name).id);

// Amounts nobody could mistake for anything else.
db.exec(`UPDATE employees SET bank_account = '88112233' || printf('%04d', id), bank_name = 'خزنة سرية', basic_salary = 616161,
  shift_rate = CASE WHEN shift_rate IS NULL THEN NULL ELSE 717171 END, monthly_salary = CASE WHEN monthly_salary IS NULL THEN NULL ELSE 818181 END,
  hourly_rate = CASE WHEN hourly_rate IS NULL THEN NULL ELSE 919191 END`);
db.exec('UPDATE employee_shift_rates SET rate = 727272');
const MONEY = /616161|717171|727272|818181|919191|88112233|خزنة سرية|payBasis|basicSalary|shiftRate|monthlySalary|hourlyRate|payMethod|bankName|bankAccount|pay_basis|shift_rate|monthly_salary|hourly_rate|bank_account/;

const xlsx = (columns, rows) => buildXlsx({ sheetName: 'x', columns: columns.map((label) => ({ key: label, labelAr: label })), rows }).toString('base64');
const cells = async (person) => readSheet(Buffer.from(await (await person.send('GET', '/api/imports/employees/template')).arrayBuffer())).flat();

try {
  const hr = await as('hr');
  const owner = await as('owner');
  const admin = await as('admin');
  const finance = await as('fin');
  const people = db.prepare('SELECT id FROM employees ORDER BY id').all().map((row) => Number(row.id));

  /* ------------------------------ reading ------------------------------- */
  const reads = ['/api/auth/me', '/api/meta', '/api/employees?pageSize=200', '/api/employees?search=EMP', '/api/employees/pay-waiting', '/api/departments',
    '/api/shifts', '/api/announcements', '/api/audit', '/api/users', '/api/access/matrix', '/api/imports/employees/codes.xlsx',
    ...people.flatMap((person) => [`/api/employees/${person}`, `/api/employees/${person}/account`, `/api/employees/${person}/position`])];
  const seenBy = async (person) => {
    const leaks = [];
    for (const path of reads) {
      const text = await (await person.send('GET', path)).text();
      if (MONEY.test(text)) leaks.push(`${path}: ${MONEY.exec(text)[0]}`);
    }
    return leaks;
  };
  for (const name of ['hr', 'admin.manager', 'acc', 'chem.a', 'pcr.1', 'calls', 'employee']) {
    const leaks = await seenBy(await as(name));
    check(`${name}: ${reads.length} reads, and no money in any of them`, leaks.length === 0, leaks.slice(0, 3));
  }
  const card = `/api/employees/${id('employee')}`;
  for (const person of [owner, admin, finance]) {
    const { employee } = (await person.json('GET', card)).body;
    check(`${person.user.role}: the card carries the pay`, employee.shiftRate === 717171 && employee.shiftRates.some((row) => row.rate === 727272) && /^88112233/.test(employee.bankAccount));
  }
  const nationalId = async (name) => (await (await as(name)).json('GET', card)).body.employee?.nationalId;
  check('the national ID: HR, the owner and the system manager', (await nationalId('hr')) && (await nationalId('owner')) && (await nationalId('admin')));
  check('and not finance, accounts or his manager', (await nationalId('fin')) === undefined && (await nationalId('acc')) === undefined && (await nationalId('chem.a')) === undefined);

  /* ------------------------------ writing ------------------------------- */
  const file = { first_name_ar: 'سلمى', last_name_ar: 'تجربة', first_name_en: 'Salma', last_name_en: 'Trial', department_id: 1, branch_id: 1, hire_date: '2026-12-28', shift_ids: [1] };
  const pay = { pay_basis: 'monthly', basic_salary: 1, shift_rate: 1, shift_rates: { 1: 1 }, monthly_salary: 1, hourly_rate: 1, pay_method: 'manual', bank_name: 'x', bank_account: '1234567' };
  const before = JSON.stringify(one('SELECT * FROM employees WHERE id = ?', id('employee')));
  const answers = [];
  for (const [key, value] of Object.entries(pay)) {
    answers.push(await hr.json('PATCH', card, { [key]: value }), await hr.json('POST', '/api/employees', { ...file, [key]: value }));
    // An empty value says as much about pay as a number does.
    answers.push(await hr.json('PATCH', card, { [key]: null }));
  }
  check('HR is refused every pay field, on the card and on a new employee', answers.every((answer) => answer.status === 403), answers.map((answer) => answer.status));
  check('and the refusal names no amount', answers.every((answer) => !MONEY.test(JSON.stringify(answer.body))));
  check('nothing was written', JSON.stringify(one('SELECT * FROM employees WHERE id = ?', id('employee'))) === before);
  const saved = await hr.json('PATCH', card, { phone: '01099990000', shift_ids: [1, 2], free_leave_days: 3 });
  check('HR edits the rest, and is sent no money back', saved.status === 200 && !MONEY.test(JSON.stringify(saved.body)), saved);
  check('the accounts manager and a manager change nothing', (await (await as('acc')).json('PATCH', card, { monthly_salary: 5 })).status === 403 && (await (await as('chem.a')).json('PATCH', card, { phone: '1' })).status === 403);

  const paid = await finance.json('PATCH', card, { pay_basis: 'per_shift', shift_rates: { 1: 500, 2: 550 }, bank_account: '7654321' });
  check('the finance manager changes the pay part', paid.status === 200 && paid.body.employee.bankAccount === '7654321' && paid.body.shiftRates.find((row) => row.shiftId === 2).rate === 550, paid.body);
  const refused = [];
  for (const body of [{ phone: '1' }, { department_id: 2 }, { shift_ids: [2] }, { free_leave_days: 9 }, { monthly_salary: 1, first_name_ar: 'x' }]) refused.push((await finance.json('PATCH', card, body)).status);
  check('and nothing else in the file', refused.every((code) => code === 403), refused);
  check('the owner writes pay too, and not the rest of the file', (await owner.json('PATCH', card, { shift_rates: { 1: 510 } })).status === 200 && (await owner.json('PATCH', card, { phone: '2' })).status === 403);
  check('a price that is not a number is refused', (await finance.json('PATCH', card, { shift_rates: { 1: 'كتير' } })).status === 400);

  /* -------------------------------- Excel ------------------------------- */
  const hrSheet = await cells(hr);
  const fullSheet = await cells(admin);
  const PAY_HEADINGS = ['أساس الأجر', 'قيمة الشفت', 'الراتب الشهري', 'سعر الساعة', 'البنك', 'رقم الحساب'];
  check("HR's sheet has no pay column", hrSheet.includes('كود القسم') && !hrSheet.some((cell) => PAY_HEADINGS.includes(cell) || /سعر/.test(cell)), hrSheet);
  check("the system manager's has them, with a price for each shift", PAY_HEADINGS.every((cell) => fullSheet.includes(cell)) && fullSheet.filter((cell) => /^سعر شفت/.test(cell)).length === 3, fullSheet);
  const sheet = ['كود الموظف', 'الاسم الأول (عربي)', 'اسم العائلة (عربي)', 'الاسم الأول (إنجليزي)', 'اسم العائلة (إنجليزي)', 'كود الفرع', 'كود القسم', 'تاريخ التعيين', 'كود الشفت'];
  const row = (n) => Object.fromEntries(sheet.map((label, i) => [label, ['', `اسم${n}`, 'ملف', `Name${n}`, 'Sheet', 'MAIN', 'CHEM', '2026-12-29', 'SH-A'][i]]));
  for (const heading of [...PAY_HEADINGS, 'سعر شفت A']) {
    const answer = await hr.json('POST', '/api/imports/employees/preview', { file: xlsx([...sheet, heading], [row(1)]) });
    check(`HR's file with «${heading}» is refused, and says why`, answer.status === 400 && answer.body.error.message.includes(heading), answer.body);
  }
  const preview = await hr.json('POST', '/api/imports/employees/preview', { file: xlsx(sheet, [row(1), row(2)]) });
  check('a file without pay is accepted', preview.status === 200 && preview.body.summary.new === 2 && !MONEY.test(JSON.stringify(preview.body)), preview.body);
  const slipped = preview.body.rows.map((item) => ({ ...item, record: { ...item.record, monthly_salary: 9 } }));
  check('and pay slipped into its rows on the way back is refused', (await hr.json('POST', '/api/imports/employees/commit', { rows: slipped })).status === 403);
  const committed = await hr.json('POST', '/api/imports/employees/commit', { rows: preview.body.rows });
  check('the two are added', committed.body.createdCount === 2 && !MONEY.test(JSON.stringify(committed.body)), committed.body);
  const again = (await hr.json('POST', '/api/imports/employees/preview', { file: xlsx(sheet, [{ ...row(1), 'كود الموظف': 'EMP-0017', 'الاسم الأول (عربي)': 'كريمو' }]) })).body.rows;
  await hr.json('POST', '/api/imports/employees/commit', { rows: again, decisions: { 'EMP-0017': 'update' } });
  const updated = one("SELECT * FROM employees WHERE employee_code = 'EMP-0017'");
  check("HR's file updates a name and leaves his pay as it was", updated.first_name_ar === 'كريمو' && updated.bank_account === '7654321' && one('SELECT COUNT(*) AS c FROM employee_shift_rates WHERE employee_id = ?', updated.id).c === 2, updated.first_name_ar);
  check('a list of names with a bank account is refused from HR', (await hr.json('POST', '/api/employees/roster', { department_id: 1, rows: [{ name_ar: 'اسم', name_en: 'Name', account: '1234567' }] })).status === 403);

  /* --------------------------------- log -------------------------------- */
  const log = db.prepare("SELECT * FROM audit_logs WHERE entity_type = 'employee' AND entity_id = ?").all(String(id('employee')));
  check('a change of pay is written under its own name, with both amounts', log.some((line) => line.action === 'employee.pay' && /727272/.test(line.before_json) && /550/.test(line.after_json)), log.map((line) => line.action));
  check('and the log of the file carries no money', log.filter((line) => line.action !== 'employee.pay').every((line) => !MONEY.test(`${line.before_json}${line.after_json}`)), log.map((line) => line.action));
  // Somebody given the log and not the pay reads who did what, without the numbers.
  db.exec("INSERT INTO role_permissions (role_id, permission_id) SELECT (SELECT id FROM roles WHERE key = 'hr_manager'), id FROM permissions WHERE key = 'audit.view'");
  db.prepare("INSERT INTO audit_logs (company_id, action, entity_type, entity_id, before_json) VALUES (1, 'employee.update', 'employee', '1', ?)").run(JSON.stringify({ phone: '010', monthly_salary: 818181, bank_account: '881122330001' }));
  const reader = await (await as('hr')).json('GET', '/api/audit?limit=200');
  check('the log hides amounts from a reader who may not see pay', reader.status === 200 && reader.body.items.some((line) => line.action === 'employee.pay') && !MONEY.test(JSON.stringify(reader.body)), MONEY.exec(JSON.stringify(reader.body))?.[0]);
} finally {
  close();
}

finish();
