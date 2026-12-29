/**
 * The PDF of a report says everything the screen says: a long name, shift or
 * branch takes a second line and loses no word.
 *
 * Run with: node tests/report-pdf-names.test.js
 */
import { check, finish } from './helpers/app.js';
import { PdfDocument } from '../src/pdf/document.js';
import { buildReportPdf, columnWidths, rowLines } from '../src/report-pdf.js';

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

const page = new PdfDocument({ width: 841.89, height: 595.28 }).addPage();
const cells = rowLines(page, row, columns, columnWidths(columns, 770));
for (const [key, name] of [['employeeAr', 'employee'], ['departmentAr', 'department'], ['shiftAr', 'shift'], ['branchAr', 'branch']]) {
  const lines = cells[keys.indexOf(name)];
  check(`the whole ${name} is on the page`, lines.join(' ') === row[key], lines);
}
check('a code and a time stay on one line', ['employeeCode', 'checkIn', 'checkOut'].every((key) => cells[keys.indexOf(key)].length === 1));

const pdf = (count) => buildReportPdf({ type: 'daily', columns, rows: Array(count).fill(row), meta: {} }).toString('latin1');
const pages = (text) => (text.match(/\/Type\s*\/Page\b/g) || []).length;
check('taller rows move on to new pages', pages(pdf(60)) > pages(pdf(5)), [pages(pdf(5)), pages(pdf(60))]);

finish();
