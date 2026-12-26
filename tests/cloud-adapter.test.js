/**
 * The Cloudflare database adapter, over a fake Durable Object store.
 *
 * Run with: node tests/cloud-adapter.test.js
 */
import { transaction, run, get, all } from '../src/db.js';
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
    console.log(`  \x1b[31m✗\x1b[0m ${name}${detail ? ` — ${JSON.stringify(detail)}` : ''}`);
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

const db = createSqliteAdapter(fakeStorage());
db.exec('CREATE TABLE t (id INTEGER PRIMARY KEY, v TEXT, bytes BLOB)');

const first = run(db, 'INSERT INTO t (v) VALUES (?)', ['one']);
check('run reports the new id', first.lastInsertRowid === 1 && first.changes === 1, first);
check('get of nothing is null', get(db, 'SELECT * FROM t WHERE id = ?', [99]) === null);

const before = get(db, 'SELECT COUNT(*) AS n FROM t').n;
const count = () => get(db, 'SELECT COUNT(*) AS n FROM t').n;
try {
  transaction(db, () => {
    run(db, 'INSERT INTO t (v) VALUES (?)', ['two']);
    throw new Error('boom');
  });
} catch {
  /* the throw is the point of the check */
}
check('a throw inside transaction rolls back', count() === before);

const sent = Buffer.from([0, 1, 2, 255, 10]);
run(db, 'INSERT INTO t (v, bytes) VALUES (?, ?)', ['blob', sent]);
const row = get(db, 'SELECT bytes FROM t WHERE v = ?', ['blob']);
check('a blob comes back as a Buffer', Buffer.isBuffer(row.bytes) && row.bytes.equals(sent), {
  type: row?.bytes?.constructor?.name,
  length: row?.bytes?.length,
});

check(
  'undefined parameter throws like node:sqlite',
  threw(() => run(db, 'INSERT INTO t (v) VALUES (?)', [undefined])),
);

check('all returns the inserted rows', all(db, 'SELECT v FROM t WHERE v IS NOT NULL ORDER BY id').length >= 1);

console.log('');
console.log(`Result: ${passed} passed, ${failed} failed`);
if (failed) process.exitCode = 1;
