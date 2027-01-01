import { PdfDocument, A4 } from './pdf/document.js';
import { DICT } from '../public/js/dict.js';
import { readBundled } from './files.js';
import { shortText } from './services/loan-table.js';

/**
 * The official payslip, as a PDF file.
 *
 * One sheet per employee, and the same generator makes both outputs: a single
 * employee's sheet, and the whole month with each employee starting on his own
 * page. The rows are the ones the employee sees on screen, built from the same
 * payslip object, so paper and screen cannot drift apart.
 *
 * The Arabic strings come from the app's own dictionary, not from a copy of it.
 */

const LOGO = 'public/assets/logo-print.png';
// The product mark, beside the lab's own on every official document.
const MEDIX_LOGO = 'public/assets/medix-mark-clean.png';

export const SIGNATURE = 'إدارة الموارد البشرية';

function ar(key, fallback) {
  const entry = DICT[key];
  if (!entry) return fallback || key;
  return entry[0];
}

const MONTHS = [
  'يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو',
  'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر',
];

const CURRENCY = { EGP: 'جنيه', SAR: 'ريال', AED: 'درهم', USD: 'دولار' };

const number = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 });
const money = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function period(payslip) {
  return `${MONTHS[(Number(payslip.periodMonth) || 1) - 1]} ${payslip.periodYear}`;
}

function amount(value) {
  if (value == null || value === '') return '—';
  return money.format(Number(value || 0));
}

function count(value) {
  return number.format(Number(value || 0));
}

/* ------------------------------ the rows ------------------------------- */

const basisText = (payslip) => ar(`pay.basis.${payslip.payByPercent ? 'percent' : payslip.payBasis || 'per_shift'}`);
/** «قيمة الشغل 20,000 × 10%»: what the share was worked out from. */
const workShareText = (payslip) =>
  ar('pay.workShareHow').replace('{work}', count(payslip.workAmount)).replace('{percent}', count(payslip.workPercent));

/** «مش محسوبة لحد ما تكتمل», and how many of them are holidays paid as not worked. */
const openDaysText = (payslip) =>
  ar('pay.openDaysWhy') + (payslip.openHolidays ? `. ${ar('pay.openDaysHoliday').replace('{n}', count(payslip.openHolidays))}` : '');

