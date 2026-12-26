import { all, get, getSetting, companyTimezone } from '../db.js';
import { badRequest, forbidden } from '../http.js';
import { requirePerm, scopeFor } from './core.js';
import { addDays, eachDate, localParts, rangeProblem, toDateString, weekdayOf } from '../time.js';
import { buildXlsx } from '../xlsx.js';
import { can } from '../auth.js';
import { csvEscape } from '../csv.js';

/**
 * One report engine, many report types. Every type returns the same envelope:
 *   { type, columns, rows, summary, meta }
 * so the UI renders any report with one table component and the CSV export
 * needs no per-report code.
 */

const REPORT_TYPES = ['daily', 'monthly', 'late', 'absence', 'leave-balance', 'department', 'branch', 'payroll'];

/**
 * Money is not everyone's business. Payroll is visible to the owner, رامي and
 * طه only (the owner's instruction), so the report and its exports follow the
 * same rule: super admins and the finance manager, not HR.
 */
const PAYROLL_VIEW_ROLES = new Set(['super_admin', 'finance_manager']);

const PAYROLL_COLUMNS = [
  { key: 'employeeCode', width: 10, labelAr: 'الكود', labelEn: 'Code' },
  { key: 'employee', width: 20, labelAr: 'الموظف', labelEn: 'Employee' },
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
    { key: 'attendanceRate', labelAr: 'نسبة الحضور %', labelEn: 'Attendance %', type: 'number' },
  ],
  branch: [
    { key: 'branch', labelAr: 'الفرع', labelEn: 'Branch' },
    { key: 'employees', labelAr: 'عدد الموظفين', labelEn: 'Employees', type: 'number' },
    { key: 'records', labelAr: 'سجلات', labelEn: 'Records', type: 'number' },
    { key: 'present', labelAr: 'حضور', labelEn: 'Present', type: 'number' },
    { key: 'late', labelAr: 'تأخير', labelEn: 'Late', type: 'number' },
    { key: 'absent', labelAr: 'غياب', labelEn: 'Absent', type: 'number' },
    { key: 'attendanceRate', labelAr: 'نسبة الحضور %', labelEn: 'Attendance %', type: 'number' },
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

function scopeFilters(ctx, alias = 'e') {
  const scope = scopeFor(ctx.db, ctx.user);
  if (scope.selfOnly) {
    requirePerm(ctx.user, 'reports.view_self');
    return { clause: ` AND ar.employee_id = ?`, params: [scope.employeeId] };
  }
  if (scope.departmentIds) {
    requirePerm(ctx.user, 'reports.view_department');
    if (!scope.departmentIds.length) throw forbidden();
    return {
      clause: ` AND ${alias}.department_id IN (${scope.departmentIds.map(() => '?').join(',')})`,
      params: scope.departmentIds,
    };
  }
  requirePerm(ctx.user, 'reports.view_all');
  return { clause: '', params: [] };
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
  // Read from the permission, so the owner's access screen decides it, not a
  // second copy of the rule in this file.
  if (!can(ctx.user, 'payroll.view')) {
    throw forbidden('تقرير المرتبات لصاحب العمل والإدارة المالية');
  }
  const year = Number(ctx.query.get('year')) || new Date().getFullYear();
  const month = Number(ctx.query.get('month')) || new Date().getMonth() + 1;
  if (!Number.isInteger(year) || year < 1000 || year > 9999 || !Number.isInteger(month) || month < 1 || month > 12) {
    throw badRequest('year and month are required');
  }
  const period = `${year}-${String(month).padStart(2, '0')}`;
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
        noteAr: `مفيش كشف مرتبات للشهر ${period}. جهّزه الأول من «الرواتب» وبعدين ارجع للتقرير.`,
        noteEn: `No payroll run for ${period}. Prepare it in Payroll first.`,
      },
      rowCount: 0,
    };
  }
  const lines = all(ctx.db, 'SELECT * FROM payroll_lines WHERE run_id = ? ORDER BY employee_code', [runRow.id]);
  const rows = lines.map((line) => {
    const snapshot = line.snapshot_json ? JSON.parse(line.snapshot_json) : {};
    const adjustments = line.adjustments_json ? JSON.parse(line.adjustments_json) : {};
    return {
      employeeCode: line.employee_code,
      employee: `${line.employee_name_ar || ''}`.trim() || line.employee_name_en || '',
      basis: line.pay_basis === 'monthly' ? 'شهري' : 'بالشيفت',
      price: numberOrNull(line.pay_basis === 'monthly' ? (line.monthly_salary ?? snapshot.breakdown?.monthlySalary) : line.shift_rate),
      paidShifts: numberOrNull(line.paid_shifts),
      requiredShifts: numberOrNull(line.scheduled_shifts),
      actualShifts: numberOrNull(line.worked_shifts),
      leaveShifts: numberOrNull(line.leave_shifts),
      absentShifts: numberOrNull(line.absent_shifts),
      holidayAmount: numberOrNull(snapshot.breakdown?.holidayAmount ?? 0),
      incentiveAmount: numberOrNull(line.incentive_amount),
      insuranceAmount: numberOrNull(line.insurance_amount),
      loanAmount: numberOrNull(line.loan_amount),
      deductionAmount: numberOrNull(snapshot.breakdown?.deductionAmount ?? adjustments.deductionAmount ?? 0),
      netAmount: numberOrNull(line.net_amount),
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
        paidShifts: sum('paidShifts'),
        requiredShifts: sum('requiredShifts'),
        actualShifts: sum('actualShifts'),
        leaveShifts: sum('leaveShifts'),
        absentShifts: sum('absentShifts'),
        holidayAmount: sum('holidayAmount'),
        incentiveAmount: sum('incentiveAmount'),
        insuranceAmount: sum('insuranceAmount'),
        loanAmount: sum('loanAmount'),
        deductionAmount: sum('deductionAmount'),
        netAmount: sum('netAmount'),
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
    net: sum('netAmount'),
    employees: rows.length,
    components: [
      { labelAr: 'إجمالي الجزاءات', labelEn: 'Total penalties', key: 'deductionAmount', value: sum('deductionAmount') },
      { labelAr: 'إجمالي خصم السلف', labelEn: 'Total loan deductions', key: 'loanAmount', value: sum('loanAmount') },
      { labelAr: 'إجمالي التأمينات', labelEn: 'Total insurance', key: 'insuranceAmount', value: sum('insuranceAmount') },
      { labelAr: 'إجمالي الحوافز', labelEn: 'Total incentives', key: 'incentiveAmount', value: sum('incentiveAmount') },
    ],
  };
  return {
    type: 'payroll',
    columns: PAYROLL_COLUMNS,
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
      noteAr: runRow.status === 'draft' ? 'الكشف لسه مسودة، مش معتمد.' : null,
      noteEn: runRow.status === 'draft' ? 'This run is still a draft.' : null,
    },
    rowCount: rows.length,
  };
}

