/**
 * The live database, created on 26 December, gets what the new version needs.
 *
 * Run with: node tests/cloud-upgrade.test.js
 */
import fs from 'node:fs';
import { check, finish } from './helpers/app.js';
import { fakeStorage } from './helpers/fake-storage.js';
import { createSqliteAdapter } from '../cloudflare/sqlite-adapter.js';
import { applyUpdate20261229, applyUpdate20261230, applyUpdate20270102 } from '../src/migrations.js';
import { cloudSchema } from '../scripts/dump-cloud-schema.mjs';
import { openDatabase } from '../src/db.js';
import { seedDatabase } from '../src/seed.js';

const old = createSqliteAdapter(fakeStorage());
old.exec(fs.readFileSync(new URL('./fixtures/schema-2026-12-26.sql', import.meta.url), 'utf8'));
const fresh = createSqliteAdapter(fakeStorage());
fresh.exec(cloudSchema());

const tables = (db) => db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map((row) => row.name);
const columns = (db, table) => db.prepare(`PRAGMA table_info(${table})`).all().map((row) => row.name).sort();

// The demo data, as the old version would have held it.
const source = openDatabase(':memory:');
seedDatabase(source);
old.exec('PRAGMA foreign_keys = OFF');
for (const table of tables(old)) {
  const keep = columns(old, table).filter((name) => columns(source, table).includes(name));
  if (!keep.length) continue;
  const insert = old.prepare(`INSERT OR REPLACE INTO ${table} (${keep.join(', ')}) VALUES (${keep.map(() => '?').join(', ')})`);
  for (const row of source.prepare(`SELECT ${keep.join(', ')} FROM ${table}`).all()) insert.run(...keep.map((name) => row[name]));
}
old.exec("DELETE FROM app_meta WHERE key IN ('user_pages.advances_v1', 'user_pages.bulk_incentives_v1', 'attendance.department_backfill_v1')");
old.exec("DELETE FROM user_pages WHERE page_key IN ('advances', 'bulk-incentives')");
old.exec("DELETE FROM role_permissions WHERE permission_id IN (SELECT id FROM permissions WHERE key IN ('payroll.manage', 'attendance.exempt_location'))");
old.exec("DELETE FROM permissions WHERE key IN ('payroll.manage', 'attendance.exempt_location')");
const count = (table) => old.prepare(`SELECT COUNT(*) AS c FROM ${table}`).get().c;
const people = count('employees');
const days = count('attendance_records');

old.exec("DELETE FROM app_meta WHERE key = 'update.2026-12-30'");
applyUpdate20261229(old);
applyUpdate20261230(old);
// The live database keeps foreign keys on and upgrades inside one transaction.
old.exec('PRAGMA foreign_keys = ON');
const road = () => JSON.stringify(old.prepare('SELECT id, approval_request_id, level, approver_role, status FROM approval_steps ORDER BY id').all());
const before = { steps: road(), requests: count('approval_requests') };
old.transaction(() => applyUpdate20270102(old));
const gaps = tables(fresh).flatMap((table) => {
  const have = tables(old).includes(table) ? columns(old, table) : [];
  return columns(fresh, table).filter((name) => !have.includes(name)).map((name) => `${table}.${name}`);
});
check('every table and column of the new version is there', gaps.length === 0, gaps);
check('no row was lost', count('employees') === people && count('attendance_records') === days);
check('every request kept its signatures', before.requests > 0 && count('approval_requests') === before.requests && road() === before.steps, before.requests);
check('the signatures still belong to the requests', /REFERENCES "?approval_requests"?\(id\)/.test(old.prepare("SELECT sql FROM sqlite_master WHERE name = 'approval_steps'").get().sql)
  && old.prepare('PRAGMA foreign_key_check').all().filter((row) => row.table === 'approval_steps').length === 0);
check('a request to the fellowship fund may wait for a signature', (() => {
  const person = old.prepare('SELECT id, company_id FROM employees LIMIT 1').get();
  const { lastInsertRowid: id } = old.prepare("INSERT INTO approval_requests (company_id, request_type, request_id, requester_employee_id) VALUES (?, 'fellowship', 1, ?)").run(person.company_id, person.id);
  return old.prepare('DELETE FROM approval_requests WHERE id = ?').run(id).changes === 1;
})());
check('the representative starts with his own few permissions', JSON.stringify(old.prepare(
  `SELECT p.key FROM role_permissions rp JOIN roles r ON r.id = rp.role_id JOIN permissions p ON p.id = rp.permission_id WHERE r.key = 'representative' ORDER BY p.key`,
).all().map((row) => row.key)) === '["employees.view_self","fellowship.request","loans.request","loans.view_self","notifications.view"]');
check('everybody starts as paid by the bank', old.prepare("SELECT COUNT(*) AS c FROM employees WHERE pay_method = 'bank'").get().c === people);
const holders = (key) => old.prepare(
  `SELECT r.key FROM role_permissions rp JOIN roles r ON r.id = rp.role_id JOIN permissions p ON p.id = rp.permission_id WHERE p.key = ?`,
).all(key).map((row) => row.key);
check('the finance manager prepares payroll', JSON.stringify(holders('payroll.manage').sort()) === '["finance_manager","super_admin"]', holders('payroll.manage'));
check('the owner approves it, or the system manager in his place', JSON.stringify(holders('payroll.approve').sort()) === '["owner","super_admin"]', holders('payroll.approve'));
check('HR holds no permission that shows money', !['employees.view_sensitive', 'employees.pay_manage', 'payroll.view', 'loans.view_all'].some((key) => holders(key).includes('hr_manager')));
check('so does clearing a person to punch from anywhere', JSON.stringify(holders('attendance.exempt_location')) === '["super_admin"]');

old.exec("DELETE FROM role_permissions WHERE permission_id = (SELECT id FROM permissions WHERE key = 'payroll.view') AND role_id = (SELECT id FROM roles WHERE key = 'finance_manager')");
const total = count('role_permissions');
const pages = count('user_pages');
applyUpdate20261229(old);
applyUpdate20261230(old);
applyUpdate20270102(old);
check('a second start changes nothing', count('role_permissions') === total && count('user_pages') === pages);

finish();