/** The rows of one payslip, in the same order and wording as the screen. */
export function payslipRows(payslip) {
  const monthly = payslip.payBasis === 'monthly';
  // Paid for his work: a fixed part when he has one, his share, and no shifts to count.
  const byPercent = Boolean(payslip.payByPercent);
  const { noAttendance } = payslip;
  const earnings = [
    { label: ar('pay.basis'), detail: basisText(payslip), amount: '' },
    monthly && !(byPercent && !payslip.monthlySalary)
      ? { label: ar(byPercent ? 'pay.fixedPartShort' : 'emp.monthlySalary'), detail: ar('pay.fullMonth'), amount: amount(payslip.monthlySalary) }
      : null,
    byPercent && payslip.workPercent
      ? { label: ar('pay.workShareRow'), detail: workShareText(payslip), amount: amount(payslip.workShare) }
      : null,
    noAttendance ? null : { label: ar('emp.shiftRate'), detail: '', amount: amount(payslip.shiftRate) },
    noAttendance ? null : {
      label: ar('pay.paidShifts'),
      detail: `${count(payslip.workedShifts)} ${ar('pay.presentShifts')} · ${count(payslip.leaveShifts)} ${ar('pay.leaveShifts')}`,
      amount: count(payslip.paidShifts),
    },
    Number(payslip.holidayAmount || 0) > 0
      ? {
          label: ar('pay.holidayPay'),
          detail: `${count(payslip.holidayDays)} ${ar('pay.holidayDays')}`,
          amount: amount(payslip.holidayAmount),
        }
      : null,
    { label: ar('pay.gross'), detail: '', amount: amount(payslip.grossAmount), strong: true },
  ].filter(Boolean);

  const attendance = [
    { label: ar('pay.scheduled'), detail: '', amount: count(payslip.scheduledShifts) },
    { label: ar('pay.workedShifts'), detail: '', amount: count(payslip.workedShifts) },
    { label: ar('pay.leaveShifts'), detail: '', amount: count(payslip.leaveShifts) },
    { label: ar('pay.absentShifts'), detail: '', amount: count(payslip.absentShifts) },
    Number(payslip.unpaidLeaveDays || 0) > 0
      ? { label: ar('pay.unpaidLeave'), detail: ar('pay.unpaidLeaveWhy'), amount: count(payslip.unpaidLeaveDays) }
      : null,
    Number(payslip.openDays || 0) > 0
      ? { label: ar('pay.openDays'), detail: openDaysText(payslip), amount: count(payslip.openDays) }
      : null,
  ].filter(Boolean);

  // The whole loan, which instalment this is, what was taken, and what is left.
  const { loan } = payslip;
  const loanRows = loan
    ? [
        { section: ar('pay.sectionLoan') },
        { label: ar('pay.loanTotal'), detail: '', amount: amount(loan.total) },
        // A month that took nothing is no instalment, so it has no number.
        { label: ar('pay.loanNumber'), detail: '', amount: loan.number ? ar('pay.loanNumberOf').replace('{k}', loan.number).replace('{n}', loan.months) : ar('loan.state.none') },
        { label: ar('pay.loanThis'), detail: shortText(loan), amount: amount(loan.amount) },
        { label: ar('pay.loanLeft'), detail: '', amount: amount(loan.left) },
      ]
    : [];

  const incentives = [
    ...((payslip.overtimeRows || []).length
      ? payslip.overtimeRows.map((row) => ({ label: ar('pay.overtime'), detail: row.reasonAr, amount: amount(row.amount) }))
      : noAttendance ? [] : [{ label: ar('pay.overtime'), detail: '', amount: amount(0), muted: true }]),
    ...(payslip.incentives || []).map((item) => ({
      label: ar('pay.incentives'),
      detail: item.reasonAr || '',
      amount: amount(item.amount),
    })),
  ];
  // What the owner gave, each on a line of its own with its occasion.
  const bonuses = (payslip.bonuses || []).map((item) => ({ label: item.labelAr, detail: item.reasonAr || '', amount: amount(item.amount) }));
  incentives.push(...bonuses);
  if (!(payslip.incentives || []).length && !bonuses.length) {
    incentives.push({ label: ar('pay.incentives'), detail: ar('pay.noIncentives'), amount: '', muted: true });
  }

  const deductions = (payslip.deductions || [])
    .filter((item) => Number(item.amount || 0) > 0)
    .map((item) => ({ label: item.labelAr || '', detail: item.reasonAr || '', amount: amount(item.amount) }));
  if (!deductions.length) {
    deductions.push({ label: ar('pay.sectionDeductions'), detail: ar('pay.noDeductions', 'لا توجد خصومات'), amount: '', muted: true });
  }

  const writtenOff =
    Number(payslip.writtenOffAmount || 0) > 0
      ? [{ label: ar('pay.writtenOff'), detail: ar('pay.writtenOffWhy'), amount: amount(payslip.writtenOffAmount), muted: true }]
      : [];

  // The advance was handed over in cash earlier in the month. The slip shows it
  // and what is still due, so nobody reads the net as the whole of the money.
  const advance = Number(payslip.advanceAmount || 0);
  const advanceRows =
    advance > 0
      ? [
          {
            label: ar('pay.advance'),
            detail: payslip.advancePaidOn ? ar('pay.advancePaidOn') + ' ' + String(payslip.advancePaidOn).slice(0, 10) : '',
            amount: amount(-advance),
          },
          {
            label: ar('pay.payable'),
            detail: '',
            amount: amount(payslip.payableAmount ?? payslip.netAmount),
            strong: true,
            total: true,
          },
        ]
      : [];

  return [
    { section: ar('pay.sectionEarnings') },
    ...earnings,
    ...(noAttendance ? [] : [{ section: ar('pay.sectionAttendance') }, ...attendance]),
    { section: ar('pay.sectionIncentives') },
    ...incentives,
    { section: ar('pay.sectionDeductions') },
    ...deductions,
    ...writtenOff,
    { label: ar('pay.net'), detail: '', amount: amount(payslip.netAmount), strong: !advanceRows.length, total: !advanceRows.length },
    ...advanceRows,
    ...loanRows,
  ];
}

/* ------------------------------- the sheet ------------------------------ */

