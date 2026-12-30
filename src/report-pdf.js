import { PdfDocument, A4 } from './pdf/document.js';
import { DICT } from '../public/js/dict.js';
import { readBundled } from './files.js';

/**
 * Any report, as a printed sheet.
 *
 * The rows come from the report envelope the screen and the Excel file already
 * use (`{ type, columns, rows, summary, meta, totals }`), so paper, Excel and
 * screen cannot disagree: there is one set of rows and one set of column names.
 *
 * The sheet is Arabic and reads right to left: the first column sits at the
 * right edge, the header block names the employee when the report is narrowed to
 * one person, and every page carries the page number and who printed it.
 */

const LOGO = 'public/assets/logo-print.png';
const MEDIX_LOGO = 'public/assets/medix-mark-clean.png';

const MARGIN = 34;
const ROW_HEIGHT = 17;
const LINE_HEIGHT = 10.5;
const HEAD_HEIGHT = 26;
const FOOTER_ROOM = 46;

function ar(key, fallback) {
  const entry = DICT[key];
  if (!entry) return fallback || key;
  return entry[0];
}

const MONTHS_AR = ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'];

const number = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 });

/* ------------------------------ the columns ----------------------------- */

/**
 * How much room each column deserves. A date needs less than a name, and a
 * count needs less than both; the rest is shared out in proportion, so a
 * fourteen-column day sheet still fits on one landscape page.
 */
const WEIGHTS = {
  workDate: 1.05,
  employeeCode: 0.8,
  employee: 1.75,
  department: 1.3,
  shift: 1.05,
  branch: 1.05,
  basis: 0.95,
  price: 1.0,
  checkIn: 0.72,
  checkOut: 0.72,
  workedHours: 0.85,
  lateMinutes: 0.85,
  earlyMinutes: 0.85,
  overtimeMinutes: 0.8,
  status: 0.95,
  approvalStatus: 1.05,
};

export function columnWidths(columns, usable) {
  const weights = columns.map((column) => WEIGHTS[column.key] || 1);
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  return weights.map((weight) => (usable * weight) / total);
}

/** What a cell says: Arabic names where the report carries them, else the value. */
function cellText(row, column, lang) {
  const rtl = lang !== 'en';
  const value = row[column.key];
  if (column.key === 'employee') {
    const name = rtl ? row.employeeAr || row.employee : row.employeeEn || row.employee;
    return name || row.employee || '';
  }
  if (column.key === 'department') {
    return (rtl ? row.departmentAr || row.department : row.departmentEn || row.department) || '';
  }
  if (column.key === 'shift') {
    return (rtl ? row.shiftAr || row.shift : row.shiftEn || row.shift) || '';
  }
  if (column.key === 'branch') {
    return (rtl ? row.branchAr || row.branch : row.branchEn || row.branch) || '';
  }
  if (column.type === 'status') {
    if (value === null || value === undefined || value === '') return '';
    return rtl ? ar(`status.${value}`, String(value)) : (DICT[`status.${value}`]?.[1] || String(value));
  }
  if (value === null || value === undefined || value === '') return '';
  if (column.type === 'number') return number.format(Number(value || 0));
  return String(value);
}

/* -------------------------------- the sheet ------------------------------ */

function drawHead(page, { width, title, period, companyAr, tagline }) {
  const right = width - MARGIN;
  const left = MARGIN;
  const usable = right - left;
  // Both marks, side by side, so a printed sheet carries the product and the
  // lab that owns it.
  page.image('medix', right - 44, 26, 44, 44);
  page.image('logo', right - 92, 28, 40, 49.3);
  page.text(companyAr || ar('app.name'), left, 32, { size: 15, color: '#0f172a', align: 'right', width: usable - 104 });
  page.text(tagline || ar('app.tagline'), left, 52, { size: 8.5, color: '#6b7280', align: 'right', width: usable - 104 });
  page.text(title, left, 30, { size: 13, color: '#111827', align: 'left', width: 260 });
  page.text(period, left, 49, { size: 9.5, color: '#374151', align: 'left', width: 260 });
  page.rule(left, 88, right, { color: '#cbd5e1', width: 0.9 });
  return 100;
}

/** The header block: whose report this is, and over what period. */
function drawSubject(page, top, fields, width) {
  const right = width - MARGIN;
  const left = MARGIN;
  const usable = right - left;
  const half = usable / 2 - 8;
  fields.forEach((field, index) => {
    const column = index % 2; // 0 = right column, 1 = left column
    const line = Math.floor(index / 2);
    const x = column === 0 ? right - half : left;
    const y = top + line * 17;
    const label = `${field.label}:`;
    const labelWidth = page.document.font.measure(label, 8.5);
    page.text(label, x, y, { size: 8.5, color: '#6b7280', align: 'right', width: half });
    page.text(String(field.value ?? '—'), x, y - 1, {
      size: 10,
      color: '#111827',
      align: 'right',
      width: Math.max(20, half - labelWidth - 6),
    });
  });
  const lines = Math.ceil(fields.length / 2);
  return top + lines * 17 + 6;
}

