/**
 * The local Cloudflare build answers health, pages and setup refusal.
 *
 * Run with: node tests/cloud-smoke.test.js
 */
import { startCloud } from './helpers/wrangler.js';

const PORT = 4311;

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

const cloud = await startCloud({ port: PORT });
try {
  const get = (pathname) => fetch(`${cloud.base}${pathname}`);
  check('health', (await get('/api/health')).status === 200);
  check('the app loads', (await get('/')).headers.get('content-type').includes('text/html'));
  const kiosk = await get('/kiosk.html');
  const checkin = await get('/checkin.html');
  check('kiosk and check-in pages load by name', kiosk.status === 200 && checkin.status === 200, {
    kiosk: kiosk.status,
    checkin: checkin.status,
  });
  const deep = await get('/employees/1');
  check('an unknown page falls back to the app', deep.status === 200, { status: deep.status });
  const page = await get('/');
  check('assets carry the security headers', page.headers.get('x-frame-options') === 'DENY', {
    xfo: page.headers.get('x-frame-options'),
  });
  const setup = await fetch(`${cloud.base}/api/setup`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{}',
  });
  check('setup is refused', setup.status === 403, { status: setup.status });
} finally {
  await cloud.stop();
}

console.log('');
console.log(`Result: ${passed} passed, ${failed} failed`);
if (failed) process.exitCode = 1;
