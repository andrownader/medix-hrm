/**
 * What must never reach the repository, and what must always hold in the code.
 * The repository is public: no database, backup, key, spreadsheet of people or
 * long personal number. Staff names cannot be listed here, so those are checked
 * on the owner's computer before a push.
 *
 *   node scripts/check-source.mjs
 */
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';

const problems = [];
const files = execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8' }).split('\0').filter((f) => f && fs.existsSync(f));

const FORBIDDEN = [
  [/\.(sqlite|db)(-wal|-shm)?$/i, 'a database'],
  [/(^|\/)(medix-backup|export)[^/]*\.json$/i, 'a backup'],
  [/(^|\/)(\.env|\.dev\.vars)(?!\.example$)/i, 'a file of secrets'],
  [/passwords?[^/]*\.csv$/i, 'a password sheet'],
  [/\.(zip|pem|key|p12)$/i, 'an archive or a key'],
];
const SHEETS = new Set(['public/templates/employee-import.xlsx']);
const SECRETS = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, 'a private key'],
  [/\bgh[pousr]_[A-Za-z0-9]{30,}/, 'a GitHub token'],
  [/\bsk-[A-Za-z0-9_-]{30,}/, 'an API key'],
  [/\bAKIA[0-9A-Z]{16}\b/, 'an AWS key'],
  [/(SESSION_SECRET|IMPORT_KEY|API_TOKEN)["']?\s*[:=]\s*["'][A-Fa-f0-9]{32,}["']/, 'a secret value'],
];
// Egyptian national IDs are 14 digits, bank accounts longer. The demo's own are generated.
const LONG_NUMBER = /(?<![\d.#a-zA-Z-])\d{14,}(?![\d.])/g;
const NUMBERS_ALLOWED = [/^tests\//, /^src\/seed\.js$/, /^package-lock\.json$/, /\.svg$/, /^public\/vendor\//, /^assets\//];

for (const file of files) {
  for (const [pattern, what] of FORBIDDEN) if (pattern.test(file)) problems.push(`${file}: ${what}`);
  if (/\.xlsx?$/i.test(file) && !SHEETS.has(file) && !file.startsWith('tests/fixtures/')) problems.push(`${file}: a spreadsheet`);
  if (/\.(png|jpe?g|ttf|woff2|xlsx|ico)$/i.test(file)) continue;
  const text = fs.readFileSync(file, 'utf8');
  for (const [pattern, what] of SECRETS) if (pattern.test(text)) problems.push(`${file}: ${what}`);
  if (!NUMBERS_ALLOWED.some((pattern) => pattern.test(file)) && LONG_NUMBER.test(text)) problems.push(`${file}: a number of 14 digits or more`);
  LONG_NUMBER.lastIndex = 0;
  if (/\.(js|mjs)$/.test(file)) {
    const check = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' });
    if (check.status !== 0) problems.push(`${file}: does not parse\n${check.stderr.split('\n').slice(0, 4).join('\n')}`);
  }
}

if (problems.length) {
  console.error(problems.join('\n'));
  process.exit(1);
}
console.log(`${files.length} files checked, nothing private and nothing broken.`);
