import { shiftForEmployee } from '../services/shift-times.js';
import { all, companyTimezone, get } from '../db.js';
import { forbidden } from '../http.js';
import { can } from '../auth.js';
import { assignedShiftId, shiftDepartmentsFor, shiftRatesFor } from '../payroll.js';
import { OUTSIDE_ATTENDANCE } from '../services/employee-pay.js';
import { openDays } from '../services/open-days.js';
import { addDays, toDateString } from '../time.js';

/**
 * Payroll readiness: what would stop a correct run, per employee.
 *
 * The payroll run refuses to be approved when a day that needs a price has none.
 * Before the month has any attendance there is nothing to price, so the same
 * problem has to be found from the configuration: the basis, the price of every
 * shift the employee is enabled on, the shift assignment, the department, the
 * hire date and the bank account. One row per employee, one line per gap, so the
 * owner can fix the whole month from one screen instead of opening 33 files.
 *
 * Whoever may not see pay reads what is missing and for whom, never an amount: a
 * price he may not see is not sent to him at all.
 *
 * The severities are the run's own behaviour, not an opinion:
 *   block  the run will refuse, or the line will come out wrong
 *   warn   the run works but something else breaks (the bank file, a report)
 */

const BASIS_LABELS = {
  per_shift: ['بالشفت', 'Per shift'],
  monthly: ['بالشهر', 'Monthly'],
  hourly: ['بالساعة', 'Hourly'],
  percent: ['نسبة من الشغل', 'Share of his work'],
};

function issue(code, severity, labelAr, labelEn, detail = null) {
  return { code, severity, labelAr, labelEn, detail };
}

