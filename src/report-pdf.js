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

const MARGIN = 28;
const FOOTER_ROOM = 46;
/** The type a sheet may be set in, largest first. The smallest still reads on paper. */
const SIZES = [8.5, 8, 7.5, 7, 6.5, 6, 5.5, 5, 4.5];

function ar(key, fallback) {
  const entry = DICT[key];
  if (!entry) return fallback || key;
  return entry[0];
}

const MONTHS_AR = ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'];

const number = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 });

/* ------------------------------ the columns ----------------------------- */

/** The narrowest box that holds these words in so many lines; every width is at size 1. */
function narrowest(words, space, lines) {
  const fits = (box) => {
    let used = 1;
    let line = 0;
    for (const word of words) {
      if (line && line + space + word > box) {
        used += 1;
        line = word;
      } else line += (line ? space : 0) + word;
    }
    return used <= lines;
  };
  let low = Math.max(...words);
  if (fits(low)) return low;
  let high = words.reduce((sum, word) => sum + word + space, 0);
  for (let i = 0; i < 14; i += 1) {
    const middle = (low + high) / 2;
    if (fits(middle)) high = middle;
    else low = middle;
  }
  return high;
}

/** A date, a time, a code and a number are read whole, so they never take a second line. */
const staysWhole = (text) => !/\p{L}{2,}.*\s/u.test(text);

/**
 * The type size and the width of every column, measured from what is really on the
 * sheet: numbers and codes whole, names in two lines at most while the type is still
 * comfortable, and no word ever wider than its column. What is left over goes to the
 * columns that would like more.
 */
export function fitTable(font, columns, rows, usable) {
  const space = font.measure('a a', 1) - 2 * font.measure('a', 1);
  const texts = columns.map((column, index) => [...new Set(rows.map((row) => row[index]))].filter(Boolean));
  const wordsOf = (text) => text.split(/\s+/).filter(Boolean).map((word) => font.measure(word, 1));
  const headers = columns.map((column) => Math.max(0, ...wordsOf(column.labelAr || column.labelEn || '')));
  const full = texts.map((list) => Math.max(0, ...list.map((text) => font.measure(text, 1))));
  const inLines = (lines) =>
    texts.map((list, index) => Math.max(columns[index].room || 0, ...list.map((text) => (staysWhole(text) ? font.measure(text, 1) : narrowest(wordsOf(text), space, lines)))));

  for (const [lines, smallest] of [[2, 6.5], [3, 6], [Infinity, SIZES.at(-1)]]) {
    const cells = inLines(lines);
    for (const size of SIZES.filter((each) => each >= smallest)) {
      const pad = size >= 7 ? 8 : 6;
      const least = columns.map((_, index) => Math.max(cells[index] * size, headers[index] * headSize(size)) + pad);
      const taken = least.reduce((sum, width) => sum + width, 0);
      if (taken > usable && !(lines === Infinity && size === SIZES.at(-1))) continue;
      const like = columns.map((column, index) => Math.max(0, Math.min(full[index] * size, usable / 3) + pad - least[index]));
      const wanted = like.reduce((sum, width) => sum + width, 0);
      const spare = usable - taken;
      const grown = spare <= 0 || !wanted ? least : least.map((width, index) => width + like[index] * Math.min(1, spare / wanted));
      const total = grown.reduce((sum, width) => sum + width, 0);
      return { size, pad, widths: grown.map((width) => (width * usable) / total) };
    }
  }
  return null;
}

const headSize = (size) => size - 0.4;

/** What a cell says: Arabic names where the report carries them, else the value. */
function cellText(row, column, lang) {
  const rtl = lang !== 'en';
  // A name the report carries in both languages («employeeAr», «weekdayAr») is read in its own.
  const value = row[`${column.key}${rtl ? 'Ar' : 'En'}`] || row[column.key];
  if (column.type === 'status') {
    if (value === null || value === undefined || value === '') return '';
    return rtl ? ar(`status.${value}`, String(value)) : (DICT[`status.${value}`]?.[1] || String(value));
  }
  if (value === null || value === undefined || value === '') return '';
  // The font has no minus sign of its own, only the hyphen.
  if (column.type === 'number') return column.dash && !Number(value) ? '—' : number.format(Number(value || 0)).replace('\u2212', '-');
  return String(value).replaceAll('\u2212', '-');
}

/* -------------------------------- the sheet ------------------------------ */

