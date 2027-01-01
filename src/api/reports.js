import { IN_PEOPLE, managedPeople, peopleParam } from '../services/managers.js';
import { notRepresentative } from '../services/representatives.js';
import { parseWeeklyOff, worksOn } from '../services/weekly-off.js';
import { all, get, getSetting, run, companyTimezone } from '../db.js';
import { badRequest, forbidden } from '../http.js';
import { requirePerm } from './core.js';
import { addDays, eachDate, localParts, rangeProblem, toDateString, weekdayOf } from '../time.js';
import { buildXlsx } from '../xlsx.js';
import { buildReportPdf, reportPdfFileName } from '../report-pdf.js';
import { can } from '../auth.js';
import { csvEscape } from '../csv.js';
import { DICT } from '../../public/js/dict.js';
import { closedDays } from '../services/holidays.js';
import { linePayMethod } from '../pay-method.js';
import { refreshOpenDays } from './payroll.js';
import { printedAt, sendPdf } from '../pdf/send.js';
import { fellowshipReport, loansReport } from '../services/loan-reports.js';

/**
 * One report engine, many report types. Every type returns the same envelope:
 *   { type, columns, rows, summary, meta }
 * so the UI renders any report with one table component and the CSV export
 * needs no per-report code.
 */

const REPORT_TYPES = ['daily', 'monthly', 'late', 'absence', 'leave-balance', 'department', 'branch', 'payroll'];

const PAYROLL_COLUMNS = [
  { key: 'employeeCode', width: 10, labelAr: 'الكود', labelEn: 'Code' },
  { key: 'employee', width: 20, labelAr: 'الموظف', labelEn: 'Employee' },
  // The department the money was earned in. A person can work shift A in one
  // department and shift B in another, so this column lists what the run
  // actually paid for, not just his home department.
  { key: 'department', width: 16, labelAr: 'القسم', labelEn: 'Department' },
  { key: 'basis', width: 10, labelAr: 'أساس الأجر', labelEn: 'Basis' },
  { key: 'price', width: 12, labelAr: 'سعر الشيفت / الشهر', labelEn: 'Shift / month price', type: 'number' },
  { key: 'paidShifts', width: 9, labelAr: 'شيفتات مدفوعة', labelEn: 'Paid shifts', type: 'number' },
  { key: 'requiredShifts', width: 9, labelAr: 'شيفتات مقررة', labelEn: 'Required shifts', type: 'number' },
  { key: 'actualShifts', width: 9, labelAr: 'شيفتات فعلية', labelEn: 'Actual shifts', type: 'number' },
  { key: 'leaveShifts', width: 8, labelAr: 'إجازة', labelEn: 'Leave', type: 'number' },
  { key: 'absentShifts', width: 8, labelAr: 'غياب', labelEn: 'Absence', type: 'number' },
  { key: 'holidayAmount', width: 10, labelAr: 'أجر العطلات', labelEn: 'Holiday pay', type: 'number' },
  { key: 'incentiveAmount', width: 9, labelAr: 'الحوافز', labelEn: 'Incentives', type: 'number' },
  { key: 'insuranceAmount', width: 9, labelAr: 'التأمينات', labelEn: 'Insurance', type: 'number' },
  { key: 'loanAmount', width: 9, labelAr: 'خصم سلفة', labelEn: 'Loan', type: 'number' },
  { key: 'deductionAmount', labelAr: 'الجزاءات', labelEn: 'Penalties', type: 'number', width: 11 },
  { key: 'netAmount', width: 12, labelAr: 'الصافي', labelEn: 'Net', type: 'number' },
];

/** Only on a month with an advance: what was handed over early, and what is left. */
const ADVANCE_COLUMNS = [
  { key: 'advanceAmount', width: 11, labelAr: 'دفعة مقدمة', labelEn: 'Paid early', type: 'number' },
  { key: 'payableAmount', width: 12, labelAr: 'الباقي المستحق', labelEn: 'Still to pay', type: 'number' },
];

/** Only on a month where somebody's pay did not cover his instalment: what was due, beside what was taken. */
const LOAN_DUE_COLUMN = { key: 'loanDue', width: 11, labelAr: DICT['pay.loanDue'][0], labelEn: DICT['pay.loanDue'][1], type: 'number' };

/** Only on a month where the owner gave something: apart from the incentives, never inside them. */
const BONUS_COLUMN = { key: 'bonusAmount', width: 11, labelAr: 'مكافآت ومعايدات', labelEn: 'Bonuses and gifts', type: 'number' };
/** Only on a month with somebody paid a share of his work. */
const WORK_COLUMNS = [
  { key: 'workAmount', width: 12, labelAr: 'قيمة الشغل', labelEn: 'Work value', type: 'number' },
  { key: 'workShare', width: 11, labelAr: 'النسبة من الشغل', labelEn: 'Share of the work', type: 'number' },
];

/** Only on a month with a day that has one punch of two: not paid until it is completed. */
const OPEN_DAYS_COLUMN = { key: 'openDays', width: 9, labelAr: 'أيام ناقصها بصمة', labelEn: 'Days missing a punch', type: 'number' };

/** Only on a month where somebody took leave charged to his pay. */
const UNPAID_LEAVE_COLUMN = { key: 'unpaidLeaveDays', width: 9, labelAr: 'إجازة من غير مرتب', labelEn: 'Unpaid leave', type: 'number' };

