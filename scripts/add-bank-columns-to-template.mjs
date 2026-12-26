/**
 * Regenerates the employee-import template's two bank columns.
 *
 * The template is a hand-made workbook with three sheets (الموظفون، القيم
 * المتاحة، مثال) and dropdowns on some columns, so it is edited in place rather
 * than rebuilt: the two new columns are appended at the end of «الموظفون» and of
 * the example sheet, which leaves every existing cell, style, width and
 * validation exactly where it was. Running it twice changes nothing.
 *
 * Run with: node scripts/add-bank-columns-to-template.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readZipEntries, writeZipEntries } from '../src/xlsx.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const TEMPLATE = path.join(__dirname, '..', 'public', 'templates', 'employee-import.xlsx');

const HEADERS = ['البنك', 'رقم الحساب'];
const HINTS = ['اختياري · مثال: Alex Bank', 'اختياري · أرقام فقط، مثال: 100000000009'];
const EXAMPLES = ['Alex Bank', '100000000009'];

/** Arabic as character references, the way the template's own cells hold it. */
function xmlText(value) {
  return String(value).replace(/[^\x20-\x7e]/g, (char) => `&#${char.codePointAt(0)};`)
    .replace(/&(?!#)/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function columnLetter(index) {
  let name = '';
  let n = index;
  while (n > 0) {
    const rest = (n - 1) % 26;
    name = String.fromCharCode(65 + rest) + name;
    n = Math.floor((n - 1) / 26);
  }
  return name;
}

function columnIndex(letters) {
  let n = 0;
  for (const char of letters) n = n * 26 + (char.charCodeAt(0) - 64);
  return n;
}

function lastColumn(sheet) {
  const refs = [...sheet.matchAll(/<c r="([A-Z]+)\d+"/g)].map((match) => columnIndex(match[1]));
  return Math.max(...refs, 0);
}

function appendCells(rowXml, cells) {
  return rowXml.replace(/<\/row>$/, `${cells.join('')}</row>`);
}

function addToSheet(sheet, { values, styleByRow, widths }) {
  const before = lastColumn(sheet);
  const first = before + 1;
  let out = sheet;
  for (const [rowNumber, rowValues] of Object.entries(values)) {
    const style = styleByRow[rowNumber];
    const cells = rowValues.map((value, offset) => {
      const ref = `${columnLetter(first + offset)}${rowNumber}`;
      return `<c r="${ref}" s="${style}" t="inlineStr"><is><t>${xmlText(value)}</t></is></c>`;
    });
    const pattern = new RegExp(`<row r="${rowNumber}"[^>]*>.*?</row>`);
    const rowXml = out.match(pattern);
    if (!rowXml) continue;
    out = out.replace(pattern, appendCells(rowXml[0], cells));
  }
  // The dimension has to cover the new cells or Excel hides them.
  const dimension = out.match(/<dimension ref="A1:([A-Z]+)(\d+)"\/>/);
  if (dimension) {
    const endRow = Math.max(Number(dimension[2]), ...Object.keys(values).map(Number));
    out = out.replace(dimension[0], `<dimension ref="A1:${columnLetter(first + 1)}${endRow}"/>`);
  }
  if (widths) {
    const cols = widths
      .map((width, offset) => `<col width="${width}" customWidth="1" min="${first + offset}" max="${first + offset}"/>`)
      .join('');
    out = out.replace('</cols>', `${cols}</cols>`);
  }
  return out;
}

const buffer = fs.readFileSync(TEMPLATE);
const entries = readZipEntries(buffer);
const sheet1 = entries.get('xl/worksheets/sheet1.xml').toString('utf8');

if (sheet1.includes(`<t>${xmlText(HEADERS[0])}</t>`)) {
  console.log('the template already carries the bank columns — nothing to do');
  process.exit(0);
}

entries.set(
  'xl/worksheets/sheet1.xml',
  Buffer.from(addToSheet(sheet1, {
    values: { 1: HEADERS, 2: HINTS },
    styleByRow: { 1: 1, 2: 2 },
    widths: [20, 24],
  }), 'utf8'),
);

const sheet3 = entries.get('xl/worksheets/sheet3.xml').toString('utf8');
entries.set(
  'xl/worksheets/sheet3.xml',
  Buffer.from(addToSheet(sheet3, {
    values: { 3: HEADERS, 4: EXAMPLES, 5: EXAMPLES, 6: EXAMPLES },
    styleByRow: { 3: 10, 4: 7, 5: 7, 6: 7 },
  }), 'utf8'),
);

fs.writeFileSync(TEMPLATE, writeZipEntries([...entries].map(([name, data]) => ({ name, data }))));
console.log('template updated with البنك and رقم الحساب');
