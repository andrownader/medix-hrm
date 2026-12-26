/**
 * Prepare a SQLite copy for cloud import.
 *
 *   node scripts/prepare-cloud-data.mjs <source.sqlite> <out-dir>
 *
 * Writes export.json and passwords.csv. Prints counts only.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDatabase, all, get, run } from '../src/db.js';
import { ensureReferenceData } from '../src/install.js';
import { hashPassword, temporaryPassword, verifyPassword } from '../src/auth.js';
import { exportDatabase } from '../src/portable.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

function insideProject(target) {
  const resolved = path.resolve(target);
  const root = path.resolve(ROOT);
  const relative = path.relative(root, resolved);
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

function csvEscape(value) {
  const text = String(value ?? '');
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

const source = process.argv[2];
const outDir = process.argv[3];
if (!source || !outDir) {
  console.error('usage: node scripts/prepare-cloud-data.mjs <source.sqlite> <out-dir>');
  process.exit(1);
}
if (insideProject(outDir)) {
  console.error('output folder must be outside the project');
  process.exit(1);
}
if (!fs.existsSync(source)) {
  console.error('source file is missing');
  process.exit(1);
}

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'medix-prepare-'));
const copy = path.join(work, 'copy.sqlite');
fs.copyFileSync(source, copy);
for (const suffix of ['-wal', '-shm']) {
  if (fs.existsSync(source + suffix)) fs.copyFileSync(source + suffix, copy + suffix);
}

let db;
try {
  db = openDatabase(copy);
  ensureReferenceData(db);

  const sessions = Number(get(db, 'SELECT COUNT(*) AS n FROM sessions')?.n || 0);
  run(db, 'DELETE FROM sessions');

  const orphans = Number(
    get(
      db,
      `SELECT COUNT(*) AS n FROM attendance_corrections
       WHERE attendance_record_id NOT IN (SELECT id FROM attendance_records)`,
    )?.n || 0,
  );
  run(
    db,
    `DELETE FROM attendance_corrections
     WHERE attendance_record_id NOT IN (SELECT id FROM attendance_records)`,
  );

  const users = all(db, 'SELECT id, username, email, password_hash FROM users');
  const changed = [];
  for (const user of users) {
    if (!verifyPassword('12345', user.password_hash)) continue;
    const password = temporaryPassword();
    run(db, 'UPDATE users SET password_hash = ?, must_change_password = 1 WHERE id = ?', [
      hashPassword(password),
      user.id,
    ]);
    changed.push({ login: user.username || user.email || String(user.id), password });
  }

  const year = new Date().getFullYear();
  run(db, 'INSERT OR REPLACE INTO app_meta (key, value) VALUES (?, ?)', [
    `year_start.${year}`,
    new Date().toISOString(),
  ]);

  const broken = all(db, 'PRAGMA foreign_key_check');
  if (broken.length) {
    throw new Error(`foreign_key_check returned ${broken.length} rows`);
  }

  const dump = exportDatabase(db);
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, 'export.json'), JSON.stringify(dump));
  const csv = ['login,password', ...changed.map((row) => `${csvEscape(row.login)},${csvEscape(row.password)}`)].join(
    '\n',
  );
  fs.writeFileSync(path.join(outDir, 'passwords.csv'), `${csv}\n`);

  const tables = Object.keys(dump.tables).length;
  const employees = dump.tables.employees?.rows.length ?? 0;
  console.log(
    `tables=${tables} employees=${employees} users=${users.length} passwords=${changed.length} sessions=${sessions} orphans=${orphans}`,
  );
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  try {
    db?.close();
  } catch {
    /* ignore */
  }
  fs.rmSync(work, { recursive: true, force: true });
}
