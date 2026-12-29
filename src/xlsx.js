import { deflateRawSync, inflateRawSync } from 'node:zlib';

/**
 * A small reader for the one thing this app needs from Excel: the cell values
 * of the first worksheet, as rows of strings. It reads the zip container itself
 * (central directory → local headers → inflateRaw) so the project stays
 * dependency-free, and it understands shared strings, inline strings and plain
 * numbers, which is everything a filled-in template contains.
 */

function readUInt(buf, offset, size) {
  if (size === 2) return buf.readUInt16LE(offset);
  if (size === 4) return buf.readUInt32LE(offset);
  return Number(buf.readBigUInt64LE(offset));
}

function findEndOfCentralDirectory(buf) {
  const min = Math.max(0, buf.length - 66000);
  for (let i = buf.length - 22; i >= min; i -= 1) {
    if (buf.readUInt32LE(i) === 0x06054b50) return i;
  }
  return -1;
}

const MAX_ENTRY_BYTES = 20 * 1024 * 1024;
const MAX_COLUMNS = 200;
const MAX_ROWS = 5000;

function unpackEntry(raw, method, uncompressedSize) {
  if (uncompressedSize > MAX_ENTRY_BYTES || raw.length > MAX_ENTRY_BYTES) {
    throw new Error('This spreadsheet entry is larger than 20 MB');
  }
  if (method === 0) return raw;
  try {
    return inflateRawSync(raw, { maxOutputLength: MAX_ENTRY_BYTES });
  } catch {
    throw new Error('This spreadsheet entry is larger than 20 MB');
  }
}

export function readZipEntries(buf, wanted = null) {
  const eocd = findEndOfCentralDirectory(buf);
  if (eocd < 0) throw new Error('Not an .xlsx file (no zip directory found)');
  const count = readUInt(buf, eocd + 10, 2);
  let offset = readUInt(buf, eocd + 16, 4);
  const files = new Map();
  for (let i = 0; i < count; i += 1) {
    if (readUInt(buf, offset, 4) !== 0x02014b50) break;
    const method = readUInt(buf, offset + 10, 2);
    const compressedSize = readUInt(buf, offset + 20, 4);
    const uncompressedSize = readUInt(buf, offset + 24, 4);
    const nameLength = readUInt(buf, offset + 28, 2);
    const extraLength = readUInt(buf, offset + 30, 2);
    const commentLength = readUInt(buf, offset + 32, 2);
    const localOffset = readUInt(buf, offset + 42, 4);
    const name = buf.toString('utf8', offset + 46, offset + 46 + nameLength);
    const unpack = !wanted || (typeof wanted === 'function' ? wanted(name) : wanted.has(name));
    if (unpack) {
      // local header: 30 fixed bytes + name + extra, then the data
      const localNameLength = readUInt(buf, localOffset + 26, 2);
      const localExtraLength = readUInt(buf, localOffset + 28, 2);
      const dataStart = localOffset + 30 + localNameLength + localExtraLength;
      const raw = buf.subarray(dataStart, dataStart + compressedSize);
      files.set(name, unpackEntry(raw, method, uncompressedSize));
    } else {
      files.set(name, null);
    }
    offset += 46 + nameLength + extraLength + commentLength;
  }
  return files;
}

function decodeXml(text) {
  return text
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
    .replace(/&amp;/g, '&');
}

function textOf(xml) {
  return decodeXml(
    xml
      .replace(/<[^>]*>/g, '')
      .replace(/\r/g, ' ')
      .trim(),
  );
}

function sharedStrings(xml) {
  if (!xml) return [];
  const out = [];
  const blocks = xml.match(/<si\b[\s\S]*?<\/si>/g) || [];
  for (const block of blocks) {
    const parts = block.match(/<t\b[^>]*>([\s\S]*?)<\/t>/g) || [];
    out.push(parts.map((p) => textOf(p)).join(''));
  }
  return out;
}

