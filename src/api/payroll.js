import { all, get, run, getSetting, transaction } from '../db.js';
import { badRequest, conflict, forbidden, notFound } from '../http.js';
import { FORMULA_CONFIRMED, FORMULA_VERSION, PENDING_QUESTIONS, computePayFromDays, dayPricing, roomForLoan } from '../payroll.js';
import { applyLoanDeductions, loanInstallmentFor, loanOnPayslip, recordLoanDeduction, shortText } from '../services/loan-table.js';
import { priceLoansAgain } from './draft-months.js';
import { can } from '../auth.js';
import { loadPayRules } from '../services/pay-rules.js';
import { accountsOf, isSystemManager } from '../services/seats.js';
import { notifyEmployee, notifyUser } from '../services/notify.js';
import { OUTSIDE_ATTENDANCE } from '../services/employee-pay.js';
import { openDays } from '../services/open-days.js';
import { normalizeAccount } from '../bank.js';
import { fillBankTemplate, MAX_TEMPLATE_BYTES, readBankTemplate } from '../bank-template.js';
import { freezePayMethods, lineAccount, linePayMethod } from '../pay-method.js';
import { shiftForEmployee } from '../services/shift-times.js';
import { buildAlexBankXlsx } from '../xlsx.js';
import { buildPayslipsPdf, payslipFileName, monthFileName } from '../payslip-pdf.js';
import { canPrintAnyPayslip, canPrintPayslip, PAYSLIP_REFUSAL } from '../payslip-access.js';
import { csvEscape } from '../csv.js';
import { printedAt, sendPdf } from '../pdf/send.js';

/**
 * Payroll runs.
 *
 * Money: only the owner, the system manager and the finance manager see this
 * surface. Finance prepares a month and sends it, the owner approves it, and the
 * system manager can do either. Each is its own permission, so the access screen
 * is the one place that decides who holds it.
 */
function requirePrepare(user) {
  if (!can(user, 'payroll.manage')) throw forbidden('تجهيز كشف المرتبات للمدير المالي');
}

function requireApprove(user) {
  if (!can(user, 'payroll.approve')) throw forbidden('اعتماد كشف المرتبات لصاحب العمل');
}

function requirePayrollView(user) {
  if (!can(user, 'payroll.view')) throw forbidden('المرتبات لصاحب العمل ومدير النظام والمدير المالي بس');
}

function requirePrint(user) {
  if (!can(user, 'payroll.print')) throw forbidden('طباعة المرتبات وملف البنك لصاحب العمل والمدير المالي');
}

/** What this account may do here, so a screen shows only the buttons that work. */
const abilities = (user) => ({
  prepare: can(user, 'payroll.manage'),
  approve: can(user, 'payroll.approve'),
  print: can(user, 'payroll.print'),
});

export const monthText = (row) => `${row.period_year}-${String(row.period_month).padStart(2, '0')}`;

/** The name behind an account: the employee's, else its role. */
export function accountName(db, userId, lang = 'ar') {
  const row = get(
    db,
    `SELECT r.name_${lang} AS role, e.first_name_${lang} AS first, e.last_name_${lang} AS last
     FROM users u JOIN roles r ON r.id = u.role_id LEFT JOIN employees e ON e.id = u.employee_id WHERE u.id = ?`,
    [Number(userId || 0)],
  );
  return `${row?.first || ''} ${row?.last || ''}`.trim() || row?.role || '';
}

/** Tells every account of a role, except the one that did it. */
export function tellAccounts(db, roleKey, exceptUserId, payload) {
  for (const account of accountsOf(db, roleKey)) {
    if (Number(account.userId) !== Number(exceptUserId)) notifyUser(db, account.userId, payload);
  }
}

/** Prices a draft again from today's records. An approved month is never touched. */
export function rebuildDraft(db, runRow, rules = loadPayRules(db)) {
  if (!runRow || runRow.status !== 'draft') return 0;
  run(db, 'DELETE FROM loan_deductions WHERE run_id = ?', [runRow.id]);
  run(db, 'DELETE FROM payroll_lines WHERE run_id = ?', [runRow.id]);
  return fillRunLines(db, runRow.id, runRow.period_year, runRow.period_month, rules);
}

function monthRange(year, month) {
  const from = `${year}-${String(month).padStart(2, '0')}-01`;
  const end = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const to = `${year}-${String(month).padStart(2, '0')}-${String(end).padStart(2, '0')}`;
  return { from, to };
}

/** The flat monthly insurance deduction, if an admin has switched it on. */
function insuranceFor(db) {
  if (!getSetting(db, 'payroll.insurance_enabled', false)) return 0;
  return Number(getSetting(db, 'payroll.insurance_monthly', 10)) || 0;
}

const figure = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 });
const dayMonth = (date) => `${Number(date.slice(8, 10))}/${Number(date.slice(5, 7))}`;

/** What each rule came to on a line. A month saved before the numbers could change has one part for each. */
function ruleParts(breakdown, key) {
  // By the hour, an hour not worked was never paid, so none of them was ever taken.
  if (!breakdown || breakdown.payBasis === 'hourly') return [];
  if (breakdown.ruleUse) return breakdown.ruleUse[key] || [];
  const hour = breakdown.shiftHourlyRate ?? breakdown.hourlyRate ?? null;
  const saved = {
    late: [breakdown.latenessMultiplier ?? 2, breakdown.latenessHours, hour, breakdown.latenessDeduction],
    // A month saved before leaving early had a number of its own used the one for lateness.
    early: [breakdown.earlyDepartureMultiplier ?? breakdown.latenessMultiplier ?? 2, breakdown.earlyDepartureHours, hour, breakdown.earlyDepartureDeduction],
    overtime: [breakdown.overtimeMultiplier ?? 1, breakdown.overtimeHours, hour, breakdown.overtimeAmount],
    absence: [breakdown.absenceMultiplier ?? 3, breakdown.absentDays, breakdown.shiftRate, breakdown.absenceDeduction],
  }[key];
  const [times, quantity, price, amount] = saved.map((value) => (value == null ? null : Number(value)));
  if (!(amount > 0)) return [];
  // Two shifts with two prices: the assigned one would not explain the amount.
  const explains = price != null && Math.abs(quantity * price * times - amount) < Math.max(1, amount * 0.02);
  return [{ times, quantity, price: explains ? price : null, amount, since: null }];
}

const RULE_WORDS = {
  late: ['ساعة تأخير', 'h late', 'للساعة', 'an hour', 'بسعر ساعة كل شفت', "at each shift's hourly price"],
  early: ['ساعة انصراف مبكر', 'h early', 'للساعة', 'an hour', 'بسعر ساعة كل شفت', "at each shift's hourly price"],
  overtime: ['ساعة إضافي', 'h overtime', 'للساعة', 'an hour', 'بسعر ساعة كل شفت', "at each shift's hourly price"],
  absence: ['يوم غياب', 'days absent', 'للشفت', 'a shift', 'بسعر كل شفت', "at each shift's price"],
};

/** Every part as the sheet prints it: how much, at what price, times what, and from which day. */
function ruleRows(breakdown, key) {
  const [unitAr, unitEn, perAr, perEn, mixedAr, mixedEn] = RULE_WORDS[key];
  const parts = ruleParts(breakdown, key);
  return parts.map((part, index) => {
    const next = parts[index + 1]?.since;
    const whenAr = part.since ? ` · من ${dayMonth(part.since)}` : next ? ` · قبل ${dayMonth(next)}` : '';
    const whenEn = part.since ? ` · from ${dayMonth(part.since)}` : next ? ` · before ${dayMonth(next)}` : '';
    const quantity = figure.format(part.quantity);
    return {
      amount: part.amount,
      times: part.times,
      since: part.since,
      reasonAr: `${quantity} ${unitAr} ${part.price == null ? mixedAr : `× ${figure.format(part.price)} جنيه ${perAr}`} × ${part.times}${whenAr}`,
      reasonEn: `${quantity} ${unitEn} ${part.price == null ? mixedEn : `× ${figure.format(part.price)} EGP ${perEn}`} × ${part.times}${whenEn}`,
    };
  });
}