function drawTableHead(page, top, columns, widths, width) {
  const right = width - MARGIN;
  page.rect(MARGIN, top, right - MARGIN, HEAD_HEIGHT, '#eef2f7');
  let x = right;
  columns.forEach((column, index) => {
    const columnWidth = widths[index];
    x -= columnWidth;
    // A long header («دقائق التأخير») takes two lines inside its own box instead
    // of running into its neighbour, and shrinks rather than spilling out of it.
    const box = columnWidth - 7;
    const lines = page.document.font.wrap(column.labelAr || column.labelEn, 8, box).slice(0, 2);
    lines.forEach((line, lineIndex) => {
      const size = fitSize(page, line, 8, box);
      page.text(line, x + 4, top + 5 + lineIndex * 9.5, {
        size,
        color: '#334155',
        align: 'right',
        width: box,
      });
    });
  });
  return top + HEAD_HEIGHT;
}

/** The font size that keeps one line inside its box, down to a readable floor. */
function fitSize(page, text, size, box) {
  const measured = page.document.font.measure(text, size);
  if (measured <= box) return size;
  return Math.max(6, (size * box) / measured);
}

/** Every line of every cell. A long name takes a second line; no word of it is dropped. */
export function rowLines(page, row, columns, widths, { strong = false, label = '' } = {}) {
  return columns.map((column, index) => {
    // The totals line names itself in the first column, where a reader looks for it.
    const text = strong && index === 0 && label ? label : cellText(row, column, 'ar');
    const lines = page.document.font.wrap(text, 8.5, widths[index] - 8);
    return lines.length ? lines : [''];
  });
}

const rowHeight = (cells) => ROW_HEIGHT + (Math.max(...cells.map((lines) => lines.length)) - 1) * LINE_HEIGHT;

function drawRow(page, cells, top, widths, width, { strong = false, zebra = false } = {}) {
  const right = width - MARGIN;
  const height = rowHeight(cells);
  if (strong) page.rect(MARGIN, top, right - MARGIN, height, '#eef2f7');
  else if (zebra) page.rect(MARGIN, top, right - MARGIN, height, '#fafbfd');
  let x = right;
  cells.forEach((lines, index) => {
    const columnWidth = widths[index];
    x -= columnWidth;
    const box = columnWidth - 8;
    lines.forEach((line, lineIndex) => {
      page.text(line, x + 4, top + 4 + lineIndex * LINE_HEIGHT, {
        size: fitSize(page, line, strong ? 9 : 8.5, box),
        color: strong ? '#0f172a' : '#111827',
        align: 'right',
        width: box,
      });
    });
  });
  page.rule(MARGIN, top + height, right, { color: '#e5e7eb', width: 0.4 });
  return top + height;
}

/** The totals line: the payroll run's own totals, or a sum of the number columns. */
function totalsRow(report, columns) {
  const own = (report.totals || [])[0];
  if (own) {
    const values = {};
    columns.forEach((column) => {
      const value = own.values?.[column.key];
      // Raw values, not formatted text: the cell renderer formats a number once.
      // Formatting here and again there turns «67,930.58» into NaN.
      values[column.key] = value === null || value === undefined || value === ''
        ? ''
        : column.type === 'number'
          ? Number(value || 0)
          : String(value);
    });
    return { label: own.label || ar('rep.totals', 'الإجمالي'), values };
  }
  const values = {};
  let any = false;
  columns.forEach((column) => {
    if (column.type !== 'number') {
      values[column.key] = '';
      return;
    }
    const total = (report.rows || []).reduce((sum, row) => sum + Number(row[column.key] || 0), 0);
    values[column.key] = total;
    any = true;
  });
  if (!any) return null;
  return { label: ar('rep.totals', 'الإجمالي'), values };
}

function drawFooter(page, { index, total, printedBy, generatedAt, width }) {
  const right = width - MARGIN;
  const left = MARGIN;
  const top = page.document.height - 40;
  page.rule(left, top, right, { color: '#e5e7eb', width: 0.6 });
  page.text(`صفحة ${index} من ${total}`, left, top + 7, { size: 8, color: '#6b7280', align: 'right', width: right - left });
  const middle = [printedBy ? `${ar('print.printedBy', 'طُبع بواسطة')}: ${printedBy}` : '', generatedAt]
    .filter(Boolean)
    .join(' · ');
  if (middle) {
    page.text(middle, left + (right - left) / 2 - 130, top + 7, { size: 8, color: '#9ca3af', align: 'center', width: 260 });
  }
  page.text(ar('pay.printedFrom', 'صُدِّر من نظام MEDIX'), left, top + 7, { size: 8, color: '#9ca3af', align: 'left', width: 170 });
}

