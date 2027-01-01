import { DICT } from '../public/js/dict.js';

/**
 * The month's sheet and the cash sheet as papers.
 *
 * Both take the lines the screen shows (`runLines`) and answer the envelope every
 * report uses, so the PDF and the Excel file come out of the same code and the same
 * figures. A column that is empty for everybody is left out, as on the screen.
 */
const word = (key) => DICT[key][0];
const sum = (rows, key) => Math.round(rows.reduce((total, row) => total + Number(row[key] || 0), 0) * 100) / 100;
const money = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 });

const number = (key, label, more = {}) => ({ key, labelAr: label, labelEn: label, type: 'number', ...more });
const amount = (key, label) => number(key, label, { dash: true });

const basisOf = (line) =>
  line.payByPercent ? `${word('pay.basis.percentShort')} ${money.format(line.workPercent || 0)}%` : word(`pay.basis.${line.payBasis || 'per_shift'}`);

/** What the line is priced from: a shift, a month, or an hour, which says so. */
function rateOf(line) {
  if (line.payBasis === 'monthly') return line.monthlySalary == null ? '—' : money.format(line.monthlySalary);
  if (line.payBasis === 'hourly') return line.hourlyRate == null ? '—' : `${money.format(line.hourlyRate)} ${word('pay.perHour')}`;
  return line.shiftRate == null ? '—' : money.format(line.shiftRate);
}

const meta = (runRow, notes = []) => ({
  year: runRow.period_year,
  month: runRow.period_month,
  from: `${runRow.period_year}-${String(runRow.period_month).padStart(2, '0')}`,
  to: `${runRow.period_year}-${String(runRow.period_month).padStart(2, '0')}`,
  status: runRow.status,
  // A paper made before the month is approved says so, where nobody can miss it.
  noteAr: [runRow.status === 'draft' ? word('pay.draftPaper') : null, ...notes].filter(Boolean).join(' ') || null,
});

