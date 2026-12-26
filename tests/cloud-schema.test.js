/**
 * The Cloudflare schema file matches a freshly upgraded Node database.
 *
 * Run with: node tests/cloud-schema.test.js
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { cloudSchema } from '../scripts/dump-cloud-schema.mjs';
import { createSqliteAdapter } from '../cloudflare/sqlite-adapter.js';
import { fakeStorage } from './helpers/fake-storage.js';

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

const schemaPath = path.join(ROOT, 'cloudflare', 'schema.sql');
const onDisk = fs.existsSync(schemaPath) ? fs.readFileSync(schemaPath, 'utf8') : '';
check('cloudflare/schema.sql is up to date', onDisk === cloudSchema());

let appliedWithoutError = false;
try {
  const db = createSqliteAdapter(fakeStorage());
  db.exec(cloudSchema());
  appliedWithoutError = true;
  db.close();
} catch (error) {
  appliedWithoutError = false;
  check('it applies to an empty adapter database', false, { message: error.message });
}
if (appliedWithoutError) check('it applies to an empty adapter database', true);

check('approval requests accept loans', /request_type[^)]*'loan'/s.test(cloudSchema()));

console.log('');
console.log(`Result: ${passed} passed, ${failed} failed`);
if (failed) process.exitCode = 1;
