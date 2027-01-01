/**
 * The log as one reader may see it. Rows about money keep who did what and when,
 * and lose the amounts for somebody who may not see pay. An old row of an employee's
 * file carried the whole file, money with it, so those lose the money fields too.
 */
import { seesPay, withoutPay } from './employee-pay.js';

const ABOUT_MONEY = /^(employee\.pay|payroll|payslip|loan|fellowship|deduction|penalty|advance|incentive|bank)/;

function clean(json, action) {
  if (!json) return json;
  if (ABOUT_MONEY.test(action)) return null;
  try {
    const value = JSON.parse(json);
    return value && typeof value === 'object' && !Array.isArray(value) ? JSON.stringify(withoutPay(value)) : json;
  } catch {
    return json;
  }
}

export const auditFor = (user, rows) =>
  seesPay(user)
    ? rows
    : rows.map((row) => ({ ...row, before_json: clean(row.before_json, row.action), after_json: clean(row.after_json, row.action) }));
