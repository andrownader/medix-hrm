/**
 * The deploy command Cloudflare runs for every push to master.
 *
 * It deploys only while cloudflare/auto-deploy.json says so and every check
 * passes, then asks the live site whether it is well. To stop automatic deploys, set "live" to false.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';

const LIVE = 'https://hr.nileegyptlabs.com';
const branch = process.env.WORKERS_CI_BRANCH;
if (branch && branch !== 'master') {
  console.error(`Refused: the live site is deployed from master, this is ${branch}.`);
  process.exit(1);
}

const setting = JSON.parse(fs.readFileSync(new URL('../cloudflare/auto-deploy.json', import.meta.url), 'utf8'));
if (setting.live !== true) {
  console.log(`Automatic deploys are switched off, nothing was deployed.\n${setting.why || ''}`);
  process.exit(0);
}

const run = (command, args) => spawnSync(command, args, { stdio: 'inherit', shell: process.platform === 'win32' });

if (run('npm', ['run', 'check']).status !== 0) {
  console.error('A check failed, nothing was deployed.');
  process.exit(1);
}
const deploy = run('npx', ['wrangler', 'deploy', ...process.argv.slice(2)]);
if (deploy.status !== 0) process.exit(deploy.status ?? 1);
if (process.argv.includes('--dry-run')) process.exit(0);

for (let attempt = 1; attempt <= 10; attempt += 1) {
  const answer = await fetch(`${LIVE}/api/health`).then((r) => r.status).catch(() => 0);
  if (answer === 200) {
    console.log('The live site answers.');
    process.exit(0);
  }
  await new Promise((resolve) => setTimeout(resolve, 3000));
}
console.error('Deployed, but the live site does not answer. Go back: npx wrangler rollback');
process.exit(1);