function columnIndex(ref) {
  const letters = String(ref).replace(/\d+/g, '');
  let n = 0;
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
  if (n > MAX_COLUMNS) throw new Error('This spreadsheet has more than 200 columns');
  return n - 1;
}

function firstSheetPath(files) {
  const direct = files.get('xl/worksheets/sheet1.xml');
  if (direct) return 'xl/worksheets/sheet1.xml';
  for (const name of files.keys()) {
    if (/^xl\/worksheets\/sheet\d+\.xml$/.test(name)) return name;
  }
  return null;
}

/** Returns the first worksheet as an array of rows, each row an array of strings. */
export function readSheet(buffer) {
  const listed = readZipEntries(buffer, () => false);
  const sheetPath = firstSheetPath(listed);
  if (!sheetPath) throw new Error('No worksheet in this workbook');
  const wanted = new Set([sheetPath, 'xl/sharedStrings.xml']);
  const files = readZipEntries(buffer, wanted);
  const sheet = files.get(sheetPath).toString('utf8');
  const strings = sharedStrings(files.get('xl/sharedStrings.xml') ? files.get('xl/sharedStrings.xml').toString('utf8') : null);

  const rows = [];
  const rowBlocks = sheet.match(/<row\b[\s\S]*?<\/row>/g) || [];
  if (rowBlocks.length > MAX_ROWS) throw new Error('This spreadsheet has more than 5,000 rows');
  for (const rowXml of rowBlocks) {
    const cells = rowXml.match(/<c\b[^>]*\/>|<c\b[^>]*>[\s\S]*?<\/c>/g) || [];
    const row = [];
    for (const cellXml of cells) {
      const ref = (cellXml.match(/r="([A-Z]+\d+)"/) || [])[1];
      const type = (cellXml.match(/t="([^"]+)"/) || [])[1] || 'n';
      const index = ref ? columnIndex(ref) : row.length;
      let value = '';
      if (type === 's') {
        const v = (cellXml.match(/<v>([\s\S]*?)<\/v>/) || [])[1];
        value = v === undefined ? '' : strings[Number(v)] ?? '';
      } else if (type === 'inlineStr') {
        value = textOf(cellXml);
      } else {
        const v = (cellXml.match(/<v>([\s\S]*?)<\/v>/) || [])[1];
        value = v === undefined ? '' : decodeXml(v.trim());
      }
      while (row.length < index) row.push('');
      row[index] = value;
    }
    rows.push(row);
  }
  return rows;
}

/** The first worksheet with every part of the file kept, so it can be written back as it was. */
export function openSheet(buffer) {
  const files = readZipEntries(buffer);
  const sheetPath = firstSheetPath(files);
  if (!sheetPath) throw new Error('No worksheet in this workbook');
  const sheet = files.get(sheetPath).toString('utf8');
  const strings = sharedStrings(files.get('xl/sharedStrings.xml')?.toString('utf8') ?? null);
  const cells = new Map();
  for (const xml of sheet.match(/<c\b[^>]*\/>|<c\b[^>]*>[\s\S]*?<\/c>/g) || []) {
    const ref = (xml.match(/\sr="([A-Z]+\d+)"/) || [])[1];
    if (!ref) continue;
    const type = (xml.match(/\st="([^"]+)"/) || [])[1] || 'n';
    const v = (xml.match(/<v>([\s\S]*?)<\/v>/) || [])[1];
    const value = type === 's' ? strings[Number(v)] ?? '' : type === 'inlineStr' ? textOf(xml) : v === undefined ? '' : decodeXml(v.trim());
    cells.set(ref, { value, formula: /<f\b/.test(xml) });
  }
  if (cells.size > MAX_ROWS * 10) throw new Error('This spreadsheet is too large');
  return { files, sheetPath, sheet, cells };
}

export default { readSheet };


const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[i] = c;
  }
  return table;
})();

function crc32(buffer) {
  let crc = -1;
  for (let i = 0; i < buffer.length; i += 1) crc = (crc >>> 8) ^ CRC_TABLE[(crc ^ buffer[i]) & 0xff];
  return (crc ^ -1) >>> 0;
}