const COLUMNS = {
  payroll: PAYROLL_COLUMNS,
  daily: [
    { key: 'workDate', labelAr: 'التاريخ', labelEn: 'Date' },
    { key: 'employeeCode', labelAr: 'الكود', labelEn: 'Code' },
    { key: 'employee', labelAr: 'الموظف', labelEn: 'Employee' },
    { key: 'department', labelAr: 'القسم', labelEn: 'Department' },
    { key: 'shift', labelAr: 'الشيفت', labelEn: 'Shift' },
    { key: 'branch', labelAr: 'الفرع', labelEn: 'Branch' },
    { key: 'checkIn', labelAr: 'الحضور', labelEn: 'Check in' },
    { key: 'checkOut', labelAr: 'الانصراف', labelEn: 'Check out' },
    { key: 'workedHours', labelAr: 'ساعات العمل', labelEn: 'Worked h', type: 'number' },
    { key: 'lateMinutes', labelAr: 'دقائق التأخير', labelEn: 'Late min', type: 'number' },
    { key: 'earlyMinutes', labelAr: 'انصراف مبكر', labelEn: 'Early min', type: 'number' },
    { key: 'overtimeMinutes', labelAr: 'عمل إضافي', labelEn: 'Overtime min', type: 'number' },
    { key: 'status', labelAr: 'الحالة', labelEn: 'Status', type: 'status' },
    { key: 'approvalStatus', labelAr: 'الاعتماد', labelEn: 'Approval', type: 'status' },
  ],
  monthly: [
    { key: 'employeeCode', labelAr: 'الكود', labelEn: 'Code' },
    { key: 'employee', labelAr: 'الموظف', labelEn: 'Employee' },
    { key: 'department', labelAr: 'القسم', labelEn: 'Department' },
    { key: 'days', labelAr: 'أيام مسجلة', labelEn: 'Recorded days', type: 'number' },
    { key: 'present', labelAr: 'أيام حضور', labelEn: 'Present days', type: 'number' },
    { key: 'late', labelAr: 'مرات التأخير', labelEn: 'Late count', type: 'number' },
    { key: 'absent', labelAr: 'أيام غياب', labelEn: 'Absent days', type: 'number' },
    { key: 'lateMinutes', labelAr: 'إجمالي التأخير (د)', labelEn: 'Late minutes', type: 'number' },
    { key: 'overtimeMinutes', labelAr: 'إجمالي الإضافي (د)', labelEn: 'Overtime minutes', type: 'number' },
    { key: 'workedHours', labelAr: 'ساعات العمل', labelEn: 'Worked hours', type: 'number' },
  ],
  late: [
    { key: 'workDate', labelAr: 'التاريخ', labelEn: 'Date' },
    { key: 'employeeCode', labelAr: 'الكود', labelEn: 'Code' },
    { key: 'employee', labelAr: 'الموظف', labelEn: 'Employee' },
    { key: 'department', labelAr: 'القسم', labelEn: 'Department' },
    { key: 'shift', labelAr: 'الشيفت', labelEn: 'Shift' },
    { key: 'checkIn', labelAr: 'وقت الحضور', labelEn: 'Check in' },
    { key: 'lateMinutes', labelAr: 'دقائق التأخير', labelEn: 'Late minutes', type: 'number' },
    { key: 'approvalStatus', labelAr: 'الاعتماد', labelEn: 'Approval', type: 'status' },
  ],
  absence: [
    { key: 'workDate', labelAr: 'التاريخ', labelEn: 'Date' },
    { key: 'employeeCode', labelAr: 'الكود', labelEn: 'Code' },
    { key: 'employee', labelAr: 'الموظف', labelEn: 'Employee' },
    { key: 'department', labelAr: 'القسم', labelEn: 'Department' },
    { key: 'weekday', labelAr: 'اليوم', labelEn: 'Weekday' },
  ],
  'leave-balance': [
    { key: 'employeeCode', labelAr: 'الكود', labelEn: 'Code' },
    { key: 'employee', labelAr: 'الموظف', labelEn: 'Employee' },
    { key: 'department', labelAr: 'القسم', labelEn: 'Department' },
    { key: 'leaveType', labelAr: 'نوع الإجازة', labelEn: 'Leave type' },
    { key: 'entitled', labelAr: 'الرصيد', labelEn: 'Entitled', type: 'number' },
    { key: 'used', labelAr: 'المستخدم', labelEn: 'Used', type: 'number' },
    { key: 'available', labelAr: 'المتبقي', labelEn: 'Available', type: 'number' },
  ],
  department: [
    { key: 'department', labelAr: 'القسم', labelEn: 'Department' },
    { key: 'employees', labelAr: 'عدد الموظفين', labelEn: 'Employees', type: 'number' },
    { key: 'records', labelAr: 'سجلات', labelEn: 'Records', type: 'number' },
    { key: 'present', labelAr: 'حضور', labelEn: 'Present', type: 'number' },
    { key: 'late', labelAr: 'تأخير', labelEn: 'Late', type: 'number' },
    { key: 'absent', labelAr: 'غياب', labelEn: 'Absent', type: 'number' },
    { key: 'lateMinutes', labelAr: 'دقائق التأخير', labelEn: 'Late minutes', type: 'number' },
    { key: 'attendanceRate', labelAr: 'نسبة الحضور %', labelEn: 'Attendance %', type: 'number', total: false },
  ],
  branch: [
    { key: 'branch', labelAr: 'الفرع', labelEn: 'Branch' },
    { key: 'employees', labelAr: 'عدد الموظفين', labelEn: 'Employees', type: 'number' },
    { key: 'records', labelAr: 'سجلات', labelEn: 'Records', type: 'number' },
    { key: 'present', labelAr: 'حضور', labelEn: 'Present', type: 'number' },
    { key: 'late', labelAr: 'تأخير', labelEn: 'Late', type: 'number' },
    { key: 'absent', labelAr: 'غياب', labelEn: 'Absent', type: 'number' },
    { key: 'attendanceRate', labelAr: 'نسبة الحضور %', labelEn: 'Attendance %', type: 'number', total: false },
  ],
};

const WEEKDAYS = {
  0: ['الأحد', 'Sunday'], 1: ['الاثنين', 'Monday'], 2: ['الثلاثاء', 'Tuesday'],
  3: ['الأربعاء', 'Wednesday'], 4: ['الخميس', 'Thursday'], 5: ['الجمعة', 'Friday'], 6: ['السبت', 'Saturday'],
};

function localHm(iso, tz) {
  if (!iso) return '';
  const p = localParts(new Date(iso), tz);
  return `${String(p.hour).padStart(2, '0')}:${String(p.minute).padStart(2, '0')}`;
}

function rangeFromQuery(ctx) {
  const tz = companyTimezone(ctx.db);
  const today = toDateString(new Date(), tz);
  const to = ctx.query.get('to') || today;
  const from = ctx.query.get('from') || `${to.slice(0, 7)}-01`;
  const problem = rangeProblem(from, to);
  if (problem) throw badRequest(problem);
  return { from, to, tz };
}

