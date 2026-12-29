import { normalizeAccount } from './bank.js';
import { openSheet, writeZipEntries } from './xlsx.js';

/**
 * The bank's own transfer sheet, kept as the bank gave it.
 *
 * The bank fixes who is on the sheet, how each name is written and in what order.
 * So the uploaded file itself is the monthly file: the names, the accounts, the
 * order and the format are never rebuilt, and only the amount cells are written.
 */

const HEADERS = { payee: 'PAYEE_NAME', account: 'ACCOUNT_NUMBER', amount: 'AMOUNT', type: 'PAYMENT_TYPE' };
export const MAX_TEMPLATE_BYTES = 500 * 1024;

/** An account cell as digits. Excel may store a long number as 1.52E+11. */
function accountDigits(value) {
  const text = String(value ?? '').trim();
  if (/^\d+(\.\d+)?e\+?\d+$/i.test(text) && Number.isSafeInteger(Number(text))) return String(Number(text));
  return normalizeAccount(text.replace(/\.0+$/, ''));
}

/** Reads and checks a template. Throws an Arabic sentence the owner can act on. */
export function readBankTemplate(buffer) {
  let book;
  try {
    book = openSheet(buffer);
  } catch {
    throw new Error('الملف مش مقروء. ارفع ملف البنك بصيغة xlsx');
  }
  const found = {};
  let headerRow = 0;
  for (const [ref, cell] of book.cells) {
    const [, column, row] = /^([A-Z]+)(\d+)$/.exec(ref);
    const title = String(cell.value).trim().toUpperCase().replace(/\s+/g, '_');
    const key = Object.keys(HEADERS).find((name) => HEADERS[name] === title);
    if (!key || found[key] || (headerRow && headerRow !== Number(row))) continue;
    headerRow = Number(row);
    found[key] = column;
  }
  const absent = Object.keys(HEADERS).filter((key) => !found[key]);
  if (absent.length) throw new Error(`الملف ناقص أعمدة: ${absent.map((key) => HEADERS[key]).join(' · ')}`);

  const last = Math.max(...[...book.cells.keys()].map((ref) => Number(ref.replace(/\D+/g, ''))));
  const people = [];
  const seen = new Map();
  for (let row = headerRow + 1; row <= last; row += 1) {
    const payee = String(book.cells.get(`${found.payee}${row}`)?.value ?? '').trim();
    const account = accountDigits(book.cells.get(`${found.account}${row}`)?.value);
    if (!payee && !account) continue;
    if (!payee) throw new Error(`صف ${row}: مفيش اسم`);
    if (!/^\d{6,24}$/.test(account)) throw new Error(`صف ${row}: رقم الحساب مش مظبوط`);
    if (seen.has(account)) throw new Error(`صف ${row}: رقم الحساب متكرر في صف ${seen.get(account)}`);
    if (book.cells.get(`${found.amount}${row}`)?.formula) throw new Error(`صف ${row}: عمود AMOUNT فيه معادلة، سيبه أرقام بس`);
    seen.set(account, row);
    people.push({ row, payee, account });
  }
  if (!people.length) throw new Error('الملف مفيش فيه أسماء');
  return { book, amountColumn: found.amount, people };
}

const columnNumber = (letters) => [...letters].reduce((sum, letter) => sum * 26 + letter.charCodeAt(0) - 64, 0);

/** The same file with this month's amounts: `amounts` maps an account to money, and the rest are zero. */
export function fillBankTemplate(buffer, amounts) {
  const { book, amountColumn, people } = readBankTemplate(buffer);
  let sheet = book.sheet;
  for (const person of people) {
    const ref = `${amountColumn}${person.row}`;
    const value = `<v>${Math.round(Number(amounts.get(person.account) || 0) * 100) / 100}</v>`;
    const cell = new RegExp(`<c\\b(?=[^>]*\\sr="${ref}")([^>]*?)(?:/>|>[\\s\\S]*?</c>)`);
    if (cell.test(sheet)) {
      sheet = sheet.replace(cell, (_, attributes) => `<c${attributes.replace(/\st="[^"]*"/, '')}>${value}</c>`);
      continue;
    }
    // The template left the amount out altogether: the cell goes in its place in the row.
    sheet = sheet.replace(new RegExp(`(<row\\b(?=[^>]*\\sr="${person.row}")[^>]*>)([\\s\\S]*?)(</row>)`), (_, open, inside, close) => {
      const after = [...inside.matchAll(/<c\b[^>]*\sr="([A-Z]+)\d+"/g)].find(
        (match) => columnNumber(match[1]) > columnNumber(amountColumn),
      );
      const at = after ? after.index : inside.length;
      return `${open}${inside.slice(0, at)}<c r="${ref}">${value}</c>${inside.slice(at)}${close}`;
    });
  }
  return writeZipEntries(
    [...book.files].map(([name, data]) => ({ name, data: name === book.sheetPath ? sheet : data })),
  );
}
