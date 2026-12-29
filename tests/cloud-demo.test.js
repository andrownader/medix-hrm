/**
 * A branch's own copy fills itself with made-up people. The live object never
 * does, whatever the demo flag says.
 *
 * Run with: node tests/cloud-demo.test.js
 */
import { startCloud } from './helpers/wrangler.js';
import { check, finish } from './helpers/app.js';
import { DEMO_ACCOUNTS } from '../src/seed.js';

const PORT = 4321;
const password = Object.fromEntries(DEMO_ACCOUNTS.map((account) => [account.email, account.password]));
const staff = password['employee@smarthrm.local'];

async function signIn(base, email, secret) {
  const response = await fetch(`${base}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-requested-with': 'fetch' },
    body: JSON.stringify({ email, password: secret }),
  });
  return { status: response.status, body: await response.json() };
}

const status = async (base) => (await fetch(`${base}/api/setup/status`)).json();

let cloud = await startCloud({ port: PORT, vars: { HRM_DEMO: '1', HRM_OBJECT_NAME: 'branch' } });
try {
  check('a branch copy offers its six demo accounts', (await status(cloud.base)).demoAccounts?.length === 6);
  for (const [email, secret, role] of [
    ['admin@smarthrm.local', password['admin@smarthrm.local'], 'super_admin'],
    ['hr@smarthrm.local', password['hr@smarthrm.local'], 'hr_manager'],
    ['fin@smarthrm.local', staff, 'finance_manager'],
    ['acc@smarthrm.local', staff, 'accountant'],
    ['manager@smarthrm.local', password['manager@smarthrm.local'], 'department_manager'],
    ['employee@smarthrm.local', staff, 'employee'],
  ]) {
    const answer = await signIn(cloud.base, email, secret);
    check(`a branch copy lets the demo ${role} in`, answer.body.user?.role === role, answer);
  }
} finally {
  await cloud.stop();
}

cloud = await startCloud({ port: PORT, vars: { HRM_DEMO: '1', HRM_OBJECT_NAME: 'main' } });
try {
  const answer = await signIn(cloud.base, 'admin@smarthrm.local', password['admin@smarthrm.local']);
  check('the live object stays empty even with the demo flag on', answer.status === 401, answer);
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