/**
 * Builds the PDF for one report.
 *
 * @param {object} report the report envelope: columns, rows, summary, meta, totals
 * @param {{title?: string, period?: string, subject?: {label: string, value: string}[],
 *          companyAr?: string, printedBy?: string, generatedAt?: string}} options
 * @returns {Buffer}
 */
export function buildReportPdf(report, options = {}) {
  const columns = report.columns || [];
  const rows = report.rows || [];
  const wide = columns.length > 7;
  const size = wide ? { width: A4.height, height: A4.width } : A4;
  const width = size.width;
  const right = width - MARGIN;
  const usable = right - MARGIN;
  const widths = columnWidths(columns, usable);

  const doc = new PdfDocument({ width: size.width, height: size.height });
  doc.addImage('logo', readBundled(LOGO));
  doc.addImage('medix', readBundled(MEDIX_LOGO));

  const period = options.period
    || (report.meta?.year
      ? `${MONTHS_AR[Number(report.meta.month) - 1] || ''} ${report.meta.year}`.trim()
      : '')
    || `${report.meta?.from || ''} — ${report.meta?.to || ''}`;

  let page = doc.addPage();
  let top = drawHead(page, {
    width,
    title: options.title || report.type,
    period,
    companyAr: options.companyAr,
    tagline: options.tagline,
  });
  if (options.subject?.length) top = drawSubject(page, top, options.subject, width);

  // The report's own summary sits above the table, exactly where the screen puts
  // its chips, so a printed sheet opens with the totals it summarises.
  const summary = (report.summary || []).filter((item) => item && item.value !== undefined);
  if (summary.length) {
    const text = summary.map((item) => `${item.labelAr}: ${number.format(Number(item.value || 0))}`).join('   ·   ');
    const height = page.document.font.wrap(text, 9, usable).length * 13 + 12;
    page.rect(MARGIN, top, usable, height, '#f8fafc');
    page.paragraph(text, MARGIN + 6, top + 6, { size: 9, color: '#334155', align: 'right', width: usable - 12, lineHeight: 1.45 });
    top += height + 6;
  }

  top = drawTableHead(page, top, columns, widths, width);

  const bottom = size.height - FOOTER_ROOM;
  if (!rows.length) {
    // The report's own note says why it is empty («مفيش كشف مرتبات للشهر»), and
    // that is more useful on paper than a generic line.
    const empty = report.meta?.noteAr || 'لا توجد بيانات للفترة المختارة.';
    const height = page.document.font.wrap(empty, 10, usable).length * 15 + 8;
    page.rect(MARGIN, top + 8, usable, height, '#f8fafc');
    page.paragraph(empty, MARGIN + 6, top + 14, { size: 10, color: '#334155', align: 'right', width: usable - 12 });
    top += height + 14;
  }

  rows.forEach((row, index) => {
    const cells = rowLines(page, row, columns, widths);
    if (top + rowHeight(cells) > bottom) {
      page = doc.addPage();
      top = 40;
      page.text(options.title || report.type, MARGIN, top - 16, { size: 9, color: '#6b7280', align: 'right', width: usable });
      top = drawTableHead(page, top, columns, widths, width);
    }
    top = drawRow(page, cells, top, widths, width, { zebra: index % 2 === 1 });
  });

  const totals = rows.length ? totalsRow(report, columns) : null;
  if (totals) {
    const cells = rowLines(page, totals.values, columns, widths, { strong: true, label: totals.label });
    if (top + rowHeight(cells) > bottom) {
      page = doc.addPage();
      top = 40;
      top = drawTableHead(page, top, columns, widths, width);
    }
    top = drawRow(page, cells, top, widths, width, { strong: true });
  }

  doc.pages.forEach((current, index) => {
    drawFooter(current, {
      index: index + 1,
      total: doc.pages.length,
      printedBy: options.printedBy,
      generatedAt: options.generatedAt,
      width,
    });
  });

  return doc.build();
}

/** The file name a person sees when he downloads the sheet. */
export function reportPdfFileName(report, options = {}) {
  const type = String(report.type || 'report');
  const from = report.meta?.from || '';
  const to = report.meta?.to || '';
  const suffix = options.suffix ? `-${options.suffix}` : '';
  return `hrm-${type}${suffix}-${from}_${to}.pdf`;
}