export function writeZipEntries(entries) {
  const chunks = [];
  const central = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name, 'utf8');
    const data = Buffer.from(entry.data, 'utf8');
    const compressed = deflateRawSync(data, { level: 9 });
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6); // UTF-8 names
    local.writeUInt16LE(8, 8); // deflate
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    chunks.push(local, name, compressed);

    const record = Buffer.alloc(46);
    record.writeUInt32LE(0x02014b50, 0);
    record.writeUInt16LE(20, 4);
    record.writeUInt16LE(20, 6);
    record.writeUInt16LE(0x0800, 8);
    record.writeUInt16LE(8, 10);
    record.writeUInt16LE(0, 12);
    record.writeUInt16LE(0, 14);
    record.writeUInt32LE(crc, 16);
    record.writeUInt32LE(compressed.length, 20);
    record.writeUInt32LE(data.length, 24);
    record.writeUInt16LE(name.length, 28);
    record.writeUInt16LE(0, 30);
    record.writeUInt16LE(0, 32);
    record.writeUInt16LE(0, 34);
    record.writeUInt16LE(0, 36);
    record.writeUInt32LE(0, 38);
    record.writeUInt32LE(offset, 42);
    central.push(record, name);
    offset += local.length + name.length + compressed.length;
  }
  const centralStart = offset;
  const centralSize = central.reduce((sum, part) => sum + part.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralSize, 12);
  end.writeUInt32LE(centralStart, 16);
  end.writeUInt16LE(0, 20);
  return Buffer.concat([...chunks, ...central, end]);
}

function escapeXml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    // Control characters are illegal in XML and make Excel refuse the file.
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '');
}

function columnName(index) {
  let name = '';
  let n = index + 1;
  while (n > 0) {
    const rest = (n - 1) % 26;
    name = String.fromCharCode(65 + rest) + name;
    n = Math.floor((n - 1) / 26);
  }
  return name;
}

function cell(ref, value, styleId) {
  if (value === null || value === undefined || value === '') {
    return `<c r="${ref}" s="${styleId}"/>`;
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    // Money: two decimals, so a sum does not land in Excel as 343006.7200000001.
    const rounded = Math.round(value * 100) / 100;
    return `<c r="${ref}" s="${styleId}"><v>${rounded}</v></c>`;
  }
  return `<c r="${ref}" s="${styleId}" t="inlineStr"><is><t xml:space="preserve">${escapeXml(value)}</t></is></c>`;
}

/**
 * columns: [{ key, labelAr, labelEn, type }]
 * rows: array of objects keyed by column.key
 * totals: optional array of { label, values: { [key]: number } }
 */
