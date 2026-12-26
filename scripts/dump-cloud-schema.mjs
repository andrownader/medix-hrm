/**
 * Writes cloudflare/schema.sql from a freshly upgraded empty Node database.
 *
 *   node scripts/dump-cloud-schema.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { openDatabase, all } from '../src/db.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'cloudflare', 'schema.sql');

function statements(db, type) {
  return all(
    db,
    `SELECT sql FROM sqlite_master
     WHERE type = ? AND sql IS NOT NULL AND name NOT LIKE 'sqlite_%'
     ORDER BY name`,
    [type],
  ).map((row) => {
    const sql = String(row.sql).trim();
    return sql.endsWith(';') ? sql : `${sql};`;
  });
}

/** CREATE TABLE statements, then CREATE INDEX statements, of a fresh Node database. */
export function cloudSchema() {
  const db = openDatabase(':memory:');
  try {
    return `${[...statements(db, 'table'), ...statements(db, 'index')].join('\n\n')}\n`;
  } finally {
    db.close();
  }
}

const invoked = process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;
if (invoked) {
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, cloudSchema());
}