/** Whose rows an account may read, from its report permissions: everybody's, his people's, or his own. */
function reportScope(ctx) {
  if (can(ctx.user, 'reports.view_all')) return { all: true };
  if (can(ctx.user, 'reports.view_department')) {
    const ids = managedPeople(ctx.db, ctx.user);
    if (ctx.user.employeeId) ids.add(Number(ctx.user.employeeId));
    return { people: peopleParam(ids) };
  }
  requirePerm(ctx.user, 'reports.view_self');
  return { selfOnly: true, employeeId: ctx.user.employeeId ?? -1 };
}

function scopeFilters(ctx, alias = 'e') {
  const scope = reportScope(ctx);
  if (scope.selfOnly) return { clause: ' AND ar.employee_id = ?', people: ` AND ${alias}.id = ?`, params: [scope.employeeId] };
  if (scope.people) {
    // A manager's reports hold his own people, wherever each of them worked.
    return { clause: ` AND ar.employee_id ${IN_PEOPLE}`, people: ` AND ${alias}.id ${IN_PEOPLE}`, params: [scope.people] };
  }
  return { clause: '', people: '', params: [] };
}

function extraFilters(ctx) {
  const clauses = [];
  const params = [];
  const departmentId = ctx.query.get('department_id');
  const branchId = ctx.query.get('branch_id');
  const employeeId = ctx.query.get('employee_id');
  const shiftId = ctx.query.get('shift_id');
  const status = ctx.query.get('status');
  if (shiftId) {
    clauses.push('EXISTS (SELECT 1 FROM employee_shifts es WHERE es.employee_id = e.id AND es.shift_id = ?)');
    params.push(Number(shiftId));
  }
  if (departmentId) {
    clauses.push('e.department_id = ?');
    params.push(Number(departmentId));
  }
  if (branchId) {
    clauses.push('e.branch_id = ?');
    params.push(Number(branchId));
  }
  if (employeeId) {
    clauses.push('e.id = ?');
    params.push(Number(employeeId));
  }
  if (status) {
    clauses.push('ar.status = ?');
    params.push(status);
  }
  return { clause: clauses.length ? ` AND ${clauses.join(' AND ')}` : '', params };
}

function numberOrNull(value) {
  return value === null || value === undefined ? null : Number(value);
}

/**
 * The month's payroll sheet, read from the run itself. A month with no run is
 * not an empty sheet: it says so, so nobody mistakes "not prepared" for "zero".
 */
