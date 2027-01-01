/**
 * A receipt for cash that changed hands: a part of a loan paid back, or money from the
 * fellowship fund. One Arabic page with the lab's head, what was paid, to or by whom,
 * and the places to sign.
 */
import { get } from './db.js';
import { readBundled } from './files.js';
import { A4, PdfDocument } from './pdf/document.js';
import { DICT } from '../public/js/dict.js';

const LEFT = 48;
const RIGHT = A4.width - 48;
const WIDTH = RIGHT - LEFT;
const figure = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
/** An amount as a receipt writes it, piastres always. */
export const poundsText = (value) => `${figure.format(Number(value))} جنيه`;
const word = (key) => DICT[key]?.[0] || key;

function printedAt() {
  return new Intl.DateTimeFormat('ar-EG-u-nu-latn', {
    day: '2-digit', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Africa/Cairo',
  }).format(new Date()).replace('،', ' ·');
}

/** 2027-03-04 as «4 مارس 2027». */
const dayText = (day) =>
  new Intl.DateTimeFormat('ar-EG-u-nu-latn', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${day}T00:00:00Z`));

/** A label and what it says on one line, the value taking as many lines as it needs. */
function line(page, top, label, value) {
  const labelWidth = 130;
  const box = WIDTH - labelWidth - 24;
  const lines = page.document.font.wrap(String(value), 11, box);
  page.text(label, RIGHT - labelWidth - 12, top + 7, { size: 10, color: '#6b7280', align: 'right', width: labelWidth });
  lines.forEach((text, index) => page.text(text, LEFT + 12, top + 6 + index * 15, { size: 11, color: '#111827', align: 'right', width: box }));
  const bottom = top + 12 + lines.length * 15;
  page.rule(LEFT, bottom, RIGHT, { color: '#e5e7eb', width: 0.5 });
  return bottom;
}

/**
 * @param {object} db
 * @param {{title: string, number: string, date: string, employee: object, amount: number, amountLabel: string,
 *   rows: [string, string][], statement?: string, signatures: string[], printedBy?: string}} receipt
 *   `employee` is a row with the employee's code, Arabic names and department; empty rows are left out
 */
export function buildReceiptPdf(db, { title, number, date, employee, amount, amountLabel, rows, statement, signatures, printedBy }) {
  const company = get(db, 'SELECT name_ar FROM companies ORDER BY id LIMIT 1');
  const doc = new PdfDocument();
  doc.addImage('logo', readBundled('public/assets/logo-print.png'));
  doc.addImage('medix', readBundled('public/assets/medix-mark-clean.png'));
  const page = doc.addPage();

  page.image('medix', RIGHT - 46, 34, 46, 46);
  page.image('logo', RIGHT - 96, 36, 42, 51.8);
  page.text(company?.name_ar || word('app.name'), LEFT, 42, { size: 16, color: '#0f172a', align: 'right', width: WIDTH - 108 });
  page.text(word('app.tagline'), LEFT, 64, { size: 9, color: '#6b7280', align: 'right', width: WIDTH - 108 });
  page.text(`رقم ${number}`, LEFT, 42, { size: 11, color: '#111827', align: 'left', width: 160 });
  page.text(dayText(date), LEFT, 62, { size: 10, color: '#374151', align: 'left', width: 160 });
  page.rule(LEFT, 104, RIGHT, { color: '#cbd5e1', width: 0.9 });
  page.text(title, LEFT, 124, { size: 18, color: '#0f172a', align: 'center', width: WIDTH });

  page.rect(LEFT, 164, WIDTH, 52, '#eef2f7');
  page.text(amountLabel, RIGHT - 190, 183, { size: 12, color: '#334155', align: 'right', width: 178 });
  page.text(poundsText(amount), LEFT + 12, 179, { size: 18, color: '#0f172a', align: 'left', width: 260 });

  let top = 228;
  const facts = [
    ['الموظف', `${employee.first_name_ar} ${employee.last_name_ar}`],
    ['الكود', employee.employee_code],
    ['القسم', employee.department_ar],
    ['التاريخ', dayText(date)],
    ...rows,
  ].filter(([, value]) => value != null && value !== '');
  for (const [label, value] of facts) top = line(page, top, label, value);
  if (statement) top += 16 + page.paragraph(statement, LEFT, top + 16, { size: 10.5, color: '#374151', align: 'right', width: WIDTH });

  const box = (WIDTH - 40 * (signatures.length - 1)) / signatures.length;
  const signTop = Math.min(top + 90, A4.height - 130);
  signatures.forEach((label, index) => {
    const x = RIGHT - box * (index + 1) - 40 * index;
    page.text(label, x, signTop - 48, { size: 11, color: '#111827', align: 'center', width: box });
    page.rule(x, signTop, x + box, { color: '#94a3b8', width: 0.8 });
    page.text('الاسم والتوقيع والتاريخ', x, signTop + 6, { size: 8.5, color: '#9ca3af', align: 'center', width: box });
  });

  const foot = A4.height - 52;
  page.rule(LEFT, foot, RIGHT, { color: '#e5e7eb', width: 0.6 });
  page.text([printedBy && `${word('print.printedBy')}: ${printedBy}`, printedAt()].filter(Boolean).join(' · '), LEFT, foot + 8, {
    size: 8, color: '#9ca3af', align: 'right', width: WIDTH,
  });
  page.text(word('pay.printedFrom'), LEFT, foot + 8, { size: 8, color: '#9ca3af', align: 'left', width: 180 });
  return doc.build();
}

/** Answers a request with the receipt as a file. */
export function sendReceipt(ctx, { name, pdf }) {
  ctx.res.writeHead(200, {
    'content-type': 'application/pdf',
    'content-disposition': `attachment; filename="${name}.pdf"`,
    'content-length': pdf.length,
    'cache-control': 'no-store',
  });
  ctx.res.end(pdf);
  return undefined;
}