export function buildXlsx({ sheetName = 'Sheet1', columns, rows, totals = [], summary = [], title, fitToWidth = false }) {
  const sheetRows = [];
  let rowNumber = 1;
  if (title) {
    sheetRows.push(
      `<row r="${rowNumber}">${cell(`A${rowNumber}`, title, 1)}</row>`,
    );
    rowNumber += 1;
  }
  const headerCells = columns.map((column, index) => cell(`${columnName(index)}${rowNumber}`, column.labelAr || column.labelEn, 1)).join('');
  sheetRows.push(`<row r="${rowNumber}">${headerCells}</row>`);
  rowNumber += 1;

  for (const row of rows) {
    const cells = columns
      .map((column, index) => cell(`${columnName(index)}${rowNumber}`, row[column.key], column.type === 'number' ? 3 : 2))
      .join('');
    sheetRows.push(`<row r="${rowNumber}">${cells}</row>`);
    rowNumber += 1;
  }

  for (const total of totals) {
    const cells = columns
      .map((column, index) => {
        const value = column.key === 'employee' ? total.label : total.values?.[column.key];
        return cell(`${columnName(index)}${rowNumber}`, value, column.type === 'number' ? 4 : 1);
      })
      .join('');
    sheetRows.push(`<row r="${rowNumber}">${cells}</row>`);
    rowNumber += 1;
  }

  // The disbursement block sits below the sheet, separated by a blank row, so
  // the treasury reads one labelled figure rather than hunting a column.
  if (summary.length) {
    rowNumber += 1;
    for (const item of summary) {
      const labelCell = cell(`A${rowNumber}`, item.label, item.bold ? 1 : 2);
      const valueCell = item.value === null || item.value === undefined
        ? ''
        : cell(`B${rowNumber}`, Number(item.value), item.bold ? 4 : 3);
      sheetRows.push(`<row r="${rowNumber}">${labelCell}${valueCell}</row>`);
      rowNumber += 1;
    }
  }

  const widths = columns
    .map((column, index) => `<col min="${index + 1}" max="${index + 1}" width="${column.width || 14}" customWidth="1"/>`)
    .join('');

  // A wide sheet prints on one page across when asked, so a handed-out list
  // does not arrive as three pages with the password on the last one.
  const printSetup = fitToWidth
    ? '<sheetPr><pageSetUpPr fitToPage="1"/></sheetPr><pageSetup paperSize="9" orientation="landscape" fitToWidth="1" fitToHeight="0"/>'
    : '';

  const sheet = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">${printSetup}
<sheetViews><sheetView rightToLeft="1" workbookViewId="0"><pane ySplit="${title ? 2 : 1}" topLeftCell="A${(title ? 2 : 1) + 1}" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>
<cols>${widths}</cols>
<sheetData>${sheetRows.join('')}</sheetData>
</worksheet>`;

  const styles = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts>
<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>
<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="5">
<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/>
<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment horizontal="right" readingOrder="2"/></xf>
<xf numFmtId="4" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyAlignment="1"><alignment horizontal="left"/></xf>
<xf numFmtId="4" fontId="1" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyFont="1"/>
</cellXfs>
<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>`;

  const workbook = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
<sheets><sheet name="${escapeXml(sheetName).slice(0, 31)}" sheetId="1" r:id="rId1"/></sheets>
</workbook>`;

  const workbookRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`;

  const rootRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`;

  const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
</Types>`;

  return writeZipEntries([
    { name: '[Content_Types].xml', data: contentTypes },
    { name: '_rels/.rels', data: rootRels },
    { name: 'xl/workbook.xml', data: workbook },
    { name: 'xl/_rels/workbook.xml.rels', data: workbookRels },
    { name: 'xl/styles.xml', data: styles },
    { name: 'xl/worksheets/sheet1.xml', data: sheet },
  ]);
}

/* -------------------------------------------------------------------- */
/* Alex Bank's salary transfer sheet                                     */
/* -------------------------------------------------------------------- */

/**
 * The bank's own template, filled in.
 *
 * The file the bank accepts is one sheet called Sheet1 with one header row and
 * four columns: PAYEE_NAME, ACCOUNT_NUMBER, AMOUNT, PAYMENT_TYPE. Nothing else
 * goes in it — no title row, no totals row, no extra sheet — because a transfer
 * file is read by a machine, not by a person. This builder mirrors the template
 * the owner was sent: the same header text, the same column order, the same
 * column widths, the account as a number and the amount with two decimals.
 */
export const ALEX_BANK_SHEET = 'Sheet1';
export const ALEX_BANK_HEADERS = ['PAYEE_NAME', 'ACCOUNT_NUMBER', 'AMOUNT', 'PAYMENT_TYPE'];
const ALEX_BANK_WIDTHS = [40.0859375, 18.6953125, 9.55078125, 14.9296875];

/** The style ids inside the sheet, matching the template's own cell formats. */
const BANK_STYLE = { text: 1, account: 2, amount: 3 };

