/**
 * Every helper a screen uses has to be imported.
 *
 * A missing import is invisible until somebody opens that screen: the browser
 * throws "X is not defined" and the page shows a generic error. That is exactly
 * how the employee card broke in production (the bank fields used `field` while
 * the file never imported it), and no server test could see it.
 *
 * This checks the source instead of a browser: a ui.js helper named in a view
 * must appear in that file's import list.
 *
 * Run with: node tests/frontend-imports.test.js
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const UI = path.join(ROOT, 'public', 'js', 'ui.js');
const DIRS = [path.join(ROOT, 'public', 'js'), path.join(ROOT, 'public', 'js', 'views')];

let passed = 0;
let failed = 0;
function check(name, condition, detail) {
  if (condition) {
    passed += 1;
    console.log(`  \x1b[32m✓\x1b[0m ${name}`);
  } else {
    failed += 1;
    console.log(`  \x1b[31m✗\x1b[0m ${name}${detail ? ` — ${JSON.stringify(detail).slice(0, 400)}` : ''}`);
  }
}

const uiSource = fs.readFileSync(UI, 'utf8');
const uiExports = [...uiSource.matchAll(/export function ([A-Za-z0-9_]+)/g)].map((match) => match[1]);
// The distinctive helpers: names that are unlikely to be a local variable, so a
// hit is a real use of the shared component.
const WATCHED = [
  'field',
  'modal',
  'confirmDialog',
  'pagination',
  'emptyState',
  'statusBadge',
  'toneBadge',
  'statCard',
  'sparkline',
  'lineChart',
  'chartLegend',
  'barList',
  'avatar',
  'initials',
  'pageHead',
  'brandMark',
  'logoMark',
  'skeletonList',
  'icon',
  'toast',
  'textarea',
].filter((name) => uiExports.includes(name));

function importedFrom(file, target) {
  const source = fs.readFileSync(file, 'utf8');
  const names = new Set();
  const blocks = source.matchAll(/import\s*\{([^}]*)\}\s*from\s*['"]([^'"]+)['"]/g);
  for (const block of blocks) {
    const [, list, from] = block;
    if (!from.endsWith(target)) continue;
    for (const raw of list.split(',')) {
      const name = raw.trim().split(/\s+as\s+/)[0].trim();
      if (name) names.add(name);
    }
  }
  return names;
}

const files = [];
for (const dir of DIRS) {
  for (const entry of fs.readdirSync(dir)) {
    if (entry.endsWith('.js')) files.push(path.join(dir, entry));
  }
}

console.log('\n\x1b[1mFrontend imports\x1b[0m');
check('ui.js exports the shared helpers', WATCHED.length >= 15, WATCHED.length);

const offenders = [];
for (const file of files) {
  const source = fs.readFileSync(file, 'utf8');
  const imported = importedFrom(file, 'ui.js');
  const isUi = file === UI;
  if (isUi) continue;
  for (const name of WATCHED) {
    // A use, not a definition: `name(` where it is not preceded by a dot
    // (a method call on some object is somebody else's function).
    const used = new RegExp(`(^|[^.\\w])${name}\\s*\\(`, 'm').test(source);
    if (used && !imported.has(name)) offenders.push({ file: path.relative(ROOT, file), name });
  }
}
check('no screen calls a ui helper it did not import', offenders.length === 0, offenders);

// The specific regression: the employee card's bank fields.
const employeeView = fs.readFileSync(path.join(ROOT, 'public', 'js', 'views', 'employees.js'), 'utf8');
check('the employee card imports field() for its bank fields', importedFrom(path.join(ROOT, 'public', 'js', 'views', 'employees.js'), 'ui.js').has('field'));
check('and it still uses it', /field\(/.test(employeeView));

// The router must not fall back to a bare "unexpected error" for a broken screen.
const appSource = fs.readFileSync(path.join(ROOT, 'public', 'js', 'app.js'), 'utf8');
check('a broken screen shows the error message, not only a generic line', /err\.screenFailed/.test(appSource) && /detail/.test(appSource));
check('and uncaught errors are reported to the user', /unhandledrejection/.test(appSource) && /addEventListener\('error'/.test(appSource));

console.log(`\nResult: ${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