/** One payslip as the employee may see it: no amounts until the formula is approved. */
export function ownPayslip(db, line) {
  const company = get(db, 'SELECT name_ar, name_en FROM companies ORDER BY id LIMIT 1');
  // The shift this person actually works, for the header of the sheet.
  const assigned =
    get(
      db,
      `SELECT s.id, s.name_ar, s.name_en, s.start_time, s.end_time
       FROM employee_shifts es JOIN shifts s ON s.id = es.shift_id
       WHERE es.employee_id = ? ORDER BY es.is_primary DESC, s.start_time LIMIT 1`,
      [line.employee_id],
    ) ||
    get(
      db,
      `SELECT s.id, s.name_ar, s.name_en, s.start_time, s.end_time
       FROM employees e JOIN shifts s ON s.id = e.shift_id WHERE e.id = ?`,
      [line.employee_id],
    );
  const shift = shiftForEmployee(db, assigned, line.employee_id);
  const breakdown = line.snapshot_json ? JSON.parse(line.snapshot_json).breakdown ?? null : null;
  const adjustments = line.adjustments_json ? JSON.parse(line.adjustments_json) : null;
  const loan = loanOnPayslip(db, line.run_id, line.employee_id);
  const unpaidLeaveDays = Number(breakdown?.unpaidLeaveDays || 0);
  const openWageDays = Number(breakdown?.openWageDays || 0);
  const ruleDeductions = (key, name, labelAr, labelEn) =>
    ruleRows(breakdown, key).map((row, index) => ({ ...row, key: index ? `${name}-${index + 1}` : name, labelAr, labelEn }));
  const deductions = [
    {
      key: 'insurance',
      labelAr: 'التأمينات',
      labelEn: 'Insurance',
      amount: line.insurance_amount ?? null,
      reasonAr: 'خصم شهري ثابت',
      reasonEn: 'Flat monthly deduction',
    },
    {
      key: 'loan',
      labelAr: 'خصم قسط السلفة',
      labelEn: 'Loan instalment',
      amount: line.loan_amount ?? null,
      // With what was due, when the pay did not cover all of it.
      reasonAr: [loan?.number ? `قسط ${loan.number} من ${loan.months}` : 'قسط السلفة الشهري', shortText(loan)].filter(Boolean).join(' · '),
      reasonEn: [loan?.number ? `Instalment ${loan.number} of ${loan.months}` : 'Monthly loan instalment', shortText(loan, 'en')].filter(Boolean).join(' · '),
    },
    // A deduction the manager raised and the owner approved, with its reason.
    ...((adjustments?.deductionItems || []).map((item, index) => ({
      key: `deduction-${item.id ?? index}`,
      labelAr: 'خصم',
      labelEn: 'Deduction',
      amount: FORMULA_CONFIRMED ? item.amount : null,
      reasonAr: item.reasonAr || 'خصم معتمد',
      reasonEn: item.reasonAr || 'Approved deduction',
    }))),
    // By the month, a day of leave charged to pay takes one day's wage off.
    {
      key: 'unpaidLeave',
      labelAr: 'إجازة من غير مرتب',
      labelEn: 'Unpaid leave',
      amount: breakdown?.unpaidLeaveDeduction ?? null,
      reasonAr: `${unpaidLeaveDays} يوم × ${figure.format(breakdown?.unpaidLeaveDayRate || 0)} جنيه لليوم`,
      reasonEn: `${unpaidLeaveDays} days × ${figure.format(breakdown?.unpaidLeaveDayRate || 0)} EGP a day`,
    },
    // And so does a day with one punch, until somebody completes it.
    {
      key: 'openDays',
      labelAr: 'أيام ناقصها بصمة',
      labelEn: 'Days missing a punch',
      amount: breakdown?.openDayDeduction ?? null,
      reasonAr: `${openWageDays} يوم × ${figure.format(breakdown?.openDayRate || 0)} جنيه لليوم، مش محسوبة لحد ما تكتمل`,
      reasonEn: `${openWageDays} days × ${figure.format(breakdown?.openDayRate || 0)} EGP a day, not counted until completed`,
    },
    ...ruleDeductions('absence', 'absence', 'خصم الغياب', 'Absence'),
    // Leaving early is money too: the engine deducts it, so the sheet has to
    // show it, or the rows add up to a net nobody can reproduce.
    ...ruleDeductions('early', 'earlyDeparture', 'خصم الانصراف المبكر', 'Early departure'),
    ...ruleDeductions('late', 'lateness', 'خصم التأخير', 'Lateness'),
  ];
  return {
    id: line.id,
    periodYear: line.period_year,
    periodMonth: line.period_month,
    status: line.run_status,
    approvedAt: line.approved_at,
    companyAr: company?.name_ar || null,
    companyEn: company?.name_en || null,
    shiftAr: shift?.name_ar || null,
    shiftEn: shift?.name_en || null,
    shiftStart: shift?.start_time || null,
    shiftEnd: shift?.end_time || null,
    employeeCode: line.employee_code,
    nameAr: line.employee_name_ar,
    nameEn: line.employee_name_en,
    payBasis: line.pay_basis,
    // A share of his own work: the fixed part is the monthly salary, when he has one.
    payByPercent: Boolean(breakdown?.byPercent),
    noAttendance: Boolean(breakdown?.noAttendance),
    workPercent: line.work_percent ?? null,
    workAmount: line.work_amount ?? null,
    workShare: FORMULA_CONFIRMED ? breakdown?.workShare ?? 0 : null,
    currency: line.currency,
    shiftRate: line.shift_rate,
    monthlySalary: line.monthly_salary ?? breakdown?.monthlySalary ?? null,
    // The hourly basis: the price of an hour and the hours the punches added up
    // to, so the sheet can show the arithmetic.
    workedHours: line.worked_hours ?? breakdown?.workedHours ?? null,
    paidShifts: line.paid_shifts,
    scheduledShifts: line.scheduled_shifts,
    workedShifts: line.worked_shifts,
    leaveShifts: line.leave_shifts,
    absentShifts: line.absent_shifts,
    // Approved leave charged to pay: not paid, and not an absence.
    unpaidLeaveDays,
    // One punch of two: not paid and not an absence. A holiday among them is paid as one he did not work.
    openDays: (breakdown?.openDayList || []).length,
    openHolidays: (breakdown?.openDayList || []).filter((day) => day.holiday).length,
    // Withheld while the wage formula is still a draft.
    grossAmount: FORMULA_CONFIRMED ? line.gross_amount : null,
    deductionAmount: FORMULA_CONFIRMED ? line.deduction_amount : null,
    netAmount: FORMULA_CONFIRMED ? line.net_amount : null,
    // Paid in cash earlier in the month; the payslip shows it, its date, and
    // what is still due at the usual time.
    advanceAmount: FORMULA_CONFIRMED ? Number(line.advance_amount || 0) : null,
    advancePaidOn: line.advance_paid_on || null,
    payableAmount: FORMULA_CONFIRMED ? Number(line.payable_amount ?? line.net_amount ?? 0) : null,
    writtenOffAmount: FORMULA_CONFIRMED ? breakdown?.writtenOff ?? 0 : null,
    deductions: deductions.map((item) => ({ ...item, amount: FORMULA_CONFIRMED ? item.amount : null })),
    incentives: (adjustments?.incentives || []).map((item) => ({
      reasonAr: item.reason_ar,
      amount: FORMULA_CONFIRMED ? item.amount : null,
    })),
    incentiveAmount: FORMULA_CONFIRMED ? line.incentive_amount : null,
    // What the owner gave, each with its own occasion.
    bonuses: (adjustments?.bonuses || []).map((item) => ({
      kind: item.kind,
      labelAr: BONUS_KINDS[item.kind]?.[0] || BONUS_KINDS.bonus[0],
      labelEn: BONUS_KINDS[item.kind]?.[1] || BONUS_KINDS.bonus[1],
      reasonAr: item.reason_ar,
      amount: FORMULA_CONFIRMED ? item.amount : null,
    })),
    bonusAmount: FORMULA_CONFIRMED ? Number(line.bonus_amount || 0) : null,
    loanAmount: FORMULA_CONFIRMED ? line.loan_amount ?? 0 : null,
    // The whole loan, which instalment this is, and what is left after it.
    loan: FORMULA_CONFIRMED ? loan : null,
    deductionApprovedAmount: FORMULA_CONFIRMED ? adjustments?.deductionAmount ?? 0 : null,
    deductionItems: (adjustments?.deductionItems || []).map((item) => ({
      amount: FORMULA_CONFIRMED ? item.amount : null,
      reasonAr: item.reasonAr,
    })),
    // A public holiday is a paid day: its amount on the payslip, and how many
    // holidays the month had, so the employee can see the day was paid.
    holidayAmount: FORMULA_CONFIRMED ? breakdown?.holidayAmount ?? 0 : null,
    holidayDays: (breakdown?.holidayPay || []).length,
    holidayWorkedDays: (breakdown?.holidayPay || []).filter((day) => day.worked && !day.substitute).length,
    holidaySubstituteDays: (breakdown?.holidayPay || []).filter((day) => day.substitute).length,
    overtimeMinutes: breakdown?.overtimeMinutes ?? 0,
    overtimeHours: breakdown?.overtimeHours ?? 0,
    overtimeAmount: FORMULA_CONFIRMED ? breakdown?.overtimeAmount ?? null : null,
    overtimeRows: FORMULA_CONFIRMED ? ruleRows(breakdown, 'overtime') : [],
    hourlyRate: breakdown?.hourlyRate ?? null,
    shiftHourlyRate: breakdown?.shiftHourlyRate ?? null,
    lateHours: breakdown?.latenessHours ?? 0,
    formulaConfirmed: FORMULA_CONFIRMED,
  };
}

/** Whose turn a month is: finance until it is sent, then the owner, then nobody. */
const turnOf = (row) => (row.status !== 'draft' ? 'done' : row.submitted_at ? 'owner' : 'finance');

function serializeRun(db, row) {
  return {
    turn: turnOf(row),
    submittedAt: row.submitted_at || null,
    approvedByAr: row.approved_by_user_id ? accountName(db, row.approved_by_user_id) : null,
    approvedByEn: row.approved_by_user_id ? accountName(db, row.approved_by_user_id, 'en') : null,
    // Signed by the system manager in the owner's place.
    standIn: Boolean(row.stand_in),
    id: row.id,
    periodYear: row.period_year,
    periodMonth: row.period_month,
    status: row.status,
    formulaVersion: row.formula_version,
    formulaConfirmed: FORMULA_CONFIRMED,
    createdAt: row.created_at,
    approvedAt: row.approved_at,
    notes: row.notes,
  };
}


/**
 * What stops a run from being approved: a line with a day that has no price for
 * its shift, or a monthly line with neither a salary nor a priced shift. Reads
 * the snapshot the line was prepared with, so the screen and the approval agree.
 */
export function runPriceGaps(db, runId) {
  const lines = all(
    db,
    `SELECT employee_id, employee_code, employee_name_ar, employee_name_en, pay_basis, snapshot_json
     FROM payroll_lines WHERE run_id = ? ORDER BY employee_code`,
    [runId],
  );
  const shiftCodes = new Map(
    all(db, 'SELECT id, code, name_ar, name_en FROM shifts').map((row) => [Number(row.id), row]),
  );
  const gaps = [];
  for (const line of lines) {
    // A per-shift line with no price configured anywhere has nothing to price the
    // month with. A day that was never recorded leaves no gap to find, so this
    // check reads the configuration itself: without it a run prepared before any
    // attendance exists would approve as a month of zeros and lock it.
    if (line.pay_basis === 'per_shift') {
      const configured = get(
        db,
        `SELECT (SELECT COUNT(*) FROM employee_shift_rates r WHERE r.employee_id = ? AND r.rate > 0) AS priced,
                (SELECT COALESCE(shift_rate, 0) FROM employees WHERE id = ?) AS legacy`,
        [line.employee_id, line.employee_id],
      );
      if (!(Number(configured?.priced) > 0) && !(Number(configured?.legacy) > 0)) {
        // Name the shifts he is on, so the owner knows which price to type.
        const hisShifts = all(
          db,
          `SELECT DISTINCT shift_id FROM employee_shifts WHERE employee_id = ?
           UNION SELECT shift_id FROM employees WHERE id = ? AND shift_id IS NOT NULL`,
          [line.employee_id, line.employee_id],
        )
          .map((row) => Number(row.shift_id))
          .filter(Boolean)
          .map((id) => shiftCodes.get(id)?.name_ar || shiftCodes.get(id)?.code || `#${id}`);
        gaps.push({
          employeeCode: line.employee_code,
          nameAr: line.employee_name_ar,
          nameEn: line.employee_name_en,
          payBasis: line.pay_basis,
          days: 0,
          dates: [],
          shiftNames: hisShifts,
          monthlyNoSalary: false,
          hourlyNoRate: false,
          noPrice: true,
          reason: 'no-price-configured',
        });
        continue;
      }
    }
    let snapshot = {};
    try {
      snapshot = line.snapshot_json ? JSON.parse(line.snapshot_json) : {};
    } catch {
      snapshot = {};
    }
    const breakdown = snapshot.breakdown || {};
    // His share cannot be worked out before finance types what his work came to.
    if (breakdown.missingWork === true) {
      gaps.push({
        employeeId: line.employee_id,
        employeeCode: line.employee_code,
        nameAr: line.employee_name_ar,
        nameEn: line.employee_name_en,
        payBasis: line.pay_basis,
        days: 0,
        dates: [],
        shiftNames: [],
        workMissing: true,
        reason: 'work-not-entered',
      });
      continue;
    }
    const missing = breakdown.missingRate === true || snapshot.missingRate === true;
    if (!missing) continue;
    const detail = snapshot.missingRateDetail || breakdown.missingRateDetail || [];
    const shiftNames = [...new Set(detail.map((item) => Number(item.shiftId)).filter(Boolean))]
      .map((id) => shiftCodes.get(id)?.name_ar || shiftCodes.get(id)?.code || `#${id}`);
    gaps.push({
      employeeCode: line.employee_code,
      nameAr: line.employee_name_ar,
      nameEn: line.employee_name_en,
      payBasis: line.pay_basis,
      days: detail.length,
      dates: detail.map((item) => item.date).filter(Boolean),
      shiftNames,
      monthlyNoSalary: breakdown.missingMonthly === true,
      // He works outside, so what is missing is his fixed part or his percentage.
      outsideNoPay: breakdown.missingMonthly === true && breakdown.noAttendance === true,
      hourlyNoRate: breakdown.missingHourly === true,
      reason: breakdown.missingMonthly === true
        ? 'monthly-without-salary'
        : breakdown.missingHourly === true
          ? 'hourly-without-rate'
          : 'day-without-price',
    });
  }
  return { count: gaps.length, lines: gaps };
}

/** The Arabic sentence a person reads when a run cannot be approved yet. */
export function priceGapMessage(gaps) {
  if (!gaps.count) return '';
  const named = gaps.lines
    .slice(0, 3)
    .map((line) => {
      if (line.workMissing) return `${line.nameAr} (قيمة شغله في الشهر لسه متكتبتش)`;
      if (line.noPrice) return `${line.nameAr} (مفيش سعر شفت متسجل)`;
      if (line.outsideNoPay) return `${line.nameAr} (مندوب من غير مرتب ثابت ولا نسبة)`;
      if (line.monthlyNoSalary) return `${line.nameAr} (شهري بدون راتب شهري ولا سعر للشفت المسند)`;
      if (line.hourlyNoRate) return `${line.nameAr} (بالساعة بدون سعر للساعة)`;
      const shifts = line.shiftNames.length ? line.shiftNames.join(' و ') : 'شفت غير محدد السعر';
      const days = line.days ? ` — ${line.days} يوم` : '';
      return `${line.nameAr} (${shifts}${days})`;
    })
    .join(' · ');
  const more = gaps.count > 3 ? ` وغيرهم ${gaps.count - 3}` : '';
  if (gaps.lines.every((line) => line.workMissing)) {
    return `الكشف ناقصه قيمة شغل ${gaps.count === 1 ? 'واحد' : gaps.count} بيقبض نسبة، فمينفعش يتعمد: ${named}${more}. اكتبها وبعدها اعتمده.`;
  }
  return `الكشف فيه ${gaps.count} سطر من غير سعر شفت، فمينفعش يتعمد: ${named}${more}. حدد الأسعار وبعدها اعتمده.`;
}

/** Everybody a month pays, with all that pricing him reads from his file. */
const payrollPeople = (db) =>
  all(
    db,
    `SELECT e.id, e.employee_code, e.first_name_ar, e.last_name_ar, e.first_name_en, e.last_name_en,
            e.shift_rate, e.basic_salary, e.pay_basis, e.monthly_salary, e.hourly_rate, e.pay_by_percent, e.work_percent,
            e.shift_id, e.department_id, e.religion, ${OUTSIDE_ATTENDANCE} AS outside_attendance
     FROM employees e WHERE e.archived_at IS NULL AND e.employment_status <> 'terminated' ORDER BY e.employee_code`,
  );

