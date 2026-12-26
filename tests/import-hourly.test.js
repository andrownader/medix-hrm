/**
 * The import sheet and the importer agree about every column.
 *
 * The template is a file the owner fills by hand, so it is the contract: a
 * column the importer reads but the template does not offer is a column he
 * cannot fill, and a column the template offers that the importer ignores is
 * work he did for nothing. This checks the shipped template against COLUMNS,
 * then runs a filled hourly row through the real preview on a copy of the demo
 * database.
 *
 * Run with: node tests/import-hourly.test.js
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { COLUMNS, previewRows, rowsFromWorkbook } from '../src/imports.js';
import { readSheet } from '../src/xlsx.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const TEMPLATE = path.join(ROOT, 'public', 'templates', 'employee-import.xlsx');
const WORK = path.join(ROOT, 'data', 'test-import-hourly.sqlite');

let passed = 0;
let failed = 0;
function check(name, condition, detail) {
  if (condition) {
    passed += 1;
    console.log(`  \x1b[32m✓\x1b[0m ${name}`);
  } else {
    failed += 1;
    console.log(`  \x1b[31m✗\x1b[0m ${name}${detail ? ` — ${JSON.stringify(detail).slice(0, 400)}` : ''}`);
  }
}

// --- the shipped template carries every column the importer reads ----------
const template = fs.readFileSync(TEMPLATE);
const sheet = readSheet(template);
const header = (sheet.find((row) => row.some((cell) => String(cell).trim() === 'كود الموظف')) || []).map((cell) => String(cell).trim());
check('the template has the header row the importer looks for', header.length > 0, header.slice(0, 3));

// «قيمة الشفت» is the single old price column: the template offers one column
// per shift instead («سعر شفت A» …), which the importer reads as prices for the
// shifts they name. Every other column must be on the sheet by its own name.
const BY_PRICE_COLUMNS = ['قيمة الشفت'];
const missing = COLUMNS
  .filter(([label]) => !BY_PRICE_COLUMNS.includes(label))
  .filter(([label]) => !header.includes(label))
  .map(([label]) => label);
check('every column the importer reads is offered by the template', missing.length === 0, missing);
check('the template offers سعر الساعة', header.includes('سعر الساعة'), header.slice(-4));
check('and البنك and رقم الحساب', header.includes('البنك') && header.includes('رقم الحساب'), header.slice(-4));
const payBasisAt = header.indexOf('أساس الأجر');
const hint = String((sheet[1] || [])[payBasisAt] || '');
check('the pay-basis hint names the third value', /hourly/.test(hint), hint);
check('a blank template has no data rows', rowsFromWorkbook(template).length === 0);

// --- a filled hourly row previews cleanly ---------------------------------
for (const suffix of ['', '-wal', '-shm']) {
  if (fs.existsSync(WORK + suffix)) fs.rmSync(WORK + suffix);
}
fs.copyFileSync(path.join(ROOT, 'data', 'demo.backup.sqlite'), WORK);
const db = new DatabaseSync(WORK);
const company = db.prepare('SELECT id FROM companies ORDER BY id LIMIT 1').get();
const branch = db.prepare('SELECT code FROM branches WHERE company_id = ? ORDER BY id LIMIT 1').get(company.id);
const department = db.prepare('SELECT code FROM departments WHERE company_id = ? ORDER BY id LIMIT 1').get(company.id);
const existingCode = db.prepare('SELECT employee_code FROM employees WHERE archived_at IS NULL ORDER BY id LIMIT 1').get().employee_code;

const base = {
  employee_code: 'EMP-9501',
  first_name_ar: 'طبيب', last_name_ar: 'بالساعة', first_name_en: 'Hourly', last_name_en: 'Doctor',
  email: 'hourly.import@nilelabs.local', branch_code: branch.code, department_code: department.code,
  hire_date: '2027-01-01', employment_status: 'active', contract_type: 'full_time', line: 3,
};

const preview = previewRows(db, company.id, [
  { ...base, pay_basis: 'hourly', hourly_rate: '150' },
  { ...base, employee_code: 'EMP-9502', email: 'hourly2@nilelabs.local', pay_basis: 'hourly' },
  { ...base, employee_code: 'EMP-9503', email: 'hourly3@nilelabs.local', pay_basis: 'hourly', hourly_rate: '150', monthly_salary: '9000' },
  { ...base, employee_code: 'EMP-9501', email: 'dup@nilelabs.local', pay_basis: 'hourly', hourly_rate: '150' },
  { ...base, employee_code: existingCode, email: 'existing.row@nilelabs.local', pay_basis: 'hourly', hourly_rate: '150' },
]);

const [priced, unpriced, mixed, duplicate, existing] = preview.rows;
check('an hourly row with a rate previews clean', priced.status === 'new', priced.errors);
check('and carries the price of the hour', Number(priced.record.hourly_rate) === 150, priced.record.hourly_rate);
check('the basis is stored as hourly', priced.record.pay_basis === 'hourly', priced.record.pay_basis);
check('an hourly row with no rate is an error, not a zero-pay employee', unpriced.status === 'error' && unpriced.errors.some((e) => e.includes('سعر الساعة')), unpriced.errors);
check('a monthly salary on an hourly row is a warning', mixed.status === 'new' && mixed.warnings.some((w) => w.includes('الراتب الشهري')), mixed.warnings);
check('the same code twice in the file is an error', duplicate.status === 'error' && duplicate.errors.some((e) => e.includes('مكرر')), duplicate.errors);
check('a code that already exists is not a new record', existing.status === 'existing', existing.status);

// --- a blank employee code is filled in, in order ------------------------
const highest = db.prepare("SELECT employee_code FROM employees WHERE employee_code LIKE 'EMP-%' ORDER BY id").all()
  .map((row) => Number((/^EMP-(\d+)$/.exec(row.employee_code) || [])[1] || 0))
  .reduce((max, value) => Math.max(max, value), 0);
const coded = previewRows(db, company.id, [
  { ...base, employee_code: '', email: 'auto1@nilelabs.local', pay_basis: 'monthly', monthly_salary: '9000', hourly_rate: '', line: 10 },
  { ...base, employee_code: '', email: 'auto2@nilelabs.local', pay_basis: 'monthly', monthly_salary: '9000', hourly_rate: '', line: 11 },
  { ...base, employee_code: 'EMP-7777', email: 'auto3@nilelabs.local', pay_basis: 'monthly', monthly_salary: '9000', hourly_rate: '', line: 12 },
  { ...base, employee_code: 'EMP-7777', email: 'auto4@nilelabs.local', pay_basis: 'monthly', monthly_salary: '9000', hourly_rate: '', line: 13 },
]);
const [first, second, typed, duplicateTyped] = coded.rows;
check('a row with no code is accepted', first.status === 'new', first.errors);
check('and gets the next free EMP number', first.code === `EMP-${String(highest + 1).padStart(4, '0')}`, { code: first.code, highest });
check('the next row takes the one after it', Number(second.code.slice(4)) === Number(first.code.slice(4)) + 1, [first.code, second.code]);
check('the preview says the code was made for him', first.codeGenerated === true, first.codeGenerated);
check('a code he typed is kept as typed', typed.code === 'EMP-7777' && typed.codeGenerated === false, { code: typed.code, generated: typed.codeGenerated });
check('the same typed code twice is still an error', duplicateTyped.status === 'error' && duplicateTyped.errors.some((e) => e.includes('مكرر')), duplicateTyped.errors);

db.close();
fs.rmSync(WORK, { force: true });
console.log(`\nResult: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