/** One employee's gaps, from the data the run actually reads. */
function inspectEmployee(db, employee, { shifts }) {
  const issues = [];
  // Somebody who works outside has no shift to be assigned or priced.
  const outside = Boolean(employee.outside_attendance);
  const byPercent = Number(employee.pay_by_percent) === 1;
  const basis = outside
    ? 'monthly'
    : ['per_shift', 'monthly', 'hourly'].includes(employee.pay_basis)
      ? employee.pay_basis
      : 'per_shift';
  if (!employee.pay_basis) {
    issues.push(issue('no_basis', 'block', 'أساس الأجر مش محدد', 'No pay basis'));
  }

  // The shifts this employee is enabled on, with their prices.
  const enabled = all(db, 'SELECT shift_id FROM employee_shifts WHERE employee_id = ?', [employee.id]).map(
    (row) => Number(row.shift_id),
  );
  const rates = shiftRatesFor(db, employee.id);
  const shiftDepartments = shiftDepartmentsFor(db, employee.id);
  const assigned = assignedShiftId(db, employee);
  const shiftRows = (outside ? [] : enabled.length ? enabled : assigned ? [assigned] : []).map((shiftId) => {
    const shift = shiftForEmployee(db, shifts.find((row) => Number(row.id) === Number(shiftId)) || null, employee.id);
    const rate = rates.has(Number(shiftId)) ? Number(rates.get(Number(shiftId))) : null;
    return {
      id: Number(shiftId),
      nameAr: shift?.name_ar || `#${shiftId}`,
      nameEn: shift?.name_en || `#${shiftId}`,
      startTime: shift?.start_time || null,
      endTime: shift?.end_time || null,
      enabled: enabled.includes(Number(shiftId)),
      rate,
      // Null means the shift falls back to the employee's own department.
      departmentId: shiftDepartments.get(Number(shiftId)) ?? null,
    };
  });

  if (!shiftRows.length && !outside) {
    issues.push(issue('no_shift', 'block', 'مفيش شفت مسند', 'No shift assigned'));
  }
  const unpriced = shiftRows.filter((row) => row.rate == null || !(row.rate > 0));
  if (basis === 'per_shift' && unpriced.length) {
    issues.push(
      issue(
        'no_shift_price',
        'block',
        'ناقص سعر الشفت',
        'Shift price missing',
        unpriced.map((row) => row.nameAr).join(' · '),
      ),
    );
  }
  if (basis === 'hourly' && !(Number(employee.hourly_rate) > 0)) {
    issues.push(issue('no_hourly_rate', 'block', 'ناقص سعر الساعة', 'Hourly rate missing'));
  }
  if (outside) {
    const fixed = employee.pay_basis === 'monthly' && Number(employee.monthly_salary) > 0;
    if (!fixed && !(byPercent && Number(employee.work_percent) > 0)) {
      issues.push(issue('no_outside_pay', 'block', 'ناقص المرتب الثابت أو النسبة', 'Fixed salary or percentage missing'));
    }
  } else if (basis === 'monthly') {
    const hasSalary = Number(employee.monthly_salary) > 0;
    const hasAssignedPrice = shiftRows.some((row) => Number(row.id) === Number(assigned) && row.rate > 0);
    if (!hasSalary && !hasAssignedPrice) {
      issues.push(
        issue('no_monthly', 'block', 'ناقص الراتب الشهري أو سعر الشفت', 'Monthly salary or shift price missing'),
      );
    }
  }

  // The run prices absence and lateness from the assigned shift, so it is needed
  // even for an employee who is paid monthly.
  if (outside || (!employee.shift_id && !enabled.length)) {
    // no shift to have, or already reported as no_shift
  } else if (!employee.shift_id) {
    issues.push(issue('no_primary_shift', 'warn', 'مفيش شفت أساسي في الملف', 'No primary shift on the record'));
  }

  if (!employee.department_id || !employee.department_name_ar) {
    issues.push(issue('no_department', 'warn', 'مفيش قسم', 'No department'));
  } else if (employee.department_name_ar === 'غير محدد') {
    issues.push(issue('placeholder_department', 'warn', 'القسم «غير محدد»', 'Department is “Not assigned”'));
  }
  if (!employee.hire_date) {
    issues.push(issue('no_hire_date', 'warn', 'تاريخ التعيين ناقص', 'Hire date missing'));
  }
  // Only a bank-paid person needs an account; cash needs nothing.
  if (employee.pay_method !== 'manual' && !employee.bank_account) {
    issues.push(issue('no_bank', 'warn', 'مفيش رقم حساب بنكي', 'No bank account'));
  }
  // The calendar is read per religion, so an empty one is a warning: this person
  // gets the national holidays only, and the owner should know before the run.
  if (!['muslim', 'christian'].includes(employee.religion)) {
    issues.push(issue('no_religion', 'warn', 'الديانة مش محددة', 'Religion not set'));
  }
  if (!employee.employment_status || employee.employment_status !== 'active') {
    issues.push(issue('not_active', 'warn', 'حالة التوظيف مش «نشط»', 'Employment status is not active'));
  }

  const blocks = issues.filter((row) => row.severity === 'block').length;
  return {
    employeeId: employee.id,
    code: employee.employee_code,
    nameAr: `${employee.first_name_ar} ${employee.last_name_ar}`.trim(),
    nameEn: `${employee.first_name_en || ''} ${employee.last_name_en || ''}`.trim(),
    departmentId: employee.department_id,
    departmentAr: employee.department_name_ar,
    departmentEn: employee.department_name_en,
    shiftId: employee.shift_id,
    shiftAr: employee.shift_name_ar,
    shiftEn: employee.shift_name_en,
    payBasis: basis,
    payBasisAr: BASIS_LABELS[byPercent ? 'percent' : basis][0],
    payBasisEn: BASIS_LABELS[byPercent ? 'percent' : basis][1],
    payByPercent: byPercent,
    workPercent: employee.work_percent != null ? Number(employee.work_percent) : null,
    monthlySalary: employee.monthly_salary != null ? Number(employee.monthly_salary) : null,
    hourlyRate: employee.hourly_rate != null ? Number(employee.hourly_rate) : null,
    hireDate: employee.hire_date || null,
    bankName: employee.bank_name || null,
    bankAccount: employee.bank_account || null,
    shifts: shiftRows,
    issues,
    blocked: blocks > 0,
    blockCount: blocks,
  };
}

/** The same row without its money: which price is missing stays, what a price is goes. */
function withoutMoney(item) {
  return {
    ...item,
    payBasis: null,
    payBasisAr: null,
    payBasisEn: null,
    payByPercent: null,
    workPercent: null,
    monthlySalary: null,
    hourlyRate: null,
    bankName: null,
    bankAccount: null,
    shifts: item.shifts.map(({ rate, ...shift }) => ({ ...shift, rate: null, priced: rate > 0 })),
  };
}

/** What this account may see and fix here: pay is one permission, the rest of the file another. */
function access(user) {
  if (!can(user, 'payroll.view') && !can(user, 'employees.manage')) {
    throw forbidden('جاهزية المرتبات للمدير المالي وصاحب العمل والموارد البشرية');
  }
  const seesPay = can(user, 'employees.view_sensitive');
  return {
    shape: seesPay ? (item) => item : withoutMoney,
    flags: { seesPay, canFixPay: seesPay && can(user, 'employees.pay_manage'), canFixFile: can(user, 'employees.manage') },
  };
}

