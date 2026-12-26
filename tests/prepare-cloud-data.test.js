/**
 * Data preparation for the cloud import, on a demo database only.
 *
 * Run with: node tests/prepare-cloud-data.test.js
 */
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDatabase, get, run } from '../src/db.js';
import { seedDatabase } from '../src/seed.js';
import { hashPassword, verifyPassword } from '../src/auth.js';
import { importDatabase } from '../src/portable.js';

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

function sha256(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'medix-prepare-'));
const source = path.join(work, 'demo.sqlite');
const db = openDatabase(source);
seedDatabase(db);

const users = db.prepare('SELECT id FROM users ORDER BY id LIMIT 2').all();
for (const user of users) {
  run(db, 'UPDATE users SET password_hash = ?, must_change_password = 0 WHERE id = ?', [
    hashPassword('12345'),
    user.id,
  ]);
}
run(
  db,
  `INSERT INTO sessions (user_id, token_hash, expires_at) VALUES (?, 'prepare-test-session', datetime('now', '+1 day'))`,
  [users[0].id],
);
db.exec('PRAGMA foreign_keys = OFF');
const actor = users[0].id;
run(
  db,
  `INSERT INTO attendance_corrections (attendance_record_id, corrected_by_user_id, reason, before_json, after_json)
   VALUES (999999, ?, 'orphan', '{}', '{}')`,
  [actor],
);
db.exec('PRAGMA foreign_keys = ON');
const sample = get(db, 'SELECT first_name_ar FROM employees ORDER BY id LIMIT 1');
const sampleName = sample.first_name_ar;
db.close();

const before = sha256(source);
const outDir = path.join(work, 'out');
const script = path.join(ROOT, 'scripts', 'prepare-cloud-data.mjs');
const ran = spawnSync(process.execPath, [script, source, outDir], { encoding: 'utf8' });
const stdout = `${ran.stdout || ''}${ran.stderr || ''}`;

check('the source file is untouched', sha256(source) === before, { status: ran.status, stdout: stdout.slice(0, 200) });

let weak = -1;
let csvLines = 0;
let orphans = -1;
let sessions = -1;
if (ran.status === 0 && fs.existsSync(path.join(outDir, 'export.json'))) {
  const dump = JSON.parse(fs.readFileSync(path.join(outDir, 'export.json'), 'utf8'));
  const imported = openDatabase(':memory:');
  importDatabase(imported, dump);
  const hashes = imported.prepare('SELECT password_hash FROM users').all();
  weak = hashes.filter((row) => verifyPassword('12345', row.password_hash)).length;
  orphans = imported.prepare(
    `SELECT COUNT(*) AS n FROM attendance_corrections
     WHERE attendance_record_id NOT IN (SELECT id FROM attendance_records)`,
  ).get().n;
  sessions = imported.prepare('SELECT COUNT(*) AS n FROM sessions').get().n;
  imported.close();
  csvLines = fs.readFileSync(path.join(outDir, 'passwords.csv'), 'utf8').trim().split(/\r?\n/).length;
}

check('no account still has 12345', weak === 0, { weak, status: ran.status });
check('both new passwords are listed', csvLines === 3, { csvLines });
check('orphan and sessions are gone', orphans === 0 && sessions === 0, { orphans, sessions });

const inside = spawnSync(process.execPath, [script, source, path.join(ROOT, 'data', 'prepare-out')], {
  encoding: 'utf8',
});
const refused = inside.status !== 0;
check('an output folder inside the project is refused', refused, { status: inside.status });
check('nothing personal is printed', !stdout.includes(sampleName), { stdout: stdout.slice(0, 200) });

fs.rmSync(work, { recursive: true, force: true });

console.log('');
console.log(`Result: ${passed} passed, ${failed} failed`);
if (failed) process.exitCode = 1;