const LEFT = 40;
const RIGHT = A4.width - 40;
const WIDTH = RIGHT - LEFT;
// Each column is a box: `x` is its left edge, `width` its width, and text is
// right-aligned inside it because the sheet reads from the right.
const COL = {
  item: { x: RIGHT - 225, width: 225 },
  detail: { x: RIGHT - 232 - 175, width: 175 },
  amount: { x: LEFT, width: 110 },
};

function field(page, label, value, { x, top, width, align = 'right' }) {
  const font = page.document.font;
  const labelText = `${label}:`;
  const labelWidth = font.measure(labelText, 8.5);
  page.text(labelText, x, top, { size: 8.5, color: '#6b7280', align, width });
  const valueWidth = Math.max(10, width - labelWidth - 6);
  page.text(String(value || '—'), x + (align === 'right' ? 0 : labelWidth + 6), top - 1, {
    size: 10.5,
    color: '#111827',
    align,
    width: align === 'right' ? valueWidth : width - labelWidth - 6,
  });
}

function drawPayslip(page, payslip, { printedBy }) {
  const currency = CURRENCY[payslip.currency] || payslip.currency || '';

  // Header: the mark on the right, the company beside it, the title on the left.
  // Both marks, side by side: the product first at the edge, the lab's own
  // beside it. The name stays the lab's.
  page.image('medix', RIGHT - 46, 30, 46, 46);
  page.image('logo', RIGHT - 96, 32, 42, 51.8);
  page.text(payslip.companyAr || ar('app.name'), LEFT, 38, { size: 16, color: '#0f172a', align: 'right', width: WIDTH - 108 });
  page.text(ar('app.tagline'), LEFT, 60, { size: 9, color: '#6b7280', align: 'right', width: WIDTH - 108 });
  page.text(ar('pay.payslip'), LEFT, 36, { size: 13, color: '#111827', align: 'left', width: 240 });
  page.text(period(payslip), LEFT, 56, { size: 10, color: '#374151', align: 'left', width: 240 });
  const status = payslip.status === 'paid' ? ar('status.paid') : ar('status.approved');
  page.text(status, LEFT, 74, { size: 9, color: '#047857', align: 'left', width: 240 });
  page.rule(LEFT, 100, RIGHT, { color: '#cbd5e1', width: 0.9 });

  // Identity: two columns of label and value.
  const shift = payslip.shiftAr
    ? `${payslip.shiftAr}${payslip.shiftStart ? ` · ${payslip.shiftStart}–${payslip.shiftEnd}` : ''}`
    : ar('emp.notSet');
  field(page, ar('common.employee', 'الموظف'), payslip.nameAr, { x: RIGHT - 265, top: 114, width: 265 });
  field(page, ar('login.code'), payslip.employeeCode, { x: RIGHT - 265, top: 134, width: 265 });
  if (!payslip.noAttendance) field(page, ar('common.shift'), shift, { x: RIGHT - 265, top: 154, width: 265 });
  field(page, ar('pay.period'), period(payslip), { x: LEFT, top: 114, width: 250 });
  field(page, ar('pay.basis'), basisText(payslip), { x: LEFT, top: 134, width: 250 });

  // Table.
  let top = 186;
  page.rect(LEFT, top, WIDTH, 22, '#eef2f7');
  page.text(ar('pay.item'), COL.item.x, top + 6, { size: 9, color: '#334155', align: 'right', width: COL.item.width });
  page.text(ar('pay.details'), COL.detail.x, top + 6, { size: 9, color: '#334155', align: 'right', width: COL.detail.width });
  page.text(`${ar('pay.amountShort')}${currency ? ` · ${currency}` : ''}`, COL.amount.x, top + 6, {
    size: 9, color: '#334155', align: 'right', width: COL.amount.width,
  });
  top += 22;

  // A month with everything in it is tightened to stay on its one page.
  const rows = payslipRows(payslip).map((row) => {
    // A long reason wraps onto the next lines instead of being cut off.
    const lines = row.detail ? page.document.font.wrap(row.detail, 8.5, COL.detail.width).slice(0, 3) : [];
    return { ...row, lines, height: row.section ? 20 : Math.max(row.strong ? 22 : 18, lines.length > 1 ? 6 + lines.length * 11 : 0) };
  });
  const spare = A4.height - 150 - top - rows.reduce((sum, row) => sum + row.height, 0);
  const trim = spare < 0 ? Math.min(4, -spare / rows.length) : 0;
  for (const row of rows) {
    const height = row.height - trim;
    const lift = trim / 2;
    if (row.section) {
      page.rect(LEFT, top, WIDTH, height, '#f8fafc');
      page.text(row.section, COL.item.x, top + 5 - lift, { size: 9.5, color: '#0f172a', align: 'right', width: COL.item.width });
      top += height;
      continue;
    }
    if (row.strong) page.rect(LEFT, top, WIDTH, height, '#eef2f7');
    page.text(row.label || '', COL.item.x, top + 4 - lift, {
      size: row.strong ? 10 : 9.5,
      color: row.muted ? '#6b7280' : '#111827',
      align: 'right',
      width: COL.item.width,
    });
    row.lines.forEach((line, index) => {
      page.text(line, COL.detail.x, top + 5 - lift + index * 11, {
        size: 8.5, color: '#6b7280', align: 'right', width: COL.detail.width,
      });
    });
    page.text(row.amount || '', COL.amount.x, top + (row.strong ? 5 : 4) - lift, {
      size: row.strong ? 11 : 9.5,
      color: row.muted ? '#6b7280' : '#111827',
      align: 'right',
      width: COL.amount.width,
    });
    top += height;
    page.rule(LEFT, top, RIGHT, { color: '#e5e7eb', width: 0.4 });
  }

  // Signature: a line and the department that issues the sheet, nothing else.
  const signatureTop = Math.min(top + 56, A4.height - 130);
  page.rule(LEFT, signatureTop, LEFT + 170, { color: '#94a3b8', width: 0.7 });
  page.text(SIGNATURE, LEFT, signatureTop + 7, { size: 9.5, color: '#334155', align: 'center', width: 170 });
  return top;
}

