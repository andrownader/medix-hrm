/**
 * Adds the hourly rate column to the employee-import template.
 *
 * The template is a hand-made workbook with three sheets (الموظفون، القيم
 * المتاحة، مثال) and dropdowns on some columns, so it is edited in place: the
 * new column is appended at the end of «الموظفون» and of the example sheet,
 * the pay-basis dropdown gains its third value, and the values sheet gains the
 * meaning of that value. Every existing cell, style, width and validation stays
 * where it was. Running it twice changes nothing.
 *
 * Run with: node scripts/add-hourly-rate-to-template.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readZipEntries, writeZipEntries } from '../src/xlsx.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const TEMPLATE = path.join(__dirname, '..', 'public', 'templates', 'employee-import.xlsx');

const HEADER = 'سعر الساعة';
const HINT = 'مطلوب لو أساس الأجر بالساعة · سعر الساعة الواحدة، مثال: 150';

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

function addToSheet(sheet, { values, styleByRow, widths }) {
  const first = lastColumn(sheet) + 1;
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
    out = out.replace(pattern, rowXml[0].replace(/<\/row>$/, `${cells.join('')}</row>`));
  }
  const dimension = out.match(/<dimension ref="A1:([A-Z]+)(\d+)"\/>/);
  if (dimension) {
    const endRow = Math.max(Number(dimension[2]), ...Object.keys(values).map(Number));
    out = out.replace(dimension[0], `<dimension ref="A1:${columnLetter(first)}${endRow}"/>`);
  }
  if (widths) {
    const cols = widths
      .map((width, offset) => `<col width="${width}" customWidth="1" min="${first + offset}" max="${first + offset}"/>`)
      .join('');
    out = out.replace('</cols>', `${cols}</cols>`);
  }
  return out;
}

/** Inserts one row after the row whose text is `after` and renumbers what follows. */
function insertRowAfter(sheet, after, values, styleFrom) {
  const rows = [...sheet.matchAll(/<row r="(\d+)"[^>]*>[\s\S]*?<\/row>/g)].map((match) => ({
    number: Number(match[1]),
    xml: match[0],
  }));
  const at = rows.findIndex((row) => row.xml.includes(`<t>${xmlText(after)}</t>`));
  if (at < 0) throw new Error(`row not found: ${after}`);
  const template = rows[at];
  const styleAttr = (template.xml.match(/<c r="[A-Z]+\d+" s="(\d+)"/) || [])[1] || '0';
  const templateRowAttr = (template.xml.match(/<row r="\d+"([^>]*)>/) || [])[1] || '';
  const newCells = values
    .map((value, offset) => `<c r="${columnLetter(offset + 1)}${template.number + 1}" s="${styleAttr}" t="inlineStr"><is><t>${xmlText(value)}</t></is></c>`)
    .join('');
  const newRowXml = `<row r="${template.number + 1}"${templateRowAttr}>${newCells}</row>`;

  // Every row after the insertion point moves down one, and its cell refs with it.
  const tail = rows.slice(at + 1);
  let out = sheet.replace(template.xml, `${template.xml}${newRowXml}`);
  for (const row of tail.reverse()) {
    const moved = row.xml
      .replace(new RegExp(`<row r="${row.number}"`), `<row r="${row.number + 1}"`)
      .replace(/<c r="([A-Z]+)\d+"/g, (whole, letters) => `<c r="${letters}${row.number + 1}"`);
    out = out.replace(row.xml, moved);
  }
  const dimension = out.match(/<dimension ref="A1:([A-Z]+)(\d+)"\/>/);
  if (dimension) out = out.replace(dimension[0], `<dimension ref="A1:${dimension[1]}${Number(dimension[2]) + 1}"/>`);
  return out;
}

const buffer = fs.readFileSync(TEMPLATE);
const entries = readZipEntries(buffer);
let sheet1 = entries.get('xl/worksheets/sheet1.xml').toString('utf8');

// The hint under «أساس الأجر» lists the values the dropdown offers, so it names
// the third one too. Safe to run on an already-updated template.
const basisHintBefore = 'مطلوب · per_shift (بالشفت) أو monthly (شهري)';
const basisHintAfter = 'مطلوب · per_shift (بالشفت) أو monthly (شهري) أو hourly (بالساعة)';
let hintChanged = false;
if (sheet1.includes(`<t>${xmlText(basisHintBefore)}</t>`)) {
  sheet1 = sheet1.replace(`<t>${xmlText(basisHintBefore)}</t>`, `<t>${xmlText(basisHintAfter)}</t>`);
  hintChanged = true;
}

if (sheet1.includes(`<t>${xmlText(HEADER)}</t>`)) {
  if (hintChanged) {
    entries.set('xl/worksheets/sheet1.xml', Buffer.from(sheet1, 'utf8'));
    fs.writeFileSync(TEMPLATE, writeZipEntries([...entries].map(([name, data]) => ({ name, data }))));
    console.log('template hint updated to name hourly');
  } else {
    console.log('the template already carries سعر الساعة — nothing to do');
  }
  process.exit(0);
}

sheet1 = addToSheet(sheet1, {
  values: { 1: [HEADER], 2: [HINT] },
  styleByRow: { 1: 1, 2: 2 },
  widths: [18],
});
// The pay-basis dropdown gains the third value.
sheet1 = sheet1.replace('"per_shift,monthly"', '"per_shift,monthly,hourly"');
entries.set('xl/worksheets/sheet1.xml', Buffer.from(sheet1, 'utf8'));

const sheet3 = entries.get('xl/worksheets/sheet3.xml').toString('utf8');
entries.set(
  'xl/worksheets/sheet3.xml',
  Buffer.from(addToSheet(sheet3, {
    values: { 3: [HEADER], 4: ['150'], 5: [''], 6: [''] },
    styleByRow: { 3: 10, 4: 7, 5: 7, 6: 7 },
  }), 'utf8'),
);

const sheet2 = entries.get('xl/worksheets/sheet2.xml').toString('utf8');
entries.set(
  'xl/worksheets/sheet2.xml',
  Buffer.from(insertRowAfter(sheet2, 'شهري — يتطلب الراتب الشهري', ['hourly', 'بالساعة — يتطلب سعر الساعة']), 'utf8'),
);

fs.writeFileSync(TEMPLATE, writeZipEntries([...entries].map(([name, data]) => ({ name, data }))));
console.log('template updated with سعر الساعة');
