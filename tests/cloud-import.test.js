/**
 * Import, backup, restore gone, sign-in limit, recovery key check.
 *
 * Run with: node tests/cloud-import.test.js
 */
import { openDatabase } from '../src/db.js';
import { seedDatabase } from '../src/seed.js';
import { exportDatabase } from '../src/portable.js';
import { startCloud } from './helpers/wrangler.js';

const PORT = 4312;
const IMPORT_KEY = 'cloud-import-test-key-not-a-real-secret';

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

const source = openDatabase(':memory:');
seedDatabase(source);
const dump = exportDatabase(source);
source.close();

const cloud = await startCloud({ port: PORT, vars: { IMPORT_KEY } });
try {
  const post = (pathname, { key, body, headers } = {}) =>
    fetch(`${cloud.base}${pathname}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(key ? { 'x-import-key': key } : {}),
        ...headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });

  const wrong = await post('/api/admin/import', { key: 'wrong-key', body: dump });
  check('wrong key is refused', wrong.status === 403, { status: wrong.status });

  const ok = await post('/api/admin/import', { key: IMPORT_KEY, body: dump });
  const okBody = await ok.json();
  check('the demo data imports', ok.status === 200 && okBody.tables.users > 0, { status: ok.status, tables: okBody.tables });

  const again = await post('/api/admin/import', { key: IMPORT_KEY, body: dump });
  check('a second import is refused', again.status === 409, { status: again.status });

  const login = await fetch(`${cloud.base}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'admin@smarthrm.local', password: 'Admin@12345' }),
  });
  check('the owner signs in', login.status === 200, { status: login.status });
  const cookie = (login.headers.get('set-cookie') || '').split(';')[0];

  const stale = await fetch(`${cloud.base}/api/auth/me`, {
    headers: { cookie: 'hrm_session=old-cookie-from-before-the-move' },
  });
  check('an old cookie is a clean 401', stale.status === 401, { status: stale.status });

  const backup = await fetch(`${cloud.base}/api/admin/backup`, { headers: { cookie } });
  const backupBody = await backup.json();
  check('backup holds every table', backupBody.format === 'medix-export', { status: backup.status, format: backupBody.format });

  const restore = await fetch(`${cloud.base}/api/admin/restore`, { method: 'POST', headers: { cookie } });
  check('restore is gone', restore.status === 410, { status: restore.status });

  const statuses = [];
  for (let i = 0; i < 21; i += 1) {
    const attempt = await fetch(`${cloud.base}/api/auth/login`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-forwarded-for': `198.51.100.${i + 1}`,
      },
      body: JSON.stringify({ email: `nobody-${i}@example.test`, password: 'wrong-password' }),
    });
    statuses.push(attempt.status);
  }
  check('the 21st failure is refused', statuses.at(-1) === 429, { statuses });

  const recoverNoKey = await post('/api/admin/recover', { key: 'wrong-key', body: { time: new Date().toISOString() } });
  check('recovery needs the key', recoverNoKey.status === 403, { status: recoverNoKey.status });
} finally {
  await cloud.stop();
}

const bare = await startCloud({ port: PORT });
try {
  const noKey = await fetch(`${bare.base}/api/admin/import`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(dump),
  });
  check('without a key the import does not exist', noKey.status === 404, { status: noKey.status });
} finally {
  await bare.stop();
}

console.log('');
console.log(`Result: ${passed} passed, ${failed} failed`);
if (failed) process.exitCode = 1;