function drawFooter(page, { index, total, printedBy, generatedAt }) {
  const top = A4.height - 52;
  page.rule(LEFT, top, RIGHT, { color: '#e5e7eb', width: 0.6 });
  page.text(ar('pay.printedFrom'), LEFT, top + 8, { size: 8, color: '#9ca3af', align: 'left', width: 180 });
  page.text(`صفحة ${index} من ${total}`, LEFT, top + 8, { size: 8, color: '#9ca3af', align: 'right', width: WIDTH });
  const middle = [printedBy ? `${ar('print.printedBy', 'طُبع بواسطة')}: ${printedBy}` : '', generatedAt]
    .filter(Boolean)
    .join(' · ');
  if (middle) {
    page.text(middle, LEFT + 150, top + 8, { size: 8, color: '#9ca3af', align: 'center', width: 220 });
  }
}

/**
 * Builds the PDF for one payslip or for a whole month.
 *
 * @param {object[]} payslips payslip objects, in the order they should print
 * @param {{printedBy?: string, generatedAt?: string}} options
 * @returns {Buffer}
 */
export function buildPayslipsPdf(payslips, options = {}) {
  if (!payslips.length) throw new Error('no payslips to print');
  const doc = new PdfDocument();
  doc.addImage('logo', readBundled(LOGO));
  doc.addImage('medix', readBundled(MEDIX_LOGO));
  for (const payslip of payslips) {
    const page = doc.addPage();
    drawPayslip(page, payslip, options);
  }
  doc.pages.forEach((page, index) => {
    drawFooter(page, {
      index: index + 1,
      total: doc.pages.length,
      printedBy: options.printedBy,
      generatedAt: options.generatedAt,
    });
  });
  return doc.build();
}

/** The file name a person sees when he downloads the sheet. */
export function payslipFileName(payslip) {
  const month = String(payslip.periodMonth || 1).padStart(2, '0');
  const code = String(payslip.employeeCode || 'employee').replace(/[^A-Za-z0-9-]/g, '');
  return `payslip-${code}-${payslip.periodYear}-${month}.pdf`;
}

export function monthFileName(payslips) {
  const first = payslips[0] || {};
  const month = String(first.periodMonth || 1).padStart(2, '0');
  return `payslips-${first.periodYear || ''}-${month}.pdf`;
}
