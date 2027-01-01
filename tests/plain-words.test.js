/**
 * What the system says to a person it says in Arabic. The few messages left in English
 * answer a program that asked wrongly, never somebody on a screen. And a page never
 * shows the word «null»: the browser writes it when it is handed an empty place.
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

/** The parts of a call, from just after its bracket. Strings and nested brackets are kept whole. */
function partsOf(text, from) {
  const parts = [];
  let [start, depth, quote] = [from, 0, null];
  for (let i = from; i < text.length; i += 1) {
    const c = text[i];
    if (quote) {
      if (c === '\\') i += 1;
      else if (c === quote) quote = null;
    } else if (c === "'" || c === '"' || c === '`') quote = c;
    else if ('([{'.includes(c)) depth += 1;
    else if (')]}'.includes(c)) {
      if (depth === 0) return [...parts, text.slice(start, i).trim()];
      depth -= 1;
    } else if (c === ',' && depth === 0) {
      parts.push(text.slice(start, i).trim());
      start = i + 1;
    }
  }
  return parts;
}
const empty = [];
// `h()` drops an empty child; the browser's own replaceChildren() and append() do not.
for (const file of execFileSync('git', ['ls-files', 'public/js'], { encoding: 'utf8' }).split('\n').filter((name) => name.endsWith('.js') && fs.existsSync(name))) {
  const text = fs.readFileSync(file, 'utf8').replace(/^\s*\/\/.*$/gm, '').replace(/\s\/\/ .*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, (note) => note.replace(/[^\n]/g, ' '));
  for (const call of text.matchAll(/\.(?:replaceChildren|append|prepend|replaceWith)\(/g)) {
    for (const part of partsOf(text, call.index + call[0].length)) {
      if (!part.startsWith('...') && /(?::|\?\?|\|\|)\s*(?:null|undefined|false)$/.test(part)) empty.push(`${file}:${text.slice(0, call.index).split('\n').length} ${part.slice(0, 60)}`);
    }
  }
}
check('no page hands the browser an empty place to write «null» in', empty.length === 0, empty);
finish();