export function buildAlexBankXlsx({ rows, paymentType = 'Salary' }) {
  const strings = [];
  const indexOf = new Map();
  let sharedCount = 0;

  const shared = (text) => {
    const value = String(text ?? '');
    if (!indexOf.has(value)) {
      indexOf.set(value, strings.length);
      strings.push(value);
    }
    return indexOf.get(value);
  };

  const textCell = (column, rowNumber, text, style) => {
    sharedCount += 1;
    return `<c r="${column}${rowNumber}" s="${style}" t="s"><v>${shared(text)}</v></c>`;
  };
  const numberCell = (column, rowNumber, value, style) =>
    `<c r="${column}${rowNumber}" s="${style}"><v>${value}</v></c>`;

  /** The bank's template holds the account as a number; anything that is not a
   *  plain number (letters, a leading zero) is written as text so no digit is
   *  lost on the way. */
  const accountCell = (rowNumber, account) => {
    const value = String(account ?? '').trim();
    if (/^[1-9]\d{0,14}$/.test(value)) return numberCell('B', rowNumber, value, BANK_STYLE.account);
    return textCell('B', rowNumber, value, BANK_STYLE.account);
  };

  const sheetRows = [];
  const headerRow = [
    textCell('A', 1, ALEX_BANK_HEADERS[0], BANK_STYLE.text),
    textCell('B', 1, ALEX_BANK_HEADERS[1], BANK_STYLE.account),
    textCell('C', 1, ALEX_BANK_HEADERS[2], BANK_STYLE.amount),
    textCell('D', 1, ALEX_BANK_HEADERS[3], BANK_STYLE.text),
  ].join('');
  sheetRows.push(`<row r="1" spans="1:4">${headerRow}</row>`);

  rows.forEach((row, index) => {
    const rowNumber = index + 2;
    const amount = Math.round(Number(row.amount || 0) * 100) / 100;
    sheetRows.push(
      `<row r="${rowNumber}" spans="1:4">${[
        textCell('A', rowNumber, row.payee, BANK_STYLE.text),
        accountCell(rowNumber, row.account),
        numberCell('C', rowNumber, amount, BANK_STYLE.amount),
        textCell('D', rowNumber, row.paymentType || paymentType, BANK_STYLE.text),
      ].join('')}</row>`,
    );
  });

  const lastRow = rows.length + 1;
  const cols = ALEX_BANK_WIDTHS
    .map((width, index) => `<col min="${index + 1}" max="${index + 1}" width="${width}" customWidth="1"/>`)
    .join('');

  const sheet = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<dimension ref="A1:D${lastRow}"/>
<sheetViews><sheetView workbookViewId="0"/></sheetViews>
<sheetFormatPr defaultRowHeight="15"/>
<cols>${cols}</cols>
<sheetData>${sheetRows.join('')}</sheetData>
<pageMargins left="0.7" right="0.7" top="0.75" bottom="0.75" header="0.3" footer="0.3"/>
</worksheet>`;

  const sharedStrings = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="${sharedCount}" uniqueCount="${strings.length}">${strings
    .map((value) => `<si><t xml:space="preserve">${escapeXml(value)}</t></si>`)
    .join('')}</sst>`;

  const styles = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<fonts count="1"><font><sz val="11"/><color theme="1"/><name val="Calibri"/><family val="2"/></font></fonts>
<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>
<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="4">
<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment horizontal="center"/></xf>
<xf numFmtId="1" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyAlignment="1"><alignment horizontal="center"/></xf>
<xf numFmtId="2" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyAlignment="1"><alignment horizontal="center"/></xf>
</cellXfs>
<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>`;

  const workbook = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
<sheets><sheet name="${ALEX_BANK_SHEET}" sheetId="1" r:id="rId1"/></sheets>
</workbook>`;

  const workbookRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/>
</Relationships>`;

  const rootRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`;

  const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
<Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/>
</Types>`;

  return writeZipEntries([
    { name: '[Content_Types].xml', data: contentTypes },
    { name: '_rels/.rels', data: rootRels },
    { name: 'xl/workbook.xml', data: workbook },
    { name: 'xl/_rels/workbook.xml.rels', data: workbookRels },
    { name: 'xl/styles.xml', data: styles },
    { name: 'xl/sharedStrings.xml', data: sharedStrings },
    { name: 'xl/worksheets/sheet1.xml', data: sheet },
  ]);
}