function buildPayrollReport(ctx) {
  // Money is not everyone's business: the access screen decides who sees it.
  if (!can(ctx.user, 'payroll.view')) {
    throw forbidden('تقرير المرتبات لصاحب العمل ومدير النظام والمدير المالي بس');
  }
  const year = Number(ctx.query.get('year')) || new Date().getFullYear();
  const month = Number(ctx.query.get('month')) || new Date().getMonth() + 1;
  if (!Number.isInteger(year) || year < 1000 || year > 9999 || !Number.isInteger(month) || month < 1 || month > 12) {
    throw badRequest('اختار الشهر والسنة');
  }
  const period = `${year}-${String(month).padStart(2, '0')}`;
  // How the money leaves the treasury: one sheet for the bank transfers, one for
  // the people paid in cash, and one that has both. Empty means everybody.
  const payMethod = String(ctx.query.get('pay_method') || '').trim();
  if (payMethod && !['bank', 'manual'].includes(payMethod)) {
    throw badRequest('طريقة القبض لازم تكون bank أو manual', { field: 'pay_method' });
  }
  const payMethodLabelAr = payMethod === 'bank' ? 'البنك' : payMethod === 'manual' ? 'مانيوال (كاش)' : 'البنك والمانيوال';
  const payMethodLabelEn = payMethod === 'bank' ? 'Bank' : payMethod === 'manual' ? 'Manual (cash)' : 'Bank and manual';
  const runRow = get(ctx.db, 'SELECT * FROM payroll_runs WHERE period_year = ? AND period_month = ?', [year, month]);
  if (!runRow) {
    return {
      type: 'payroll',
      columns: PAYROLL_COLUMNS,
      rows: [],
      totals: [],
      summary: [],
      meta: {
        year,
        month,
        from: period,
        to: period,
        runId: null,
        status: null,
        payMethod: payMethod || null,
        payMethodLabelAr,
        payMethodLabelEn,
        noteAr: `مفيش كشف مرتبات للشهر ${period}. جهّزه الأول من «الرواتب» وبعدين ارجع للتقرير.`,
        noteEn: `No payroll run for ${period}. Prepare it in Payroll first.`,
      },
      rowCount: 0,
    };
  }
  refreshOpenDays(ctx, runRow);
  const allLines = all(
    ctx.db,
    `SELECT l.*, e.pay_method AS employee_pay_method, e.bank_account AS employee_bank_account
     FROM payroll_lines l LEFT JOIN employees e ON e.id = l.employee_id
     WHERE l.run_id = ? ORDER BY l.employee_code`,
    [runRow.id],
  );
  const lines = payMethod ? allLines.filter((line) => linePayMethod(line) === payMethod) : allLines;
  const unpaidLeave = (line) => Number(JSON.parse(line.snapshot_json || '{}').breakdown?.unpaidLeaveDays || 0);
  const hasUnpaidLeave = lines.some((line) => unpaidLeave(line) > 0);
  const openDayCount = (line) => (JSON.parse(line.snapshot_json || '{}').breakdown?.openDayList || []).length;
  const hasOpenDays = lines.some((line) => openDayCount(line) > 0);
  const hasAdvance = lines.some((line) => Number(line.advance_amount || 0) > 0);
  const hasBonus = lines.some((line) => Number(line.bonus_amount || 0) > 0);
  const hasWork = lines.some((line) => line.work_percent != null);
  // A month priced before this was kept has no more to say than what was taken.
  const loanDue = (line) => JSON.parse(line.snapshot_json || '{}').breakdown?.loanDue ?? line.loan_amount;
  const hasLoanShort = lines.some((line) => Number(loanDue(line) || 0) > Number(line.loan_amount || 0));
  const departmentNames = new Map(
    all(ctx.db, 'SELECT id, name_ar FROM departments').map((row) => [Number(row.id), row.name_ar]),
  );
  const homeDepartments = new Map(
    all(ctx.db, 'SELECT id, department_id FROM employees').map((row) => [Number(row.id), Number(row.department_id)]),
  );
  const rows = lines.map((line) => {
    const snapshot = line.snapshot_json ? JSON.parse(line.snapshot_json) : {};
    const adjustments = line.adjustments_json ? JSON.parse(line.adjustments_json) : {};
    return {
      employeeCode: line.employee_code,
      employee: `${line.employee_name_ar || ''}`.trim() || line.employee_name_en || '',
      payMethod: linePayMethod(line),
      // Which departments this line's money was earned in, from the run's own
      // snapshot; his home department when the snapshot predates the split.
      department: (() => {
        const buckets = snapshot.breakdown?.shiftBreakdown || snapshot.shiftBreakdown || [];
        const names = [...new Set(
          buckets
            .map((bucket) => Number(bucket.departmentId))
            .filter(Boolean)
            .map((id) => departmentNames.get(id))
            .filter(Boolean),
        )];
        if (names.length) return names.join(' · ');
        const home = homeDepartments.get(Number(line.employee_id));
        return home ? departmentNames.get(home) || '' : '';
      })(),
      basis: line.work_percent != null
        ? `نسبة ${line.work_percent}%`
        : { monthly: 'شهري', hourly: 'بالساعة' }[line.pay_basis] || 'بالشيفت',
      price: numberOrNull(
        line.pay_basis === 'monthly' ? (line.monthly_salary ?? snapshot.breakdown?.monthlySalary)
          : line.pay_basis === 'hourly' ? line.hourly_rate : line.shift_rate,
      ),
      workAmount: numberOrNull(line.work_amount),
      workShare: line.work_percent != null ? Number(snapshot.breakdown?.workShare || 0) : null,
      paidShifts: numberOrNull(line.paid_shifts),
      requiredShifts: numberOrNull(line.scheduled_shifts),
      actualShifts: numberOrNull(line.worked_shifts),
      leaveShifts: numberOrNull(line.leave_shifts),
      unpaidLeaveDays: unpaidLeave(line),
      openDays: openDayCount(line),
      absentShifts: numberOrNull(line.absent_shifts),
      holidayAmount: numberOrNull(snapshot.breakdown?.holidayAmount ?? 0),
      incentiveAmount: numberOrNull(line.incentive_amount),
      bonusAmount: Number(line.bonus_amount || 0),
      insuranceAmount: numberOrNull(line.insurance_amount),
      loanDue: numberOrNull(loanDue(line)),
      loanAmount: numberOrNull(line.loan_amount),
      deductionAmount: numberOrNull(snapshot.breakdown?.deductionAmount ?? adjustments.deductionAmount ?? 0),
      netAmount: numberOrNull(line.net_amount),
      advanceAmount: Number(line.advance_amount || 0),
      payableAmount: Number(line.payable_amount ?? line.net_amount ?? 0),
      deductionReasons: (adjustments.deductionItems || []).map((item) => item.reasonAr).filter(Boolean).join(' · '),
      grossAmount: numberOrNull(line.gross_amount),
    };
  });
  const sum = (key) => rows.reduce((total, row) => total + Number(row[key] || 0), 0);
  const totals = [
    {
      label: 'الإجمالي',
      values: {
        price: null,
        ...(hasWork ? { workAmount: sum('workAmount'), workShare: sum('workShare') } : {}),
        paidShifts: sum('paidShifts'),
        requiredShifts: sum('requiredShifts'),
        actualShifts: sum('actualShifts'),
        leaveShifts: sum('leaveShifts'),
        ...(hasUnpaidLeave ? { unpaidLeaveDays: sum('unpaidLeaveDays') } : {}),
        ...(hasOpenDays ? { openDays: sum('openDays') } : {}),
        absentShifts: sum('absentShifts'),
        holidayAmount: sum('holidayAmount'),
        incentiveAmount: sum('incentiveAmount'),
        ...(hasBonus ? { bonusAmount: sum('bonusAmount') } : {}),
        insuranceAmount: sum('insuranceAmount'),
        ...(hasLoanShort ? { loanDue: sum('loanDue') } : {}),
        loanAmount: sum('loanAmount'),
        deductionAmount: sum('deductionAmount'),
        netAmount: sum('netAmount'),
        ...(hasAdvance ? { advanceAmount: sum('advanceAmount'), payableAmount: sum('payableAmount') } : {}),
      },
    },
  ];
  const summary = [
    { labelAr: 'الموظفون', labelEn: 'Employees', value: rows.length },
    { labelAr: 'إجمالي الصافي', labelEn: 'Total net', value: sum('netAmount') },
    { labelAr: 'إجمالي الجزاءات', labelEn: 'Penalties', value: sum('deductionAmount') },
  ];
  // What the treasury hands out. One unmissable figure, with the components
  // that explain it, on the screen, in Excel and on the printed sheet.
  const grandTotal = {
    labelAr: 'الإجمالي المطلوب صرفه من الخزنة',
    labelEn: 'Total to disburse from the treasury',
    // Money already handed over early does not leave the treasury a second time.
    net: sum('payableAmount'),
    employees: rows.length,
    components: [
      ...(hasAdvance
        ? [{ labelAr: 'إجمالي الدفعات المقدمة', labelEn: 'Total paid early', key: 'advanceAmount', value: sum('advanceAmount') }]
        : []),
      { labelAr: 'إجمالي الجزاءات', labelEn: 'Total penalties', key: 'deductionAmount', value: sum('deductionAmount') },
      { labelAr: 'إجمالي خصم السلف', labelEn: 'Total loan deductions', key: 'loanAmount', value: sum('loanAmount') },
      { labelAr: 'إجمالي التأمينات', labelEn: 'Total insurance', key: 'insuranceAmount', value: sum('insuranceAmount') },
      { labelAr: 'إجمالي الحوافز', labelEn: 'Total incentives', key: 'incentiveAmount', value: sum('incentiveAmount') },
      ...(hasBonus ? [{ labelAr: 'إجمالي المكافآت والمعايدات', labelEn: 'Total bonuses and gifts', key: 'bonusAmount', value: sum('bonusAmount') }] : []),
    ],
  };
  return {
    type: 'payroll',
    columns: [
      // The columns only some months need, each beside the one it belongs to.
      ...PAYROLL_COLUMNS.flatMap((column) => [
        ...(hasLoanShort && column.key === 'loanAmount' ? [LOAN_DUE_COLUMN] : []),
        column,
        ...(hasUnpaidLeave && column.key === 'leaveShifts' ? [UNPAID_LEAVE_COLUMN] : []),
        ...(hasOpenDays && column.key === 'absentShifts' ? [OPEN_DAYS_COLUMN] : []),
        ...(hasBonus && column.key === 'incentiveAmount' ? [BONUS_COLUMN] : []),
        ...(hasWork && column.key === 'price' ? WORK_COLUMNS : []),
      ]),
      ...(hasAdvance ? ADVANCE_COLUMNS : []),
    ],
    rows,
    totals,
    summary,
    grandTotal,
    meta: {
      year,
      month,
      from: period,
      to: period,
      runId: runRow.id,
      status: runRow.status,
      payMethod: payMethod || null,
      payMethodLabelAr,
      payMethodLabelEn,
      noteAr: [runRow.status === 'draft' ? 'الكشف لسه مسودة، مش معتمد.' : null, hasLoanShort ? DICT['pay.loanShortPaper'][0] : null].filter(Boolean).join(' ') || null,
      noteEn: runRow.status === 'draft' ? 'This run is still a draft.' : null,
    },
    rowCount: rows.length,
  };
}

