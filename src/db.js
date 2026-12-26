import { applyMigrations } from './migrations.js';

function sqlite() {
  const mod = process.getBuiltinModule?.('node:sqlite');
  if (!mod) throw new Error('node:sqlite is only available in Node');
  return mod;
}
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

function moduleDir() {
  try {
    return path.dirname(fileURLToPath(import.meta.url));
  } catch {
    return '';
  }
}

const __dirname = moduleDir();
export const ROOT = __dirname ? path.join(__dirname, '..') : '';

export function defaultDatabasePath() {
  return process.env.HRM_DB || path.join(ROOT, 'data', 'hrm.sqlite');
}

/**
 * Opens (and creates) the database. The schema is applied once, on a fresh file.
 * Returns the raw node:sqlite handle; helpers below wrap it.
 */
export function openDatabase(file = defaultDatabasePath()) {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new (sqlite().DatabaseSync)(file);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  migrate(db);
  return db;
}

export function isFreshDatabase(db) {
  const row = db
    .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='employees'")
    .get();
  return !row;
}

function migrate(db) {
  if (isFreshDatabase(db)) {
    const schema = fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8');
    db.exec(schema);
    db.prepare('INSERT OR REPLACE INTO app_meta (key, value) VALUES (?, ?)').run('schema_version', '2');
    db.prepare('INSERT OR REPLACE INTO app_meta (key, value) VALUES (?, ?)').run(
      'created_at',
      new Date().toISOString(),
    );
  }
  // Idempotent on every start, fresh file or not: upgrades an existing database
  // in place instead of needing a reinstall.
  applyMigrations(db);
}

/* ------------------------------------------------------------------ */
/* Small query helpers                                                 */
/* ------------------------------------------------------------------ */

export function all(db, sql, params = []) {
  return db.prepare(sql).all(...params);
}

export function get(db, sql, params = []) {
  return db.prepare(sql).get(...params) ?? null;
}

export function run(db, sql, params = []) {
  const result = db.prepare(sql).run(...params);
  return {
    changes: Number(result.changes ?? 0),
    lastInsertRowid: Number(result.lastInsertRowid ?? 0),
  };
}

/** Runs `fn` inside a transaction; rolls back on any throw. */
export function transaction(db, fn) {
  if (typeof db.transaction === 'function') return db.transaction(fn);
  db.exec('BEGIN');
  try {
    const out = fn();
    db.exec('COMMIT');
    return out;
  } catch (error) {
    try {
      db.exec('ROLLBACK');
    } catch {
      /* ignore rollback failure */
    }
    throw error;
  }
}

/* ------------------------------------------------------------------ */
/* Settings                                                            */
/* ------------------------------------------------------------------ */

export function getSetting(db, key, fallback = null) {
  const row = get(db, 'SELECT value_json FROM settings WHERE key = ?', [key]);
  if (!row) return fallback;
  try {
    return JSON.parse(row.value_json);
  } catch {
    return fallback;
  }
}

export function setSetting(db, key, value, userId = null) {
  run(
    db,
    `INSERT INTO settings (key, value_json, updated_by_user_id, updated_at)
     VALUES (?, ?, ?, datetime('now'))
     ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json,
       updated_by_user_id = excluded.updated_by_user_id, updated_at = datetime('now')`,
    [key, JSON.stringify(value), userId],
  );
}

export function getCompany(db) {
  return get(db, 'SELECT * FROM companies ORDER BY id LIMIT 1');
}

export function companyTimezone(db) {
  return getCompany(db)?.timezone || 'Africa/Cairo';
}
