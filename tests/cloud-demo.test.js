/**
 * A branch's own copy fills itself with the made-up lab, and every person on its
 * sign-in page gets in. The live object never does, whatever the demo flag says.
 *
 * Run with: node tests/cloud-demo.test.js
 */
import { startCloud } from './helpers/wrangler.js';
import { check, finish } from './helpers/app.js';
import { DEMO_LOGINS, mayFillDemo } from '../src/demo.js';

const PORT = 4321;

async function signIn(base, email, secret) {
  const response = await fetch(`${base}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-requested-with': 'fetch' },
    body: JSON.stringify({ email, password: secret }),
  });
  return { status: response.status, body: await response.json() };
}

const status = async (base) => (await fetch(`${base}/api/setup/status`)).json();

check('only a copy that says so may fill itself', mayFillDemo({ HRM_DEMO: '1', HRM_OBJECT_NAME: 'branch' })
  && ![{ HRM_DEMO: '1', HRM_OBJECT_NAME: 'main' }, { HRM_DEMO: '1' }, { HRM_DEMO: '0', HRM_OBJECT_NAME: 'branch' }].some(mayFillDemo));

let cloud = await startCloud({ port: PORT, vars: { HRM_DEMO: '1', HRM_OBJECT_NAME: 'branch' } });
try {
  const offered = (await status(cloud.base)).demoAccounts || [];
  check('a branch copy offers everybody in the lab, each with a label', offered.length === DEMO_LOGINS.length && offered.every((row) => row.labelAr && row.labelEn && row.password));
  const wrong = [];
  const codes = [];
  for (const row of offered) {
    const answer = await signIn(cloud.base, row.email, row.password);
    if (answer.body.user?.role !== row.role) wrong.push([row.email, answer.status, answer.body.user?.role]);
    codes.push([row.username, row.employeeCode, answer.body.user?.employee?.code]);
  }
  check('and every one of them signs in with the role on the label', wrong.length === 0, wrong);
  check('the employee code beside a name is that person\'s own', codes.length > 20 && codes.every(([, listed, own]) => (listed || null) === (own || null)), codes);
} finally {
  await cloud.stop();
}

cloud = await startCloud({ port: PORT, vars: { HRM_DEMO: '1', HRM_OBJECT_NAME: 'main' } });
try {
  const refused = [];
  for (const row of DEMO_LOGINS) refused.push((await signIn(cloud.base, row.email, row.password)).status);
  check('the live object never fills itself with made-up people', refused.every((code) => code >= 400), refused);
} finally {
  await cloud.stop();
}

// The settings the live site is deployed with.
cloud = await startCloud({ port: PORT });
try {
  const info = await status(cloud.base);
  check('the live site offers no demo accounts', !('demoAccounts' in info) && !info.demoEnabled && !info.demoInstall, info);
  const page = await (await fetch(`${cloud.base}/js/views/login.js`)).text();
  check('and its sign-in page carries none', page.includes('renderLogin') && !page.includes('@smarthrm.local') && !page.includes('@12345'));
} finally {
  await cloud.stop();
}

finish();