export function buildReport(ctx, type) {
  if (type === 'payroll') return buildPayrollReport(ctx);
  if (type === 'loans') return loansReport(ctx, extraFilters(ctx));
  if (type === 'fellowship') return fellowshipReport(ctx, extraFilters(ctx), rangeFromQuery(ctx));
  if (!REPORT_TYPES.includes(type)) throw badRequest(`Unknown report type: ${type}`);
  const { from, to, tz } = rangeFromQuery(ctx);
  const scope = scopeFilters(ctx);
  const extra = extraFilters(ctx);
  const where = `ar.work_date BETWEEN ? AND ?${scope.clause}${extra.clause}`;
  const params = [from, to, ...scope.params, ...extra.params];

  const baseSelect = `
    SELECT ar.*, e.employee_code, e.department_id, e.branch_id, e.religion,
           e.first_name_ar || ' ' || e.last_name_ar AS name_ar,
           e.first_name_en || ' ' || e.last_name_en AS name_en,
           d.name_ar AS department_ar, d.name_en AS department_en,
           b.name_ar AS branch_ar, b.name_en AS branch_en,
           sh.name_ar AS shift_ar, sh.name_en AS shift_en
    FROM attendance_records ar
    JOIN employees e ON e.id = ar.employee_id
    JOIN departments d ON d.id = COALESCE(ar.department_id, e.department_id)
    JOIN branches b ON b.id = e.branch_id
    LEFT JOIN shifts sh ON sh.id = COALESCE(ar.shift_id, e.shift_id)
  `;

  if (type === 'daily' || type === 'late') {
    // A representative has no days of his own here. Days from before he became one are
    // still found when the report is asked for him by name.
    const outside = ctx.query.get('employee_id') ? '' : ` AND ${notRepresentative()}`;
    const extraWhere = `${type === 'late' ? ' AND ar.late_minutes > 0' : ''}${outside}`;
    // A public holiday is not an absence for the people whose holiday it is, so
    // the daily summary asks per row instead of counting the day for everyone.
    const closedFor = closedDays(ctx.db, from, to);
    const rows = all(
      ctx.db,
      `${baseSelect} WHERE ${where}${extraWhere} ORDER BY ar.work_date DESC, e.employee_code LIMIT 3000`,
      params,
    ).map((r) => ({
      workDate: r.work_date,
      employeeCode: r.employee_code,
      employeeAr: r.name_ar,
      employeeEn: r.name_en,
      employee: r.name_en,
      departmentAr: r.department_ar,
      departmentEn: r.department_en,
      department: r.department_en,
      branchAr: r.branch_ar,
      branchEn: r.branch_en,
      branch: r.branch_en,
      shiftAr: r.shift_ar,
      shiftEn: r.shift_en,
      shift: r.shift_en,
      checkIn: localHm(r.check_in_at, tz),
      checkOut: localHm(r.check_out_at, tz),
      workedHours: Math.round((Number(r.worked_minutes) / 60) * 10) / 10,
      lateMinutes: Number(r.late_minutes),
      earlyMinutes: Number(r.early_departure_minutes),
      overtimeMinutes: Number(r.overtime_minutes),
      status: r.status,
      approvalStatus: r.approval_status,
      // Kept off the printed sheet but needed to decide if the day was a holiday
      // for this person.
      _closed: closedFor(r.religion, r.work_date),
    }));

    const summary = summarise(rows, [
      ['السجلات', 'Records', rows.length],
      ['الحضور', 'Present', rows.filter((r) => ['present', 'late', 'remote'].includes(r.status)).length],
      ['التأخير', 'Late', rows.filter((r) => r.lateMinutes > 0).length],
      ['الغياب', 'Absent', rows.filter((r) => r.status === 'absent' && !r._closed).length],
      ['إجمالي دقائق التأخير', 'Total late minutes', rows.reduce((s, r) => s + r.lateMinutes, 0)],
    ]);
    return envelope(
      type,
      rows.map(({ _closed, ...rest }) => rest),
      summary,
      { from, to },
    );
  }

  if (type === 'monthly') {
    const rows = all(
      ctx.db,
      `SELECT e.id, e.employee_code, e.first_name_ar || ' ' || e.last_name_ar AS name_ar,
              e.first_name_en || ' ' || e.last_name_en AS name_en,
              d.name_ar AS department_ar, d.name_en AS department_en,
              COUNT(ar.id) AS days,
              SUM(CASE WHEN ar.status IN ('present','late','remote') THEN 1 ELSE 0 END) AS present,
              SUM(CASE WHEN ar.late_minutes > 0 THEN 1 ELSE 0 END) AS late,
              SUM(CASE WHEN ar.status = 'absent'
                        AND ar.work_date NOT IN (
                          SELECT h.holiday_date FROM holidays h
                          WHERE h.scope = 'all' OR h.scope = COALESCE(e.religion, '')
                        )
                        THEN 1 ELSE 0 END) AS absent,
              SUM(ar.late_minutes) AS late_minutes,
              SUM(ar.overtime_minutes) AS overtime_minutes,
              SUM(ar.worked_minutes) AS worked_minutes
       FROM attendance_records ar
       JOIN employees e ON e.id = ar.employee_id
       JOIN departments d ON d.id = e.department_id
       WHERE ${where}
       GROUP BY e.id ORDER BY e.employee_code LIMIT 500`,
      params,
    ).map((r) => ({
      employeeCode: r.employee_code,
      employeeAr: r.name_ar,
      employeeEn: r.name_en,
      employee: r.name_en,
      departmentAr: r.department_ar,
      departmentEn: r.department_en,
      department: r.department_en,
      days: Number(r.days),
      present: Number(r.present),
      late: Number(r.late),
      absent: Number(r.absent),
      lateMinutes: Number(r.late_minutes || 0),
      overtimeMinutes: Number(r.overtime_minutes || 0),
      workedHours: Math.round((Number(r.worked_minutes || 0) / 60) * 10) / 10,
    }));
    const summary = summarise(rows, [
      ['الموظفون', 'Employees', rows.length],
      ['إجمالي الحضور', 'Total present days', rows.reduce((s, r) => s + r.present, 0)],
      ['إجمالي الغياب', 'Total absent days', rows.reduce((s, r) => s + r.absent, 0)],
      ['إجمالي التأخير (د)', 'Total late minutes', rows.reduce((s, r) => s + r.lateMinutes, 0)],
    ]);
    return envelope(type, rows, summary, { from, to });
  }

  if (type === 'absence') {
    const working = getSetting(ctx.db, 'work.working_days', [0, 1, 2, 3, 4]).map(Number);
    const closedFor = closedDays(ctx.db, from, to);
    const employees = all(
      ctx.db,
      `SELECT e.id, e.employee_code, e.first_name_ar || ' ' || e.last_name_ar AS name_ar,
              e.first_name_en || ' ' || e.last_name_en AS name_en, e.religion, e.weekly_off_days,
              d.name_ar AS department_ar, d.name_en AS department_en
       FROM employees e JOIN departments d ON d.id = e.department_id
       WHERE e.archived_at IS NULL AND ${notRepresentative()} ${scope.people}
       ${ctx.query.get('department_id') ? ' AND e.department_id = ?' : ''}
       ${ctx.query.get('employee_id') ? ' AND e.id = ?' : ''}
       LIMIT 500`,
      [
        ...(scope.params || []),
        ...(ctx.query.get('department_id') ? [Number(ctx.query.get('department_id'))] : []),
        ...(ctx.query.get('employee_id') ? [Number(ctx.query.get('employee_id'))] : []),
      ],
    ).map((emp) => ({ ...emp, off: parseWeeklyOff(emp.weekly_off_days) }));
    const existing = new Set(
      all(ctx.db, 'SELECT employee_id, work_date FROM attendance_records WHERE work_date BETWEEN ? AND ?', [
        from,
        to,
      ]).map((r) => `${r.employee_id}|${r.work_date}`),
    );
    const rows = [];
    for (const date of eachDate(from, to)) {
      for (const emp of employees) {
        // His own day off when he has one, else the days the company is closed.
        if (!worksOn(emp.off, date, working)) continue;
        // A holiday closes the day for its own people only.
        if (closedFor(emp.religion, date)) continue;
        if (existing.has(`${emp.id}|${date}`)) continue;
        rows.push({
          workDate: date,
          weekdayAr: WEEKDAYS[weekdayOf(date)][0],
          weekdayEn: WEEKDAYS[weekdayOf(date)][1],
          weekday: WEEKDAYS[weekdayOf(date)][1],
          employeeCode: emp.employee_code,
          employeeAr: emp.name_ar,
          employeeEn: emp.name_en,
          employee: emp.name_en,
          departmentAr: emp.department_ar,
          departmentEn: emp.department_en,
          department: emp.department_en,
        });
      }
      if (rows.length > 3000) break;
    }
    const summary = summarise(rows, [
      ['أيام غياب بدون سجل', 'Unexcused absence days', rows.length],
      ['موظفون متأثرون', 'Employees affected', new Set(rows.map((r) => r.employeeCode)).size],
    ]);
    return envelope(type, rows, summary, { from, to });
  }

  if (type === 'leave-balance') {
    const year = Number(ctx.query.get('year') || from.slice(0, 4));
    const rows = all(
      ctx.db,
      `SELECT e.employee_code, e.first_name_ar || ' ' || e.last_name_ar AS name_ar,
              e.first_name_en || ' ' || e.last_name_en AS name_en,
              d.name_ar AS department_ar, d.name_en AS department_en,
              lt.name_ar AS type_ar, lt.name_en AS type_en,
              lb.entitled_days + COALESCE((SELECT SUM(la.days) FROM leave_adjustments la
                WHERE la.employee_id = lb.employee_id AND la.leave_type_id = lb.leave_type_id AND la.year = lb.year
                  AND (la.shift_id IS NULL OR la.shift_id = lb.shift_id)), 0) AS entitled_days,
              lb.used_days, lb.carried_over
       FROM leave_balances lb
       JOIN employees e ON e.id = lb.employee_id
       JOIN departments d ON d.id = e.department_id
       JOIN leave_types lt ON lt.id = lb.leave_type_id
       WHERE lb.year = ? AND e.archived_at IS NULL AND ${notRepresentative()} ${scope.people}
       ORDER BY e.employee_code, lt.id LIMIT 2000`,
      [year, ...(scope.params || [])],
    ).map((r) => ({
      employeeCode: r.employee_code,
      employeeAr: r.name_ar,
      employeeEn: r.name_en,
      employee: r.name_en,
      departmentAr: r.department_ar,
      departmentEn: r.department_en,
      department: r.department_en,
      leaveTypeAr: r.type_ar,
      leaveTypeEn: r.type_en,
      leaveType: r.type_en,
      entitled: Number(r.entitled_days),
      used: Number(r.used_days),
      available: Math.max(0, Number(r.entitled_days) + Number(r.carried_over) - Number(r.used_days)),
    }));
    const summary = summarise(rows, [
      ['أرصدة', 'Balance rows', rows.length],
      ['إجمالي المستخدم', 'Total used days', rows.reduce((s, r) => s + r.used, 0)],
    ]);
    return envelope(type, rows, summary, { from, to });
  }

  // department / branch aggregates
  const groupCol = type === 'department' ? 'd' : 'b';
  // A manager's totals count his own people only.
  const mine = reportScope(ctx);
  const own = mine.people || (mine.selfOnly ? peopleParam([mine.employeeId]) : null);
  const rows = all(
    ctx.db,
    `SELECT ${groupCol}.id, ${groupCol}.name_ar, ${groupCol}.name_en,
            (SELECT COUNT(*) FROM employees ee WHERE ee.${type === 'department' ? 'department_id' : 'branch_id'} = ${groupCol}.id
              AND ee.archived_at IS NULL${own ? ` AND ee.id ${IN_PEOPLE}` : ''}) AS employees,
            COUNT(ar.id) AS records,
            SUM(CASE WHEN ar.status IN ('present','late','remote') THEN 1 ELSE 0 END) AS present,
            SUM(CASE WHEN ar.late_minutes > 0 THEN 1 ELSE 0 END) AS late,
            SUM(CASE WHEN ar.status = 'absent' THEN 1 ELSE 0 END) AS absent,
            SUM(ar.late_minutes) AS late_minutes
     FROM ${type === 'department' ? 'departments d' : 'branches b'}
     LEFT JOIN (
       -- A day counts in the department it was worked in, which can differ from
       -- the employee's own.
       SELECT ar.*, COALESCE(ar.department_id, e.department_id) AS worked_department_id,
              e.branch_id AS home_branch_id
       FROM attendance_records ar JOIN employees e ON e.id = ar.employee_id
       WHERE ar.work_date BETWEEN ? AND ?
         ${own ? `AND e.id ${IN_PEOPLE}` : ''}
     ) ar ON ${type === 'department' ? 'ar.worked_department_id = d.id' : 'ar.home_branch_id = b.id'}
     ${own ? `WHERE EXISTS (SELECT 1 FROM employees mine WHERE mine.${type === 'department' ? 'department_id = d.id' : 'branch_id = b.id'} AND mine.id ${IN_PEOPLE})` : ''}
     GROUP BY ${groupCol}.id ORDER BY ${groupCol}.id`,
    own ? [own, from, to, own, own] : [from, to],
  ).map((r) => {
    const records = Number(r.records || 0);
    const present = Number(r.present || 0);
    return {
      id: r.id,
      nameAr: r.name_ar,
      nameEn: r.name_en,
      departmentAr: r.name_ar,
      departmentEn: r.name_en,
      department: r.name_en,
      branchAr: r.name_ar,
      branchEn: r.name_en,
      branch: r.name_en,
      employees: Number(r.employees || 0),
      records,
      present,
      late: Number(r.late || 0),
      absent: Number(r.absent || 0),
      lateMinutes: Number(r.late_minutes || 0),
      attendanceRate: records ? Math.round((present / records) * 1000) / 10 : 0,
    };
  });
  const summary = summarise(rows, [
    [type === 'department' ? 'الأقسام' : 'الفروع', type === 'department' ? 'Departments' : 'Branches', rows.length],
    ['إجمالي السجلات', 'Total records', rows.reduce((s, r) => s + r.records, 0)],
    ['إجمالي الغياب', 'Total absent', rows.reduce((s, r) => s + r.absent, 0)],
  ]);
  return envelope(type, rows, summary, { from, to });
}