/** Everybody in the month, with every figure between his price and his net. */
export function monthSheet(runRow, lines) {
  const rows = lines.map((line) => ({
    employeeCode: line.employeeCode,
    employee: line.nameAr,
    department: line.departmentAr || '',
    basis: basisOf(line),
    rate: rateOf(line),
    workedHours: line.payBasis === 'hourly' ? line.workedHours : 0,
    workAmount: line.workAmount || 0,
    workShare: line.workShare || 0,
    paidShifts: line.paidShifts,
    scheduledShifts: line.scheduledShifts,
    workedShifts: line.workedShifts,
    leaveShifts: line.leaveShifts,
    unpaidLeaveDays: line.unpaidLeaveDays,
    unpaidLeaveAmount: -line.unpaidLeaveAmount,
    openDays: line.openDays,
    openDayAmount: -line.openDayAmount,
    absentShifts: line.absentShifts,
    grossAmount: line.grossAmount,
    absence: -Number(line.breakdown?.absenceDeduction || 0),
    overtime: line.overtimeAmount,
    lateness: -line.latenessAmount,
    early: -line.earlyAmount,
    incentiveAmount: line.incentiveAmount,
    bonusAmount: line.bonusAmount,
    insuranceAmount: line.insuranceAmount,
    loanDue: line.loanDue,
    loanAmount: line.loanAmount,
    deductionAmount: line.deductionAmount,
    netAmount: line.netAmount,
    advanceAmount: line.advanceAmount,
    payableAmount: line.payableAmount,
    payMethod: line.payMethod,
  }));
  const any = (key) => rows.some((row) => Number(row[key] || 0) !== 0);
  const only = (key, column) => (any(key) ? [column] : []);
  // What was due stands beside what was taken only in a month where the two differ.
  const loanShort = rows.some((row) => Number(row.loanDue || 0) > Number(row.loanAmount || 0));
  const columns = [
    { key: 'employeeCode', labelAr: word('common.code') },
    { key: 'employee', labelAr: word('common.employee') },
    { key: 'department', labelAr: word('common.department') },
    { key: 'basis', labelAr: word('pay.basis') },
    { key: 'rate', labelAr: word('pay.rate') },
    ...only('workedHours', amount('workedHours', word('pay.hoursColumn'))),
    ...only('workAmount', amount('workAmount', word('pay.workAmount'))),
    ...only('workShare', amount('workShare', word('pay.workShare'))),
    number('paidShifts', word('pay.paidShiftsShort')),
    number('scheduledShifts', word('pay.scheduled')),
    number('workedShifts', word('pay.worked')),
    number('leaveShifts', word('pay.leave')),
    ...only('unpaidLeaveDays', amount('unpaidLeaveDays', word('pay.unpaidLeave'))),
    ...only('unpaidLeaveAmount', amount('unpaidLeaveAmount', word('pay.unpaidLeaveTaken'))),
    ...only('openDays', amount('openDays', word('pay.openDays'))),
    ...only('openDayAmount', amount('openDayAmount', word('pay.openDaysTaken'))),
    number('absentShifts', word('pay.absent')),
    number('grossAmount', word('pay.gross')),
    amount('absence', word('pay.absenceDeduction')),
    amount('overtime', word('pay.overtime')),
    amount('lateness', word('pay.lateness')),
    amount('early', word('pay.earlyDeduction')),
    amount('incentiveAmount', word('pay.incentives')),
    ...only('bonusAmount', amount('bonusAmount', word('pay.bonuses'))),
    amount('insuranceAmount', word('pay.insurance')),
    ...(loanShort ? [amount('loanDue', word('pay.loanDue'))] : []),
    amount('loanAmount', word('pay.loanDeduction')),
    amount('deductionAmount', word('pay.managerDeduction')),
    number('netAmount', word('pay.net')),
    ...only('advanceAmount', amount('advanceAmount', word('pay.advanceShort'))),
    ...only('advanceAmount', number('payableAmount', word('pay.payableShort'))),
  ];
  const method = (key) => rows.filter((row) => row.payMethod === key);
  return {
    type: 'payroll-sheet',
    columns,
    rows,
    totals: [{
      label: word('rep.totals'),
      values: Object.fromEntries(columns.filter((column) => column.type === 'number').map((column) => [column.key, sum(rows, column.key)])),
    }],
    summary: [],
    grandTotal: {
      labelAr: word('pay.treasuryTotal'),
      net: sum(rows, 'payableAmount'),
      employees: rows.length,
      components: [
        { labelAr: word('pay.byBank'), value: sum(method('bank'), 'payableAmount') },
        { labelAr: word('pay.byCash'), value: sum(method('manual'), 'payableAmount') },
        ...(any('advanceAmount') ? [{ labelAr: word('pay.advanceShort'), value: sum(rows, 'advanceAmount') }] : []),
      ],
    },
    meta: meta(runRow, loanShort ? [word('pay.loanShortPaper')] : []),
    rowCount: rows.length,
  };
}

/**
 * Who is handed his salary in cash, and how much is left for him after any advance.
 * Somebody the bank pays is never here, and somebody with nothing left to receive has
 * nothing to sign for: `nothing` names him, so he is not looked for.
 */
export function cashLines(lines) {
  const cash = lines.filter((line) => line.payMethod === 'manual');
  return {
    rows: cash.filter((line) => line.payableAmount > 0),
    nothing: cash.filter((line) => !(line.payableAmount > 0)),
  };
}

export function cashSheet(runRow, lines) {
  const rows = cashLines(lines).rows.map((line, index) => ({
    number: index + 1,
    employee: line.nameAr,
    employeeCode: line.employeeCode,
    department: line.departmentAr || '',
    payableAmount: line.payableAmount,
    signature: '',
  }));
  const total = sum(rows, 'payableAmount');
  return {
    type: 'payroll-cash',
    columns: [
      { key: 'number', labelAr: '#', width: 6 },
      { key: 'employee', labelAr: word('common.employee'), width: 30 },
      { key: 'employeeCode', labelAr: word('common.code'), width: 12 },
      { key: 'department', labelAr: word('common.department'), width: 20 },
      number('payableAmount', word('cash.amount'), { width: 14 }),
      // Room for a name by hand; the unit is the size of the type.
      { key: 'signature', labelAr: word('cash.signature'), width: 28, room: 17 },
    ],
    rows,
    totals: [{ label: word('rep.totals'), values: { payableAmount: total } }],
    summary: [],
    grandTotal: { labelAr: word('cash.total'), net: total, employees: rows.length, components: [] },
    meta: meta(runRow),
    rowCount: rows.length,
  };
}
