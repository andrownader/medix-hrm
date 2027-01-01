import { all, get, run, transaction } from './db.js';

/** Bytes a dump leaves out. A request's photos delete themselves anyway, and the whole dump is built in memory. */
const LEFT_OUT = { request_photos: ['content'] };

const SKIP_PREFIXES = ['sqlite_', '_cf_', '__cf_', '__miniflare'];

function skippedName(name, skip) {
  if (skip.includes(name)) return true;
  return SKIP_PREFIXES.some((prefix) => name.startsWith(prefix));
}

function quoteIdent(name) {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) {
    throw new Error(`invalid table or column name: ${name}`);
  }
  return `"${name}"`;
}

function userTables(db, skip = []) {
  return all(db, "SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
    .map((row) => row.name)
    .filter((name) => !skippedName(name, skip));
}

function columnsOf(db, table) {
  return all(db, `PRAGMA table_info(${quoteIdent(table)})`).map((row) => row.name);
}

function encodeCell(value) {
  if (value == null) return null;
  if (Buffer.isBuffer(value) || value instanceof Uint8Array || value instanceof ArrayBuffer) {
    const bytes = Buffer.isBuffer(value)
      ? value
      : value instanceof ArrayBuffer
        ? Buffer.from(value)
        : Buffer.from(value.buffer, value.byteOffset, value.byteLength);
    return { $b64: bytes.toString('base64') };
  }
  return value;
}

function decodeCell(value) {
  if (value && typeof value === 'object' && typeof value.$b64 === 'string' && Object.keys(value).length === 1) {
    return Buffer.from(value.$b64, 'base64');
  }
  return value;
}

function usersExist(db) {
  const table = get(db, "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'users'");
  if (!table) return false;
  return Number(get(db, 'SELECT COUNT(*) AS n FROM users')?.n || 0) > 0;
}

/**
 * Every user table as JSON. BLOB cells are `{ "$b64": "..." }`. The photos of requests
 * are listed without their bytes.
 * `login_failures` is left out by default: it is local sign-in noise, not company data.
 */
export function exportDatabase(db, { skip = ['login_failures'] } = {}) {
  const tables = {};
  for (const name of userTables(db, skip)) {
    const columns = columnsOf(db, name);
    const wanted = columns.map((column) => (LEFT_OUT[name]?.includes(column) ? `NULL AS ${quoteIdent(column)}` : quoteIdent(column)));
    const rows = all(db, `SELECT ${wanted.join(', ')} FROM ${quoteIdent(name)}`).map((row) => columns.map((column) => encodeCell(row[column])));
    tables[name] = { columns, rows };
  }
  return { format: 'medix-export', version: 1, tables };
}

/**
 * Replace the database with a dump. Refuses when `users` already has rows.
 * Runs as one transaction; a bad row leaves the database as it was.
 */
export function importDatabase(db, dump) {
  if (!dump || dump.format !== 'medix-export' || dump.version !== 1 || !dump.tables || typeof dump.tables !== 'object') {
    throw new Error('not a medix-export dump');
  }
  if (usersExist(db)) {
    throw new Error('import refused: users already exist');
  }

  const incoming = Object.keys(dump.tables);
  for (const name of incoming) {
    if (skippedName(name, [])) throw new Error(`unknown table: ${name}`);
  }

  return transaction(db, () => {
    db.exec('PRAGMA defer_foreign_keys = ON');

    const existing = userTables(db);
    for (const name of existing) {
      run(db, `DELETE FROM ${quoteIdent(name)}`);
    }

    const counts = {};
    for (const name of incoming) {
      if (!existing.includes(name)) throw new Error(`unknown table: ${name}`);
      const actual = columnsOf(db, name);
      const { columns, rows } = dump.tables[name];
      if (!Array.isArray(columns) || !Array.isArray(rows)) throw new Error(`bad table dump: ${name}`);
      for (const column of columns) {
        if (!actual.includes(column)) throw new Error(`unknown column: ${name}.${column}`);
      }
      const placeholders = columns.map(() => '?').join(', ');
      const sql = `INSERT INTO ${quoteIdent(name)} (${columns.map(quoteIdent).join(', ')}) VALUES (${placeholders})`;
      for (const row of rows) {
        if (!Array.isArray(row) || row.length !== columns.length) {
          throw new Error(`bad row in ${name}`);
        }
        run(db, sql, row.map(decodeCell));
      }
      counts[name] = rows.length;
    }
    return { tables: counts };
  });
}