/**
 * How one person is paid for a month. Somebody who works outside is never priced by
 * the shift or the hour, and a price left from before he did is not his pay.
 */
function payTerms(db, employee, year, month) {
  const basis = employee.pay_basis || 'per_shift';
  const outside = Boolean(employee.outside_attendance);
  const byPercent = Number(employee.pay_by_percent) === 1;
  return {
    payBasis: outside ? 'monthly' : basis,
    monthlySalary: outside && basis !== 'monthly' ? null : employee.monthly_salary,
    hourlyRate: employee.hourly_rate,
    payByPercent: byPercent,
    workPercent: byPercent ? employee.work_percent : null,
    workAmount: byPercent
      ? get(db, 'SELECT work_amount FROM employee_month_work WHERE employee_id = ? AND period_year = ? AND period_month = ?', [employee.id, year, month])?.work_amount ?? null
      : null,
  };
}

/** What the owner gives, apart from finance's own incentives: both are rows of `payroll_adjustments`. */
export const BONUS_KINDS = { bonus: ['مكافأة', 'Bonus'], greeting: ['معايدة', 'Holiday gift'] };
export const IS_BONUS = `source IN (${Object.keys(BONUS_KINDS).map((key) => `'${key}'`).join(', ')})`;
const sumOf = (rows) => rows.reduce((total, row) => total + Number(row.amount || 0), 0);

/** Every line of a run, priced from the days worked and the month's adjustments.
 *  Shared by run creation and by the refresh a newly approved deduction triggers,
 *  so a draft run never shows a month without its approved deductions. */
/**
 * What one person's month looks like before a run exists.
 *
 * The advance screen has to show the month's gross before payroll is prepared,
 * so it prices the month with the same helpers the run uses. A test holds this
 * to the run's own figure for the same month, so the two cannot drift apart.
 */
export function previewMonthLine(db, employee, year, month, rules = loadPayRules(db)) {
  const { from, to } = monthRange(year, month);
  const terms = payTerms(db, employee, year, month);
  const pricing = dayPricing(db, employee, from, to, { payBasis: terms.payBasis, rules });
  const insurance = insuranceFor(db);
  const extras = (which) =>
    sumOf(all(
      db,
      `SELECT amount FROM payroll_adjustments
       WHERE employee_id = ? AND period_year = ? AND period_month = ? AND kind = 'incentive' AND ${which}`,
      [employee.id, year, month],
    ));
  const loanPart = loanInstallmentFor(db, employee.id, year, month);
  const deductionRows = all(
    db,
    `SELECT amount FROM payroll_adjustments
     WHERE employee_id = ? AND period_year = ? AND period_month = ? AND kind = 'deduction'`,
    [employee.id, year, month],
  );
  const deductionItems = deductionRows.map((row) => ({ amount: Number(row.amount || 0) }));
  const pay = computePayFromDays({
    ...terms,
    pricing,
    insuranceAmount: insurance,
    incentiveAmount: extras(`NOT ${IS_BONUS}`),
    bonusAmount: extras(IS_BONUS),
    loanAmount: loanPart ? loanPart.amount : 0,
    deductionAmount: deductionItems.reduce((sum, item) => sum + item.amount, 0),
    deductionItems,
  });
  return { gross: pay.gross, deductions: pay.deductions, net: pay.net };
}

