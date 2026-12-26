#!/usr/bin/env node
/**
 * Database backup for Smart HRM.
 *
 *   node deploy/backup.mjs              create a backup next to the database
 *   node deploy/backup.mjs --keep 30    keep the newest 30, delete older ones
 *   node deploy/backup.mjs --list       list existing backups
 *
 * Uses SQLite's VACUUM INTO, which writes a consistent copy while the app is
 * running: no need to stop the server, and the copy is a single file.
 *
 * Docker:
 *   docker compose exec app node deploy/backup.mjs --keep 30
 *   docker cp $(docker compose ps -q app):/data/backups/<file> .
 */
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
const keepIndex = args.indexOf('--keep');
const keep = keepIndex >= 0 ? Number(args[keepIndex + 1] || 14) : 14;
const listOnly = args.includes('--list');

const dbPath = process.env.HRM_DB || path.join(process.cwd(), 'data', 'hrm.sqlite');
const backupDir = process.env.HRM_BACKUP_DIR || path.join(path.dirname(dbPath), 'backups');

if (!fs.existsSync(dbPath)) {
  console.error(`قاعدة البيانات غير موجودة: ${dbPath}`);
  process.exit(1);
}
fs.mkdirSync(backupDir, { recursive: true });

function listBackups() {
  return fs
    .readdirSync(backupDir)
    .filter((name) => name.startsWith('hrm-') && name.endsWith('.sqlite'))
    .map((name) => ({ name, time: fs.statSync(path.join(backupDir, name)).mtimeMs, size: fs.statSync(path.join(backupDir, name)).size }))
    .sort((a, b) => b.time - a.time);
}

if (listOnly) {
  const items = listBackups();
  if (!items.length) console.log('لا توجد نسخ احتياطية بعد.');
  for (const item of items) {
    console.log(`${item.name}  ${(item.size / 1024 / 1024).toFixed(2)} MB  ${new Date(item.time).toISOString()}`);
  }
  process.exit(0);
}

const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
const target = path.join(backupDir, `hrm-${stamp}.sqlite`);
if (fs.existsSync(target)) {
  console.error(`الملف موجود بالفعل: ${target}`);
  process.exit(1);
}

const db = new DatabaseSync(dbPath);
try {
  db.exec(`VACUUM INTO '${target.replace(/'/g, "''")}'`);
} finally {
  db.close();
}

// Sanity check: the copy must open and contain the core table.
const check = new DatabaseSync(target);
const row = check.prepare("SELECT COUNT(*) AS c FROM employees").get();
check.close();

console.log(`تم إنشاء نسخة احتياطية: ${target}`);
console.log(`عدد الموظفين في النسخة: ${row.c}`);

const all = listBackups();
for (const old of all.slice(keep)) {
  fs.unlinkSync(path.join(backupDir, old.name));
  console.log(`حُذفت نسخة قديمة: ${old.name}`);
}
console.log(`عدد النسخ المحفوظة: ${Math.min(all.length, keep)} (الاحتفاظ بآخر ${keep})`);
