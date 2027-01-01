/**
 * What the system says to a person it says in Arabic. The few messages left in English
 * answer a program that asked wrongly, never somebody on a screen.
 *
 * Run with: node tests/plain-words.test.js
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { check, finish } from './helpers/app.js';

const TECHNICAL = [
  /must be a list/, /must be one of/, /decision must be/, /action must be/, /^Unknown (permission|request type|channel|report type|approval seat)/,
  /^Expected an object/, /^Invalid (setting key|JSON body)/, /^Each entry needs/, /^entries is required/, /^Use \/api\//,
];
const english = [];
for (const file of execFileSync('git', ['ls-files', 'src'], { encoding: 'utf8' }).split('\n').filter((name) => name.endsWith('.js') && fs.existsSync(name))) {
  const text = fs.readFileSync(file, 'utf8');
  for (const match of text.matchAll(/(?:badRequest|conflict|forbidden|notFound|unauthorized)\(\s*(['`"])([^\n]*?)\1\s*[,)]/g)) {
    if (/[\u0600-\u06ff]/.test(match[2]) || TECHNICAL.some((pattern) => pattern.test(match[2]))) continue;
    english.push(`${file}:${text.slice(0, match.index).split('\n').length} ${match[2]}`);
  }
}
check('every refusal a person can meet is in Arabic', english.length === 0, english);
finish();