function summarise(rows, pairs) {
  return pairs.map(([labelAr, labelEn, value]) => ({ labelAr, labelEn, value }));
}

function envelope(type, rows, summary, meta) {
  return { type, columns: COLUMNS[type], rows, summary, meta, rowCount: rows.length };
}

export function toCsv(report) {
  // Arabic headers: the sheet is read by Arabic-speaking owners and staff, and
  // Excel only shows them right when the BOM is present (it is, below).
  const header = report.columns.map((c) => csvEscape(c.labelAr || c.labelEn)).join(',');
  const lines = report.rows.map((row) =>
    report.columns.map((c) => csvEscape(row[c.key])).join(','),
  );
  for (const total of report.totals || []) {
    lines.push(
      report.columns
        .map((c) => csvEscape(c.key === 'employee' ? total.label : total.values?.[c.key]))
        .join(','),
    );
  }
  // BOM so Excel opens Arabic text correctly.
  return `\uFEFF${[header, ...lines].join('\r\n')}\r\n`;
}

function arLabel(key, fallback) {
  const entry = DICT[key];
  return entry ? entry[0] : fallback || key;
}

/** Who is printing, in his own name: the employee behind the account, else its role. */
function printerName(db, user) {
  const employee = user.employeeId
    ? get(db, 'SELECT first_name_ar, last_name_ar FROM employees WHERE id = ?', [user.employeeId])
    : null;
  const full = employee ? `${employee.first_name_ar || ''} ${employee.last_name_ar || ''}`.trim() : '';
  if (full) return full;
  return get(db, 'SELECT r.name_ar FROM users u JOIN roles r ON r.id = u.role_id WHERE u.id = ?', [user.id])?.name_ar || '';
}

