/**
 * The bank's uploaded template is the monthly file: its names, its order.
 *
 * Run with: node tests/bank-template.test.js
 */
import { busiestMonth, check, finish, startApp } from './helpers/app.js';
import { buildAlexBankXlsx, openSheet, readSheet, writeZipEntries } from '../src/xlsx.js';
import { fillBankTemplate, readBankTemplate } from '../src/bank-template.js';

const app = await startApp();
const { db, owner, client } = app;
const go = (sql, ...params) => db.prepare(sql).run(...params);

go('UPDATE employees SET shift_rate = COALESCE(shift_rate, 100)');
const staff = db.prepare('SELECT id, employee_code FROM employees WHERE archived_at IS NULL ORDER BY employee_code').all();
staff.forEach((row, index) => go("UPDATE employees SET pay_method = 'bank', bank_account = ? WHERE id = ?", `1520000${String(index).padStart(5, '0')}`, row.id));
const account = (id) => db.prepare('SELECT bank_account AS a FROM employees WHERE id = ?').get(id).a;

const { year, month: monthNumber } = busiestMonth(db);
const run = (await owner.json('POST', '/api/payroll/runs', { year, month: monthNumber })).body.run.id;
const lines = db.prepare('SELECT * FROM payroll_lines WHERE run_id = ? ORDER BY employee_code').all(run);
const paid = lines.filter((row) => row.net_amount > 0);
const [cash, idle] = paid;
go("UPDATE employees SET pay_method = 'manual' WHERE id = ?", cash.employee_id);
go('UPDATE payroll_lines SET net_amount = 0, payable_amount = 0 WHERE id = ?', idle.id);

// The bank's own order and spelling, with one name the system does not know.
const order = [...lines].reverse().map((row, index) => ({ payee: `اسم البنك ${index + 1}`, account: account(row.employee_id), amount: 1, id: row.employee_id }));
order.splice(3, 0, { payee: 'مستفيد قديم', account: '999000111222', amount: 1 });
const template = buildAlexBankXlsx({ rows: order });
const send = (file, who = owner) => who.json('POST', '/api/payroll/bank-template', { filename: 'bank.xlsx', file: file.toString('base64') });

console.log('\nUploading');
check('nothing is uploaded at first', (await owner.json('GET', '/api/payroll/bank-template')).body.template === null);
const uploaded = await send(template);
check('the template is accepted', uploaded.status === 200 && uploaded.body.template.people === order.length, uploaded.body);
check('the unknown name is pointed out', JSON.stringify(uploaded.body.template.unknown) === '["مستفيد قديم"]', uploaded.body.template.unknown);
check('nobody is missing from it', uploaded.body.template.outside.length === 0, uploaded.body.template.outside);
check('a file that is not Excel is refused', (await send(Buffer.from('not a workbook'))).status === 400);
check('a repeated account is refused', (await send(buildAlexBankXlsx({ rows: [order[0], { ...order[1], account: order[0].account }] }))).status === 400);
check('a sheet without the bank columns is refused', (await send(writeZipEntries([...openSheet(template).files].map(([name, data]) => ({
  name, data: data.toString('utf8').replace('ACCOUNT_NUMBER', 'SOMETHING'),
}))))).status === 400);
const hr = client();
await hr.login('hr@smarthrm.local', 'Hr@12345');
check('HR cannot read or replace it', (await hr.json('GET', '/api/payroll/bank-template')).status === 403 && (await send(template, hr)).status === 403);
check('the stored file comes back untouched', Buffer.from(await (await owner.send('GET', '/api/payroll/bank-template/file')).arrayBuffer()).equals(template));

console.log('\nThe monthly file');
check('the month is approved', (await owner.json('POST', `/api/payroll/runs/${run}/approve`, {})).status === 200);
const file = async () => {
  const response = await owner.send('GET', `/api/payroll/runs/${run}/bank-file`);
  return { status: response.status, bytes: Buffer.from(await response.arrayBuffer()) };
};
const month = await file();
const sheet = month.status === 200 ? readSheet(month.bytes).slice(1) : [];
check('every name on the template is there, in its order', JSON.stringify(sheet.map((row) => row[0])) === JSON.stringify(order.map((row) => row.payee)), sheet.slice(0, 4));
check('with the accounts as they were', JSON.stringify(sheet.map((row) => row[1])) === JSON.stringify(order.map((row) => row.account)));
const due = new Map(db.prepare('SELECT employee_id, payable_amount FROM payroll_lines WHERE run_id = ?').all(run).map((row) => [row.employee_id, row.payable_amount]));
check('each amount is that person’s', order.every((row, index) => Number(sheet[index][2]) === (row.id === cash.employee_id ? 0 : Number(due.get(row.id) || 0))), sheet.slice(0, 5));
const zero = (id) => sheet[order.findIndex((row) => row.id === id)][2];
check('cash, unpaid and unknown people stay on it with zero', zero(cash.employee_id) === '0' && zero(idle.employee_id) === '0' && sheet[3][2] === '0');
const parts = openSheet(month.bytes);
const original = openSheet(template);
check('every other part of the bank’s file is unchanged', [...original.files].every(([name, data]) => name === original.sheetPath || data.equals(parts.files.get(name))));

const short = await send(buildAlexBankXlsx({ rows: order.filter((row) => row.id !== paid[2].employee_id) }));
check('a new template says who is not on it', short.body.template.outside.length === 1 && short.body.template.outside[0].code === paid[2].employee_code, short.body.template.outside);
const refused = await owner.json('GET', `/api/payroll/runs/${run}/bank-file`);
check('and the file is refused rather than leave him unpaid', refused.status === 409 && refused.body.error.details.outside.length === 1, refused.body);

console.log('\nReading Excel’s own habits');
const variant = (from, to) => writeZipEntries([...original.files].map(([name, data]) => ({ name, data: name === original.sheetPath ? original.sheet.replace(from, to) : data })));
const first = order[0].account;
check('a long number in scientific form is the same account', readBankTemplate(variant(`<v>${first}</v>`, `<v>${Number(first).toExponential()}</v>`)).people[0].account === first);
const empty = variant(/<c r="C2"[^>]*>[\s\S]*?<\/c>/, '');
check('a missing amount cell is added in its place', readSheet(fillBankTemplate(empty, new Map([[first, 1234.5]])))[1].join('|') === `${order[0].payee}|${first}|1234.5|Salary`, readSheet(fillBankTemplate(empty, new Map([[first, 1234.5]])))[1]);
check('an empty styled amount cell is filled', readSheet(fillBankTemplate(variant(/<c r="C2"([^>]*)>[\s\S]*?<\/c>/, '<c r="C2"$1/>'), new Map([[first, 10]])))[1][2] === '10');

app.close();
finish();
