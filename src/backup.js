import fs from 'node:fs';
import path from 'node:path';
function DatabaseSync(...args) {
  const mod = process.getBuiltinModule?.('node:sqlite');
  if (!mod) throw new Error('node:sqlite is only available in Node');
  return new mod.DatabaseSync(...args);
}

/**
 * Backups and restore for a single-file database.
 *
 * Backup: SQLite's VACUUM INTO writes a consistent copy while the app is
 * running, so nothing has to be stopped.
 *
 * Restore: the live database cannot be swapped under an open handle, so an
 * uploaded backup is validated and staged beside the database, then applied on
 * the next start (a restart, or a Railway redeploy/restart). That keeps the
 * restore path honest instead of pretending to hot-swap the file.
 */

export const STAGED_SUFFIX = '.restore';

export function stagedRestorePath(dbPath) {
  return `${dbPath}${STAGED_SUFFIX}`;
}

export function validateDatabaseFile(file) {
  let db;
  try {
    db = new DatabaseSync(file, { readOnly: true });
  } catch (error) {
    return { ok: false, reason: `لا يمكن فتح الملف كقاعدة بيانات: ${error.message}` };
  }
  try {
    const tables = new Set(
      db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((row) => row.name),
    );
    const required = ['employees', 'users', 'attendance_records', 'app_meta'];
    const missing = required.filter((name) => !tables.has(name));
    if (missing.length) return { ok: false, reason: `الملف ليس نسخة من هذا النظام (ناقص: ${missing.join(', ')})` };
    const employees = db.prepare('SELECT COUNT(*) AS c FROM employees').get();
    const users = db.prepare('SELECT COUNT(*) AS c FROM users').get();
    const version = db.prepare("SELECT value FROM app_meta WHERE key = 'schema_version'").get();
    return {
      ok: true,
      employees: Number(employees?.c || 0),
      users: Number(users?.c || 0),
      schemaVersion: version?.value ?? null,
    };
  } catch (error) {
    return { ok: false, reason: `تعذّر قراءة الملف: ${error.message}` };
  } finally {
    try {
      db.close();
    } catch {
      /* ignore */
    }
  }
}

/** Writes a consistent copy of the live database to `target`. */
export function backupTo(db, target) {
  if (fs.existsSync(target)) throw new Error('target_exists');
  fs.mkdirSync(path.dirname(target), { recursive: true });
  db.exec(`VACUUM INTO '${target.replace(/'/g, "''")}'`);
  const check = validateDatabaseFile(target);
  if (!check.ok) {
    fs.rmSync(target, { force: true });
    throw new Error(check.reason);
  }
  return { path: target, bytes: fs.statSync(target).size, ...check };
}

/** Applies a staged restore at boot, before the database is opened. */
export function applyStagedRestore(dbPath) {
  const staged = stagedRestorePath(dbPath);
  if (!fs.existsSync(staged)) return null;
  const check = validateDatabaseFile(staged);
  if (!check.ok) {
    fs.renameSync(staged, `${staged}.rejected`);
    console.error(`[hrm] staged restore rejected: ${check.reason}`);
    return null;
  }
  for (const suffix of ['-wal', '-shm']) {
    const sibling = `${dbPath}${suffix}`;
    if (fs.existsSync(sibling)) fs.rmSync(sibling, { force: true });
  }
  if (fs.existsSync(dbPath)) {
    const previous = `${dbPath}.before-restore`;
    fs.rmSync(previous, { force: true });
    fs.renameSync(dbPath, previous);
  }
  fs.renameSync(staged, dbPath);
  console.log(`[hrm] staged restore applied: ${check.employees} employees, ${check.users} users`);
  return check;
}
