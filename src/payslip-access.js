import { can } from './auth.js';
import { get } from './db.js';

/**
 * An employee email has to look like an address and must not copy a login name.
 */
export function employeeEmailProblem(db, email, employeeId = null) {
  const value = String(email || '').trim();
  if (!value) return null;
  if (!value.includes('@')) return 'Employee email must contain @';
  const taken = get(
    db,
    'SELECT id FROM users WHERE username = ? COLLATE NOCASE AND (? IS NULL OR employee_id IS NULL OR employee_id <> ?)',
    [value, employeeId, employeeId],
  );
  if (taken) return 'Employee email cannot match an existing username';
  return null;
}

/** Anybody's payslip, the payroll sheet and the bank file: one permission, given on the access screen. */
export const canPrintAnyPayslip = (user) => can(user, 'payroll.print');

/** His own sheet always; anybody else's only with the permission. */
export function canPrintPayslip(user, line) {
  if (!user || !line) return false;
  if (user.employeeId && Number(line.employee_id) === Number(user.employeeId)) return true;
  return canPrintAnyPayslip(user);
}

/** The Arabic refusal a person reads when he is not allowed. */
export const PAYSLIP_REFUSAL = 'كشف الراتب متاح لصاحبه ولصاحب العمل والمدير المالي بس';
