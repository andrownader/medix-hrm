/**
 * A month that is still being prepared, when something in it changes.
 *
 * It is priced again at once, and if it was already with the owner it comes back to
 * finance: he never approves figures that moved while he was looking at them. An
 * approved month is never touched.
 */
import { all, get, run } from '../db.js';
import { loanTaken, roomForLoan } from '../payroll.js';
import { loanInstallmentFor, loanOnPayslip, periodOf, periodText, recordLoanDeduction } from '../services/loan-table.js';
import { notifyUser } from '../services/notify.js';
import { accountsOf } from '../services/seats.js';
import { rebuildDraft } from './payroll.js';

/** Prices a draft again. `why` goes to the log, and to finance when the month comes back to them. */
export function priceAgain(ctx, runRow, { reason, whyAr, whyEn }) {
  if (runRow?.status !== 'draft') return false;
  const employees = rebuildDraft(ctx.db, runRow);
  run(ctx.db, 'UPDATE payroll_runs SET submitted_at = NULL WHERE id = ?', [runRow.id]);
  run(
    ctx.db,
    `INSERT INTO audit_logs (company_id, actor_user_id, action, entity_type, entity_id, after_json, ip)
     VALUES (?, ?, 'payroll.run.recompute', 'payroll_run', ?, ?, ?)`,
    [
      ctx.user.companyId,
      ctx.user.id,
      String(runRow.id),
      JSON.stringify({ reason, year: runRow.period_year, month: runRow.period_month, employees, backToFinance: Boolean(runRow.submitted_at) }),
      ctx.ip || null,
    ],
  );
  if (runRow.submitted_at) {
    const period = periodOf(runRow.period_year, runRow.period_month);
    for (const account of accountsOf(ctx.db, 'finance_manager')) {
      if (Number(account.userId) === Number(ctx.user.id)) continue;
      notifyUser(ctx.db, account.userId, {
        type: 'payroll_returned',
        titleAr: `كشف ${periodText(period)} رجع لك`,
        titleEn: `Payroll for ${periodText(period, 'en')} is back with you`,
        bodyAr: `${whyAr}. الكشف اتحسب تاني، راجعه وابعته لصاحب العمل من جديد.`,
        bodyEn: `${whyEn}. The month was priced again. Review it and send it to the owner again.`,
        link: `#/payroll/${runRow.id}`,
      });
    }
  }
  return true;
}

/** The drafts an employee has a line in, first to last. */
const draftsOf = (db, employeeId) =>
  all(
    db,
    `SELECT r.* FROM payroll_runs r WHERE r.status = 'draft'
       AND EXISTS (SELECT 1 FROM payroll_lines l WHERE l.run_id = r.id AND l.employee_id = ?)
     ORDER BY r.period_year, r.period_month`,
    [Number(employeeId)],
  );

/**
 * Prices again every month being prepared that says something else about an employee's
 * loans now: another instalment, or another balance for his payslip. Call it after the
 * change is written, inside the same transaction. Answers the months it touched.
 */
export function priceLoansAgain(ctx, employeeId, why) {
  const { db } = ctx;
  const drafts = draftsOf(db, employeeId);
  const before = drafts.map((row) => JSON.stringify(loanOnPayslip(db, row.id, employeeId)));
  // All of them are let go first and taken again in order, so an earlier month never
  // finds its instalment already promised to a later one.
  for (const row of drafts) {
    run(db, 'DELETE FROM loan_deductions WHERE run_id = ? AND applied_at IS NULL AND loan_id IN (SELECT id FROM loans WHERE employee_id = ?)', [row.id, Number(employeeId)]);
  }
  const after = drafts.map((row) => {
    const part = loanInstallmentFor(db, employeeId, row.period_year, row.period_month);
    if (!part) return 'null';
    const line = get(db, 'SELECT snapshot_json FROM payroll_lines WHERE run_id = ? AND employee_id = ?', [row.id, Number(employeeId)]);
    const taken = loanTaken(part.amount, roomForLoan(JSON.parse(line.snapshot_json || '{}').breakdown));
    recordLoanDeduction(db, { loanId: part.loan.id, runId: row.id, year: row.period_year, month: row.period_month, amount: taken });
    return JSON.stringify(part.slipFor(taken));
  });
  const touched = drafts.filter((row, index) => before[index] !== after[index]);
  for (const row of touched) priceAgain(ctx, row, why);
  return touched.map((row) => periodOf(row.period_year, row.period_month));
}

/** The run of a month, or null. */
export const runOf = (db, year, month) => get(db, 'SELECT * FROM payroll_runs WHERE period_year = ? AND period_month = ?', [Number(year), Number(month)]);

