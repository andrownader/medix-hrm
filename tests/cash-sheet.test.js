/**
 * كشف الكاش: who is handed his salary this month, what is left for him after an
 * advance, and a place to sign. Nobody the bank pays is ever on it.
 *
 * Run with: node tests/cash-sheet.test.js
 */
import { busiestMonth, check, finish, startApp } from './helpers/app.js';
import { growLab, typeWork } from './helpers/fifty.js';
import { readPdf } from './helpers/pdf.js';
import { readSheet } from '../src/xlsx.js';

const app = await startApp({ lab: true });
const { db } = app;
const two = (value) => Math.round(value * 100) / 100;
const figure = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 });

try {
  const ids = growLab(db);
  const [admin, owner, finance] = [await app.as('admin'), await app.as('owner'), await app.as('fin')];
  const { year, month } = busiestMonth(db);
  typeWork(db, { year, month });
  const at = `year=${year}&month=${month}`;
  const read = async (who = finance) => (await who.json('GET', `/api/payroll/cash?${at}`)).body;
  const paper = async (who, what) => {
    const response = await who.send('GET', `/api/payroll/cash/${what}?${at}&open=1`);
    return { status: response.status, how: response.headers.get('content-disposition') || '', bytes: Buffer.from(await response.arrayBuffer()) };
  };

  console.log('\nBefore there is anything to show');
  const before = await read();
  check('a month nobody prepared says so, and lists nobody', before.state === 'no-month' && before.items.length === 0 && before.runId === null, before);
  check('and has no paper to print', (await paper(finance, 'sheet.pdf')).status === 409);
  db.prepare("UPDATE employees SET pay_method = 'bank'").run();
  const run = (await finance.json('POST', '/api/payroll/runs', { year, month })).body.run;
  check('a month where the bank pays everybody says that instead', (await read()).state === 'no-cash');
  check('the way to change it is offered to whoever may', (await read()).can.changeMethod === true && (await read(owner)).can.changeMethod === true);

  console.log('\nThe sheet');
  const cash = [ids[2], ids[9], ids[20], ids[31]];
  for (const id of cash) check('finance makes him paid in cash', (await finance.json('PATCH', `/api/employees/${id}`, { pay_method: 'manual' })).status === 200);
  await finance.json('POST', '/api/payroll/advances', { year, month, percent: 50, paid_on: `${year}-${String(month).padStart(2, '0')}-10`, employee_ids: [ids[9]] });
  const sheet = await read();
  const { lines } = (await finance.json('GET', `/api/payroll/runs/${run.id}`)).body;
  const line = (id) => lines.find((row) => row.employeeId === id);
  check('everybody paid in cash and nobody else', sheet.items.map((row) => row.employeeId).sort((a, b) => a - b).join() === [...cash].sort((a, b) => a - b).join(), sheet.items.map((row) => row.employeeId));
  check('each with his name, code, department and net', sheet.items.every((row) => row.nameAr && row.nameEn && /^EMP-/.test(row.code) && row.departmentAr && row.amount > 0));
  const advanced = sheet.items.find((row) => row.employeeId === ids[9]);
  check('the net is what is left after the advance', advanced.advance > 0 && advanced.amount === two(line(ids[9]).netAmount - advanced.advance), advanced);
  check('the total and the number of people', sheet.people === 4 && sheet.total === two(sheet.items.reduce((sum, row) => sum + row.amount, 0)), [sheet.people, sheet.total]);

  const printed = await paper(finance, 'sheet.pdf');
  const pages = readPdf(printed.bytes);
  check('it prints as a PDF that opens in the browser', printed.status === 200 && printed.how.startsWith('inline') && pages.every((page) => page.clean), pages.map((page) => page.faults));
  check('with every name, the total and a column to sign in', sheet.items.every((row) => pages[0].has(row.nameAr)) && pages.at(-1).find(figure.format(sheet.total)).length >= 1 && pages[0].has('التوقيع'));
  const signature = pages[0].find('التوقيع')[0];
  check('wide enough for a signature', signature.right - 28 > 130, signature.right);
  const bank = lines.find((row) => !cash.includes(row.employeeId));
  check('and nobody the bank pays', pages.every((page) => page.find(bank.employeeCode).length === 0));
  const excel = await paper(finance, 'export.xlsx');
  const rows = readSheet(excel.bytes);
  check('the Excel file carries the same people and total', excel.status === 200 && sheet.items.every((row) => rows.some((cells) => cells.includes(row.nameAr) && cells.map(Number).includes(row.amount))) && rows.some((cells) => cells.map(Number).includes(sheet.total)), rows.slice(0, 4));

  console.log('\nOnce it is approved');
  db.prepare('UPDATE employees SET bank_account = ?').run('123456789012');
  await finance.json('POST', `/api/payroll/runs/${run.id}/submit`);
  check('the owner approves the month', (await owner.json('POST', `/api/payroll/runs/${run.id}/approve`)).status === 200);
  await finance.json('PATCH', `/api/employees/${ids[2]}`, { pay_method: 'bank' });
  await finance.json('PATCH', `/api/employees/${ids[3]}`, { pay_method: 'manual' });
  check('a later change of how he is paid moves the next month, not this one', (await read()).items.map((row) => row.employeeId).includes(ids[2]) && !(await read()).items.map((row) => row.employeeId).includes(ids[3]));
  db.prepare('UPDATE payroll_lines SET payable_amount = 0 WHERE run_id = ? AND employee_id = ?').run(run.id, ids[20]);
  const less = await read();
  check('somebody with nothing left is named apart and does not sign for a zero', less.people === 3 && less.nothing.length === 1 && less.nothing[0].employeeId === ids[20]);

  console.log('\nWho may see it');
  for (const name of ['hr', 'acc', 'admin.manager', 'chem.a', 'employee']) {
    const person = await app.as(name);
    const answers = [(await person.json('GET', `/api/payroll/cash?${at}`)).status, (await paper(person, 'sheet.pdf')).status, (await paper(person, 'export.xlsx')).status];
    check(`${name} is refused the list, the paper and the file`, answers.every((status) => status === 403), answers);
  }
  // The page alone is not enough: the permission is asked again inside.
  const clerk = await app.as('acc');
  db.prepare("INSERT OR IGNORE INTO user_pages (user_id, page_key) VALUES (?, 'payroll')").run(clerk.user.id);
  check('even with the page given by hand', [(await clerk.json('GET', `/api/payroll/cash?${at}`)).status, (await paper(clerk, 'sheet.pdf')).status, (await clerk.json('GET', `/api/payroll/work?${at}`)).status, (await clerk.send('GET', `/api/payroll/runs/${run.id}/sheet.pdf`)).status].every((status) => status === 403));
  check('the owner and the system manager read it', (await read(owner)).state === 'ready' && (await read(admin)).state === 'ready');
} finally {
  app.close();
}

finish();
