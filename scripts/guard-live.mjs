/**
 * Wrangler runs this before every build. On Cloudflare's own builder, master is
 * refused while automatic deploys are switched off, so even the plain
 * `wrangler deploy` command cannot put unapproved work on the live site.
 */
import fs from 'node:fs';

if (process.env.WORKERS_CI && process.env.WORKERS_CI_BRANCH === 'master') {
  const setting = JSON.parse(fs.readFileSync(new URL('../cloudflare/auto-deploy.json', import.meta.url), 'utf8'));
  if (setting.live !== true) {
    console.error(`Automatic deploys to the live site are switched off. ${setting.why || ''}`);
    process.exit(1);
  }
}
