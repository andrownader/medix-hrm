/**
 * Bundled files can be provided in memory, and a payslip built from them matches disk.
 *
 * Run with: node tests/files.test.js
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { provideFiles, readBundled } from '../src/files.js';
import { buildPayslipsPdf } from '../src/payslip-pdf.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const NAMES = [
  'assets/pdf/IBMPlexSansArabic-Regular.map.json',
  'assets/pdf/IBMPlexSansArabic-Regular.ttf',
  'public/assets/logo-print.png',
  'public/templates/employee-import.xlsx',
];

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

const diskTemplate = fs.readFileSync(path.join(ROOT, 'public/templates/employee-import.xlsx'));
const fake = Buffer.from('provided-template');
provideFiles({ 'public/templates/employee-import.xlsx': fake });
const provided = readBundled('public/templates/employee-import.xlsx');
check(
  'a provided name is returned instead of the disk file',
  Buffer.isBuffer(provided) && provided.equals(fake) && !provided.equals(diskTemplate),
);

provideFiles({});
const sample = {
  employeeCode: 'EMP-0001',
  employeeName: 'اختبار',
  periodMonth: 11,
  periodYear: 2026,
  netAmount: 1000,
  grossAmount: 1000,
  deductions: [],
  incentives: [],
};
const generatedAt = '2026-11-30T12:00:00.000Z';
const fromDisk = buildPayslipsPdf([sample], { printedBy: 'اختبار', generatedAt });

const map = {};
for (const name of NAMES) map[name] = fs.readFileSync(path.join(ROOT, name));
provideFiles(map);
const fromMemory = buildPayslipsPdf([sample], { printedBy: 'اختبار', generatedAt });
check('a payslip from provided files is byte-identical to disk', fromDisk.equals(fromMemory), {
  disk: fromDisk.length,
  memory: fromMemory.length,
});

console.log('');
console.log(`Result: ${passed} passed, ${failed} failed`);
if (failed) process.exitCode = 1;
