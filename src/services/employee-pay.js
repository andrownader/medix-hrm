/**
 * What an employee is paid, kept apart from the rest of his file: only the owner,
 * the system manager and the finance manager ever see it, and everybody else is
 * refused before a number is read or written.
 */
import { all, get } from '../db.js';
import { forbidden } from '../http.js';
import { can } from '../auth.js';
import { accountsOf } from './seats.js';
import { notifyUser } from './notify.js';
import { representative } from './representatives.js';

/** The columns of an employee's row that carry money, or how the money is paid. */
export const PAY_COLUMNS = ['pay_basis', 'basic_salary', 'shift_rate', 'monthly_salary', 'hourly_rate', 'pay_by_percent', 'work_percent', 'pay_method', 'bank_name', 'bank_account'];
/** The same, with what is kept beside each price: the department a shift is worked in. */
export const PAY_FIELDS = [...PAY_COLUMNS, 'shift_rates', 'shift_departments'];

export const seesPay = (user) => can(user, 'employees.view_sensitive');
export const writesPay = (user) => can(user, 'employees.pay_manage');

const NO_PAY = 'المرتب والحساب البنكي بيكتبهم المدير المالي. احفظ باقي البيانات، وهو هيوصله إشعار.';

/** A request with a pay field in it, even an empty one, from somebody who may not write pay. */
export function refusePayFields(user, body) {
  if (writesPay(user)) return;
  if (PAY_FIELDS.some((key) => body?.[key] !== undefined)) throw forbidden(NO_PAY);
}

/** A row without its money, for a log or an answer that goes to more people. */
export function withoutPay(row) {
  if (!row) return row;
  return Object.fromEntries(Object.entries(row).filter(([key]) => !PAY_COLUMNS.includes(key)));
}

/**
 * True, in SQL over `employees e`, for somebody paid for his work and not for his
 * time: no attendance, so no shift, absence, lateness or overtime ever prices him.
 */
export const OUTSIDE_ATTENDANCE = `(e.pay_by_percent = 1 OR ${representative('e.id')})`;

/**
 * True, in SQL over `employees e`, for somebody whose pay is still to be written:
 * no hourly or monthly amount for a person paid that way, or a shift he works with
 * no price. The old single price counts for his main shift. A share of his work has a
 * fixed part that may be empty, so it is missing only when both are.
 */
const PRICED = (shift) => `EXISTS (SELECT 1 FROM employee_shift_rates r WHERE r.employee_id = e.id AND r.shift_id = ${shift} AND r.rate > 0)`;
export const PAY_MISSING = `(CASE
  WHEN e.pay_by_percent = 1 THEN COALESCE(e.monthly_salary, 0) <= 0 AND COALESCE(e.work_percent, 0) <= 0
  WHEN ${representative('e.id')} THEN e.pay_basis <> 'monthly' OR COALESCE(e.monthly_salary, 0) <= 0
  WHEN e.pay_basis = 'hourly' THEN COALESCE(e.hourly_rate, 0) <= 0
  WHEN e.pay_basis = 'monthly' THEN COALESCE(e.monthly_salary, 0) <= 0 AND COALESCE(e.shift_rate, 0) <= 0
    AND NOT EXISTS (SELECT 1 FROM employee_shift_rates r WHERE r.employee_id = e.id AND r.rate > 0)
  ELSE CASE WHEN EXISTS (SELECT 1 FROM employee_shifts w WHERE w.employee_id = e.id)
    THEN EXISTS (SELECT 1 FROM employee_shifts w WHERE w.employee_id = e.id AND NOT ${PRICED('w.shift_id')}
      AND NOT (w.is_primary = 1 AND COALESCE(e.shift_rate, 0) > 0))
    ELSE COALESCE(e.shift_rate, 0) <= 0 AND NOT ${PRICED('e.shift_id')} END
  END)`;

export const payIsMissing = (db, employeeId) =>
  Boolean(get(db, `SELECT ${PAY_MISSING} AS missing FROM employees e WHERE e.id = ?`, [Number(employeeId)])?.missing);

/**
 * Tells every finance manager, at once, that somebody is waiting for his pay. One
 * person: the link opens the pay part of his card. A whole file: one notice that
 * opens the list. With no finance manager the system manager is told.
 */
export function askForPay(db, employeeIds) {
  const waiting = employeeIds.filter((id) => payIsMissing(db, id));
  if (!waiting.length) return 0;
  let people = accountsOf(db, 'finance_manager');
  if (!people.length) people = accountsOf(db, 'super_admin');
  const one = waiting.length === 1 ? get(db, 'SELECT * FROM employees WHERE id = ?', [Number(waiting[0])]) : null;
  const notice = one
    ? {
        titleAr: `اكتب مرتب ${one.first_name_ar} ${one.last_name_ar}`,
        titleEn: `Enter the pay of ${one.first_name_en} ${one.last_name_en}`,
        bodyAr: `${one.employee_code} مستني المرتب: اختار بالشفت أو بالشهر أو بالساعة واكتب المبلغ.`,
        bodyEn: `${one.employee_code} is waiting for his pay: per shift, monthly or hourly, and the amount.`,
        link: `#/employees/${one.id}/pay`,
      }
    : {
        titleAr: `${waiting.length} موظف مستنيين المرتب`,
        titleEn: `${waiting.length} employees are waiting for their pay`,
        bodyAr: 'اتضافوا من ملف إكسل من غير مرتبات. افتح القايمة واكتب لكل واحد.',
        bodyEn: 'They were added from an Excel file without pay. Open the list and enter each one.',
        link: '#/employees',
      };
  for (const { userId } of people) notifyUser(db, userId, { type: 'employee_pay', ...notice });
  return people.length;
}

/** The short list finance works through, newest first. */
export const waitingForPay = (db) =>
  all(
    db,
    `SELECT e.id, e.employee_code, e.first_name_ar, e.last_name_ar, e.first_name_en, e.last_name_en, e.created_at,
            d.name_ar AS department_ar, d.name_en AS department_en
     FROM employees e JOIN departments d ON d.id = e.department_id
     WHERE e.archived_at IS NULL AND e.employment_status <> 'terminated' AND ${PAY_MISSING} ORDER BY e.id DESC`,
  ).map((row) => ({
    id: row.id,
    code: row.employee_code,
    nameAr: `${row.first_name_ar} ${row.last_name_ar}`,
    nameEn: `${row.first_name_en} ${row.last_name_en}`,
    departmentAr: row.department_ar,
    departmentEn: row.department_en,
    addedAt: row.created_at,
  }));
