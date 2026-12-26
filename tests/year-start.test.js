/**
 * Yearly work: next-year balances, shift entitlements, and holidays.
 *
 * Run with: node tests/year-start.test.js
 */
import { openDatabase, all, get, run } from '../src/db.js';
import { seedDatabase } from '../src/seed.js';
import { runYearStart } from '../src/services/year-start.js';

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

const db = openDatabase(':memory:');
seedDatabase(db);

const nextYear = new Date().getFullYear() + 1;
const now = new Date(`${nextYear}-01-02T12:00:00`);

const stripped = all(
  db,
  `SELECT id FROM employees
   WHERE archived_at IS NULL AND employment_status <> 'terminated'
   ORDER BY id LIMIT 3`,
);
for (const employee of stripped) {
  run(db, 'DELETE FROM employee_shifts WHERE employee_id = ?', [employee.id]);
}

const regular = get(db, "SELECT id FROM leave_types WHERE key = 'regular'");
for (const shift of all(db, 'SELECT id FROM shifts')) {
  run(
    db,
    `INSERT INTO shift_leave_entitlements (shift_id, leave_type_id, year, entitled_days)
     VALUES (?, ?, ?, 21)
     ON CONFLICT(shift_id, leave_type_id, year) DO UPDATE SET entitled_days = 21`,
    [shift.id, regular.id, nextYear],
  );
}

function counts() {
  return {
    balances: get(db, 'SELECT COUNT(*) AS n FROM leave_balances WHERE year = ?', [nextYear]).n,
    holidays: get(db, 'SELECT COUNT(*) AS n FROM holidays WHERE holiday_date LIKE ?', [`${nextYear + 1}-%`]).n,
    entitlements: get(db, 'SELECT COUNT(*) AS n FROM shift_leave_entitlements WHERE year = ?', [nextYear]).n,
  };
}

runYearStart(db, now);

const without = all(
  db,
  `SELECT e.id FROM employees e
   WHERE e.archived_at IS NULL AND e.employment_status <> 'terminated'
     AND NOT EXISTS (
       SELECT 1 FROM leave_balances b WHERE b.employee_id = e.id AND b.year = ?
     )`,
  [nextYear],
);
check('every active employee has next year balances', without.length === 0, without);

const shiftEmployee = get(
  db,
  `SELECT e.id FROM employees e
   JOIN employee_shifts es ON es.employee_id = e.id
   WHERE e.archived_at IS NULL AND e.employment_status <> 'terminated'
   ORDER BY e.id LIMIT 1`,
);
const shiftRow = get(
  db,
  `SELECT entitled_days FROM leave_balances
   WHERE employee_id = ? AND leave_type_id = ? AND year = ?`,
  [shiftEmployee.id, regular.id, nextYear],
);
check('shift employees get the shift entitlement', shiftRow.entitled_days === 21, shiftRow);

const holidays = all(db, 'SELECT id FROM holidays WHERE holiday_date LIKE ?', [`${nextYear + 1}-%`]);
check('holidays for the year after are added', holidays.length === 7, { count: holidays.length });

const after = counts();
const doomed = get(db, 'SELECT id, holiday_date FROM holidays WHERE holiday_date LIKE ? ORDER BY id LIMIT 1', [
  `${nextYear + 1}-%`,
]);
run(db, 'DELETE FROM holidays WHERE id = ?', [doomed.id]);

const second = runYearStart(db, now);
check('a second run does nothing', second.ran === false && JSON.stringify(counts()) === JSON.stringify({
  ...after,
  holidays: after.holidays - 1,
}), { second, counts: counts(), after });

const stillDeleted = !get(db, 'SELECT id FROM holidays WHERE holiday_date = ?', [doomed.holiday_date]);
check('a deleted holiday stays deleted', stillDeleted, doomed);

db.close();

console.log('');
console.log(`Result: ${passed} passed, ${failed} failed`);
if (failed) process.exitCode = 1;