/** The report as a file. A payroll sheet that leaves the screen is a print, with its own permission. */
function printedReport(ctx) {
  if (ctx.params.type === 'payroll') requirePerm(ctx.user, 'payroll.print');
  return buildReport(ctx, ctx.params.type);
}

export function registerReportRoutes(router) {
  /**
   * The people a report can be narrowed to.
   *
   * The reports screen has to offer one employee, and an HR clerk who may read
   * reports does not necessarily hold employees.manage, so the list follows the
   * report's own scope instead of the employee module: himself, his team,
   * or everyone.
   */
  router.get('/api/reports/employees', (ctx) => {
    const scope = scopeFilters(ctx);
    const items = all(
      ctx.db,
      `SELECT e.id, e.employee_code, e.first_name_ar, e.last_name_ar,
              e.first_name_en, e.last_name_en, e.archived_at
         FROM employees e
        WHERE 1 = 1${scope.people}
        ORDER BY e.archived_at IS NOT NULL, e.employee_code`,
      scope.params,
    ).map((row) => ({
      id: row.id,
      code: row.employee_code,
      nameAr: `${row.first_name_ar || ''} ${row.last_name_ar || ''}`.trim(),
      nameEn: `${row.first_name_en || ''} ${row.last_name_en || ''}`.trim(),
      archived: Boolean(row.archived_at),
    }));
    return { items };
  });

  /**
   * The same report as a printed sheet.
   *
   * The rows come from buildReport, so the PDF, the Excel file and the screen
   * carry one set of numbers. The header block names the employee when the
   * report is narrowed to one person, because a printed sheet with no name on it
   * is a sheet nobody can file.
   */
  router.get('/api/reports/:type/export.pdf', (ctx) => {
    const report = printedReport(ctx);
    const company = get(ctx.db, 'SELECT name_ar FROM companies ORDER BY id LIMIT 1');
    const employeeId = ctx.query.get('employee_id');
    const employee = employeeId
      ? get(
          ctx.db,
          // Only a name the reader may see goes on the sheet.
          `SELECT e.id, e.employee_code, e.first_name_ar, e.last_name_ar FROM employees e WHERE e.id = ?${scopeFilters(ctx).people}`,
          [Number(employeeId), ...scopeFilters(ctx).params],
        )
      : null;
    const departmentId = ctx.query.get('department_id');
    const department = departmentId
      ? get(ctx.db, 'SELECT name_ar FROM departments WHERE id = ?', [Number(departmentId)])
      : null;
    const branchId = ctx.query.get('branch_id');
    const branch = branchId
      ? get(ctx.db, 'SELECT name_ar FROM branches WHERE id = ?', [Number(branchId)])
      : null;

    const period = report.meta?.year
      ? `${report.meta.year}-${String(report.meta.month || '').padStart(2, '0')}`
      : `${report.meta?.from || ''} — ${report.meta?.to || ''}`;
    const MONTHS_AR = ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'];
    const subjectPeriod = report.meta?.year
      ? `${MONTHS_AR[Number(report.meta.month) - 1] || ''} ${report.meta.year}`.trim()
      : `${report.meta?.from || ''} — ${report.meta?.to || ''}`;
    const subject = [
      {
        label: arLabel('common.employee', 'الموظف'),
        value: employee
          ? `${employee.first_name_ar || ''} ${employee.last_name_ar || ''}`.trim()
          : arLabel('rep.allEmployees', 'كل الموظفين'),
      },
      { label: arLabel('pay.period', 'الفترة'), value: subjectPeriod },
      employee ? { label: arLabel('login.code', 'الكود'), value: employee.employee_code } : null,
      department ? { label: arLabel('common.department', 'القسم'), value: department.name_ar } : null,
      branch ? { label: arLabel('common.branch', 'الفرع'), value: branch.name_ar } : null,
      report.meta?.payMethod
        ? { label: arLabel('rep.payMethod', 'طريقة القبض'), value: report.meta.payMethodLabelAr }
        : null,
    ].filter(Boolean);

    const buffer = buildReportPdf(report, {
      title: report.meta?.payMethod
        ? `${arLabel(`rep.${report.type}`, report.type)} — ${report.meta.payMethodLabelAr}`
        : arLabel(`rep.${report.type}`, report.type),
      // A payroll report reads by month, so the sheet says «نوفمبر 2026» rather
      // than a period range; the module formats it from the report's own meta.
      period: report.meta?.year ? undefined : period,
      subject,
      companyAr: company?.name_ar || '',
      printedBy: printerName(ctx.db, ctx.user),
      generatedAt: printedAt(),
    });
    const pageMatch = buffer.toString('latin1').match(/\/Type \/Pages \/Kids \[[^\]]*\] \/Count (\d+)/);

    run(
      ctx.db,
      `INSERT INTO audit_logs (company_id, actor_user_id, action, entity_type, entity_id, after_json, ip)
       VALUES (?, ?, 'report.print', 'report', ?, ?, ?)`,
      [
        ctx.user.companyId,
        ctx.user.id,
        report.type,
        JSON.stringify({
          type: report.type,
          from: report.meta?.from || null,
          to: report.meta?.to || null,
          employeeCode: employee?.employee_code || null,
          rows: report.rows?.length || 0,
          pages: pageMatch ? Number(pageMatch[1]) : null,
        }),
        ctx.ip || null,
      ],
    );

    return sendPdf(ctx, buffer, reportPdfFileName(report, { suffix: employee?.employee_code || '' }));
  });

  router.get('/api/reports/:type', (ctx) => buildReport(ctx, ctx.params.type));

  router.get('/api/reports/:type/export.csv', (ctx) => {
    const report = printedReport(ctx);
    const csv = toCsv(report);
    const filename = `hrm-${report.type}${report.meta?.payMethod ? `-${report.meta.payMethod}` : ''}-${report.meta.from}_${report.meta.to}.csv`;
    ctx.res.writeHead(200, {
      'content-type': 'text/csv; charset=utf-8',
      'content-disposition': `attachment; filename="${filename}"`,
      'content-length': Buffer.byteLength(csv),
    });
    ctx.res.end(csv);
    return undefined;
  });

  router.get('/api/reports/:type/export.xlsx', (ctx) => {
    const report = printedReport(ctx);
    const workbook = buildXlsx({
      sheetName: report.type === 'payroll' ? 'تقرير المرتبات' : report.meta.titleAr || report.type,
      title: report.type === 'payroll'
        ? `كشف مرتبات ${report.meta.from}${report.meta?.payMethod ? ` — ${report.meta.payMethodLabelAr}` : ''}`
        : `${report.meta.titleAr || report.type} ${report.meta.from} — ${report.meta.to}`,
      columns: report.columns,
      rows: report.rows,
      totals: report.totals || [],
      summary: report.grandTotal
        ? [
            { label: report.grandTotal.labelAr, value: report.grandTotal.net, bold: true, currency: true },
            { label: 'عدد الموظفين', value: report.grandTotal.employees, bold: false },
            ...report.grandTotal.components.map((item) => ({ label: item.labelAr, value: item.value, bold: false })),
          ]
        : [],
    });
    const filename = `hrm-${report.type}-${report.meta.from}_${report.meta.to}.xlsx`;
    ctx.res.writeHead(200, {
      'content-type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'content-disposition': `attachment; filename="${filename}"`,
      'content-length': workbook.length,
    });
    ctx.res.end(workbook);
    return undefined;
  });

  router.get('/api/reports', () => ({ types: REPORT_TYPES, columns: COLUMNS }));
}
