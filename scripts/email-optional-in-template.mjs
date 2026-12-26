/**
 * The import sheet stops requiring an email.
 *
 * People sign in with a username, so a row without an address still makes a
 * person and a working login. The hint under the email column says so instead of
 * claiming the column is required. Running it twice changes nothing.
 *
 * Run with: node scripts/email-optional-in-template.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readZipEntries, writeZipEntries } from '../src/xlsx.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const TEMPLATE = path.join(__dirname, '..', 'public', 'templates', 'employee-import.xlsx');

const BEFORE = 'مطلوب · فريد، لا يتكرر. مثال: name@nilelabs.local';
const AFTER = 'اختياري · فريد لو موجود. من غيره الدخول باسم المستخدم';

function xmlText(value) {
  return String(value).replace(/[^\x20-\x7e]/g, (char) => `&#${char.codePointAt(0)};`)
    .replace(/&(?!#)/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

const entries = readZipEntries(fs.readFileSync(TEMPLATE));
const sheet = entries.get('xl/worksheets/sheet1.xml').toString('utf8');
if (!sheet.includes(`<t>${xmlText(BEFORE)}</t>`)) {
  console.log('the email hint already says it is optional — nothing to do');
  process.exit(0);
}
entries.set(
  'xl/worksheets/sheet1.xml',
  Buffer.from(sheet.replace(`<t>${xmlText(BEFORE)}</t>`, `<t>${xmlText(AFTER)}</t>`), 'utf8'),
);
fs.writeFileSync(TEMPLATE, writeZipEntries([...entries].map(([name, data]) => ({ name, data }))));
console.log('template: email marked optional');
