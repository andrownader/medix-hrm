/**
 * The check that tells people what a change touches tells the truth.
 *
 * Run with: node tests/what-changed.test.js
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { check, finish } from './helpers/app.js';
import { explain, inWords } from '../scripts/what-changed.mjs';
import { PARTS, homeOf } from '../scripts/parts.mjs';

const files = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard'], { encoding: 'utf8' }).split('\n').filter((file) => file && fs.existsSync(file));
const read = (file) => fs.readFileSync(file, 'utf8');
const look = (changed, more = {}) => explain({ changed, files, read, ...more });
const keys = (parts) => parts.map((part) => part.key);
const said = (result, words) => result.warnings.some((row) => row.en.includes(words));

const homeless = files.filter((file) => !homeOf(file));
check('every file of the system belongs to a part (scripts/parts.mjs)', homeless.length === 0, homeless);
check('every part has files and says its name in both languages', PARTS.every((part) => part.ar && part.en && files.some((file) => homeOf(file) === part)), PARTS.filter((part) => !files.some((file) => homeOf(file) === part)).map((part) => part.key));
const tests = files.filter((file) => /^tests\/[^/]+\.test\.js$/.test(file)).map((file) => file.slice(6, -8));
check('every part with pages has tests of its own', PARTS.filter((part) => part.pages.length && !tests.some((name) => part.tests.test(name))).length === 0, keys(PARTS.filter((part) => part.pages.length && !tests.some((name) => part.tests.test(name)))));

const payroll = look(['src/payroll.js']);
check('a change in the pay formula is a change in pay', keys(payroll.direct).join() === 'pay' && said(payroll, 'touches money'));
check('and the advance and the deductions that lean on it are named', keys(payroll.indirect).includes('deductions'), keys(payroll.indirect));
const time = look(['src/time.js']);
check('a change in the clock names leave and pay, which lean on it', ['leave', 'pay'].every((key) => keys(time.indirect).includes(key)) && said(time, 'leans on what is'), keys(time.indirect));
check('a new database layout asks for a backup', said(look(['src/migrations.js', 'cloudflare/schema.sql']), 'fresh backup'));
check('a command that deletes is pointed out', said(look(['src/api/loans.js'], { added: { 'src/api/loans.js': ["run(db, 'DELETE FROM loans')"] } }), 'delete data in: src/api/loans.js'));
check('a deleted test is pointed out', said(look(['tests/e2e.test.js'], { deleted: ['tests/e2e.test.js'] }), 'fewer checks'));
check('so is a check that was taken out of one', said(look(['tests/e2e.test.js'], { removed: { 'tests/e2e.test.js': ["check('a', true);", "check('b', true);"] }, added: { 'tests/e2e.test.js': ["check('a', true);"] } }), '1 fewer'));
check('sign-in, publishing and the checks each have their own word', said(look(['src/auth.js']), 'each role') && said(look(['wrangler.jsonc']), 'published') && said(look(['.github/workflows/check.yml']), 'not enough'));
check('code with no test is pointed out, words alone are not', said(look(['src/api/loans.js']), 'no check changed') && !said(look(['public/js/words/pay.js']), 'no check changed'));
check('a document touches nothing', look(['docs/x.md']).warnings.length === 0);
check('the answer names the page to open and who opens it', /#\/payroll/.test(inWords(payroll)) && /المدير المالي/.test(inWords(payroll)));

finish();
