/**
 * One command before anything is sent: says what the change touches, runs every check
 * and ends with one clear line.
 *
 *   npm run guard              everything, the pages in a browser included
 *   npm run guard -- --quick   without the browser; this is what runs before every push
 */
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const quick = process.argv.includes('--quick');
const run = (args, quiet) => new Promise((resolve) => {
  const child = spawn(process.execPath, args, { cwd: ROOT, env: { TZ: 'UTC', ...process.env } });
  let output = '';
  for (const stream of [child.stdout, child.stderr]) stream.on('data', (chunk) => { output += chunk; if (!quiet) process.stdout.write(chunk); });
  child.on('close', (code) => resolve({ ok: code === 0, output }));
});

await run(['scripts/what-changed.mjs']);
const CHECKS = [
  ['مفيش حاجة خاصة في الكود، وكله سليم', 'Nothing private, everything parses', ['scripts/check-source.mjs']],
  ['نسخة الموقع بتتبني', 'The site builds', ['scripts/check-bundle.mjs']],
  ['كل الفحوصات', 'Every test', ['scripts/test-all.mjs']],
  ...(quick ? [] : [['كل صفحة بكل دور، موبايل وكمبيوتر', 'Every page as every role, phone and computer', ['tests/browser/check.mjs']]]),
];
let bad = 0;
for (const [ar, en, args] of CHECKS) {
  const { ok, output } = await run(args, true);
  console.log(`${ok ? '✓' : '✗'} ${ar} · ${en}`);
  if (!ok) { bad += 1; console.log(output.split('\n').slice(-40).join('\n')); }
}
console.log(bad ? '\n✗ فيه حاجة اتكسرت. ما تبعتش التعديل. · Something broke. Do not send this change.' : '\n✓ كل الفحوصات نجحت. جرّب الصفحات المكتوبة فوق على نسخة التجربة قبل الدمج. · Every check passed. Try the pages above on the trial copy before the merge.');
process.exit(bad ? 1 : 0);
