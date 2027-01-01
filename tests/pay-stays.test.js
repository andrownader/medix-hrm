/**
 * A whole month of the made-up lab, to the piastre: fifty people paid in every way there
 * is, with lateness, absence, overtime, a loan, bonuses and a share of somebody's work.
 * A change anywhere that moves anybody's pay is named here, with who and by how much.
 *
 * If the change is meant: node tests/pay-stays.test.js --accept, and the new figures go
 * in with it, where whoever reviews the change sees them.
 *
 * Run with: node tests/pay-stays.test.js
 */
import './helpers/steady-clock.mjs';
import fs from 'node:fs';
import { check, finish } from './helpers/app.js';
import { openDatabase, all, get, run } from '../src/db.js';
import { buildLab } from '../src/demo-lab.js';
import { fillRunLines } from '../src/api/payroll.js';

const KEPT = new URL('./fixtures/pay-stays.json', import.meta.url);
if (process.env.TEST_DAY && process.env.TEST_DAY !== '2026-12-30') {
  console.log('The figures belong to the steady day; nothing to compare on another one.');
  process.exit(0);
}

const db = openDatabase(':memory:');
buildLab(db, 'nobody signs in here');
const idOf = (code) => get(db, 'SELECT id FROM employees WHERE employee_code = ?', [code]).id;
const [year, month] = [2026, 12];
const adjust = (code, kind, source, amount, why) =>
  run(db, `INSERT INTO payroll_adjustments (company_id, employee_id, period_year, period_month, kind, source, amount, reason_ar) VALUES (1, ?, ?, ?, ?, ?, ?, ?)`, [idOf(code), year, month, kind, source, amount, why]);
adjust('EMP-0006', 'incentive', 'single', 250, 'حافز');
adjust('EMP-0007', 'incentive', 'bonus', 1000, 'مكافأة');
adjust('EMP-0017', 'incentive', 'greeting', 300, 'معايدة');
adjust('EMP-0018', 'deduction', 'single', 175.5, 'خصم');
for (const row of all(db, 'SELECT id FROM employees WHERE pay_by_percent = 1')) {
  run(db, 'INSERT INTO employee_month_work (employee_id, period_year, period_month, work_amount) VALUES (?, ?, ?, 41250)', [row.id, year, month]);
}
const runId = Number(run(db, "INSERT INTO payroll_runs (company_id, period_year, period_month, status) VALUES (1, ?, ?, 'draft')", [year, month]).lastInsertRowid);
fillRunLines(db, runId, year, month);
const now = Object.fromEntries(
  all(db, 'SELECT employee_code AS code, pay_basis AS basis, gross_amount AS gross, deduction_amount AS deductions, net_amount AS net, loan_amount AS loan FROM payroll_lines WHERE run_id = ? ORDER BY employee_code', [runId])
    .map(({ code, ...line }) => [code, line]),
);

if (process.argv.includes('--accept')) {
  fs.writeFileSync(KEPT, `{\n${Object.entries(now).map(([code, line]) => `  ${JSON.stringify(code)}: ${JSON.stringify(line)}`).join(',\n')}\n}\n`);
  console.log(`Kept ${Object.keys(now).length} people.`);
  process.exit(0);
}
const kept = JSON.parse(fs.readFileSync(KEPT, 'utf8'));
const moved = [...new Set([...Object.keys(kept), ...Object.keys(now)])]
  .filter((code) => JSON.stringify(kept[code]) !== JSON.stringify(now[code]))
  .map((code) => `${code}: net ${kept[code]?.net ?? '—'} -> ${now[code]?.net ?? '—'}`);
const ways = new Set(Object.values(kept).map((line) => line.basis));
check('the month holds everybody, paid in every way there is', Object.keys(kept).length >= 50 && ['per_shift', 'monthly', 'hourly'].every((way) => ways.has(way)) && Object.values(kept).some((line) => line.loan > 0), [...ways]);
check(`nobody's pay moved${moved.length ? `, or the change is meant (see the top of this file): ${moved.length} people` : ''}`, moved.length === 0, moved.slice(0, 12));
finish();