/**
 * Days with one punch of two in the months whose pay is still open: last month and this
 * one. They are not paid until somebody completes them, and they hold nothing back.
 */
function daysToComplete(db) {
  const today = toDateString(new Date(), companyTimezone(db));
  const from = `${addDays(`${today.slice(0, 7)}-01`, -1).slice(0, 7)}-01`;
  const closed = new Set(
    all(db, "SELECT period_year, period_month FROM payroll_runs WHERE status IN ('approved', 'paid')").map((row) => `${row.period_year}-${String(row.period_month).padStart(2, '0')}`),
  );
  const days = openDays(db, { from, to: today }).filter((day) => !closed.has(day.date.slice(0, 7)));
  return { from, days: days.length, people: new Set(days.map((day) => day.employeeId)).size };
}

export function payrollReadiness(db, { companyId }) {
  const shifts = all(db, 'SELECT id, name_ar, name_en, start_time, end_time FROM shifts ORDER BY start_time, id');
  const employees = all(
    db,
    `SELECT e.*, ${OUTSIDE_ATTENDANCE} AS outside_attendance, d.name_ar AS department_name_ar, d.name_en AS department_name_en,
            s.name_ar AS shift_name_ar, s.name_en AS shift_name_en
     FROM employees e
     LEFT JOIN departments d ON d.id = e.department_id
     LEFT JOIN shifts s ON s.id = e.shift_id
     WHERE e.company_id = ? AND e.archived_at IS NULL
     ORDER BY e.employee_code`,
    [companyId],
  );
  const items = employees.map((employee) => inspectEmployee(db, employee, { shifts }));

  const byIssue = new Map();
  for (const item of items) {
    for (const row of item.issues) {
      const current = byIssue.get(row.code) || {
        code: row.code,
        severity: row.severity,
        labelAr: row.labelAr,
        labelEn: row.labelEn,
        count: 0,
      };
      current.count += 1;
      byIssue.set(row.code, current);
    }
  }
  const issues = [...byIssue.values()].sort(
    (a, b) => (a.severity === b.severity ? b.count - a.count : a.severity === 'block' ? -1 : 1),
  );

  return {
    total: items.length,
    ready: items.filter((item) => !item.issues.length).length,
    blocked: items.filter((item) => item.blocked).length,
    warned: items.filter((item) => !item.blocked && item.issues.length > 0).length,
    issues,
    items,
  };
}

export function registerPayrollReadinessRoutes(router) {
  /**
   * The readiness board.
   *
   * Finance reads it to fill the prices, HR to fill the rest of the file. Fixing a
   * value writes to the employee record, which checks the permission again.
   */
  router.get('/api/payroll/readiness', (ctx) => {
    const { shape, flags } = access(ctx.user);
    const result = payrollReadiness(ctx.db, { companyId: ctx.user.companyId });
    return {
      ...result,
      items: result.items.map(shape),
      ...flags,
      openDays: { ...daysToComplete(ctx.db), canComplete: can(ctx.user, 'attendance.manage') },
      // The same list, in the shape the screen filters on.
      filters: result.issues.map((row) => row.code),
    };
  });

  /** One employee, for the row that was just saved. */
  router.get('/api/payroll/readiness/:employeeId', (ctx) => {
    const { shape, flags } = access(ctx.user);
    const shifts = all(ctx.db, 'SELECT id, name_ar, name_en, start_time, end_time FROM shifts ORDER BY start_time, id');
    const employee = get(
      ctx.db,
      `SELECT e.*, ${OUTSIDE_ATTENDANCE} AS outside_attendance, d.name_ar AS department_name_ar, d.name_en AS department_name_en,
              s.name_ar AS shift_name_ar, s.name_en AS shift_name_en
       FROM employees e
       LEFT JOIN departments d ON d.id = e.department_id
       LEFT JOIN shifts s ON s.id = e.shift_id
       WHERE e.id = ? AND e.company_id = ?`,
      [Number(ctx.params.employeeId), ctx.user.companyId],
    );
    if (!employee) return { item: null };
    return { item: shape(inspectEmployee(ctx.db, employee, { shifts })), ...flags };
  });
}
