/**
 * An approved month keeps how each person is paid; the cash sheet pays what is
 * left after an advance; the bank file follows the bank's own order.
 *
 * Run with: node tests/pay-lock.test.js
 */
import { check, finish, startApp } from './helpers/app.js';

const app = await startApp();
const { db, owner } = app;
const one = (sql, ...params) => db.prepare(sql).get(...params);

db.prepare('UPDATE employees SET shift_rate = COALESCE(shift_rate, 100)').run();
const staff = db.prepare('SELECT id, employee_code FROM employees WHERE archived_at IS NULL ORDER BY employee_code').all();
staff.forEach((row, index) => {
  db.prepare("UPDATE employees SET pay_method = 'bank', bank_account = ? WHERE id = ?").run(`1520000${String(index).padStart(5, '0')}`, row.id);
});
const year = 2026;
const month = 11;
const created = await owner.json('POST', '/api/payroll/runs', { year, month });
const runId = created.body?.run?.id;
const paid = db.prepare('SELECT employee_id, employee_code, gross_amount FROM payroll_lines WHERE run_id = ? AND net_amount > 0 ORDER BY employee_code').all(runId);
check('the demo month pays several people', paid.length >= 4, paid.length);
const [cash, bank, first, second] = paid;

await owner.json('PATCH', `/api/employees/${cash.employee_id}`, { pay_method: 'manual' });
await owner.json('PATCH', `/api/employees/${first.employee_id}`, { bank_order: 1 });
await owner.json('PATCH', `/api/employees/${second.employee_id}`, { bank_order: 2 });
check('a place in the bank file is a whole number', (await owner.json('PATCH', `/api/employees/${second.employee_id}`, { bank_order: 1.5 })).status === 400);
const advance = await owner.json('PATCH', `/api/payroll/advances/${cash.employee_id}`, { year, month, percent: 10, paid_on: '2026-11-15' });
check('part of the month is paid early', advance.status === 200, advance);

const cashSheet = async () => (await owner.json('GET', `/api/reports/payroll?year=${year}&month=${month}&pay_method=manual`)).body;
const line = () => one('SELECT * FROM payroll_lines WHERE run_id = ? AND employee_id = ?', runId, cash.employee_id);
const before = await cashSheet();
check('the cash sheet holds only the cash person', before.rows.length === 1 && before.rows[0].employeeCode === cash.employee_code, before.rows.map((row) => row.employeeCode));
check('it shows what is still to pay', before.rows[0].payableAmount === line().payable_amount && line().payable_amount < line().net_amount, line());
check('and the total to hand out is that amount', before.grandTotal.net === line().payable_amount, before.grandTotal);
check('the early payment has its own column', before.columns.some((column) => column.key === 'advanceAmount'));

const approve = await owner.json('POST', `/api/payroll/runs/${runId}/approve`, {});
check('the month is approved', approve.status === 200, approve.body);

async function bankFile() {
  const response = await owner.send('GET', `/api/payroll/runs/${runId}/bank-file?format=csv`);
  const text = await response.text();
  return { status: response.status, text, codes: text.split('\r\n').slice(1).map((row) => row.split(',')[0]).filter((code) => /^EMP/.test(code)) };
}
const original = await bankFile();
check('the bank file leaves the cash person out', original.status === 200 && !original.codes.includes(cash.employee_code), original.text.slice(0, 200));
check('people with a place come first, in that order', original.codes[0] === first.employee_code && original.codes[1] === second.employee_code, original.codes.slice(0, 4));
const rest = original.codes.slice(2);
check('everybody else follows by code', JSON.stringify(rest) === JSON.stringify([...rest].sort()), rest.slice(0, 5));

// After approval, both people change how they are paid.
await owner.json('PATCH', `/api/employees/${cash.employee_id}`, { pay_method: 'bank' });
await owner.json('PATCH', `/api/employees/${bank.employee_id}`, { pay_method: 'manual', bank_account: '' });
const after = await bankFile();
check('the approved bank file does not change', after.text === original.text, after.text.slice(0, 200));
const sheet = await cashSheet();
check('nor does its cash sheet', sheet.rows.length === 1 && sheet.rows[0].employeeCode === cash.employee_code, sheet.rows.map((row) => row.employeeCode));

// Somebody approved for the bank with no account can still be paid by hand.
db.prepare('UPDATE payroll_lines SET bank_account = NULL WHERE run_id = ? AND employee_id = ?').run(runId, bank.employee_id);
check('a line that never had an account may move to cash', (await cashSheet()).rows.some((row) => row.employeeCode === bank.employee_code));

app.close();
finish();