export function buildReport(ctx, type) {
  if (type === 'payroll') return buildPayrollReport(ctx);
  if (!REPORT_TYPES.includes(type)) throw badRequest(`Unknown report type: ${type}`);
  const { from, to, tz } = rangeFromQuery(ctx);
  const scope = scopeFilters(ctx);
  const extra = extraFilters(ctx);
  const where = `ar.work_date BETWEEN ? AND ?${scope.clause}${extra.clause}`;
  const params = [from, to, ...scope.params, ...extra.params];

  const baseSelect = `
    SELECT ar.*, e.employee_code, e.department_id, e.branch_id,
           e.first_name_ar || ' ' || e.last_name_ar AS name_ar,
           e.first_name_en || ' ' || e.last_name_en AS name_en,
           d.name_ar AS department_ar, d.name_en AS department_en,
           b.name_ar AS branch_ar, b.name_en AS branch_en,
           sh.name_ar AS shift_ar, sh.name_en AS shift_en
    FROM attendance_records ar
    JOIN employees e ON e.id = ar.employee_id
    JOIN departments d ON d.id = e.department_id
    JOIN branches b ON b.id = e.branch_id
    LEFT JOIN shifts sh ON sh.id = COALESCE(ar.shift_id, e.shift_id)
  `;

  if (type === 'daily' || type === 'late') {
    const extraWhere = type === 'late' ? ' AND ar.late_minutes > 0' : '';
    // A public holiday is not an absence, so the daily summary must not count it.
    const holidaySet = new Set(
      all(ctx.db, 'SELECT holiday_date FROM holidays WHERE holiday_date BETWEEN ? AND ?', [from, to]).map(
        (row) => row.holiday_date,
      ),
    );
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
    }));

    const summary = summarise(rows, [
      ['السجلات', 'Records', rows.length],
      ['الحضور', 'Present', rows.filter((r) => ['present', 'late', 'remote'].includes(r.status)).length],
      ['التأخير', 'Late', rows.filter((r) => r.lateMinutes > 0).length],
      ['الغياب', 'Absent', rows.filter((r) => r.status === 'absent' && !holidaySet.has(r.workDate)).length],
      ['إجمالي دقائق التأخير', 'Total late minutes', rows.reduce((s, r) => s + r.lateMinutes, 0)],
    ]);
    return envelope(type, rows, summary, { from, to });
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
                        AND ar.work_date NOT IN (SELECT holiday_date FROM holidays)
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
    const holidays = new Set(
      all(ctx.db, 'SELECT holiday_date FROM holidays WHERE holiday_date BETWEEN ? AND ?', [from, to]).map(
        (h) => h.holiday_date,
      ),
    );
    const employees = all(
      ctx.db,
      `SELECT e.id, e.employee_code, e.first_name_ar || ' ' || e.last_name_ar AS name_ar,
              e.first_name_en || ' ' || e.last_name_en AS name_en,
              d.name_ar AS department_ar, d.name_en AS department_en
       FROM employees e JOIN departments d ON d.id = e.department_id
       WHERE e.archived_at IS NULL ${scope.clause.replace('ar.employee_id', 'e.id').replace(' AND e.department_id', ' AND e.department_id')}
       ${ctx.query.get('department_id') ? ' AND e.department_id = ?' : ''}
       ${ctx.query.get('employee_id') ? ' AND e.id = ?' : ''}
       LIMIT 500`,
      [
        ...(scope.params || []),
        ...(ctx.query.get('department_id') ? [Number(ctx.query.get('department_id'))] : []),
        ...(ctx.query.get('employee_id') ? [Number(ctx.query.get('employee_id'))] : []),
      ],
    );
    const existing = new Set(
      all(ctx.db, 'SELECT employee_id, work_date FROM attendance_records WHERE work_date BETWEEN ? AND ?', [
        from,
        to,
      ]).map((r) => `${r.employee_id}|${r.work_date}`),
    );
    const rows = [];
    for (const date of eachDate(from, to)) {
      if (!working.includes(weekdayOf(date))) continue;
      if (holidays.has(date)) continue;
      for (const emp of employees) {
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
              lb.entitled_days, lb.used_days, lb.carried_over
       FROM leave_balances lb
       JOIN employees e ON e.id = lb.employee_id
       JOIN departments d ON d.id = e.department_id
       JOIN leave_types lt ON lt.id = lb.leave_type_id
       WHERE lb.year = ? AND e.archived_at IS NULL ${scope.clause.replace('ar.employee_id', 'e.id').replace(' AND e.department_id', ' AND e.department_id')}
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
  // A manager's totals count his own department only.
  const own = scopeFor(ctx.db, ctx.user).departmentIds || null;
  const marks = own ? own.map(() => '?').join(',') || 'NULL' : '';
  const rows = all(
    ctx.db,
    `SELECT ${groupCol}.id, ${groupCol}.name_ar, ${groupCol}.name_en,
            (SELECT COUNT(*) FROM employees ee WHERE ee.${type === 'department' ? 'department_id' : 'branch_id'} = ${groupCol}.id
              AND ee.archived_at IS NULL${own ? ` AND ee.department_id IN (${marks})` : ''}) AS employees,
            COUNT(ar.id) AS records,
            SUM(CASE WHEN ar.status IN ('present','late','remote') THEN 1 ELSE 0 END) AS present,
            SUM(CASE WHEN ar.late_minutes > 0 THEN 1 ELSE 0 END) AS late,
            SUM(CASE WHEN ar.status = 'absent' THEN 1 ELSE 0 END) AS absent,
            SUM(ar.late_minutes) AS late_minutes
     FROM ${type === 'department' ? 'departments d' : 'branches b'}
     LEFT JOIN employees e ON e.${type === 'department' ? 'department_id' : 'branch_id'} = ${groupCol}.id
       ${own ? `AND e.department_id IN (${marks})` : ''}
     LEFT JOIN attendance_records ar ON ar.employee_id = e.id AND ar.work_date BETWEEN ? AND ?
     ${own && type === 'department' ? `WHERE d.id IN (${marks})` : ''}
     GROUP BY ${groupCol}.id ORDER BY ${groupCol}.id`,
    [...(own || []), ...(own || []), from, to, ...(own && type === 'department' ? own : [])],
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

export function registerReportRoutes(router) {
  router.get('/api/reports/:type', (ctx) => buildReport(ctx, ctx.params.type));

  router.get('/api/reports/:type/export.csv', (ctx) => {
    const report = buildReport(ctx, ctx.params.type);
    const csv = toCsv(report);
    const filename = `hrm-${report.type}-${report.meta.from}_${report.meta.to}.csv`;
    ctx.res.writeHead(200, {
      'content-type': 'text/csv; charset=utf-8',
      'content-disposition': `attachment; filename="${filename}"`,
      'content-length': Buffer.byteLength(csv),
    });
    ctx.res.end(csv);
    return undefined;
  });

  router.get('/api/reports/:type/export.xlsx', (ctx) => {
    const report = buildReport(ctx, ctx.params.type);
    const workbook = buildXlsx({
      sheetName: report.type === 'payroll' ? 'تقرير المرتبات' : report.type,
      title: report.type === 'payroll'
        ? `كشف مرتبات ${report.meta.from}`
        : `${report.type} ${report.meta.from} — ${report.meta.to}`,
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
