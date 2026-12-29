import { normalizeAccount } from './bank.js';

/**
 * How one payroll line is paid: by the bank, or in cash by hand.
 *
 * Approving a month writes the choice on its lines, so changing a person's file
 * afterwards moves the next month and never the approved one: otherwise he could
 * be in the bank file one day and on the cash sheet the next, and be paid twice.
 *
 * One way out is left open. A line approved for the bank with no account at all
 * has never been in a bank file, because the file is refused while an account is
 * missing. If the owner then pays that person by hand, the line follows.
 */
export function linePayMethod(line) {
  const now = line.employee_pay_method === 'manual' ? 'manual' : 'bank';
  if (!line.pay_method) return now;
  if (line.pay_method === 'bank' && now === 'manual' && !normalizeAccount(line.bank_account)) return 'manual';
  return line.pay_method === 'manual' ? 'manual' : 'bank';
}

/** The account to pay: the one on file today, else the one the month was approved with. */
export function lineAccount(line) {
  return normalizeAccount(line.employee_bank_account) || normalizeAccount(line.bank_account);
}

/** Written once, when the month is approved. */
export function freezePayMethods(db, runId) {
  db.prepare(
    `UPDATE payroll_lines SET
       pay_method = (SELECT CASE WHEN e.pay_method = 'manual' THEN 'manual' ELSE 'bank' END
                     FROM employees e WHERE e.id = payroll_lines.employee_id),
       bank_account = (SELECT e.bank_account FROM employees e WHERE e.id = payroll_lines.employee_id)
     WHERE run_id = ?`,
  ).run(runId);
}
