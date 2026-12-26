/**
 * The Durable Object timer: balances, a failing notification step, no reject.
 *
 * Run with: node tests/cloud-tick.test.js
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDatabase, get, run } from '../src/db.js';
import { seedDatabase } from '../src/seed.js';
import { exportDatabase, importDatabase } from '../src/portable.js';
import { createSqliteAdapter } from '../cloudflare/sqlite-adapter.js';
import { fakeStorage } from './helpers/fake-storage.js';
import { runTick } from '../cloudflare/tick.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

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

const source = openDatabase(':memory:');
seedDatabase(source);
const dump = exportDatabase(source);
source.close();

const db = createSqliteAdapter(fakeStorage());
db.exec(fs.readFileSync(path.join(ROOT, 'cloudflare', 'schema.sql'), 'utf8'));
importDatabase(db, dump);

const branch = get(db, 'SELECT id FROM branches ORDER BY id LIMIT 1');
const department = get(db, 'SELECT id, shift_id FROM departments ORDER BY id LIMIT 1');
const shift = get(db, 'SELECT id FROM shifts ORDER BY id LIMIT 1');
run(
  db,
  `INSERT INTO employees (company_id, employee_code, first_name_ar, last_name_ar, first_name_en, last_name_en,
     branch_id, department_id, hire_date, employment_status)
   VALUES (1, 'EMP-TICK', 'موظف', 'مؤقت', 'Tick', 'Employee', ?, ?, '2026-01-01', 'active')`,
  [branch.id, department.id],
);
const employee = get(db, "SELECT id FROM employees WHERE employee_code = 'EMP-TICK'");
run(db, 'INSERT INTO employee_shifts (employee_id, shift_id, is_primary) VALUES (?, ?, 1)', [employee.id, shift.id]);

const originalPrepare = db.prepare.bind(db);
db.prepare = (sql) => {
  if (String(sql).includes('FROM approval_steps')) throw new Error('notification step failed');
  return originalPrepare(sql);
};

const before = get(db, 'SELECT COUNT(*) AS n FROM leave_balances WHERE employee_id = ?', [employee.id]).n;

let rejected = false;
try {
  await runTick(db);
} catch {
  rejected = true;
}

db.prepare = originalPrepare;
const after = get(db, 'SELECT COUNT(*) AS n FROM leave_balances WHERE employee_id = ?', [employee.id]).n;
const added = after - before;
const year = new Date().getFullYear();
const yearRan = Boolean(get(db, 'SELECT value FROM app_meta WHERE key = ?', [`year_start.${year}`]));

check('a new employee on a shift gets balances on the next tick', added > 0, { before, after });
check('a failing notification step does not stop the leave work', yearRan, { yearRan });
check('runTick never rejects', !rejected);

db.close();

console.log('');
console.log(`Result: ${passed} passed, ${failed} failed`);
if (failed) process.exitCode = 1;