export function fillRunLines(db, runId, year, month, rules = loadPayRules(db)) {
  const { from, to } = monthRange(year, month);
    const employees = payrollPeople(db);
    for (const employee of employees) {
      // The price of one shift. Never the old basic_salary: that figure was a
      // monthly number, and treating it as a shift price would multiply it.
      // On the monthly basis the monthly figure is derived from this rate.
      // Every attendance day is priced from the shift that day carried. The
      // legacy single price is only the price of the assigned shift, and a day
      // with no price is flagged instead of borrowing another shift's rate.
      const terms = payTerms(db, employee, year, month);
      const pricing = dayPricing(db, employee, from, to, { payBasis: terms.payBasis, rules });
      const counts = pricing.counts;
      // Snapshot only. The count that will be multiplied is left null until the
      // owner says whether it is worked or scheduled shifts.
      // Insurance and incentives are adjustment lines, frozen here.
      const insurance = insuranceFor(db);
      const extras = all(
        db,
        `SELECT id, amount, reason_ar, source, ${IS_BONUS} AS is_bonus FROM payroll_adjustments
         WHERE employee_id = ? AND period_year = ? AND period_month = ? AND kind = 'incentive' ORDER BY id`,
        [employee.id, year, month],
      );
      // Finance's incentives and the owner's bonuses are two columns and never one
      // figure: each row is in exactly one of them.
      const incentives = extras.filter((row) => !row.is_bonus).map(({ id, amount, reason_ar }) => ({ id, amount, reason_ar }));
      const incentiveTotal = sumOf(incentives);
      const bonuses = extras.filter((row) => row.is_bonus).map(({ id, amount, reason_ar, source }) => ({ id, amount, reason_ar, kind: source }));
      const bonusTotal = sumOf(bonuses);
      // The loan installment due this month, if the employee has an active loan.
      const loanPart = loanInstallmentFor(db, employee.id, year, month);
      // Deductions the owner approved for this month, each with its reason.
      const deductionRows = all(
        db,
        `SELECT id, amount, reason_ar FROM payroll_adjustments
         WHERE employee_id = ? AND period_year = ? AND period_month = ? AND kind = 'deduction'`,
        [employee.id, year, month],
      );
      const deductionItems = deductionRows.map((row) => ({
        id: row.id,
        amount: Number(row.amount || 0),
        reasonAr: row.reason_ar,
      }));
      const deductionAmount = deductionItems.reduce((sum, item) => sum + item.amount, 0);
      // The advance paid in cash earlier in the month, if any: the amount that was
      // handed over. The month's gross goes on growing after that day, so working
      // the percentage out again here would take off money nobody received.
      const advanceRow = get(
        db,
        'SELECT * FROM payroll_advances WHERE employee_id = ? AND period_year = ? AND period_month = ?',
        [employee.id, year, month],
      );
      const pay = computePayFromDays({
        ...terms,
        pricing,
        insuranceAmount: insurance,
        incentiveAmount: incentiveTotal,
        bonusAmount: bonusTotal,
        loanAmount: loanPart ? loanPart.amount : 0,
        deductionAmount,
        deductionItems,
        advanceAmount: Number(advanceRow?.amount || 0),
        advancePaidOn: advanceRow?.paid_on || null,
      });
      const rate = pay.breakdown.shiftRate;
      // What the pay could cover of it: this, and not what was due, is what he paid back.
      const loanAmount = pay.breakdown.loanAmount;
      run(
        db,
        `INSERT INTO payroll_lines
           (run_id, employee_id, employee_code, employee_name_ar, employee_name_en, pay_basis,
            shift_rate, monthly_salary, hourly_rate, worked_hours, paid_shifts, shift_count,
            scheduled_shifts, worked_shifts, leave_shifts, absent_shifts, gross_amount,
            deduction_amount, net_amount, currency, incentive_amount, insurance_amount, loan_amount,
            adjustments_json, snapshot_json, computed_at, advance_amount, advance_paid_on, payable_amount,
            work_amount, work_percent, bonus_amount)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          runId,
          employee.id,
          employee.employee_code,
          `${employee.first_name_ar} ${employee.last_name_ar}`,
          `${employee.first_name_en} ${employee.last_name_en}`,
          terms.payBasis,
          rate,
          pay.breakdown.monthlySalary,
          // The record's own rate, not a figure derived from a shift price.
          pay.breakdown.payBasis === 'hourly' ? Number(employee.hourly_rate || 0) : null,
          pay.breakdown.workedHours,
          pay.breakdown.paidShifts,
          counts.scheduled,
          counts.attended,
          counts.onLeave,
          counts.absent,
          pay.gross,
          pay.deductions,
          pay.net,
          pay.currency,
          incentiveTotal,
          insurance,
          loanAmount,
          JSON.stringify({
            incentives,
            incentiveTotal,
            bonuses,
            bonusTotal,
            insurance,
            loanAmount,
            loanId: loanPart?.loan?.id ?? null,
            loan: loanPart?.slipFor(loanAmount) ?? null,
            deductionItems,
            deductionAmount,
          }),
          JSON.stringify({
            rate,
            counts,
            breakdown: pay.breakdown,
            shiftBreakdown: pricing.shiftBreakdown,
            missingRate: pay.breakdown.missingRate,
            missingRateDays: pay.breakdown.missingRateDays,
            missingRateDetail: pricing.missing,
            assignedShiftId: pricing.assignedShiftId,
            legacyRate: pricing.legacyRate,
            formulaVersion: FORMULA_VERSION,
            formulaConfirmed: FORMULA_CONFIRMED,
          }),
          new Date().toISOString(),
          pay.breakdown.advanceAmount,
          pay.breakdown.advancePaidOn,
          pay.breakdown.payableAmount,
          pay.breakdown.workAmount,
          pay.breakdown.workPercent,
          bonusTotal,
        ],
      );
      // Recorded against the month, so a re-prepared run cannot charge it twice. A month
      // that could take nothing is recorded too, at zero: it is history, and it is used.
      if (loanPart) {
        recordLoanDeduction(db, {
          loanId: loanPart.loan.id,
          runId: Number(runId),
          year,
          month,
          amount: loanAmount,
        });
      }
    }

  return employees.length;
}

/** Every line of a month as the sheet shows it: the screen, the PDF and the cash sheet read this. */
export function runLines(db, runId) {
  return all(
    db,
    `SELECT l.*, d.name_ar AS department_ar, d.name_en AS department_en,
            e.pay_method AS employee_pay_method, e.bank_account AS employee_bank_account
     FROM payroll_lines l
     LEFT JOIN employees e ON e.id = l.employee_id
     LEFT JOIN departments d ON d.id = e.department_id
     WHERE l.run_id = ? ORDER BY l.employee_code`,
    [Number(runId)],
  ).map((line) => {
    const snapshot = line.snapshot_json ? JSON.parse(line.snapshot_json) : null;
    const breakdown = snapshot?.breakdown ?? null;
    return {
      id: line.id,
      employeeId: line.employee_id,
      employeeCode: line.employee_code,
      // The department rides along so the payslip list can be searched by it.
      departmentAr: line.department_ar,
      departmentEn: line.department_en,
      nameAr: line.employee_name_ar,
      nameEn: line.employee_name_en,
      payBasis: line.pay_basis,
      shiftRate: line.shift_rate,
      monthlySalary: line.monthly_salary ?? null,
      // A share of his own work: its value this month, the percentage, and what it came to.
      payByPercent: Boolean(breakdown?.byPercent),
      workPercent: line.work_percent ?? null,
      workAmount: line.work_amount ?? null,
      workShare: breakdown?.workShare ?? 0,
      missingWork: breakdown?.missingWork === true,
      payMethod: linePayMethod(line),
      hourlyRate: line.hourly_rate ?? null,
      workedHours: line.worked_hours ?? null,
      // A line with no days to price is not a missing price: flagging it put a
      // false «الشفت من غير سعر» alarm on employees who had no shifts at all.
      missingRate: snapshot
        ? snapshot.missingRate === true
        : line.shift_rate == null &&
          Number(line.scheduled_shifts || 0) + Number(line.paid_shifts || 0) + Number(line.absent_shifts || 0) > 0,
      missingRateDays: snapshot?.missingRateDays ?? 0,
      shiftBreakdown: snapshot?.shiftBreakdown ?? null,
      paidShifts: line.paid_shifts,
      shiftCount: line.shift_count,
      scheduledShifts: line.scheduled_shifts,
      workedShifts: line.worked_shifts,
      leaveShifts: line.leave_shifts,
      absentShifts: line.absent_shifts,
      // Overtime and lateness as money on the line itself, so the run sheet
      // shows why the net differs from the gross instead of only the totals.
      overtimeHours: breakdown?.overtimeHours ?? 0,
      overtimeAmount: breakdown?.overtimeAmount ?? 0,
      lateHours: breakdown?.latenessHours ?? 0,
      latenessAmount: breakdown?.latenessDeduction ?? 0,
      earlyAmount: breakdown?.earlyDepartureDeduction ?? 0,
      // How each of them was worked out, a row for each value the number had.
      ruleRows: Object.fromEntries(['absence', 'late', 'early', 'overtime'].map((key) => [key, ruleRows(breakdown, key)])),
      // Leave charged to pay: the days, and what a monthly salary lost for them.
      unpaidLeaveDays: breakdown?.unpaidLeaveDays ?? 0,
      unpaidLeaveAmount: breakdown?.unpaidLeaveDeduction ?? 0,
      // Days with one punch of two, and what a monthly salary lost for them.
      openDays: (breakdown?.openDayList || []).length,
      openDayAmount: breakdown?.openDayDeduction ?? 0,
      incentiveAmount: line.incentive_amount,
      // The owner's bonuses and holiday gifts, never inside the incentives.
      bonusAmount: Number(line.bonus_amount || 0),
      bonusItems: line.adjustments_json ? JSON.parse(line.adjustments_json).bonuses ?? [] : [],
      insuranceAmount: line.insurance_amount,
      loanAmount: line.loan_amount ?? null,
      // The instalment of the month. More than what was taken when the pay did not cover it.
      loanDue: breakdown?.loanDue ?? line.loan_amount ?? null,
      deductionItems: line.adjustments_json ? JSON.parse(line.adjustments_json).deductionItems ?? [] : [],
      grossAmount: line.gross_amount,
      // Manager deductions approved for the month, on their own; the column
      // keeps the total of every deduction, insurance and loans included.
      deductionAmount: breakdown?.deductionAmount ?? 0,
      totalDeductions: line.deduction_amount,
      netAmount: line.net_amount,
      // The advance handed over in cash earlier in the month, and what is
      // still to pay on the usual day.
      advanceAmount: Number(line.advance_amount || 0),
      advancePaidOn: line.advance_paid_on || null,
      payableAmount: Number(line.payable_amount ?? line.net_amount ?? 0),
      currency: line.currency,
      breakdown,
    };
  });
}

/**
 * Whose pay does not cover his instalment, with what was due and what is taken. Finance
 * reads it before sending the month. Somebody whose line has no price yet is not one of
 * them: that is said where the missing price is.
 */
export const shortOfLoan = (lines) =>
  lines
    .filter((line) => Number(line.loanDue || 0) > Number(line.loanAmount || 0) && !line.missingRate && !line.missingWork)
    .map((line) => ({ employeeId: line.employeeId, employeeCode: line.employeeCode, nameAr: line.nameAr, nameEn: line.nameEn, due: line.loanDue, amount: line.loanAmount }));

/**
 * A draft priced before an instalment was held to what the pay covers would record money
 * nobody collected. It is priced again first.
 */
function refuseOldPrices(db, runId) {
  const old = all(db, 'SELECT snapshot_json FROM payroll_lines WHERE run_id = ? AND loan_amount > 0', [runId])
    .map((line) => JSON.parse(line.snapshot_json || '{}').breakdown)
    .some((breakdown) => breakdown && breakdown.loanDue === undefined && roomForLoan(breakdown) < Number(breakdown.loanAmount || 0));
  if (old) throw conflict('الكشف ده اتحسب قبل تعديل قسط السلفة، وفيه قسط أكبر من المرتب. المدير المالي يحسبه تاني وبعدها يتبعت ويتعمد.');
}

/** The bank's sheet in use: the last one uploaded. */
function currentTemplate(db, companyId) {
  const row = get(db, 'SELECT * FROM bank_templates WHERE company_id = ? ORDER BY id DESC LIMIT 1', [companyId]);
  return row ? { ...row, content: Buffer.from(row.content) } : null;
}

/** What the payroll page says about it: whom the names on it are, and who is missing. */
function describeTemplate(db, user) {
  const template = currentTemplate(db, user.companyId);
  if (!template) return { template: null, canUpload: can(user, 'payroll.manage') };
  const people = readBankTemplate(template.content).people;
  const staff = all(
    db,
    `SELECT employee_code, first_name_ar || ' ' || last_name_ar AS name, bank_account, pay_method FROM employees
     WHERE company_id = ? AND archived_at IS NULL AND employment_status <> 'terminated' ORDER BY employee_code`,
    [user.companyId],
  ).map((row) => ({ ...row, account: normalizeAccount(row.bank_account) }));
  const accounts = new Set(staff.filter((row) => row.account).map((row) => row.account));
  const listed = new Set(people.map((person) => person.account));
  return {
    canUpload: can(user, 'payroll.manage'),
    template: {
      filename: template.filename,
      uploadedAt: template.uploaded_at,
      people: people.length,
      matched: people.filter((person) => accounts.has(person.account)).length,
      unknown: people.filter((person) => !accounts.has(person.account)).map((person) => person.payee),
      outside: staff
        .filter((row) => row.pay_method !== 'manual' && !listed.has(row.account))
        .map((row) => ({ code: row.employee_code, name: row.name, noAccount: !row.account })),
    },
  };
}

/**
 * Prices a draft again after finance changed something in it. A month that was
 * already with the owner comes back to finance: he never approves figures that
 * moved while he was looking at them.
 */
export function reprepareDraft(db, runRow) {
  const lines = rebuildDraft(db, runRow);
  if (runRow?.status === 'draft') run(db, 'UPDATE payroll_runs SET submitted_at = NULL WHERE id = ?', [runRow.id]);
  return lines;
}

/** What a month's own lines say of its open days: whose, which date, what is missing, and what completing it brings. */
function openDaysOf(db, runId) {
  const shifts = new Map(all(db, 'SELECT id, name_ar, name_en FROM shifts').map((row) => [Number(row.id), row]));
  const items = all(db, 'SELECT employee_id, employee_code, employee_name_ar, employee_name_en, snapshot_json FROM payroll_lines WHERE run_id = ? ORDER BY employee_code', [runId]).flatMap((line) =>
    (JSON.parse(line.snapshot_json || '{}').breakdown?.openDayList || []).map((day) => ({
      recordId: day.recordId,
      employeeId: line.employee_id,
      employeeCode: line.employee_code,
      nameAr: line.employee_name_ar,
      nameEn: line.employee_name_en,
      date: day.date,
      missing: day.missing,
      holiday: day.holiday,
      shiftAr: shifts.get(day.shiftId)?.name_ar || null,
      shiftEn: shifts.get(day.shiftId)?.name_en || null,
      amount: day.amount,
    })),
  );
  return {
    count: items.length,
    people: new Set(items.map((item) => item.employeeId)).size,
    amount: Math.round(items.reduce((sum, item) => sum + Number(item.amount || 0), 0) * 100) / 100,
    // By the hour nobody knows what a day comes to before its time is written.
    unknown: items.filter((item) => item.amount == null).length,
    items,
  };
}

/**
 * A day becomes open by the clock, when its shift ends, and stops being open when he
 * checks out late: nobody changed anything a draft could hear of. So whoever opens the
 * month, sends it or approves it gets it priced by the days as they are now. True when
 * the figures moved. A month with the owner stays with him: it is he who is looking.
 */
export function refreshOpenDays(ctx, runRow) {
  if (runRow?.status !== 'draft') return false;
  const { from, to } = monthRange(runRow.period_year, runRow.period_month);
  const inRun = new Set(all(ctx.db, 'SELECT employee_id FROM payroll_lines WHERE run_id = ?', [runRow.id]).map((row) => Number(row.employee_id)));
  const ids = (days) => days.map((day) => day.recordId).sort((a, b) => a - b).join();
  const priced = () => ids(openDaysOf(ctx.db, runRow.id).items);
  const before = priced();
  if (before === ids(openDays(ctx.db, { from, to }).filter((day) => inRun.has(day.employeeId)))) return false;
  transaction(ctx.db, () => {
    const employees = rebuildDraft(ctx.db, runRow);
    run(
      ctx.db,
      `INSERT INTO audit_logs (company_id, actor_user_id, action, entity_type, entity_id, after_json, ip)
       VALUES (?, ?, 'payroll.run.recompute', 'payroll_run', ?, ?, ?)`,
      [ctx.user.companyId, ctx.user.id, String(runRow.id), JSON.stringify({ reason: 'open-days', year: runRow.period_year, month: runRow.period_month, employees }), ctx.ip || null],
    );
  });
  return priced() !== before;
}

/** Nobody sends or approves figures that moved after he opened them: he sees the new ones first. */
function refuseMovedFigures(ctx, runRow) {
  if (!refreshOpenDays(ctx, runRow)) return;
  throw conflict('فيه أيام بصمتها اتغيّرت وإنت فاتح الكشف، فاتحسب تاني. راجع الأرقام الجديدة وكمّل.', { repriced: true });
}

/** Each person hears of what the owner gave him when the month is approved, and not before. */
function tellBonuses(db, runRow) {
  for (const line of all(db, 'SELECT employee_id, adjustments_json FROM payroll_lines WHERE run_id = ? AND bonus_amount > 0', [runRow.id])) {
    const bonuses = JSON.parse(line.adjustments_json || '{}').bonuses || [];
    const [only] = bonuses;
    notifyEmployee(db, line.employee_id, {
      type: 'bonus',
      titleAr: bonuses.length === 1 ? `ليك ${BONUS_KINDS[only.kind][0]}: ${only.reason_ar}` : `ليك مكافآت ومعايدات: ${bonuses.map((row) => row.reason_ar).join('، ')}`,
      titleEn: bonuses.length === 1 ? `${BONUS_KINDS[only.kind][1]} for you: ${only.reason_ar}` : `Bonuses for you: ${bonuses.map((row) => row.reason_ar).join(', ')}`,
      bodyAr: `هتلاقي المبلغ في كشف مرتبك لشهر ${monthText(runRow)}.`,
      bodyEn: `The amount is on your payslip for ${monthText(runRow)}.`,
      link: '#/my-payslips',
    });
  }
}

export function registerPayrollRoutes(router) {
  router.get('/api/payroll/runs', (ctx) => {
    requirePayrollView(ctx.user);
    return {
      formulaConfirmed: FORMULA_CONFIRMED,
      pendingQuestions: FORMULA_CONFIRMED ? [] : PENDING_QUESTIONS,
      can: abilities(ctx.user),
      canPrintPayslips: canPrintAnyPayslip(ctx.user),
      items: all(
        ctx.db,
        `SELECT r.*, (SELECT COUNT(*) FROM payroll_lines l WHERE l.run_id = r.id) AS lines
         FROM payroll_runs r ORDER BY r.period_year DESC, r.period_month DESC LIMIT 36`,
      ).map((row) => ({ ...serializeRun(ctx.db, row), lines: Number(row.lines || 0) })),
    };
  });

  /** Creates (or returns) the run for a month and snapshots every employee. */
  router.post('/api/payroll/runs', async (ctx) => {
    requirePrepare(ctx.user);
    const body = await ctx.body();
    const year = Number(body.year);
    const month = Number(body.month);
    if (!Number.isInteger(year) || year < 2000 || year > 2100 || !Number.isInteger(month) || month < 1 || month > 12) {
      throw badRequest('اختار الشهر والسنة');
    }
    const existing = get(ctx.db, 'SELECT * FROM payroll_runs WHERE period_year = ? AND period_month = ?', [year, month]);
    if (existing) {
      if (existing.status === 'approved' || existing.status === 'paid') {
        throw conflict('الشهر ده معتمد خلاص، فمينفعش يتجهز تاني');
      }
      return { run: serializeRun(ctx.db, existing), created: false };
    }

    const { from, to } = monthRange(year, month);
    const runId = run(
      ctx.db,
      `INSERT INTO payroll_runs (company_id, period_year, period_month, status, formula_version, notes, created_by_user_id)
       VALUES (?, ?, ?, 'draft', ?, ?, ?)`,
      [ctx.user.companyId, year, month, FORMULA_VERSION, body.notes ? String(body.notes).slice(0, 500) : null, ctx.user.id],
    ).lastInsertRowid;

    const employeeCount = fillRunLines(ctx.db, runId, year, month);

    run(
      ctx.db,
      `INSERT INTO audit_logs (company_id, actor_user_id, action, entity_type, entity_id, after_json, ip)
       VALUES (?, ?, 'payroll.run.create', 'payroll_run', ?, ?, ?)`,
      [ctx.user.companyId, ctx.user.id, String(runId), JSON.stringify({ year, month, employees: employeeCount }), ctx.ip || null],
    );
    return { run: serializeRun(ctx.db, get(ctx.db, 'SELECT * FROM payroll_runs WHERE id = ?', [runId])), created: true };
  });

  /**
   * Recompute a draft run.
   *
   * A month is prepared once, then reality moves: a punch is corrected, a shift
   * price is edited, a deduction is approved. Recomputing rebuilds the lines from
   * today's records without deleting the month, so nobody has to lose the run and
   * re-create it. An approved or paid month is refused: its numbers are history.
   */
  router.post('/api/payroll/runs/:id/recompute', (ctx) => {
    requirePrepare(ctx.user);
    const runRow = get(ctx.db, 'SELECT * FROM payroll_runs WHERE id = ?', [Number(ctx.params.id)]);
    if (!runRow) throw notFound('كشف الشهر ده مش موجود');
    if (!['draft'].includes(runRow.status)) {
      throw conflict('الكشف معتمد خلاص، ما ينفعش يتحسب تاني');
    }
    const before = get(ctx.db, 'SELECT COUNT(*) AS c, COALESCE(SUM(net_amount), 0) AS net FROM payroll_lines WHERE run_id = ?', [runRow.id]);
    const employees = reprepareDraft(ctx.db, runRow);
    const after = get(ctx.db, 'SELECT COUNT(*) AS c, COALESCE(SUM(net_amount), 0) AS net FROM payroll_lines WHERE run_id = ?', [runRow.id]);
    run(
      ctx.db,
      `INSERT INTO audit_logs (company_id, actor_user_id, action, entity_type, entity_id, after_json, ip)
       VALUES (?, ?, 'payroll.run.recompute', 'payroll_run', ?, ?, ?)`,
      [
        ctx.user.companyId,
        ctx.user.id,
        String(runRow.id),
        JSON.stringify({
          year: runRow.period_year,
          month: runRow.period_month,
          employees,
          before: { lines: before.c, net: before.net },
          after: { lines: after.c, net: after.net },
        }),
        ctx.ip || null,
      ],
    );
    return {
      ok: true,
      run: serializeRun(ctx.db, get(ctx.db, 'SELECT * FROM payroll_runs WHERE id = ?', [runRow.id])),
      employees,
      before: { lines: Number(before.c), net: Number(before.net) },
      after: { lines: Number(after.c), net: Number(after.net) },
    };
  });

  /* ------------------------- the advance paid early ------------------------ */

  const advancePeriod = (db, year, month) => {
    const runRow = get(db, 'SELECT * FROM payroll_runs WHERE period_year = ? AND period_month = ?', [year, month]);
    return { runRow, locked: Boolean(runRow && ['approved', 'paid'].includes(runRow.status)) };
  };

  // The month's gross per person: the run's own figure when the month has been
  // prepared, otherwise the same pricing the run would do.
  const grossForPeriod = (db, year, month, runRow) => {
    const map = new Map();
    if (runRow) {
      for (const line of all(db, 'SELECT employee_id, gross_amount FROM payroll_lines WHERE run_id = ?', [runRow.id])) {
        map.set(Number(line.employee_id), Number(line.gross_amount || 0));
      }
      return map;
    }
    const rules = loadPayRules(db);
    for (const employee of payrollPeople(db)) {
      map.set(Number(employee.id), Number(previewMonthLine(db, employee, year, month, rules).gross || 0));
    }
    return map;
  };

  const money2 = (value) => Math.round(Number(value || 0) * 100) / 100;

  /**
   * The advance screen: every person in the month, their gross, the advance
   * already recorded and what is left to hand over on payday.
   */
  router.get('/api/payroll/advances', (ctx) => {
    requirePrepare(ctx.user);
    const year = Number(ctx.query.get('year') || new Date().getFullYear());
    const month = Number(ctx.query.get('month') || new Date().getMonth() + 1);
    const percentInput = ctx.query.get('percent');
    const percent = percentInput === null ? null : Number(percentInput);
    const { runRow, locked } = advancePeriod(ctx.db, year, month);
    const gross = grossForPeriod(ctx.db, year, month, runRow);
    const saved = new Map(
      all(ctx.db, 'SELECT * FROM payroll_advances WHERE period_year = ? AND period_month = ?', [year, month]).map((row) => [
        Number(row.employee_id),
        row,
      ]),
    );
    const items = payrollPeople(ctx.db).map((employee) => {
      const grossAmount = money2(gross.get(Number(employee.id)) || 0);
      const row = saved.get(Number(employee.id));
      // Somebody already paid shows what he was paid, whatever is being previewed.
      const rate = row ? Number(row.percent || 0) : percent === null || !Number.isFinite(percent) ? 0 : percent;
      const amount = row ? money2(row.amount) : money2((grossAmount * rate) / 100);
      return {
        employeeId: Number(employee.id),
        code: employee.employee_code,
        nameAr: `${employee.first_name_ar} ${employee.last_name_ar}`,
        gross: grossAmount,
        percent: rate,
        amount,
        paidOn: row?.paid_on || null,
        source: row?.source || null,
        saved: Boolean(row),
        // What the person actually takes on payday once the advance is off the top.
        payableAfterAdvance: money2(Math.max(0, grossAmount - amount)),
      };
    });
    const totals = items.reduce(
      (sum, item) => ({
        gross: money2(sum.gross + item.gross),
        advance: money2(sum.advance + (item.saved || percent !== null ? item.amount : 0)),
        count: sum.count + (item.saved || (percent !== null && item.amount > 0) ? 1 : 0),
      }),
      { gross: 0, advance: 0, count: 0 },
    );
    return { year, month, percent, locked, runStatus: runRow?.status || null, items, totals };
  });

  /**
   * One percentage for the whole lab: the advance before a holiday.
   *
   * The amount is a share of each person's gross for the month, and it is paid
   * in cash. The month's deductions are taken from what is left, so the payslip
   * reads: the month's net, the advance and its date, then what is still due.
   */
  router.post('/api/payroll/advances', async (ctx) => {
    requirePrepare(ctx.user);
    const body = await ctx.body();
    const year = Number(body.year);
    const month = Number(body.month);
    const percent = Number(body.percent);
    const paidOn = String(body.paid_on || '');
    if (!Number.isFinite(year) || !Number.isFinite(month) || month < 1 || month > 12) {
      throw badRequest('اكتب الشهر والسنة');
    }
    if (!Number.isFinite(percent) || percent <= 0 || percent > 100) {
      throw badRequest('النسبة لازم تكون أكبر من صفر وأقل من أو تساوي ١٠٠', { field: 'percent' });
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(paidOn)) {
      throw badRequest('اكتب تاريخ الصرف', { field: 'paid_on' });
    }
    const { runRow, locked } = advancePeriod(ctx.db, year, month);
    if (locked) throw conflict('الشهر ده معتمد أو مدفوع، فما ينفعش تتسجل فيه دفعة مقدمة');

    const gross = grossForPeriod(ctx.db, year, month, runRow);
    const only = Array.isArray(body.employee_ids) && body.employee_ids.length
      ? new Set(body.employee_ids.map(Number))
      : null;
    // Cash already handed over is not rewritten by a second press: one person's
    // advance is changed on his own line.
    const already = new Set(
      all(ctx.db, 'SELECT employee_id FROM payroll_advances WHERE period_year = ? AND period_month = ?', [year, month])
        .map((row) => Number(row.employee_id)),
    );
    let kept = 0;
    let written = 0;
    let total = 0;
    for (const employee of payrollPeople(ctx.db)) {
      if (only && !only.has(Number(employee.id))) continue;
      if (already.has(Number(employee.id))) {
        kept += 1;
        continue;
      }
      const grossAmount = money2(gross.get(Number(employee.id)) || 0);
      const amount = money2((grossAmount * percent) / 100);
      if (!(amount > 0)) continue;
      run(
        ctx.db,
        `INSERT INTO payroll_advances
           (company_id, employee_id, period_year, period_month, percent, base_amount, amount, paid_on, source, created_by_user_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'bulk', ?)
         ON CONFLICT (employee_id, period_year, period_month) DO UPDATE SET
           percent = excluded.percent, base_amount = excluded.base_amount, amount = excluded.amount,
           paid_on = excluded.paid_on, source = 'bulk'`,
        [ctx.user.companyId, employee.id, year, month, percent, grossAmount, amount, paidOn, ctx.user.id],
      );
      written += 1;
      total += amount;
    }
    const lines = reprepareDraft(ctx.db, runRow);
    run(
      ctx.db,
      `INSERT INTO audit_logs (company_id, actor_user_id, action, entity_type, entity_id, after_json, ip)
       VALUES (?, ?, 'payroll.advance.bulk', 'payroll_advance', ?, ?, ?)`,
      [
        ctx.user.companyId,
        ctx.user.id,
        `${year}-${String(month).padStart(2, '0')}`,
        JSON.stringify({ year, month, percent, paidOn, employees: written, total: money2(total), reprepared: lines }),
        ctx.ip || null,
      ],
    );
    return { ok: true, year, month, percent, paidOn, employees: written, kept, total: money2(total), reprepared: lines };
  });

  /** One person's advance changed by hand, or paid on a different day. */
  router.patch('/api/payroll/advances/:employeeId', async (ctx) => {
    requirePrepare(ctx.user);
    const body = await ctx.body();
    const employeeId = Number(ctx.params.employeeId);
    const year = Number(body.year);
    const month = Number(body.month);
    const { runRow, locked } = advancePeriod(ctx.db, year, month);
    if (locked) throw conflict('الشهر ده معتمد أو مدفوع، فما ينفعش يتعدل فيه دفعة مقدمة');
    const gross = money2(grossForPeriod(ctx.db, year, month, runRow).get(employeeId) || 0);
    const before = get(
      ctx.db,
      'SELECT * FROM payroll_advances WHERE employee_id = ? AND period_year = ? AND period_month = ?',
      [employeeId, year, month],
    );
    const percent = body.percent != null
      ? Number(body.percent)
      : body.amount != null
        ? (gross > 0 ? Math.round((Number(body.amount) / gross) * 10000) / 100 : 0)
        : Number(before?.percent ?? 0);
    if (!Number.isFinite(percent) || percent < 0 || percent > 100) {
      throw badRequest('النسبة لازم تكون بين صفر و١٠٠', { field: 'percent' });
    }
    const paidOn = String(body.paid_on || before?.paid_on || '');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(paidOn)) throw badRequest('اكتب تاريخ الصرف', { field: 'paid_on' });
    // Changing only the date leaves the money as it was.
    const amount = body.percent != null
      ? money2((gross * percent) / 100)
      : body.amount != null ? money2(body.amount) : money2(before?.amount);
    run(
      ctx.db,
      `INSERT INTO payroll_advances
         (company_id, employee_id, period_year, period_month, percent, base_amount, amount, paid_on, source, created_by_user_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'single', ?)
       ON CONFLICT (employee_id, period_year, period_month) DO UPDATE SET
         percent = excluded.percent, base_amount = excluded.base_amount, amount = excluded.amount,
         paid_on = excluded.paid_on, source = 'single'`,
      [ctx.user.companyId, employeeId, year, month, percent, gross, amount, paidOn, ctx.user.id],
    );
    const lines = reprepareDraft(ctx.db, runRow);
    run(
      ctx.db,
      `INSERT INTO audit_logs (company_id, actor_user_id, action, entity_type, entity_id, before_json, after_json, ip)
       VALUES (?, ?, 'payroll.advance.employee', 'payroll_advance', ?, ?, ?, ?)`,
      [
        ctx.user.companyId,
        ctx.user.id,
        String(employeeId),
        before ? JSON.stringify({ percent: before.percent, amount: before.amount, paidOn: before.paid_on }) : null,
        JSON.stringify({ year, month, percent, amount, paidOn, reprepared: lines }),
        ctx.ip || null,
      ],
    );
    return { ok: true, employeeId, percent, amount, paidOn, reprepared: lines };
  });

  /** The advance is taken back, before the money is actually handed over. */
  router.delete('/api/payroll/advances/:employeeId', (ctx) => {
    requirePrepare(ctx.user);
    const employeeId = Number(ctx.params.employeeId);
    const year = Number(ctx.query.get('year'));
    const month = Number(ctx.query.get('month'));
    const { runRow, locked } = advancePeriod(ctx.db, year, month);
    if (locked) throw conflict('الشهر ده معتمد أو مدفوع، فما ينفعش تتشال منه دفعة');
    const before = get(
      ctx.db,
      'SELECT * FROM payroll_advances WHERE employee_id = ? AND period_year = ? AND period_month = ?',
      [employeeId, year, month],
    );
    if (!before) throw notFound('مفيش دفعة مقدمة مسجلة للموظف ده في الشهر ده');
    run(ctx.db, 'DELETE FROM payroll_advances WHERE id = ?', [before.id]);
    const lines = reprepareDraft(ctx.db, runRow);
    run(
      ctx.db,
      `INSERT INTO audit_logs (company_id, actor_user_id, action, entity_type, entity_id, before_json, ip)
       VALUES (?, ?, 'payroll.advance.remove', 'payroll_advance', ?, ?, ?)`,
      [ctx.user.companyId, ctx.user.id, String(employeeId), JSON.stringify({ percent: before.percent, amount: before.amount }), ctx.ip || null],
    );
    return { ok: true, reprepared: lines };
  });

  /**
   * The bank's payment file for an approved month.
   *
   * The file the bank accepts is its own transfer sheet: one sheet, one header
   * row, PAYEE_NAME / ACCOUNT_NUMBER / AMOUNT / PAYMENT_TYPE, one row per
   * employee, the net exactly as the payroll report shows it. `?format=csv`
   * keeps the treasury's own five-column CSV.
   *
   * It is refused unless every line has an account, because a payment file that
   * quietly leaves people out is worse than no file at all — the refusal names
   * them and counts them.
   */
  router.get('/api/payroll/bank-template', (ctx) => {
    requirePayrollView(ctx.user);
    return describeTemplate(ctx.db, ctx.user);
  });

  /** The stored file, as it was uploaded. */
  router.get('/api/payroll/bank-template/file', (ctx) => {
    requirePayrollView(ctx.user);
    const template = currentTemplate(ctx.db, ctx.user.companyId);
    if (!template) throw notFound('لسه مفيش قالب بنك مرفوع');
    ctx.res.writeHead(200, {
      'content-type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'content-disposition': `attachment; filename="bank-template.xlsx"; filename*=UTF-8''${encodeURIComponent(template.filename)}`,
      'content-length': template.content.length,
      'cache-control': 'private, no-store',
    });
    ctx.res.end(template.content);
    return undefined;
  });

  /** A new template replaces the one in use, from the next file on. */
  router.post('/api/payroll/bank-template', async (ctx) => {
    requirePrepare(ctx.user);
    const body = await ctx.body();
    const content = Buffer.from(String(body.file || '').replace(/^data:[^,]+,/, ''), 'base64');
    if (!content.length) throw badRequest('اختار ملف البنك الأول');
    if (content.length > MAX_TEMPLATE_BYTES) throw badRequest('الملف كبير، الحد الأقصى ٥٠٠ كيلوبايت');
    let people;
    try {
      people = readBankTemplate(content).people;
    } catch (error) {
      throw badRequest(error.message);
    }
    const filename = String(body.filename || 'bank-template.xlsx').replace(/[\r\n"\\/]/g, ' ').trim().slice(0, 120) || 'bank-template.xlsx';
    const id = run(
      ctx.db,
      'INSERT INTO bank_templates (company_id, filename, content, people, uploaded_by_user_id) VALUES (?, ?, ?, ?, ?)',
      [ctx.user.companyId, filename, content, people.length, ctx.user.id],
    ).lastInsertRowid;
    run(
      ctx.db,
      `INSERT INTO audit_logs (company_id, actor_user_id, action, entity_type, entity_id, after_json, ip)
       VALUES (?, ?, 'payroll.bank_template', 'bank_template', ?, ?, ?)`,
      [ctx.user.companyId, ctx.user.id, String(id), JSON.stringify({ filename, people: people.length }), ctx.ip || null],
    );
    return describeTemplate(ctx.db, ctx.user);
  });

  router.get('/api/payroll/runs/:id/bank-file', (ctx) => {
    requirePayrollView(ctx.user);
    requirePrint(ctx.user);
    const runRow = get(ctx.db, 'SELECT * FROM payroll_runs WHERE id = ?', [Number(ctx.params.id)]);
    if (!runRow) throw notFound('كشف الشهر ده مش موجود');
    if (!['approved', 'paid'].includes(runRow.status)) {
      throw conflict('ملف البنك بيتعمل بعد اعتماد الكشف');
    }
    const rows = all(
      ctx.db,
      `SELECT l.id, l.employee_code, l.employee_name_ar, l.net_amount,
              COALESCE(l.payable_amount, l.net_amount) AS payable_amount,
              l.advance_amount, l.pay_method, l.bank_account, e.bank_name,
              e.bank_account AS employee_bank_account, e.pay_method AS employee_pay_method
       FROM payroll_lines l JOIN employees e ON e.id = l.employee_id
       WHERE l.run_id = ? ORDER BY l.employee_code`,
      [runRow.id],
    ).map((row) => ({ ...row, approved_account: row.bank_account, bank_account: lineAccount(row), method: linePayMethod(row) }));
    if (!rows.length) throw conflict('الكشف مفيش فيه موظفين، فمفيش ملف بنك');
    // A person paid by hand is not a missing account: he is paid in cash, so he
    // is not in the transfer file at all. Leaving him in it would pay him twice
    // (once by transfer, once by hand), so the sheet is built from the bank-paid
    // lines only - and a cash line with no account cannot hold the file back.
    // Somebody with nothing left to receive is no transfer either.
    const payable = rows.filter((row) => row.method !== 'manual' && Number(row.payable_amount || 0) > 0);
    const format = String(ctx.query.get('format') || 'xlsx').toLowerCase();
    // The bank's own template names everybody on it every month, paid or not.
    const template = format === 'csv' ? null : currentTemplate(ctx.db, ctx.user.companyId);
    if (!template && rows.some((row) => row.method !== 'manual') && !payable.length) {
      throw conflict('مفيش مبالغ مستحقة للتحويل البنكي في الشهر ده');
    }
    if (!template && !payable.length) {
      throw conflict('كل موظفين الكشف بيقبضوا مانيوال، فمفيش تحويل بنكي في الشهر ده');
    }
    const missing = payable
      .filter((row) => !normalizeAccount(row.bank_account))
      .map((row) => ({ code: row.employee_code, name: row.employee_name_ar }));
    if (missing.length) {
      throw conflict(
        `ملف البنك مش هيتعمل: ناقص رقم حساب لـ ${missing.length} من ${payable.length} موظف، وكلهم لازم يكتملوا الأول`,
        { missing, missingCount: missing.length, total: payable.length },
      );
    }
    // A number the bank's sheet cannot carry is refused here too, by name, so it
    // never reaches a payment file as a zeroed or clipped account.
    const malformed = payable
      .filter((row) => !/^\d{6,24}$/.test(normalizeAccount(row.bank_account)))
      .map((row) => ({ code: row.employee_code, name: row.employee_name_ar, account: row.bank_account }));
    if (malformed.length) {
      throw conflict(
        `رقم الحساب مش أرقام في ${malformed.length} موظف، والملف مش هيتعمل غير لما يتصلح`,
        { invalid: malformed, invalidCount: malformed.length },
      );
    }

    if (template) {
      const listed = new Set(readBankTemplate(template.content).people.map((person) => person.account));
      const outside = payable
        .filter((row) => !listed.has(row.bank_account))
        .map((row) => ({ code: row.employee_code, name: row.employee_name_ar }));
      if (outside.length) {
        throw conflict(
          `${outside.length} موظف ليهم مرتب بنك ورقم حسابهم مش في قالب البنك. ارفع قالب فيه أساميهم، أو خلّي قبضهم كاش قبل اعتماد الشهر`,
          { outside, outsideCount: outside.length },
        );
      }
    }

    // From here the file exists, so the month keeps the account it was paid to.
    for (const row of payable) {
      if (normalizeAccount(row.approved_account) === row.bank_account) continue;
      run(ctx.db, 'UPDATE payroll_lines SET bank_account = ? WHERE id = ?', [row.bank_account, row.id]);
    }

    if (format !== 'csv') {
      const amounts = new Map(payable.map((row) => [row.bank_account, Number(row.payable_amount || 0)]));
      const workbook = template ? fillBankTemplate(template.content, amounts) : buildAlexBankXlsx({
        rows: payable.map((row) => ({
          payee: row.employee_name_ar,
          account: normalizeAccount(row.bank_account),
          amount: Number(row.payable_amount ?? row.net_amount ?? 0),
          paymentType: 'Salary',
        })),
      });
      const filename = `AlexBank-transfer-${runRow.period_year}-${String(runRow.period_month).padStart(2, '0')}.xlsx`;
      ctx.res.writeHead(200, {
        'content-type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'content-disposition': `attachment; filename="${filename}"`,
        'content-length': workbook.length,
        'cache-control': 'private, no-store',
        'x-bank-file-format': 'alexbank-xlsx: PAYEE_NAME,ACCOUNT_NUMBER,AMOUNT,PAYMENT_TYPE',
      });
      ctx.res.end(workbook);
      return undefined;
    }

    const escape = csvEscape;
    const header = ['كود الموظف', 'اسم الموظف', 'البنك', 'رقم الحساب', 'الصافي'];
    const lines = payable.map((row) =>
      [row.employee_code, row.employee_name_ar, row.bank_name || '', normalizeAccount(row.bank_account), Number(row.payable_amount ?? row.net_amount ?? 0)]
        .map(escape)
        .join(','),
    );
    const total = payable.reduce((sum, row) => sum + Number(row.payable_amount ?? row.net_amount ?? 0), 0);
    lines.push(['', 'الإجمالي', '', '', Math.round(total * 100) / 100].map(escape).join(','));
    const csv = `\uFEFF${[header.join(','), ...lines].join('\r\n')}\r\n`;
    const filename = `hrm-bank-${runRow.period_year}-${String(runRow.period_month).padStart(2, '0')}.csv`;
    ctx.res.writeHead(200, {
      'content-type': 'text/csv; charset=utf-8',
      'content-disposition': `attachment; filename="${filename}"`,
      'content-length': Buffer.byteLength(csv),
      'x-bank-file-format': 'csv-utf8: code,name,bank,account,net',
    });
    ctx.res.end(csv);
    return undefined;
  });

  router.get('/api/payroll/runs/:id', (ctx) => {
    requirePayrollView(ctx.user);
    const runRow = get(ctx.db, 'SELECT * FROM payroll_runs WHERE id = ?', [Number(ctx.params.id)]);
    if (!runRow) throw notFound('كشف الشهر ده مش موجود');
    refreshOpenDays(ctx, runRow);
    const lines = runLines(ctx.db, runRow.id);
    return {
      run: serializeRun(ctx.db, runRow),
      can: abilities(ctx.user),
      // Said before he sends or approves, and it stops nothing.
      openDays: openDaysOf(ctx.db, runRow.id),
      formulaConfirmed: FORMULA_CONFIRMED,
      pendingQuestions: FORMULA_CONFIRMED ? [] : PENDING_QUESTIONS,
      // Shown before he presses approve, so the refusal is never a surprise.
      priceGaps: runPriceGaps(ctx.db, runRow.id),
      canPrintPayslips: canPrintAnyPayslip(ctx.user),
      shortOfLoan: shortOfLoan(lines),
      lines,
    };
  });

  /* ------------------------ incentives (حوافز) ------------------------- */

  router.get('/api/payroll/incentives', (ctx) => {
    requirePayrollView(ctx.user);
    const year = Number(ctx.query.get('year'));
    const month = Number(ctx.query.get('month'));
    const closed = ['approved', 'paid'].includes(
      get(ctx.db, 'SELECT status FROM payroll_runs WHERE period_year = ? AND period_month = ?', [year, month])?.status,
    );
    const items = all(
      ctx.db,
      `SELECT a.*, e.employee_code, e.first_name_ar, e.last_name_ar, e.first_name_en, e.last_name_en
       FROM payroll_adjustments a JOIN employees e ON e.id = a.employee_id
       WHERE a.period_year = ? AND a.period_month = ? AND a.kind = 'incentive'
       ORDER BY e.employee_code`,
      [year, month],
    ).map((row) => ({
      id: row.id,
      employeeId: row.employee_id,
      employeeCode: row.employee_code,
      nameAr: `${row.first_name_ar} ${row.last_name_ar}`,
      nameEn: `${row.first_name_en} ${row.last_name_en}`,
      amount: row.amount,
      reasonAr: row.reason_ar,
      // «bonus» or «greeting» is the owner's: finance sees it and cannot change it.
      bonusKind: BONUS_KINDS[row.source] ? row.source : null,
      frozen: Boolean(row.frozen_at) || closed,
      runId: row.run_id,
    }));
    return { items };
  });

  /**
   * A bonus for one employee for one month. It is frozen into the run snapshot
   * when the run is prepared, so a later edit cannot move an approved payslip.
   */
  router.post('/api/payroll/incentives', async (ctx) => {
    requirePrepare(ctx.user);
    const body = await ctx.body();
    const employeeId = Number(body.employee_id);
    const year = Number(body.year);
    const month = Number(body.month);
    const amount = Number(body.amount);
    const reason = String(body.reason_ar || '').trim();
    if (!employeeId || !Number.isFinite(year) || !Number.isFinite(month)) {
      throw badRequest('اختار الموظف والشهر والسنة');
    }
    if (!Number.isFinite(amount) || amount === 0) throw badRequest('اكتب مبلغ للحافز أكبر من صفر');
    if (!reason) throw badRequest('اكتب سبب الحافز', { field: 'reason_ar' });
    const employee = get(ctx.db, 'SELECT id FROM employees WHERE id = ?', [employeeId]);
    if (!employee) throw notFound('الموظف غير موجود');

    const existingRun = get(ctx.db, 'SELECT * FROM payroll_runs WHERE period_year = ? AND period_month = ?', [year, month]);
    if (existingRun && ['approved', 'paid'].includes(existingRun.status)) {
      throw conflict('هذا الشهر معتمد، فلا يمكن تعديل حوافزه. أضف الحافز لشهر قادم.');
    }

    const id = run(
      ctx.db,
      `INSERT INTO payroll_adjustments (company_id, employee_id, period_year, period_month, kind, amount, reason_ar, created_by_user_id)
       VALUES (?, ?, ?, ?, 'incentive', ?, ?, ?)`,
      [ctx.user.companyId, employeeId, year, month, amount, reason.slice(0, 300), ctx.user.id],
    ).lastInsertRowid;

    run(
      ctx.db,
      `INSERT INTO audit_logs (company_id, actor_user_id, action, entity_type, entity_id, after_json, ip)
       VALUES (?, ?, 'payroll.incentive.add', 'payroll_adjustment', ?, ?, ?)`,
      [ctx.user.companyId, ctx.user.id, String(id), JSON.stringify({ employeeId, year, month, amount, reason }), ctx.ip],
    );
    // A month already prepared carries the bonus at once: nobody has to remember
    // to compute it again before it is sent.
    const reprepared = reprepareDraft(ctx.db, existingRun);
    return { id, ok: true, reprepared };
  });

  router.delete('/api/payroll/incentives/:id', (ctx) => {
    requirePrepare(ctx.user);
    const row = get(ctx.db, 'SELECT * FROM payroll_adjustments WHERE id = ?', [Number(ctx.params.id)]);
    if (!row) throw notFound('الحافز ده مش موجود');
    const month = get(ctx.db, 'SELECT * FROM payroll_runs WHERE period_year = ? AND period_month = ?', [row.period_year, row.period_month]);
    if (row.kind !== 'incentive') throw notFound('الحافز ده مش موجود');
    if (BONUS_KINDS[row.source]) throw forbidden('المكافآت والمعايدات بيضيفها صاحب العمل، وهو بس اللي يغيّرها');
    if (row.frozen_at || ['approved', 'paid'].includes(month?.status)) throw conflict('الحافز ده في كشف معتمد، فمينفعش يتحذف');
    run(ctx.db, 'DELETE FROM payroll_adjustments WHERE id = ?', [row.id]);
    reprepareDraft(ctx.db, month);
    run(
      ctx.db,
      `INSERT INTO audit_logs (company_id, actor_user_id, action, entity_type, entity_id, before_json, ip)
       VALUES (?, ?, 'payroll.incentive.delete', 'payroll_adjustment', ?, ?, ?)`,
      [ctx.user.companyId, ctx.user.id, String(row.id), JSON.stringify({ amount: row.amount }), ctx.ip],
    );
    return { ok: true };
  });

  /* ------------------------ bonuses for everybody ------------------------ */

  /**
   * A percentage of the month's gross as a bonus for every employee at once.
   *
   * The owner asked for the same shape as the advance: pick a month and a
   * percentage, see the list and the total, then save. Each person gets his own
   * row in payroll_adjustments, so the run picks it up like any other bonus and
   * the payslip prints it on its own line.
   */
  const bonusGross = (db, year, month, runRow) => {
    const map = new Map();
    if (runRow) {
      for (const line of all(db, 'SELECT employee_id, gross_amount FROM payroll_lines WHERE run_id = ?', [runRow.id])) {
        map.set(Number(line.employee_id), Number(line.gross_amount || 0));
      }
      return map;
    }
    const rules = loadPayRules(db);
    for (const employee of payrollPeople(db)) {
      map.set(Number(employee.id), Number(previewMonthLine(db, employee, year, month, rules).gross || 0));
    }
    return map;
  };

  router.get('/api/payroll/incentives/bulk', (ctx) => {
    requirePrepare(ctx.user);
    const year = Number(ctx.query.get('year') || new Date().getFullYear());
    const month = Number(ctx.query.get('month') || new Date().getMonth() + 1);
    const percentInput = ctx.query.get('percent');
    const percent = percentInput === null ? null : Number(percentInput);
    const runRow = get(ctx.db, 'SELECT * FROM payroll_runs WHERE period_year = ? AND period_month = ?', [year, month]);
    const locked = Boolean(runRow && ['approved', 'paid'].includes(runRow.status));
    const gross = bonusGross(ctx.db, year, month, runRow);
    const saved = new Map(
      all(
        ctx.db,
        `SELECT * FROM payroll_adjustments
         WHERE period_year = ? AND period_month = ? AND kind = 'incentive' AND source IN ('bulk', 'bulk_single')`,
        [year, month],
      ).map((row) => [Number(row.employee_id), row]),
    );
    const round = (value) => Math.round(Number(value || 0) * 100) / 100;
    const items = payrollPeople(ctx.db).map((employee) => {
      const grossAmount = round(gross.get(Number(employee.id)) || 0);
      const row = saved.get(Number(employee.id));
      const rate = percent === null || !Number.isFinite(percent) ? Number(row?.percent ?? 0) : percent;
      const amount = round((grossAmount * rate) / 100);
      return {
        employeeId: Number(employee.id),
        code: employee.employee_code,
        nameAr: `${employee.first_name_ar} ${employee.last_name_ar}`,
        gross: grossAmount,
        percent: rate,
        amount,
        saved: Boolean(row),
        source: row?.source || null,
        adjustmentId: row?.id ?? null,
        netBefore: grossAmount,
        netAfter: round(grossAmount + amount),
      };
    });
    const totals = items.reduce(
      (sum, item) => ({
        gross: round(sum.gross + item.gross),
        bonus: round(sum.bonus + (item.saved || percent !== null ? item.amount : 0)),
        count: sum.count + (item.saved || (percent !== null && item.amount > 0) ? 1 : 0),
      }),
      { gross: 0, bonus: 0, count: 0 },
    );
    return { year, month, percent, locked, runStatus: runRow?.status || null, items, totals };
  });

  router.post('/api/payroll/incentives/bulk', async (ctx) => {
    requirePrepare(ctx.user);
    const body = await ctx.body();
    const year = Number(body.year);
    const month = Number(body.month);
    const percent = Number(body.percent);
    if (!Number.isFinite(year) || !Number.isFinite(month) || month < 1 || month > 12) {
      throw badRequest('اكتب الشهر والسنة');
    }
    if (!Number.isFinite(percent) || percent <= 0 || percent > 100) {
      throw badRequest('النسبة لازم تكون أكبر من صفر وأقل من أو تساوي ١٠٠', { field: 'percent' });
    }
    const runRow = get(ctx.db, 'SELECT * FROM payroll_runs WHERE period_year = ? AND period_month = ?', [year, month]);
    if (runRow && ['approved', 'paid'].includes(runRow.status)) {
      throw conflict('الشهر ده معتمد أو مدفوع، فما ينفعش تتضاف فيه حوافز. اختار شهر تاني.');
    }
    const gross = bonusGross(ctx.db, year, month, runRow);
    const round = (value) => Math.round(Number(value || 0) * 100) / 100;
    const label = `حافز جماعي ${percent}%`;
    let written = 0;
    let total = 0;
    for (const employee of payrollPeople(ctx.db)) {
      const grossAmount = round(gross.get(Number(employee.id)) || 0);
      const amount = round((grossAmount * percent) / 100);
      if (!(amount > 0)) continue;
      const existing = get(
        ctx.db,
        `SELECT * FROM payroll_adjustments
         WHERE employee_id = ? AND period_year = ? AND period_month = ? AND kind = 'incentive' AND source IN ('bulk', 'bulk_single')`,
        [employee.id, year, month],
      );
      if (existing) {
        run(
          ctx.db,
          "UPDATE payroll_adjustments SET amount = ?, percent = ?, reason_ar = ?, updated_at = datetime('now') WHERE id = ?",
          [amount, percent, label, existing.id],
        );
      } else {
        run(
          ctx.db,
          `INSERT INTO payroll_adjustments
             (company_id, employee_id, period_year, period_month, kind, amount, reason_ar, created_by_user_id, source, percent)
           VALUES (?, ?, ?, ?, 'incentive', ?, ?, ?, 'bulk', ?)`,
          [ctx.user.companyId, employee.id, year, month, amount, label, ctx.user.id, percent],
        );
      }
      written += 1;
      total += amount;
    }
    const lines = reprepareDraft(ctx.db, runRow);
    run(
      ctx.db,
      `INSERT INTO audit_logs (company_id, actor_user_id, action, entity_type, entity_id, after_json, ip)
       VALUES (?, ?, 'payroll.incentive.bulk', 'payroll_adjustment', ?, ?, ?)`,
      [
        ctx.user.companyId,
        ctx.user.id,
        `${year}-${String(month).padStart(2, '0')}`,
        JSON.stringify({ year, month, percent, employees: written, total: round(total), reprepared: lines }),
        ctx.ip || null,
      ],
    );
    return { ok: true, year, month, percent, employees: written, total: round(total), reprepared: lines };
  });

  /** One person's bonus changed by hand, on top of the common percentage. */
  router.patch('/api/payroll/incentives/bulk/:employeeId', async (ctx) => {
    requirePrepare(ctx.user);
    const body = await ctx.body();
    const employeeId = Number(ctx.params.employeeId);
    const year = Number(body.year);
    const month = Number(body.month);
    const runRow = get(ctx.db, 'SELECT * FROM payroll_runs WHERE period_year = ? AND period_month = ?', [year, month]);
    if (runRow && ['approved', 'paid'].includes(runRow.status)) {
      throw conflict('الشهر ده معتمد أو مدفوع، فما ينفعش يتعدل فيه حافز');
    }
    const gross = Math.round(Number(bonusGross(ctx.db, year, month, runRow).get(employeeId) || 0) * 100) / 100;
    const percent = Number(body.percent);
    if (!Number.isFinite(percent) || percent < 0 || percent > 100) {
      throw badRequest('النسبة لازم تكون بين صفر و١٠٠', { field: 'percent' });
    }
    const amount = Math.round(((gross * percent) / 100) * 100) / 100;
    const existing = get(
      ctx.db,
      `SELECT * FROM payroll_adjustments
       WHERE employee_id = ? AND period_year = ? AND period_month = ? AND kind = 'incentive' AND source IN ('bulk', 'bulk_single')`,
      [employeeId, year, month],
    );
    const label = `حافز جماعي ${percent}%`;
    if (existing) {
      run(
        ctx.db,
        "UPDATE payroll_adjustments SET amount = ?, percent = ?, reason_ar = ?, source = 'bulk_single', updated_at = datetime('now') WHERE id = ?",
        [amount, percent, label, existing.id],
      );
    } else if (amount > 0) {
      run(
        ctx.db,
        `INSERT INTO payroll_adjustments
           (company_id, employee_id, period_year, period_month, kind, amount, reason_ar, created_by_user_id, source, percent)
         VALUES (?, ?, ?, ?, 'incentive', ?, ?, ?, 'bulk_single', ?)`,
        [ctx.user.companyId, employeeId, year, month, amount, label, ctx.user.id, percent],
      );
    }
    const lines = reprepareDraft(ctx.db, runRow);
    run(
      ctx.db,
      `INSERT INTO audit_logs (company_id, actor_user_id, action, entity_type, entity_id, before_json, after_json, ip)
       VALUES (?, ?, 'payroll.incentive.bulk.employee', 'payroll_adjustment', ?, ?, ?, ?)`,
      [
        ctx.user.companyId,
        ctx.user.id,
        String(employeeId),
        existing ? JSON.stringify({ amount: existing.amount, percent: existing.percent }) : null,
        JSON.stringify({ year, month, percent, amount, reprepared: lines }),
        ctx.ip || null,
      ],
    );
    return { ok: true, employeeId, percent, amount, reprepared: lines };
  });

  /* ---------------------------- my payslips ---------------------------- */

  /**
   * An employee's own payslips, and only their own. Scoping comes from the
   * session, never from the URL, so a manager sees their own payslip and not
   * their team's. Draft runs stay admin-only.
   */
  router.get('/api/payroll/my-payslips', (ctx) => {
    if (!ctx.user.employeeId) return { formulaConfirmed: FORMULA_CONFIRMED, items: [] };
    const rows = all(
      ctx.db,
      `SELECT l.*, r.period_year, r.period_month, r.status AS run_status, r.approved_at
       FROM payroll_lines l JOIN payroll_runs r ON r.id = l.run_id
       WHERE l.employee_id = ? AND r.status IN ('approved', 'paid')
         AND COALESCE(l.net_amount, 0) >= 0
       ORDER BY r.period_year DESC, r.period_month DESC`,
      [ctx.user.employeeId],
    );
    return { formulaConfirmed: FORMULA_CONFIRMED, items: rows.map((row) => ownPayslip(ctx.db, row)) };
  });

  router.get('/api/payroll/my-payslips/:id', (ctx) => {
    const line = get(
      ctx.db,
      `SELECT l.*, r.period_year, r.period_month, r.status AS run_status, r.approved_at
       FROM payroll_lines l JOIN payroll_runs r ON r.id = l.run_id WHERE l.id = ?`,
      [Number(ctx.params.id)],
    );
    if (!line) throw notFound('القسيمة دي مش موجودة');
    // Someone else's payslip is refused outright, whatever the UI asks for.
    if (!ctx.user.employeeId || Number(line.employee_id) !== Number(ctx.user.employeeId)) throw forbidden();
    if (!['approved', 'paid'].includes(line.run_status)) throw forbidden();
    return { formulaConfirmed: FORMULA_CONFIRMED, payslip: ownPayslip(ctx.db, line) };
  });

  /* ---------------------------- payslip PDFs ---------------------------- */

  function payslipLine(db, id) {
    return get(
      db,
      `SELECT l.*, r.period_year, r.period_month, r.status AS run_status, r.approved_at
       FROM payroll_lines l JOIN payroll_runs r ON r.id = l.run_id WHERE l.id = ?`,
      [Number(id)],
    );
  }

  /**
   * One employee's payslip as a PDF: the employee himself, or an account that may
   * print payroll. Refused on the server, not only hidden in the UI.
   */
  router.get('/api/payslips/:id/pdf', (ctx) => {
    const line = payslipLine(ctx.db, ctx.params.id);
    if (!line) throw notFound('كشف الراتب غير موجود');
    if (!['approved', 'paid'].includes(line.run_status)) {
      throw conflict('الكشف لسه مسودة — اعتمده الأول وبعدها تنزل القسيمة');
    }
    if (!canPrintPayslip(ctx.user, line)) throw forbidden(PAYSLIP_REFUSAL);

    const payslip = ownPayslip(ctx.db, line);
    const buffer = buildPayslipsPdf([payslip], {
      printedBy: accountName(ctx.db, ctx.user.id),
      generatedAt: printedAt(),
    });
    run(
      ctx.db,
      `INSERT INTO audit_logs (company_id, actor_user_id, action, entity_type, entity_id, after_json, ip)
       VALUES (?, ?, 'payslip.print', 'payroll_line', ?, ?, ?)`,
      [
        ctx.user.companyId,
        ctx.user.id,
        String(line.id),
        JSON.stringify({
          employeeCode: line.employee_code,
          periodYear: line.period_year,
          periodMonth: line.period_month,
          pages: 1,
        }),
        ctx.ip || null,
      ],
    );
    return sendPdf(ctx, buffer, payslipFileName(payslip));
  });

  /**
   * The whole month as one file, an employee per page, so it can be printed once
   * and the sheets handed out. Same permission.
   */
  router.get('/api/payslips/run/:id/pdf', (ctx) => {
    if (!canPrintAnyPayslip(ctx.user)) throw forbidden(PAYSLIP_REFUSAL);
    const runRow = get(ctx.db, 'SELECT * FROM payroll_runs WHERE id = ?', [Number(ctx.params.id)]);
    if (!runRow) throw notFound('كشف الرواتب غير موجود');
    if (runRow.status === 'draft') {
      throw conflict('الكشف لسه مسودة — اعتمده الأول وبعدها تنزل القسايم');
    }
    const lines = all(
      ctx.db,
      `SELECT l.*, r.period_year, r.period_month, r.status AS run_status, r.approved_at
       FROM payroll_lines l JOIN payroll_runs r ON r.id = l.run_id
       WHERE l.run_id = ? ORDER BY l.employee_code`,
      [runRow.id],
    );
    if (!lines.length) throw notFound('الكشف مافيهوش موظفين');
    const payslips = lines.map((line) => ownPayslip(ctx.db, line));
    const buffer = buildPayslipsPdf(payslips, {
      printedBy: accountName(ctx.db, ctx.user.id),
      generatedAt: printedAt(),
    });
    run(
      ctx.db,
      `INSERT INTO audit_logs (company_id, actor_user_id, action, entity_type, entity_id, after_json, ip)
       VALUES (?, ?, 'payslip.print', 'payroll_run', ?, ?, ?)`,
      [
        ctx.user.companyId,
        ctx.user.id,
        String(runRow.id),
        JSON.stringify({
          periodYear: runRow.period_year,
          periodMonth: runRow.period_month,
          employees: payslips.length,
          pages: payslips.length,
        }),
        ctx.ip || null,
      ],
    );
    return sendPdf(ctx, buffer, monthFileName(payslips));
  });

  /**
   * A draft run can be thrown away: it is a snapshot someone asked to see, not
   * money. An approved run is history and cannot be deleted from here.
   */
  router.delete('/api/payroll/runs/:id', (ctx) => {
    requirePrepare(ctx.user);
    const runRow = get(ctx.db, 'SELECT * FROM payroll_runs WHERE id = ?', [Number(ctx.params.id)]);
    if (!runRow) throw notFound('كشف الشهر ده مش موجود');
    if (runRow.status !== 'draft') {
      throw conflict('الكشف معتمد، ما ينفعش يتمسح. الكشوف المعتمدة جزء من السجل.');
    }
    run(ctx.db, 'DELETE FROM loan_deductions WHERE run_id = ?', [runRow.id]);
    run(ctx.db, 'DELETE FROM payroll_lines WHERE run_id = ?', [runRow.id]);
    run(ctx.db, 'DELETE FROM payroll_runs WHERE id = ?', [runRow.id]);
    run(
      ctx.db,
      `INSERT INTO audit_logs (company_id, actor_user_id, action, entity_type, entity_id, before_json, ip)
       VALUES (?, ?, 'payroll.run.delete', 'payroll_run', ?, ?, ?)`,
      [
        ctx.user.companyId,
        ctx.user.id,
        String(runRow.id),
        JSON.stringify({ year: runRow.period_year, month: runRow.period_month }),
        ctx.ip || null,
      ],
    );
    return { ok: true };
  });

  /** Finance is done with the month: it goes to the owner. */
  router.post('/api/payroll/runs/:id/submit', (ctx) => {
    requirePrepare(ctx.user);
    const runRow = get(ctx.db, 'SELECT * FROM payroll_runs WHERE id = ?', [Number(ctx.params.id)]);
    if (!runRow) throw notFound('كشف الشهر ده مش موجود');
    if (runRow.status !== 'draft') throw conflict('الكشف ده معتمد بالفعل');
    if (runRow.submitted_at) throw conflict('الكشف اتبعت لصاحب العمل قبل كده، ومستني اعتماده');
    refuseMovedFigures(ctx, runRow);
    const gaps = runPriceGaps(ctx.db, runRow.id);
    if (gaps.count) throw conflict(priceGapMessage(gaps), { priceGaps: gaps });
    refuseOldPrices(ctx.db, runRow.id);
    run(ctx.db, 'UPDATE payroll_runs SET submitted_at = ? WHERE id = ?', [new Date().toISOString(), runRow.id]);
    run(
      ctx.db,
      `INSERT INTO audit_logs (company_id, actor_user_id, action, entity_type, entity_id, after_json, ip)
       VALUES (?, ?, 'payroll.run.submit', 'payroll_run', ?, ?, ?)`,
      [ctx.user.companyId, ctx.user.id, String(runRow.id), JSON.stringify({ year: runRow.period_year, month: runRow.period_month }), ctx.ip || null],
    );
    const open = openDaysOf(ctx.db, runRow.id).count;
    tellAccounts(ctx.db, 'owner', ctx.user.id, {
      type: 'payroll_submitted',
      titleAr: 'كشف المرتبات مستني اعتمادك',
      titleEn: 'A payroll month is waiting for your approval',
      bodyAr: `كشف شهر ${monthText(runRow)} جاهز. راجعه واعتمده.${open ? ` فيه أيام ناقصها بصمة: ${open}، مش محسوبة.` : ''}`,
      bodyEn: `Payroll for ${monthText(runRow)} is ready. Review it and approve it.${open ? ` Days missing a punch: ${open}, not counted.` : ''}`,
      link: `#/payroll/${runRow.id}`,
    });
    return { ok: true, run: serializeRun(ctx.db, get(ctx.db, 'SELECT * FROM payroll_runs WHERE id = ?', [runRow.id])) };
  });

  /** Approving produces money, so it is refused while the formula is open. */
  router.post('/api/payroll/runs/:id/approve', (ctx) => {
    requireApprove(ctx.user);
    const runRow = get(ctx.db, 'SELECT * FROM payroll_runs WHERE id = ?', [Number(ctx.params.id)]);
    if (!runRow) throw notFound('كشف الشهر ده مش موجود');
    if (!FORMULA_CONFIRMED) {
      throw conflict('صيغة الأجر لم تُعتمد بعد، فلا يمكن اعتماد كشف الرواتب. الأسئلة المعلقة في التفاصيل.', {
        pendingQuestions: PENDING_QUESTIONS,
      });
    }
    if (runRow.status !== 'draft') throw conflict('الكشف ده معتمد بالفعل');
    // Somebody who can prepare a month himself does not wait for finance to send it.
    if (!runRow.submitted_at && !can(ctx.user, 'payroll.manage')) {
      throw conflict('الكشف لسه عند المدير المالي. هيوصلك إشعار لما يبعته للاعتماد.');
    }
    refuseMovedFigures(ctx, runRow);
    // Money is never paid on a line the engine could not price. Server-side, so
    // calling the API directly is refused the same way the button is.
    const gaps = runPriceGaps(ctx.db, runRow.id);
    if (gaps.count) {
      throw conflict(priceGapMessage(gaps), { priceGaps: gaps });
    }
    refuseOldPrices(ctx.db, runRow.id);
    const standIn = isSystemManager(ctx.user);
    // All of it or none of it: a month is never approved with its loans not taken.
    const appliedDeductions = transaction(ctx.db, () => {
      freezePayMethods(ctx.db, runRow.id);
      run(ctx.db, "UPDATE payroll_runs SET status = 'approved', approved_by_user_id = ?, approved_at = ?, stand_in = ? WHERE id = ?", [
        ctx.user.id,
        new Date().toISOString(),
        standIn ? 1 : 0,
        runRow.id,
      ]);
      run(
        ctx.db,
        `INSERT INTO audit_logs (company_id, actor_user_id, action, entity_type, entity_id, after_json, ip)
         VALUES (?, ?, 'payroll.run.approve', 'payroll_run', ?, ?, ?)`,
        [
          ctx.user.companyId,
          ctx.user.id,
          String(runRow.id),
          JSON.stringify({ year: runRow.period_year, month: runRow.period_month, inPlaceOfOwner: standIn }),
          ctx.ip || null,
        ],
      );
      // Approving the run takes the loan installment off the balance. A later month that
      // is already being prepared follows, if what was really taken changes it.
      const applied = applyLoanDeductions(ctx.db, runRow);
      for (const { id } of all(ctx.db, 'SELECT DISTINCT l.employee_id AS id FROM loan_deductions d JOIN loans l ON l.id = d.loan_id WHERE d.run_id = ?', [runRow.id])) {
        priceLoansAgain(ctx, id, { reason: 'loan.month_before', whyAr: 'اتعتمد الشهر اللي قبله، واتغير الباقي من سلفة', whyEn: 'The month before it was approved and the balance of a loan changed' });
      }
      return applied;
    });
    tellAccounts(ctx.db, 'finance_manager', ctx.user.id, {
      type: 'payroll_approved',
      titleAr: 'كشف المرتبات اتعتمد',
      titleEn: 'The payroll month is approved',
      bodyAr: `كشف شهر ${monthText(runRow)} ${standIn ? 'اعتمده مدير النظام بدل صاحب العمل' : 'اعتمده صاحب العمل'}. تقدر تطبعه وتنزّل ملف البنك.`,
      bodyEn: `Payroll for ${monthText(runRow)} was approved by ${standIn ? 'the system manager in place of the owner' : 'the owner'}. You can print it and download the bank file.`,
      link: `#/payroll/${runRow.id}`,
    });
    tellBonuses(ctx.db, runRow);
    return { ok: true, status: 'approved', loanDeductionsApplied: appliedDeductions };
  });
}
