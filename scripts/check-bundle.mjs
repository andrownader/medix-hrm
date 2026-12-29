/** Builds the Worker without sending it, and stops on a warning or a size near the free plan's 3 MB. */
import { spawnSync } from 'node:child_process';

const build = spawnSync('npx', ['wrangler', 'deploy', '--dry-run'], { encoding: 'utf8', shell: process.platform === 'win32' });
const output = `${build.stdout}\n${build.stderr}`;
const size = Number(/gzip: ([\d.]+) KiB/.exec(output)?.[1] || 0);
const repeated = [...output.matchAll(/Duplicate key [^\n]*?"([^"]+)"/g)].map((m) => m[1]);
if (build.status !== 0 || !size) {
  console.error(output.slice(-3000));
  process.exit(1);
}
if (repeated.length) {
  console.error(`The same key is written twice: ${repeated.join(', ')}`);
  process.exit(1);
}
if (size > 2700) {
  console.error(`The Worker is ${size} KiB zipped. The free plan stops at 3072.`);
  process.exit(1);
}
console.log(`The Worker builds: ${size} KiB zipped, no warnings about repeated keys.`);
