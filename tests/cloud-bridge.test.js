/**
 * Shared request handling over the SQLite adapter, driven with Fetch Requests.
 *
 * Run with: node tests/cloud-bridge.test.js
 */
process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'cloud-bridge-test-secret-value-32';

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createSqliteAdapter } from '../cloudflare/sqlite-adapter.js';
import { fakeStorage } from './helpers/fake-storage.js';
import { seedDatabase } from '../src/seed.js';
import { get } from '../src/db.js';
import { createApi } from '../src/app.js';
import { runNodeHandler } from '../cloudflare/node-bridge.js';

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

const db = createSqliteAdapter(fakeStorage());
db.exec(fs.readFileSync(path.join(ROOT, 'cloudflare', 'schema.sql'), 'utf8'));
seedDatabase(db);

const api = createApi(db, { setupAllowed: false });
const ip = '203.0.113.7';

async function call(pathname, init = {}) {
  return runNodeHandler(api, new Request(`https://hrm.example${pathname}`, init), { ip });
}

const health = await call('/api/health');
check('health answers', health.status === 200);

const login = await call('/api/auth/login', {
  method: 'POST',
  headers: {
    'content-type': 'application/json',
    'x-forwarded-for': '198.51.100.9',
  },
  body: JSON.stringify({ email: 'admin@smarthrm.local', password: 'Admin@12345' }),
});
check('sign-in sets the session cookie', /hrm_session=.+HttpOnly.+Secure/.test(login.headers.get('set-cookie') || ''), {
  cookie: login.headers.get('set-cookie'),
});

const cookie = (login.headers.get('set-cookie') || '').split(';')[0];
const me = await call('/api/auth/me', { headers: { cookie } });
check('the cookie is accepted', me.status === 200);

const sessionRow = get(db, 'SELECT ip FROM sessions ORDER BY id DESC LIMIT 1');
check('the caller address replaces a forged header', sessionRow.ip === '203.0.113.7', sessionRow);

const setup = await call('/api/setup', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({}),
});
check('setup is refused when switched off', setup.status === 403, { status: setup.status });

check('security headers are present', health.headers.get('content-security-policy') !== null);

const status = await call('/api/setup/status');
const statusBody = await status.json();
check('setup status reports required false', statusBody.required === false, statusBody);

console.log('');
console.log(`Result: ${passed} passed, ${failed} failed`);
if (failed) process.exitCode = 1;
db.close();