/** The lab's letterhead: whole on the first page, and on one line on every page after it. */
function drawHead(page, { width, title, period, companyAr, tagline, first }) {
  const right = width - MARGIN;
  const left = MARGIN;
  const usable = right - left;
  if (!first) {
    page.image('medix', right - 22, 18, 22, 22);
    page.image('logo', right - 46, 18.5, 18, 22.2);
    page.text(companyAr || ar('app.name'), left, 23, { size: 10, color: '#0f172a', align: 'right', width: usable - 54 });
    page.text(`${title} · ${period}`, left, 24, { size: 9, color: '#374151', align: 'left', width: usable / 2 });
    page.rule(left, 46, right, { color: '#cbd5e1', width: 0.9 });
    return 54;
  }
  // Both marks, side by side, so a printed sheet carries the product and the
  // lab that owns it.
  page.image('medix', right - 44, 22, 44, 44);
  page.image('logo', right - 92, 21, 40, 49.3);
  page.text(companyAr || ar('app.name'), left, 28, { size: 15, color: '#0f172a', align: 'right', width: usable - 104 });
  page.text(tagline || ar('app.tagline'), left, 48, { size: 8.5, color: '#6b7280', align: 'right', width: usable - 104 });
  page.text(title, left, 26, { size: 13, color: '#111827', align: 'left', width: usable / 2 });
  page.text(period, left, 45, { size: 9.5, color: '#374151', align: 'left', width: usable / 2 });
  page.rule(left, 80, right, { color: '#cbd5e1', width: 0.9 });
  return 90;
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

/** The header row, as tall as its longest label needs. */
function drawTableHead(page, top, columns, { size, pad, widths }, width) {
  const right = width - MARGIN;
  const type = headSize(size);
  const step = type * 1.3;
  const labels = columns.map((column, index) => page.document.font.wrap(column.labelAr || column.labelEn, type, widths[index] - pad));
  const height = Math.max(...labels.map((lines) => lines.length)) * step + 8;
  page.rect(MARGIN, top, right - MARGIN, height, '#e8edf5');
  let x = right;
  labels.forEach((lines, index) => {
    x -= widths[index];
    lines.forEach((line, at) => {
      page.text(line, x + pad / 2, top + 4 + at * step, { size: type, color: '#334155', align: 'right', width: widths[index] - pad });
    });
  });
  return top + height;
}

/** What every cell of a row says. The totals line names itself under the names, as in Excel. */
function rowTexts(row, columns, { label = '' } = {}) {
  const at = Math.max(0, columns.findIndex((column) => column.key === 'employee'));
  return columns.map((column, index) => (label && index === at ? label : cellText(row, column, 'ar')));
}

/** Every line of every cell. A long name takes a second line; no word of it is dropped. */
export function rowLines(font, texts, { size, pad, widths }) {
  return texts.map((text, index) => {
    const lines = staysWhole(text) ? [text] : font.wrap(text, size, widths[index] - pad);
    return lines.length ? lines : [''];
  });
}

const lineStep = (size) => size * 1.3;
const rowHeight = (cells, { size, tall = 0 }) => Math.max(tall, Math.max(...cells.map((lines) => lines.length)) * lineStep(size) + 6);

function drawRow(page, cells, top, fit, width, { strong = false, zebra = false } = {}) {
  const right = width - MARGIN;
  const height = rowHeight(cells, fit);
  if (strong) page.rect(MARGIN, top, right - MARGIN, height, '#e8edf5');
  else if (zebra) page.rect(MARGIN, top, right - MARGIN, height, '#fafbfd');
  let x = right;
  cells.forEach((lines, index) => {
    x -= fit.widths[index];
    const box = fit.widths[index] - fit.pad;
    const start = top + (height - lines.length * lineStep(fit.size)) / 2;
    lines.forEach((line, at) => {
      page.text(line, x + fit.pad / 2, start + at * lineStep(fit.size) + fit.size * 0.1, {
        size: fit.size,
        color: strong ? '#0f172a' : '#111827',
        align: 'right',
        width: box,
      });
    });
  });
  page.rule(MARGIN, top + height, right, { color: fit.tall ? '#cbd5e1' : '#e5e7eb', width: fit.tall ? 0.6 : 0.4 });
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
    // A rate adds up to nothing that means anything.
    if (column.type !== 'number' || column.total === false) {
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

const grandTotalParts = (font, grand, usable) =>
  font.wrap((grand.components || []).map((item) => `${item.labelAr}: ${number.format(Number(item.value || 0))}`).join('   ·   '), 8.5, usable - 20);
function grandTotalHeight(font, grand, usable) {
  const lines = grandTotalParts(font, grand, usable).length;
  return 30 + (lines ? lines * 12 + 4 : 0);
}

/** What the sheet comes to, under its last row: the one figure, and the parts beside it. */
function drawGrandTotal(page, top, grand, width) {
  const usable = width - MARGIN * 2;
  const lines = grandTotalParts(page.document.font, grand, usable);
  const height = grandTotalHeight(page.document.font, grand, usable);
  page.rect(MARGIN, top, usable, height, '#f1f5f9');
  page.text(`${grand.labelAr}: ${number.format(Number(grand.net || 0))} ${ar('common.egp', 'جنيه')}`, MARGIN + 10, top + 8, { size: 11.5, color: '#0f172a', align: 'right', width: usable - 20 });
  page.text(`${number.format(Number(grand.employees || 0))} ${ar('rep.employees', 'موظف')}`, MARGIN + 10, top + 10, { size: 9.5, color: '#374151', align: 'left', width: usable / 3 });
  lines.forEach((line, index) => page.text(line, MARGIN + 10, top + 28 + index * 12, { size: 8.5, color: '#374151', align: 'right', width: usable - 20 }));
}

/**
 * Builds the PDF for one report: A4 on its side, unless the sheet asks to stand.
 *
 * @param {object} report the report envelope: columns, rows, summary, meta, totals
 * @param {{title?: string, period?: string, subject?: {label: string, value: string}[], landscape?: boolean,
 *          rowHeight?: number, companyAr?: string, printedBy?: string, generatedAt?: string}} options
 * @returns {Buffer}
 */
export function buildReportPdf(report, options = {}) {
  const columns = report.columns || [];
  const rows = report.rows || [];
  const size = options.landscape === false ? A4 : { width: A4.height, height: A4.width };
  const { width } = size;
  const usable = width - MARGIN * 2;

  const doc = new PdfDocument({ width: size.width, height: size.height });
  doc.addImage('logo', readBundled(LOGO));
  doc.addImage('medix', readBundled(MEDIX_LOGO));

  const texts = rows.map((row) => rowTexts(row, columns));
  const totals = rows.length ? totalsRow(report, columns) : null;
  const totalTexts = totals ? rowTexts(totals.values, columns, { label: totals.label }) : null;
  const fit = { ...fitTable(doc.font, columns, totalTexts ? [...texts, totalTexts] : texts, usable), tall: options.rowHeight || 0 };

  const period = options.period
    || (report.meta?.year
      ? `${MONTHS_AR[Number(report.meta.month) - 1] || ''} ${report.meta.year}`.trim()
      : '')
    || `${report.meta?.from || ''} — ${report.meta?.to || ''}`;
  const head = { width, title: options.title || report.type, period, companyAr: options.companyAr, tagline: options.tagline };

  let page = doc.addPage();
  let top = drawHead(page, { ...head, first: true });
  if (options.subject?.length) top = drawSubject(page, top, options.subject, width);

  // The report's own summary sits above the table, exactly where the screen puts
  // its chips, so a printed sheet opens with the totals it summarises.
  const summary = (report.summary || []).filter((item) => item && item.value !== undefined);
  const notes = [
    summary.map((item) => `${item.labelAr}: ${number.format(Number(item.value || 0))}`).join('   ·   '),
    rows.length ? report.meta?.noteAr : '',
  ].filter(Boolean);
  for (const text of notes) {
    const height = page.document.font.wrap(text, 9, usable - 12).length * 13 + 10;
    page.rect(MARGIN, top, usable, height, '#f8fafc');
    page.paragraph(text, MARGIN + 6, top + 5, { size: 9, color: '#334155', align: 'right', width: usable - 12, lineHeight: 1.45 });
    top += height + 5;
  }

  top = drawTableHead(page, top, columns, fit, width);

  const bottom = size.height - FOOTER_ROOM;
  const nextPage = () => {
    page = doc.addPage();
    top = drawTableHead(page, drawHead(page, head), columns, fit, width);
  };
  if (!rows.length) {
    // The report's own note says why it is empty («مفيش كشف مرتبات للشهر»), and
    // that is more useful on paper than a generic line.
    const empty = report.meta?.noteAr || 'لا توجد بيانات للفترة المختارة.';
    const height = page.document.font.wrap(empty, 10, usable).length * 15 + 8;
    page.rect(MARGIN, top + 8, usable, height, '#f8fafc');
    page.paragraph(empty, MARGIN + 6, top + 14, { size: 10, color: '#334155', align: 'right', width: usable - 12 });
    top += height + 14;
  }

  texts.forEach((row, index) => {
    const cells = rowLines(doc.font, row, fit);
    if (top + rowHeight(cells, fit) > bottom) nextPage();
    top = drawRow(page, cells, top, fit, width, { zebra: index % 2 === 1 });
  });

  if (totalTexts) {
    // The totals and the closing figure stay together, under the names of their columns.
    const cells = rowLines(doc.font, totalTexts, fit);
    const closing = report.grandTotal ? grandTotalHeight(doc.font, report.grandTotal, usable) + 8 : 0;
    if (top + rowHeight(cells, fit) + closing > bottom) nextPage();
    top = drawRow(page, cells, top, fit, width, { strong: true });
    if (closing) drawGrandTotal(page, top + 8, report.grandTotal, width);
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
