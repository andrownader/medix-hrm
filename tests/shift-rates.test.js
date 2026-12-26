/**
 * One price per shift, priced day by day.
 *
 * The owner's model: each shift has its own price for each person, and a person
 * can work more than one shift in a month. These checks run against a copy of
 * the demo database, so they exercise the real schema and the real migration.
 *
 * Run with: node tests/shift-rates.test.js
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import {
  assignedShiftId,
  computePayFromDays,
  dayPricing,
  setShiftRate,
  shiftLengthHours,
  shiftRatesFor,
} from '../src/payroll.js';
import { previewRows } from '../src/imports.js';
import { ensureMultiShiftAttendance, applyMigrations } from '../src/migrations.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const WORK = path.join(ROOT, 'data', 'test-shift-rates.sqlite');

let passed = 0;
let failed = 0;
function check(name, condition, detail) {
  if (condition) {
    passed += 1;
    console.log(`  \x1b[32m✓\x1b[0m ${name}`);
  } else {
    failed += 1;
    console.log(`  \x1b[31m✗\x1b[0m ${name}${detail ? ` — ${JSON.stringify(detail)}` : ''}`);
  }
}
const near = (a, b) => Math.abs(Number(a || 0) - Number(b || 0)) < 0.011;

// A leftover write-ahead file from an earlier run would be replayed over the
// fresh copy and quietly bring the old run's migrated schema with it.
for (const suffix of ['', '-wal', '-shm']) {
  if (fs.existsSync(WORK + suffix)) fs.rmSync(WORK + suffix);
}
fs.copyFileSync(path.join(ROOT, 'data', 'demo.backup.sqlite'), WORK);
const db = new DatabaseSync(WORK);
db.exec('PRAGMA foreign_keys = OFF');
// The demo copy predates the price table; create it exactly as the schema does,
// which is what the server's schema step does on an existing database.
const schemaSql = fs.readFileSync(path.join(ROOT, 'src', 'schema.sql'), 'utf8');
for (const chunk of schemaSql.split(/;\s*(?:\r?\n|$)/)) {
  if (/employee_shift_rates/.test(chunk) && /CREATE/i.test(chunk)) db.exec(`${chunk};`);
}

// The demo copy still has the old one-record-per-day table; run the real
// migration so these checks exercise the shape the server will ship.
const rowsBefore = db.prepare('SELECT COUNT(*) AS c FROM attendance_records').get().c;
const rebuilt = ensureMultiShiftAttendance(db);
const attendanceSql = db
  .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'attendance_records'")
  .get().sql;
const rowsAfter = db.prepare('SELECT COUNT(*) AS c FROM attendance_records').get().c;
check('the day table is rebuilt to allow a shift per record', rebuilt === 1, rebuilt);
check('the key is now employee + date + shift', /UNIQUE\s*\(\s*employee_id\s*,\s*work_date\s*,\s*shift_id\s*\)/i.test(attendanceSql), attendanceSql);
check('no attendance row is lost in the rebuild', rowsBefore === rowsAfter, { rowsBefore, rowsAfter });

// The copy is an old database: run the server's own migrations over it, so the
// columns the current payroll reads (a substitute day off, for one) exist here
// exactly as they do on a real install.
const migrated = applyMigrations(db);
check('the server migrations run over the copy without error', migrated !== undefined);

const company = db.prepare('SELECT id FROM companies ORDER BY id LIMIT 1').get();
const shifts = db.prepare('SELECT id, code, name_ar, start_time FROM shifts WHERE company_id = ? ORDER BY start_time, id').all(company.id);
check('the demo has at least two shifts to price', shifts.length >= 2, shifts);

// --- the migration's backfill, run the way the server runs it -------------
const employee = db.prepare("SELECT * FROM employees WHERE archived_at IS NULL ORDER BY id LIMIT 1").get();
const assigned = employee.shift_id || shifts[0].id;
db.prepare('UPDATE employees SET shift_rate = ?, shift_id = ? WHERE id = ?').run(1000, assigned, employee.id);
db.prepare('DELETE FROM employee_shift_rates WHERE employee_id = ?').run(employee.id);
const backfill = db.prepare(
  `INSERT OR IGNORE INTO employee_shift_rates (employee_id, shift_id, rate)
   SELECT id, COALESCE(shift_id, ?), shift_rate FROM employees WHERE shift_rate IS NOT NULL`,
).run(assigned);
check('a legacy single price is copied onto the assigned shift', Number(backfill.changes) >= 1, backfill);
const rates = shiftRatesFor(db, employee.id);
check('the copied price is the legacy number', near(rates.get(Number(assigned)), 1000), [...rates]);

// --- one price per shift ---------------------------------------------------
const other = shifts.find((shift) => shift.id !== Number(assigned));
setShiftRate(db, employee.id, other.id, 700);
// A price only counts for a shift the employee is actually on (the ticked ones).
db.prepare('INSERT OR IGNORE INTO employee_shifts (employee_id, shift_id, is_primary) VALUES (?, ?, 1)').run(employee.id, assigned);
db.prepare('INSERT OR IGNORE INTO employee_shifts (employee_id, shift_id, is_primary) VALUES (?, ?, 0)').run(employee.id, other.id);
const rates2 = shiftRatesFor(db, employee.id);
check('a second shift keeps its own price', near(rates2.get(Number(other.id)), 700) && near(rates2.get(Number(assigned)), 1000), [...rates2]);

// --- day by day pricing ----------------------------------------------------
const fresh = db.prepare('SELECT * FROM employees WHERE id = ?').get(employee.id);
const FROM = '2027-03-01';
const TO = '2027-03-31';
db.prepare('DELETE FROM attendance_records WHERE employee_id = ? AND work_date BETWEEN ? AND ?').run(employee.id, FROM, TO);
const insertDay = db.prepare(
  `INSERT INTO attendance_records (employee_id, work_date, shift_id, status, check_in_at, late_minutes, overtime_minutes)
   VALUES (?, ?, ?, ?, ?, ?, ?)`,
);
insertDay.run(employee.id, '2027-03-01', assigned, 'present', '2027-03-01T06:00:00.000Z', 0, 0);
insertDay.run(employee.id, '2027-03-02', other.id, 'present', '2027-03-02T13:00:00.000Z', 0, 0);
insertDay.run(employee.id, '2027-03-03', null, 'present', '2027-03-03T06:00:00.000Z', 0, 0);

const pricing = dayPricing(db, fresh, FROM, TO);
check('three days are read', pricing.counts.scheduled === 3 && pricing.counts.attended === 3, pricing.counts);
check('no day is unpriced', pricing.missing.length === 0, pricing.missing);
const pay = computePayFromDays({ payBasis: 'per_shift', pricing, monthlySalary: null });
check('each day is priced at its own shift: 1000 + 700 + 1000', near(pay.gross, 2700), pay.breakdown.shiftBreakdown);
check('the breakdown is split by shift', pay.breakdown.shiftBreakdown.length === 2, pay.breakdown.shiftBreakdown);

// --- two shifts on the same day -------------------------------------------
const twin = db.prepare('SELECT * FROM employees WHERE id = ?').get(employee.id);
db.prepare('DELETE FROM attendance_records WHERE employee_id = ? AND work_date = ?').run(employee.id, '2027-04-10');
db.prepare(
  `INSERT INTO attendance_records (employee_id, work_date, shift_id, status, check_in_at, check_out_at, late_minutes)
   VALUES (?, ?, ?, 'present', '2027-04-10T06:00:00.000Z', '2027-04-10T14:00:00.000Z', 0)`,
).run(employee.id, '2027-04-10', assigned);
db.prepare(
  `INSERT INTO attendance_records (employee_id, work_date, shift_id, status, check_in_at, check_out_at, late_minutes)
   VALUES (?, ?, ?, 'present', '2027-04-10T15:00:00.000Z', '2027-04-10T23:00:00.000Z', 60)`,
).run(employee.id, '2027-04-10', other.id);
const pricingTwin = dayPricing(db, twin, '2027-04-10', '2027-04-10');
const payTwin = computePayFromDays({ payBasis: 'per_shift', pricing: pricingTwin, monthlySalary: null });
check('two shifts on one day are two paid days', pricingTwin.counts.attended === 2, pricingTwin.counts);
check('each shift is paid at its own price', near(payTwin.gross, 1700), payTwin.gross);
// One late hour at double the hourly of THAT shift, whatever the shift length is.
const otherHours = shiftLengthHours(db.prepare('SELECT * FROM shifts WHERE id = ?').get(other.id));
check(
  'lateness on the second shift uses that shift\'s hourly',
  near(payTwin.breakdown.latenessDeduction, (700 / otherHours) * 2),
  { got: payTwin.breakdown.latenessDeduction, expected: (700 / otherHours) * 2, hours: otherHours },
);
// one absent record on a two-shift day is still one absence
db.prepare(
  `INSERT INTO attendance_records (employee_id, work_date, shift_id, status) VALUES (?, ?, ?, 'absent')`,
).run(employee.id, '2027-04-11', other.id);
db.prepare(
  `INSERT INTO attendance_records (employee_id, work_date, shift_id, status, check_in_at) VALUES (?, ?, ?, 'present', ?)`,
).run(employee.id, '2027-04-11', assigned, '2027-04-11T06:00:00.000Z');
const pricingAbsent = dayPricing(db, twin, '2027-04-11', '2027-04-11');
const payAbsent = computePayFromDays({ payBasis: 'per_shift', pricing: pricingAbsent, monthlySalary: null });
check('one absence stays one absence on a two-shift day', pricingAbsent.counts.absent === 1, pricingAbsent.counts);
check('the absence costs three times that shift\'s price', near(payAbsent.breakdown.absenceDeduction, 2100), payAbsent.breakdown.absenceDeduction);

// --- unticking a shift keeps its price but stops it counting --------------
const third = shifts.find((shift) => ![Number(assigned), Number(other.id)].includes(Number(shift.id)));
if (third) {
  setShiftRate(db, employee.id, third.id, 999);
  db.prepare('DELETE FROM employee_shifts WHERE employee_id = ? AND shift_id = ?').run(employee.id, third.id);
  db.prepare('DELETE FROM attendance_records WHERE employee_id = ? AND work_date = ?').run(employee.id, '2027-07-01');
  db.prepare(
    `INSERT INTO attendance_records (employee_id, work_date, shift_id, status, check_in_at)
     VALUES (?, ?, ?, 'present', '2027-07-01T06:00:00.000Z')`,
  ).run(employee.id, '2027-07-01', third.id);
  const unticked = dayPricing(db, db.prepare('SELECT * FROM employees WHERE id = ?').get(employee.id), '2027-07-01', '2027-07-01');
  const untickedPay = computePayFromDays({ payBasis: 'per_shift', pricing: unticked, monthlySalary: null });
  check('an unticked shift keeps its stored price', shiftRatesFor(db, employee.id).get(Number(third.id)) === 999, [...shiftRatesFor(db, employee.id)]);
  check('but payroll stops using it and flags the day', unticked.missing.length === 1 && near(untickedPay.gross, 0), unticked.missing);
}

// --- a day with no price for its shift is flagged, never guessed -----------
insertDay.run(employee.id, '2027-03-04', shifts.find((s) => s.id !== Number(assigned) && s.id !== Number(other.id))?.id ?? 999999, 'present', '2027-03-04T06:00:00.000Z', 0, 0);
const pricing3 = dayPricing(db, fresh, FROM, TO);
const pay3 = computePayFromDays({ payBasis: 'per_shift', pricing: pricing3, monthlySalary: null });
check('an unpriced day is reported', pricing3.missing.length >= 1, pricing3.missing);
check('the line is flagged missingRate', pay3.breakdown.missingRate === true, pay3.breakdown.missingRate);
check('the unpriced day adds no money', near(pay3.gross, 2700), pay3.gross);

// --- lateness uses the hourly of that day's shift ---------------------------
db.prepare('UPDATE attendance_records SET late_minutes = 60 WHERE employee_id = ? AND work_date = ?').run(employee.id, '2027-03-02');
const pricing4 = dayPricing(db, fresh, FROM, TO);
const pay4 = computePayFromDays({ payBasis: 'per_shift', pricing: pricing4, monthlySalary: null });
// one late hour at double the hourly of the shift that day actually carried
const otherRow = db.prepare('SELECT * FROM shifts WHERE id = ?').get(other.id);
const expectedLate = (700 / shiftLengthHours(otherRow)) * 2;
check(
  'lateness is priced from that day\'s shift rate',
  near(pay4.breakdown.latenessDeduction, expectedLate),
  { got: pay4.breakdown.latenessDeduction, expected: expectedLate, hours: shiftLengthHours(otherRow) },
);

// --- absence uses the shift the day was scheduled on ----------------------
db.prepare(
  `INSERT INTO attendance_records (employee_id, work_date, shift_id, status) VALUES (?, ?, ?, 'absent')`,
).run(employee.id, '2027-03-05', other.id);
const pricing5 = dayPricing(db, fresh, FROM, TO);
const pay5 = computePayFromDays({ payBasis: 'per_shift', pricing: pricing5, monthlySalary: null });
check('absence costs three times that shift\'s price', near(pay5.breakdown.absenceDeduction, 2100), pay5.breakdown.absenceDeduction);

// --- the monthly basis -----------------------------------------------------
const monthlyTyped = computePayFromDays({ payBasis: 'monthly', pricing: pricing5, monthlySalary: 9000 });
check('a typed monthly salary is the gross', near(monthlyTyped.gross, 9000), monthlyTyped.gross);
const monthlyDerived = computePayFromDays({ payBasis: 'monthly', pricing: pricing5, monthlySalary: null });
check('an empty monthly salary derives from the assigned shift price x 30', near(monthlyDerived.gross, 30000), monthlyDerived.breakdown);

// --- a person with no price anywhere is flagged, not zeroed silently ------
const unpriced = db.prepare('SELECT * FROM employees WHERE archived_at IS NULL AND id <> ? ORDER BY id LIMIT 1').get(employee.id);
db.prepare('DELETE FROM employee_shift_rates WHERE employee_id = ?').run(unpriced.id);
db.prepare('UPDATE employees SET shift_rate = NULL WHERE id = ?').run(unpriced.id);
db.prepare('DELETE FROM attendance_records WHERE employee_id = ? AND work_date BETWEEN ? AND ?').run(unpriced.id, FROM, TO);
insertDay.run(unpriced.id, '2027-03-01', unpriced.shift_id || assigned, 'present', '2027-03-01T06:00:00.000Z', 0, 0);
const pricing6 = dayPricing(db, db.prepare('SELECT * FROM employees WHERE id = ?').get(unpriced.id), FROM, TO);
const pay6 = computePayFromDays({ payBasis: 'per_shift', pricing: pricing6, monthlySalary: null });
check('an employee with no price at all is flagged', pay6.breakdown.missingRate === true && near(pay6.gross, 0), pay6.breakdown);

// --- the import sheet: one price column per shift -------------------------
const base = {
  employee_code: 'EMP-9901',
  first_name_ar: 'اختبار', last_name_ar: 'أسعار', first_name_en: 'Rate', last_name_en: 'Test',
  email: 'rate.test@nilelabs.local', branch_code: db.prepare('SELECT code FROM branches WHERE company_id = ? ORDER BY id LIMIT 1').get(company.id).code,
  department_code: db.prepare('SELECT code FROM departments WHERE company_id = ? ORDER BY id LIMIT 1').get(company.id).code,
  hire_date: '2027-01-01', employment_status: 'active', contract_type: 'full_time', pay_basis: 'per_shift',
  shift_code: shifts[0].code, line: 3,
};
const labelA = `سعر شفت A`;
const labelB = `سعر شفت B`;
const preview = previewRows(db, company.id, [
  { ...base, shiftPrices: [{ label: labelA, value: '350' }, { label: labelB, value: '420' }] },
  { ...base, employee_code: 'EMP-9902', email: 'rate2@nilelabs.local', shift_rate: '300' },
]);
check('a row with per-shift prices previews clean', preview.rows[0].status === 'new', preview.rows[0].errors);
check('the prices land on the two named shifts', Object.keys(preview.rows[0].record.shift_rates || {}).length === 2, preview.rows[0].record.shift_rates);
check('an old file with one price still previews clean', preview.rows[1].status === 'new', preview.rows[1].errors);
check('the old column is kept as the single price', preview.rows[1].record.shift_rate === 300, preview.rows[1].record);

db.close();
fs.rmSync(WORK, { force: true });
console.log(`\nResult: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
