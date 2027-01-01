/**
 * Says in plain words what a change touches, before it reaches anybody: which parts of
 * the system, which pages to open and as whom, and what needs more care than the rest.
 *
 *   node scripts/what-changed.mjs                 this folder against origin/master
 *   node scripts/what-changed.mjs <commit>        against another commit
 *   node scripts/what-changed.mjs --md            for GitHub's summary page
 *
 * It explains; it does not stop anything. The tests stop what is broken.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PARTS, homeOf } from './parts.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const git = (...args) => execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 64e6 });

/** Files that gather everything: importing them says nothing about what a file does. */
const GATHER = new Set(['src/api/index.js', 'public/js/app.js', 'public/js/dict.js', 'src/app.js', 'server.js', 'src/db.js']);

/** Who imports whom, from the code itself. */
export function importers(files, read) {
  const map = new Map();
  for (const file of files.filter((name) => /^(src|public\/js|cloudflare)\/.*\.js$/.test(name))) {
    for (const [, target] of read(file).matchAll(/(?:from|import)\s*\(?\s*['"](\.[^'"]+)['"]/g)) {
      const to = path.posix.normalize(path.posix.join(path.posix.dirname(file), target));
      map.set(to, [...(map.get(to) || []), file]);
    }
  }
  return map;
}

/** Parts that lean on a changed file without being changed themselves. */
function leaning(changed, map) {
  const seen = new Set(changed);
  const queue = [...changed];
  while (queue.length) {
    for (const user of map.get(queue.shift()) || []) {
      if (seen.has(user) || GATHER.has(user)) continue;
      seen.add(user);
      queue.push(user);
    }
  }
  return [...seen].filter((file) => !changed.includes(file));
}

/** What a change is, from its files and the lines it adds and takes away. */
export function explain({ changed, files, read, added = {}, removed = {}, deleted = [] }) {
  const code = changed.filter((file) => !/^(tests|docs|\.github|\.githooks)\//.test(file) && !/\.md$/.test(file));
  const direct = PARTS.filter((part) => changed.some((file) => homeOf(file) === part));
  const around = leaning(code, importers(files, read));
  const indirect = PARTS.filter((part) => !direct.includes(part) && around.some((file) => homeOf(file) === part));
  const all = (map) => Object.entries(map).flatMap(([file, lines]) => lines.map((line) => ({ file, line })));
  const checks = (map) => all(map).filter(({ file, line }) => /^tests\//.test(file) && /\bcheck\(/.test(line)).length;
  const touches = (risk) => direct.some((part) => part.risk === risk);
  const warnings = [];
  const warn = (ar, en) => warnings.push({ ar, en });

  if (touches('data')) warn('التعديل بيغيّر شكل قاعدة البيانات، والموقع الحقيقي بيطبّقه لوحده أول ما يشتغل. لازم نسخة احتياطية جديدة قبل الدمج.', 'The database layout changes, and the live site applies that by itself when it starts. Save a fresh backup before the merge.');
  const erases = all(added).filter(({ file, line }) => /^(src|cloudflare)\//.test(file) && /\b(DROP\s+TABLE|DELETE\s+FROM|TRUNCATE)\b/i.test(line));
  if (erases.length) warn(`فيه أوامر بتمسح بيانات في: ${[...new Set(erases.map((row) => row.file))].join('، ')}. حد يراجعها سطر سطر.`, `There are commands that delete data in: ${[...new Set(erases.map((row) => row.file))].join(', ')}. Read each of them.`);
  if (touches('money')) warn('التعديل في الفلوس. قبل الدمج قارن كشف شهر كامل على نسخة التجربة: إجمالي الصافي وعدد الموظفين.', 'This touches money. Before the merge compare a whole month on the trial copy: the total net and the number of people.');
  else if (touches('pay') || indirect.some((part) => part.risk === 'money')) warn('التعديل مش في المرتبات نفسها، بس المرتبات بتعتمد عليه. راجع كشف شهر على نسخة التجربة.', 'Payroll itself is not changed but leans on what is. Look at a month on the trial copy.');
  if (touches('access')) warn('التعديل في الدخول أو الصلاحيات. جرّب كل دور: بيدخل، وشايف صفحاته بس.', 'Sign-in or permissions change. Try each role: it signs in and sees only its own pages.');
  if (touches('live')) warn('التعديل في طريقة النشر أو في البرامج المستخدمة. ما يتدمجش من غير مراجعة حد فاهم.', 'How the site is published, or the packages it uses, change. Do not merge without somebody who knows them.');
  const lostTests = deleted.filter((file) => /^tests\//.test(file));
  const fewer = checks(removed) - checks(added);
  if (lostTests.length || fewer > 0) warn(`الفحوصات قلّت${lostTests.length ? `: اتمسح ${lostTests.join('، ')}` : ` ${fewer}`}. فحص اتشال معناه إن حاجة ممكن تتكسر من غير ما حد يعرف.`, `There are fewer checks than before${lostTests.length ? `: deleted ${lostTests.join(', ')}` : ` (${fewer} fewer)`}. A check that is gone is something that can break unseen.`);
  if (changed.some((file) => /^(\.github\/|scripts\/test-all\.mjs)/.test(file))) warn('التعديل في الفحوصات الأوتوماتيك نفسها، فنجاحها لوحده مش كفاية.', 'The automatic checks themselves change, so their passing is not enough.');
  const working = code.filter((file) => /^(src|public\/js)\/.*\.js$/.test(file) && !/\/words\/|dict\.js$/.test(file));
  if (working.length && !changed.some((file) => /^tests\//.test(file))) warn('الكود اتغير ومفيش ولا فحص جديد معاه.', 'The code changed and no check changed with it.');
  return { direct, indirect, warnings, files: changed.length };
}

function readChange(base) {
  const from = git('merge-base', base, 'HEAD').trim();
  const list = (text) => text.split('\n').filter(Boolean);
  const untracked = list(git('ls-files', '--others', '--exclude-standard'));
  const changed = [...new Set([...list(git('diff', '--name-only', from)), ...untracked])];
  const deleted = list(git('diff', '--name-only', '--diff-filter=D', from));
  const [added, removed] = [{}, {}];
  let file = '';
  for (const line of git('diff', '--unified=0', '--no-color', from).split('\n')) {
    if (line.startsWith('diff --git ')) file = line.split(' b/').at(-1);
    else if (/^[+-](?![+-]{2} )/.test(line)) ((line[0] === '+' ? added : removed)[file] ||= []).push(line.slice(1));
  }
  for (const name of untracked) if (/\.(js|mjs|sql)$/.test(name)) added[name] = fs.readFileSync(path.join(ROOT, name), 'utf8').split('\n');
  const files = [...new Set([...list(git('ls-files')), ...untracked])].filter((name) => fs.existsSync(path.join(ROOT, name)));
  return { changed, deleted, added, removed, files, read: (name) => fs.readFileSync(path.join(ROOT, name), 'utf8') };
}

export function inWords({ direct, indirect, warnings, files }, { md = false } = {}) {
  const [h, b, e] = md ? ['## ', '**', '**'] : ['', '', ''];
  if (!files) return 'مفيش أي تعديل.\nNothing changed.';
  const named = (parts) => parts.map((part) => `- ${part.ar} · ${part.en}${part.pages.length ? `\n    ${part.who}: ${part.pages.join('  ')}` : ''}`).join('\n') || '- —';
  return [
    `${h}التعديل ده بيلمس إيه · What this change touches (${files})`, '',
    `${b}اتغير فيهم · Changed${e}`, named(direct), '',
    `${b}بيعتمدوا على اللي اتغير، جرّبهم كمان · Lean on it, try them too${e}`, named(indirect), '',
    `${b}خد بالك · Take care${e}`, warnings.map((row) => `- ⚠ ${row.ar}\n    ${row.en}`).join('\n') || '- مفيش حاجة خاصة · Nothing special', '',
  ].join('\n');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  console.log(inWords(explain(readChange(args.find((arg) => !arg.startsWith('--')) || 'origin/master')), { md: args.includes('--md') }));
}
