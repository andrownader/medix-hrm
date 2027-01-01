/**
 * The PDF of a report says everything the screen says: a long name, shift or
 * branch takes a second line and loses no word.
 *
 * Run with: node tests/report-pdf-names.test.js
 */
import { check, finish } from './helpers/app.js';
import { PdfDocument } from '../src/pdf/document.js';
import { buildReportPdf, fitTable, rowLines } from '../src/report-pdf.js';

const keys = ['date', 'employeeCode', 'employee', 'department', 'shift', 'branch', 'checkIn', 'checkOut', 'workedHours', 'lateMinutes', 'earlyMinutes', 'overtime', 'status'];
const columns = keys.map((key) => ({ key, labelAr: key, labelEn: key, type: /Hours|Minutes|overtime/.test(key) ? 'number' : 'text' }));
const row = {
  date: '2026-12-30',
  employeeCode: 'EMP-0003',
  employeeAr: 'عبدالرحمن محمد عبداللطيف إبراهيم الدسوقي',
  departmentAr: 'تقنية المعلومات والدعم الفني',
  shiftAr: 'الوردية الصباحية',
  branchAr: 'مركز الابتكار - الشيخ زايد',
  checkIn: '08:51',
  checkOut: '17:26',
  workedHours: 7.6,
  lateMinutes: 0,
  earlyMinutes: 0,
  overtime: 35,
  status: 'present',
};

const { font: letters } = new PdfDocument({ width: 841.89, height: 595.28 });
const texts = keys.map((key) => String(row[`${key}Ar`] ?? row[key]));
const fit = fitTable(letters, columns, [texts], 770);
const cells = rowLines(letters, texts, fit);
for (const [key, name] of [['employeeAr', 'employee'], ['departmentAr', 'department'], ['shiftAr', 'shift'], ['branchAr', 'branch']]) {
  const lines = cells[keys.indexOf(name)];
  check(`the whole ${name} is on the page`, lines.join(' ') === row[key], lines);
}
check('the columns fill the page and no more', Math.abs(fit.widths.reduce((sum, width) => sum + width, 0) - 770) < 0.01, fit.widths);
check('no line is wider than its column', cells.every((lines, index) => lines.every((line) => letters.measure(line, fit.size) <= fit.widths[index] - fit.pad + 0.01)));
check('a code and a time stay on one line', ['employeeCode', 'checkIn', 'checkOut'].every((key) => cells[keys.indexOf(key)].length === 1));

// A number has no direction of its own: a line that opens with one and goes on in
// Arabic still starts at the right, or «1 of 4» is read as «4 of 1».
const font = new PdfDocument({ width: 100, height: 100 }).font;
for (const line of ['1 من 4', '1.27 ساعة إضافي × 52.5 جنيه للساعة × 1', '25 حضور · 0 شفتات إجازة']) check(`right to left: ${line}`, font.direction(line) === 'rtl');
for (const line of ['2026-12-01 — 2026-12-30', '07:00–15:00', 'EMP-0017', '1 of 4']) check(`left to right: ${line}`, font.direction(line) === 'ltr');

const pdf = (count) => buildReportPdf({ type: 'daily', columns, rows: Array(count).fill(row), meta: {} }).toString('latin1');
const pages = (text) => (text.match(/\/Type\s*\/Page\b/g) || []).length;
check('taller rows move on to new pages', pages(pdf(60)) > pages(pdf(5)), [pages(pdf(5)), pages(pdf(60))]);

finish();
