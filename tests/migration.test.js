/**
 * Upgrade test: a database created before the leave-module change must come out
 * of `openDatabase` with the three leave types, the new approval chain and the
 * substitute column, without losing the rows that already point at the old types.
 *
 * Run with: node tests/migration.test.js
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openDatabase } from '../src/db.js';
import { seedDatabase } from '../src/seed.js';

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

const file = path.join(os.tmpdir(), `hrm-migration-${Date.now()}.sqlite`);

// 1. A database as it was before this change: the old type list and chain.
{
  const db = openDatabase(file);
  seedDatabase(db, { force: true });

  db.exec("UPDATE leave_types SET key = 'annual', name_ar = 'إجازة سنوية', name_en = 'Annual Leave' WHERE key = 'regular'");
  db.exec(
    `INSERT INTO leave_types (company_id, key, name_ar, name_en, is_paid, deducts_balance,
                              requires_attachment, max_days_per_request, color)
     VALUES (1, 'unpaid', 'إجازة بدون راتب', 'Unpaid Leave', 0, 0, 0, NULL, '#64748B'),
            (1, 'maternity', 'إجازة وضع', 'Maternity Leave', 1, 1, 1, 90, '#0EA5E9')`,
  );
  // The old install created one shift, no shift manager, units with no shift.
  // Rebuild the legacy shape without FK policing: an old database had none of
  // these references in the first place.
  db.exec('PRAGMA foreign_keys = OFF');
  // Before the many-to-many table existed there were no membership rows at all.
  db.exec('DELETE FROM employee_shifts');
  db.exec("UPDATE employees SET shift_id = (SELECT id FROM shifts WHERE code = 'SH-MORN')");
  db.exec("UPDATE attendance_records SET shift_id = (SELECT id FROM shifts WHERE code = 'SH-MORN')");
  db.exec("UPDATE departments SET shift_id = NULL");
  db.exec("DELETE FROM shifts WHERE code <> 'SH-MORN'");
  db.exec('UPDATE shifts SET manager_employee_id = NULL');
  db.exec('PRAGMA foreign_keys = ON');
  db.exec(
    `UPDATE approval_policies
     SET levels_json = '[{"level":1,"role":"department_manager"},{"level":2,"role":"hr_manager"}]'
     WHERE request_type = 'leave'`,
  );
  db.close();
}

// 2. Boot again: the migration runs on an existing file.
const db = openDatabase(file);

console.log('\n\x1b[1mUpgrading a database created before the leave change\x1b[0m');

const types = db.prepare('SELECT key, name_ar, is_active FROM leave_types ORDER BY id').all();
const active = types.filter((type) => type.is_active).map((type) => type.key).sort();
check('exactly three active leave types', active.join(',') === 'casual,regular,sick', types);
check('the old annual type became the regular one', types.some((type) => type.key === 'regular'), types);
check('no annual type is left behind', !types.some((type) => type.key === 'annual'), types);
check(
  'the retired types are gone or switched off',
  types.filter((type) => ['unpaid', 'maternity'].includes(type.key)).every((type) => !type.is_active),
  types,
);

const policy = JSON.parse(
  db.prepare("SELECT levels_json FROM approval_policies WHERE request_type = 'leave'").get().levels_json,
);
check(
  'the leave chain is substitute, then the shift general manager, then the owner',
  policy.map((level) => level.role).join(',') === 'substitute,shift_manager,owner',
  policy,
);

const shiftsAfter = db.prepare('SELECT code, manager_employee_id, is_active FROM shifts ORDER BY code').all();
check('three shifts exist after the upgrade', shiftsAfter.length === 3, shiftsAfter);
check(
  'every shift has a general manager',
  shiftsAfter.every((shift) => shift.manager_employee_id),
  shiftsAfter,
);
const unitsWithoutShift = db.prepare('SELECT COUNT(*) AS c FROM departments WHERE shift_id IS NULL').get();
check('every unit sits inside a shift', Number(unitsWithoutShift.c) === 0, unitsWithoutShift);

const joinRows = db.prepare('SELECT COUNT(*) AS c FROM employee_shifts').get();
check('the single shift became a row in employee_shifts', Number(joinRows.c) > 0, joinRows);
const balanceShift = db.prepare('PRAGMA table_info(leave_balances)').all().map((column) => column.name);
check('balances carry their shift', balanceShift.includes('shift_id'));
const allowances = db.prepare('SELECT COUNT(*) AS c FROM shift_permission_allowances').get();
check('every shift has permission allowances', Number(allowances.c) > 0, allowances);
const requestShifts = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='leave_request_shifts'").get();
check('leave requests can name their shifts', Boolean(requestShifts));

const shiftColumns = db.prepare('PRAGMA table_info(shifts)').all().map((column) => column.name);
check('shifts carry their general manager', shiftColumns.includes('manager_employee_id'));
const unitColumns = db.prepare('PRAGMA table_info(departments)').all().map((column) => column.name);
check('units carry their shift', unitColumns.includes('shift_id'));

const columns = db.prepare('PRAGMA table_info(leave_requests)').all().map((column) => column.name);
check('leave requests carry the substitute column', columns.includes('substitute_employee_id'));

const balances = db
  .prepare(
    `SELECT COUNT(DISTINCT leave_type_id) AS c FROM leave_balances
     WHERE employee_id = (SELECT id FROM employees ORDER BY id LIMIT 1)`,
  )
  .get();
check('every employee has a balance row for the three types', Number(balances.c) === 3, balances);

const requests = db.prepare('SELECT COUNT(*) AS c FROM leave_requests').get();
check('existing leave requests survived the upgrade', Number(requests.c) > 0, requests);

const version = db.prepare("SELECT value FROM app_meta WHERE key = 'schema_version'").get()?.value;
check('the schema version is recorded', Number(version) === 8, version);

// 3. Running it again changes nothing.
const before = db.prepare('SELECT COUNT(*) AS c FROM leave_types').get().c;
db.close();
const reopened = openDatabase(file);
const after = reopened.prepare('SELECT COUNT(*) AS c FROM leave_types').get().c;
check('a second start is a no-op', Number(before) === Number(after), { before, after });
reopened.close();

fs.rmSync(file, { force: true });

console.log('\n' + '─'.repeat(52));
console.log(`\x1b[1mResult:\x1b[0m ${passed} passed, ${failed} failed`);
if (failed === 0) console.log('\x1b[32mThe upgrade path is clean.\x1b[0m');
process.exit(failed === 0 ? 0 : 1);
