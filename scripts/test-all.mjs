/**
 * Runs every test file, several at a time. Two files that listen on the same
 * port never run together.
 *
 *   node scripts/test-all.mjs            every file
 *   node scripts/test-all.mjs cloud      only files whose name contains "cloud"
 *   TEST_DAY=2027-03-01 node scripts/test-all.mjs   as if it were that day (tests/helpers/steady-clock.mjs)
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const AT_ONCE = Number(process.env.TEST_AT_ONCE || 6);
const TIMEOUT_MS = 180000;
// Failing before the Cloudflare work started; see the build plan.
const KNOWN = new Set(['import-hourly.test.js', 'migration.test.js', 'shift-rates.test.js']);

const only = process.argv[2] || '';
const waiting = fs
  .readdirSync(path.join(ROOT, 'tests'))
  .filter((name) => name.endsWith('.test.js') && name.includes(only))
  .map((name) => {
    const source = fs.readFileSync(path.join(ROOT, 'tests', name), 'utf8');
    return { name, port: /PORT\w*\s*(?:\|\||\?\?|=)\s*(\d{4,5})/.exec(source)?.[1] ?? null };
  });
const total = waiting.length;
const STEADY = { ...process.env, NODE_OPTIONS: `${process.env.NODE_OPTIONS || ''} --import=${pathToFileURL(path.join(ROOT, 'tests/helpers/steady-clock.mjs')).href}`.trim() };
const busy = new Set();
const failures = [];
const started = Date.now();

function runFile(file) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [path.join('tests', file.name)], { cwd: ROOT, env: file.name.startsWith('cloud-') ? process.env : STEADY });
    let output = '';
    child.stdout.on('data', (chunk) => (output += chunk));
    child.stderr.on('data', (chunk) => (output += chunk));
    const timer = setTimeout(() => {
      output += '\n[timed out]';
      child.kill();
    }, TIMEOUT_MS);
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code !== 0) failures.push({ name: file.name, output });
      resolve();
    });
  });
}

async function worker() {
  while (waiting.length) {
    const index = waiting.findIndex((file) => !file.port || !busy.has(file.port));
    if (index === -1) {
      await new Promise((resolve) => setTimeout(resolve, 100));
      continue;
    }
    const [file] = waiting.splice(index, 1);
    if (file.port) busy.add(file.port);
    await runFile(file);
    if (file.port) busy.delete(file.port);
  }
}

await Promise.all(Array.from({ length: AT_ONCE }, worker));

const fresh = failures.filter((failure) => !KNOWN.has(failure.name));
for (const failure of fresh) {
  console.log(`\n=== ${failure.name}\n${failure.output.split('\n').slice(-25).join('\n')}`);
}
console.log(`\n${total - failures.length} passed, ${failures.length} failed, ${Math.round((Date.now() - started) / 1000)} s`);
if (failures.length) console.log(`Failing: ${failures.map((failure) => failure.name).sort().join(', ')}`);
console.log(fresh.length ? `NEW FAILURES: ${fresh.length}` : 'No new failures.');
process.exit(fresh.length ? 1 : 0);
