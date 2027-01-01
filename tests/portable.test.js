/**
 * Export a database to JSON and import it back, including through the adapter.
 *
 * Run with: node tests/portable.test.js
 */
import { openDatabase, run, get, all } from '../src/db.js';
import { seedDatabase } from '../src/seed.js';
import { exportDatabase, importDatabase } from '../src/portable.js';
import { createSqliteAdapter } from '../cloudflare/sqlite-adapter.js';
import { fakeStorage } from './helpers/fake-storage.js';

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

function threw(fn) {
  try {
    fn();
    return false;
  } catch {
    return true;
  }
}

function tableNames(db) {
  return all(db, "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").map(
    (row) => row.name,
  );
}

function normalize(value) {
  if (value == null) return value;
  if (Buffer.isBuffer(value) || value instanceof Uint8Array || value instanceof ArrayBuffer) {
    return Buffer.from(value).toString('base64');
  }
  if (Array.isArray(value)) return value.map(normalize);
  if (typeof value === 'object') {
    const out = {};
    for (const [key, cell] of Object.entries(value)) out[key] = normalize(cell);
    return out;
  }
  return value;
}

function snapshot(db) {
  const tables = {};
  for (const name of tableNames(db)) {
    tables[name] = normalize(all(db, `SELECT * FROM "${name}" ORDER BY rowid`));
  }
  return tables;
}

function sameRows(left, right) {
  return JSON.stringify(snapshot(left)) === JSON.stringify(snapshot(right));
}

function counts(db) {
  const out = {};
  for (const name of tableNames(db)) {
    out[name] = get(db, `SELECT COUNT(*) AS n FROM "${name}"`).n;
  }
  return out;
}

function applySchema(from, to) {
  const statements = all(
    from,
    "SELECT sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' ORDER BY CASE type WHEN 'table' THEN 0 ELSE 1 END, name",
  );
  for (const row of statements) to.exec(row.sql);
}

const source = openDatabase(':memory:');
seedDatabase(source);
const employee = get(source, 'SELECT id FROM employees ORDER BY id LIMIT 1');
const user = get(source, 'SELECT id FROM users ORDER BY id LIMIT 1');
const sourceDoc = Buffer.from([0, 1, 2, 250, 9, 8, 7]);
run(
  source,
  `INSERT INTO employee_documents
     (employee_id, doc_type, title, file_path, mime_type, byte_size, content, uploaded_by_user_id)
   VALUES (?, 'contract', 'عقد', 'doc-test.bin', 'application/octet-stream', ?, ?, ?)`,
  [employee.id, sourceDoc.length, sourceDoc, user.id],
);

const dump = exportDatabase(source);

const target = openDatabase(':memory:');
importDatabase(target, dump);
check('round trip keeps every row', sameRows(source, target), {
  source: counts(source),
  target: counts(target),
});

const targetDoc = get(target, 'SELECT content FROM employee_documents WHERE title = ?', ['عقد']).content;
check(
  'the document bytes are identical',
  Buffer.from(targetDoc).equals(sourceDoc),
  { length: targetDoc?.length },
);

const occupied = openDatabase(':memory:');
seedDatabase(occupied);
const beforeOccupied = counts(occupied);
let refused = false;
try {
  importDatabase(occupied, dump);
} catch {
  refused = true;
}
check('import over existing users is refused', refused && JSON.stringify(counts(occupied)) === JSON.stringify(beforeOccupied));

const empty = openDatabase(':memory:');
const emptyBefore = snapshot(empty);
const broken = structuredClone(dump);
const lastTable = Object.keys(broken.tables).at(-1);
broken.tables[lastTable].rows.push(broken.tables[lastTable].rows[0].map(() => ({ bad: true })));
const rolled = threw(() => importDatabase(empty, broken));
check('a bad row near the end changes nothing', rolled && JSON.stringify(snapshot(empty)) === JSON.stringify(emptyBefore));

const adapterDb = createSqliteAdapter(fakeStorage());
applySchema(source, adapterDb);
importDatabase(adapterDb, dump);
check('the same round trip works through the adapter', sameRows(source, adapterDb));

// A request's photo deletes itself after a while, and a dump is built whole in memory.
const person = get(source, 'SELECT id FROM employees LIMIT 1').id;
run(source, "INSERT INTO request_photos (request_kind, request_id, employee_id, mime_type, byte_size, content) VALUES ('leave', 1, ?, 'image/jpeg', 200000, ?)", [person, Buffer.alloc(200000, 7)]);
const withPhoto = exportDatabase(source);
const photos = withPhoto.tables.request_photos;
check('a dump lists the photos of requests and leaves their bytes out', photos.rows.length === 1 && photos.rows[0][photos.columns.indexOf('content')] === null && photos.rows[0][photos.columns.indexOf('byte_size')] === 200000);
const withoutBytes = openDatabase(':memory:');
importDatabase(withoutBytes, withPhoto);
check('and it restores', get(withoutBytes, 'SELECT COUNT(*) AS n FROM request_photos').n === 1);

console.log('');
console.log(`Result: ${passed} passed, ${failed} failed`);
if (failed) process.exitCode = 1;
source.close?.();
target.close?.();
