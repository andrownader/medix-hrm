import { get, getSetting } from './db.js';

/**
 * Who may print a payslip.
 *
 * The owner's rule, in his words: the employee whose sheet it is, plus Taha,
 * Ramy and himself. HR is not on that list, even though HR runs everything else
 * about people, so this is an allowlist of accounts rather than a role: a new
 * super admin does not inherit it by accident.
 *
 * The accounts are matched on the login name or the email, whichever the
 * account has, because that is how the owner names them.
 */
export const PAYSLIP_PRINTERS = ['andrownader@gmail.com', 'dr.ramy', 'mr.taha'];

/**
 * The list itself, so an account can be added without a new build: the setting
 * `payroll.payslip_printers` holds extra names, comma separated, on top of the
 * three above.
 */
export function printerList(db) {
  const extra = getSetting(db, 'payroll.payslip_printers', '');
  const names = String(extra || '')
    .split(',')
    .map((value) => value.trim().toLowerCase())
    .filter(Boolean);
  return [...new Set([...PAYSLIP_PRINTERS, ...names])];
}

/** The names an account can be recognised by. */
export function accountKeys(db, user) {
  if (!user) return [];
  const row = get(
    db,
    `SELECT u.username, u.email, r.key AS role_key
     FROM users u JOIN roles r ON r.id = u.role_id WHERE u.id = ?`,
    [user.id],
  );
  const keys = [];
  if (row?.username) keys.push(row.username);
  // An employee login is the employee code; the email on that account is not a
  // printer name, even when it happens to match one.
  if (row?.role_key && row.role_key !== 'employee' && row.email) keys.push(row.email);
  return keys.map((value) => String(value).trim().toLowerCase()).filter(Boolean);
}

/**
 * An employee email has to look like an address and must not copy a login name,
 * so it cannot be used to sit on a printer username.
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

/** True for the three accounts that may print anyone's payslip. */
export function canPrintAnyPayslip(db, user) {
  if (!user) return false;
  const allowed = printerList(db);
  return accountKeys(db, user).some((key) => allowed.includes(key));
}

/**
 * True when this account may print this line: his own sheet always, anyone's
 * sheet only for the three accounts above.
 */
export function canPrintPayslip(db, user, line) {
  if (!user || !line) return false;
  if (user.employeeId && Number(line.employee_id) === Number(user.employeeId)) return true;
  return canPrintAnyPayslip(db, user);
}

/** The Arabic refusal a person reads when he is not allowed. */
export const PAYSLIP_REFUSAL = 'كشف الراتب متاح للموظف صاحب الكشف ولمديري الرواتب فقط';
