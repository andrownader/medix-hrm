/**
 * «طباعة» of a wide sheet is a PDF made by the server, the same from every browser: A4
 * on its side, every column, whole names, the letterhead, the header row and the page
 * number on every page, the totals at the end, and nothing cut with fifty people.
 *
 * Run with: node tests/printed-sheets.test.js
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { busiestMonth, check, finish, startApp } from './helpers/app.js';
import { LONG_NAMES, growLab } from './helpers/fifty.js';
import { readPdf } from './helpers/pdf.js';
import { DICT } from '../public/js/dict.js';
import { buildReportPdf } from '../src/report-pdf.js';

const app = await startApp({ lab: true });
const { db } = app;
const figure = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 });

try {
  const ids = growLab(db);
  const admin = await app.as('admin');
  const { year, month } = busiestMonth(db);
  const two = String(month).padStart(2, '0');
  const paper = async (url) => {
    const response = await admin.send('GET', url);
    return { status: response.status, how: response.headers.get('content-disposition') || '', type: response.headers.get('content-type'), bytes: Buffer.from(await response.arrayBuffer()) };
  };

  // A month with every column a month can have.
  db.prepare("UPDATE employees SET pay_basis = 'monthly', monthly_salary = 3000, pay_by_percent = 1, work_percent = 7.5, pay_method = 'manual' WHERE id = ?").run(ids[40]);
  const run = (await admin.json('POST', '/api/payroll/runs', { year, month })).body.run;
  await admin.json('POST', '/api/payroll/advances', { year, month, percent: 20, paid_on: `${year}-${two}-10`, employee_ids: ids.slice(0, 6) });
  await admin.json('POST', '/api/payroll/work', { year, month, items: [{ employee_id: ids[40], work_amount: 182350.75 }] });
  await admin.json('POST', '/api/bonuses', { year, month, kind: 'greeting', reason: 'عيد الفطر', items: ids.slice(0, 12).map((id) => ({ employee_id: id, amount: 1250.5 })) });
  const { lines } = (await admin.json('GET', `/api/payroll/runs/${run.id}`)).body;
  check('the month has more than fifty people', lines.length > 50, lines.length);

  console.log("\nThe month's sheet");
  const sheet = await paper(`/api/payroll/runs/${run.id}/sheet.pdf?open=1`);
  check('«طباعة» opens in the browser and does not land in the downloads', sheet.status === 200 && sheet.type === 'application/pdf' && sheet.how.startsWith('inline'), sheet.how);
  check('without it the same paper is a file to keep', (await paper(`/api/payroll/runs/${run.id}/sheet.pdf`)).how.startsWith('attachment'));
  const pages = readPdf(sheet.bytes);
  check('A4 on its side', pages.every((page) => Math.round(page.width) === 842 && Math.round(page.height) === 595), pages.map((page) => [page.width, page.height]));
  check('nothing runs off a page or over the column beside it', pages.every((page) => page.clean), pages.map((page) => page.faults));
  const labels = ['common.code', 'common.employee', 'common.department', 'pay.basis', 'pay.rate', 'pay.hoursColumn', 'pay.workAmount', 'pay.workShare', 'pay.paidShiftsShort', 'pay.scheduled', 'pay.worked', 'pay.leave',
    'pay.absent', 'pay.gross', 'pay.absenceDeduction', 'pay.overtime', 'pay.lateness', 'pay.earlyDeduction', 'pay.incentives', 'pay.bonuses', 'pay.insurance', 'pay.loanDeduction', 'pay.managerDeduction', 'pay.net', 'pay.advanceShort', 'pay.payableShort'];
  check('every column has its name on every page', pages.every((page) => labels.every((key) => page.has(DICT[key][0]))), labels.filter((key) => !pages[0].has(DICT[key][0])));
  const company = db.prepare('SELECT name_ar FROM companies').get().name_ar;
  check("the lab's name and the title are on every page", pages.every((page) => page.has(company) && page.has(DICT['pay.printTitle'][0])));
  check('and so is «صفحة … من …»', pages.every((page, index) => page.has('صفحة') && page.find(String(index + 1)).length > 0 && page.find(String(pages.length)).length > 0));
  check('everybody is there, once', lines.every((line) => pages.reduce((sum, page) => sum + page.find(line.employeeCode).length, 0) === 1));
  check('no word of a long name is lost', LONG_NAMES.every(([first, last]) => pages.some((page) => page.has(`${first} ${last}`))));
  const last = pages.at(-1);
  const sum = (key) => Math.round(lines.reduce((total, line) => total + Number(line[key] || 0), 0) * 100) / 100;
  for (const key of ['grossAmount', 'bonusAmount', 'netAmount', 'payableAmount']) {
    check(`the total of ${key} stands at the end`, last.find(figure.format(sum(key))).length >= 1, figure.format(sum(key)));
  }
  check('under its own column', (() => {
    const total = last.find(figure.format(sum('grossAmount')))[0];
    const anybody = pages[0].find(figure.format(lines[0].grossAmount)).find((found) => Math.abs(found.right - total.right) < 0.5);
    return Boolean(anybody);
  })());
  check('a draft says it is one', pages[0].has('مسودة'));

  console.log('\nEvery report');
  const query = `from=${year}-${two}-01&to=${year}-${two}-28&year=${year}&month=${month}&open=1`;
  for (const type of ['daily', 'monthly', 'late', 'absence', 'leave-balance', 'department', 'branch', 'payroll']) {
    const answer = await paper(`/api/reports/${type}/export.pdf?${query}`);
    const report = (await admin.json('GET', `/api/reports/${type}?${query}`)).body;
    const sheets = readPdf(answer.bytes);
    check(`${type}: opens in the browser, on its side, and nothing is cut`, answer.how.startsWith('inline') && sheets.every((page) => Math.round(page.width) === 842 && page.clean), sheets.map((page) => page.faults).find((fault) => fault.off || fault.over));
    check(`${type}: the letterhead, the header row and the page number on every page`, sheets.every((page, index) => page.has(company) && report.columns.every((column) => page.has(column.labelAr)) && page.find(String(index + 1)).length > 0));
  }
  const payroll = (await admin.json('GET', `/api/reports/payroll?${query}`)).body;
  const payrollPages = readPdf((await paper(`/api/reports/payroll/export.pdf?${query}`)).bytes);
  check('the payroll report ends with what the treasury pays out', payrollPages.at(-1).has(payroll.grandTotal.labelAr) && payrollPages.at(-1).find(figure.format(payroll.grandTotal.net)).length >= 1);
  const rates = readPdf((await paper(`/api/reports/department/export.pdf?${query}`)).bytes).at(-1);
  const department = (await admin.json('GET', `/api/reports/department?${query}`)).body;
  const added = department.rows.reduce((total, row) => total + row.attendanceRate, 0);
  check('rates are not added up into a total', rates.find(figure.format(added)).length === 0, added);
  check('a leave type is written in Arabic', (() => {
    const [page] = readPdf(buildReportPdf({ type: 'leave-balance', columns: [{ key: 'leaveType', labelAr: 'نوع الإجازة' }], rows: [{ leaveType: 'Annual', leaveTypeAr: 'اعتيادية' }], meta: {} }));
    return page.has('اعتيادية') && !page.has('Annual');
  })());

  console.log('\nThe worst a sheet can be');
  const columns = Array.from({ length: 26 }, (_, i) => ({ key: `c${i}`, labelAr: i ? 'إجمالي المستحق' : 'الموظف', type: i ? 'number' : undefined }));
  const wide = readPdf(buildReportPdf({ type: 'x', columns, rows: Array.from({ length: 50 }, () => Object.fromEntries(columns.map(({ key }, i) => [key, i ? 1234567.89 : LONG_NAMES[0].join(' ')]))), meta: {} }));
  check('twenty-six columns of millions and a name of six words still fit', wide.every((page) => page.clean) && wide[0].has(LONG_NAMES[0].join(' ')), wide[0].faults);
  const alone = Array.from({ length: 30 }, (_, i) => i + 10).filter((count) => {
    const sheets = readPdf(buildReportPdf({
      type: 'x', columns: [{ key: 'a', labelAr: 'الموظف' }, { key: 'b', labelAr: 'الصافي', type: 'number' }], rows: Array.from({ length: count }, () => ({ a: 'سطر', b: 1 })), meta: {},
      grandTotal: { labelAr: 'المطلوب', net: count, employees: count, components: [] },
    }));
    return !sheets.at(-1).has('الصافي') || !sheets.at(-1).has('المطلوب') || !sheets.at(-1).has('الإجمالي');
  });
  check('the totals and the closing figure share the last page, under the header row, for any number of people', alone.length === 0, alone);
  const brackets = readPdf(buildReportPdf({ type: 'x', columns: [{ key: 'a', labelAr: 'مدفوعة (شغل)' }], rows: [{ a: 'x' }], meta: {} }))[0];
  const [open, close] = [brackets.find(')')[0], brackets.find('(')[0]];
  check('a bracket in Arabic faces the words it holds', open && close && open.x > close.x, [open?.x, close?.x]);

  console.log('\nWhat still prints from the page');
  const views = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public', 'js', 'views');
  const fromThePage = fs.readdirSync(views).filter((name) => fs.readFileSync(path.join(views, name), 'utf8').includes('window.print()')).sort();
  check(
    'only the sign-in slips: their password is shown once, and the server never has it to print',
    fromThePage.every((name) => ['accounts.js', 'employee-form.js', 'employee-position.js', 'employees.js'].includes(name)),
    fromThePage,
  );
} finally {
  app.close();
}

finish();
