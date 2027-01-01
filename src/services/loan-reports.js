/**
 * Two reports about money that is not pay: the loans still being repaid, and what the
 * fellowship fund gave. They come as the same envelope as every other report, so the
 * screen, the PDF, Excel and CSV show one set of rows. Each is only for the holders of
 * its own permission.
 *
 * `extra` is the department, branch, shift and employee picked on the page, written for
 * a query where the person is `e` and the row itself `ar`.
 */
import { all, companyTimezone } from '../db.js';
import { forbidden } from '../http.js';
import { can } from '../auth.js';
import { addDays, toDateString } from '../time.js';
import { personOf } from './approvals.js';
import { FUND_REASONS } from './fund.js';
import { loanTables, money, periodText, shortText } from './loan-table.js';

const PERSON = [
  { key: 'employeeCode', width: 11, labelAr: 'الكود', labelEn: 'Code' },
  { key: 'employee', width: 24, labelAr: 'الموظف', labelEn: 'Employee' },
  { key: 'department', width: 18, labelAr: 'القسم', labelEn: 'Department' },
];
const sumColumn = (key, labelAr, labelEn) => ({ key, width: 13, labelAr, labelEn, type: 'number', digits: 2 });

const LOAN_COLUMNS = [
  ...PERSON,
  sumColumn('total', 'أصل السلفة', 'Loan total'),
  sumColumn('byInstallments', 'اتسدد أقساط', 'Paid by instalments'),
  sumColumn('byHand', 'اتسدد كاش', 'Paid by hand'),
  sumColumn('left', 'الباقي', 'Left'),
  { key: 'nextMonth', width: 15, labelAr: 'القسط الجاي', labelEn: 'Next month' },
  { ...sumColumn('nextAmount', 'قيمة القسط الجاي', 'Next instalment'), noTotal: true },
  { key: 'ends', width: 15, labelAr: 'تخلص في', labelEn: 'Ends' },
];

/** Only when some month did not cover its instalment: which month, what was due and what was taken. */
const SHORT_COLUMN = { key: 'short', width: 44, labelAr: 'شهور ما غطتش القسط', labelEn: 'Months that did not cover it' };

const FUND_COLUMNS = [
  ...PERSON,
  { key: 'reason', width: 12, labelAr: 'السبب', labelEn: 'Reason' },
  { key: 'requestDate', width: 13, labelAr: 'تاريخ الطلب', labelEn: 'Asked on' },
  sumColumn('asked', 'المطلوب', 'Asked'),
  sumColumn('approved', 'الموافق عليه', 'Approved'),
  sumColumn('paid', 'اتصرف', 'Paid'),
  { key: 'paidDate', width: 13, labelAr: 'تاريخ الصرف', labelEn: 'Paid on' },
  { key: 'paidBy', width: 20, labelAr: 'صرفه', labelEn: 'Paid by' },
  { key: 'state', width: 15, labelAr: 'الحالة', labelEn: 'Status' },
];

const person = (row) => ({
  employeeCode: row.employee_code,
  employee: `${row.first_name_ar} ${row.last_name_ar}`,
  employeeAr: `${row.first_name_ar} ${row.last_name_ar}`,
  employeeEn: `${row.first_name_en} ${row.last_name_en}`,
  department: row.department_ar,
  departmentAr: row.department_ar,
  departmentEn: row.department_en,
});
/** A word in both languages: the Arabic under the column's own key, which the files print. */
const both = (key, [ar, en]) => ({ [key]: ar, [`${key}Ar`]: ar, [`${key}En`]: en });

const WHO = `e.employee_code, e.first_name_ar, e.last_name_ar, e.first_name_en, e.last_name_en,
         d.name_ar AS department_ar, d.name_en AS department_en`;

function totalOf(columns, rows, labelAr, labelEn) {
  const values = {};
  for (const { key, type, noTotal } of columns) if (type === 'number' && !noTotal) values[key] = money(rows.reduce((sum, row) => sum + Number(row[key] || 0), 0));
  return { label: labelAr, labelAr, labelEn, values };
}

const envelope = (type, columns, rows, { summary, totals, meta }) => ({
  type, columns, rows, rowCount: rows.length, meta, summary: summary.map(([labelAr, labelEn, value]) => ({ labelAr, labelEn, value })), totals: rows.length ? totals : [],
});

/** Every loan still being repaid, as it stands today: there is no period to choose. */
export function loansReport(ctx, extra) {
  if (!can(ctx.user, 'loans.view_all')) throw forbidden('تقرير السلف لصاحب العمل والمدير المالي ومدير الحسابات بس');
  const tables = new Map();
  const tableOf = (row) => {
    if (!tables.has(row.employee_id)) tables.set(row.employee_id, loanTables(ctx.db, row.employee_id));
    return tables.get(row.employee_id).get(row.id);
  };
  const rows = all(
    ctx.db,
    `SELECT ar.*, ${WHO},
            (SELECT COALESCE(SUM(amount), 0) FROM loan_payments p WHERE p.loan_id = ar.id AND p.voided_at IS NULL) AS by_hand
     FROM loans ar JOIN employees e ON e.id = ar.employee_id JOIN departments d ON d.id = e.department_id
     WHERE ar.status = 'approved' AND ar.remaining_amount > 0.009${extra.clause}
     ORDER BY e.employee_code, ar.id`,
    extra.params,
  ).map((row) => {
    const table = tableOf(row);
    const short = (lang) => table.rows.filter((item) => item.past && item.due).map((item) => `${periodText(item.period, lang)} — ${shortText(item, lang)}`).join('. ');
    return {
      ...person(row),
      total: money(row.amount),
      byInstallments: money(table.rows.reduce((sum, item) => sum + (item.past ? item.amount : 0), 0)),
      byHand: money(row.by_hand),
      left: money(row.remaining_amount),
      ...both('nextMonth', [periodText(table.next), periodText(table.next, 'en')]),
      nextAmount: table.nextAmount,
      ...both('ends', [periodText(table.ends), periodText(table.ends, 'en')]),
      ...both('short', [short('ar'), short('en')]),
    };
  });
  const columns = rows.some((row) => row.short) ? [...LOAN_COLUMNS, SHORT_COLUMN] : LOAN_COLUMNS;
  const total = totalOf(LOAN_COLUMNS, rows, 'الإجمالي', 'Total');
  const today = toDateString(new Date(), companyTimezone(ctx.db));
  return envelope('loans', columns, rows, {
    summary: [
      ['سلف مفتوحة', 'Open loans', rows.length],
      ['إجمالي السلف', 'Lent', total.values.total],
      ['الباقي', 'Left', total.values.left],
    ],
    totals: [total],
    meta: {
      from: today,
      to: today,
      titleAr: 'السلف المفتوحة',
      noteAr: rows.length ? null : 'مفيش سلف مفتوحة دلوقتي',
      noteEn: rows.length ? null : 'No loan is open now',
    },
  });
}

const stateOf = (row) =>
  row.paid_on
    ? ['اتصرف', 'Paid']
    : { pending: ['مستني الموافقة', 'Waiting'], approved: ['متوافق عليه، لسه ماتصرفش', 'Approved, not paid yet'], rejected: ['مرفوض', 'Refused'] }[row.status];

/**
 * What the fund gave between two dates. A request that was paid belongs to the day of the
 * cash, so the total of a period is the money that left the fund in it; one that was not
 * belongs to the day it was asked for. A request its owner took back is not in it.
 */
export function fellowshipReport(ctx, extra, { from, to }) {
  if (!can(ctx.user, 'fellowship.view_all')) throw forbidden('تقرير صندوق الزمالة لصاحب العمل والمدير المالي ومدير الحسابات بس');
  // The database writes the moment of a request in UTC; the report reads the lab's own day.
  const tz = companyTimezone(ctx.db);
  const askedOn = (row) => toDateString(new Date(`${row.requested_at.replace(' ', 'T')}Z`), tz);
  const rows = all(
    ctx.db,
    `SELECT ar.*, ${WHO} FROM fellowship_requests ar
     JOIN employees e ON e.id = ar.employee_id JOIN departments d ON d.id = e.department_id
     WHERE ar.status <> 'cancelled' AND COALESCE(ar.paid_on, substr(ar.requested_at, 1, 10)) BETWEEN ? AND ?${extra.clause}
     ORDER BY ar.id`,
    [addDays(from, -1), addDays(to, 1), ...extra.params],
  )
    .map((row) => ({ ...row, asked_on: askedOn(row), day: row.paid_on || askedOn(row) }))
    .filter((row) => row.day >= from && row.day <= to)
    .sort((a, b) => a.day.localeCompare(b.day) || a.id - b.id)
    .map((row) => {
    const by = row.paid_by_user_id ? personOf(ctx.db, row.paid_by_user_id) : null;
    // Nothing is approved yet, or ever: an empty cell, not a nought somebody decided.
    const given = row.status === 'approved' ? money(row.approved_amount) : null;
    return {
      ...person(row),
      kind: row.reason,
      ...both('reason', FUND_REASONS[row.reason]),
      requestDate: row.asked_on,
      asked: money(row.amount),
      approved: given,
      paid: row.paid_on ? given : null,
      paidDate: row.paid_on || '',
      ...both('paidBy', [by?.nameAr || '', by?.nameEn || '']),
      ...both('state', stateOf(row)),
    };
  });
  const total = totalOf(FUND_COLUMNS, rows, 'الإجمالي', 'Total');
  const byReason = Object.entries(FUND_REASONS)
    .map(([kind, [ar, en]]) => ({ ar, en, rows: rows.filter((row) => row.kind === kind) }))
    .filter((group) => group.rows.length)
    .map((group) => ({ ...group, ...totalOf(FUND_COLUMNS, group.rows, `${group.ar} (${group.rows.length})`, `${group.en} (${group.rows.length})`) }));
  return envelope('fellowship', FUND_COLUMNS, rows, {
    summary: [
      ['عدد الطلبات', 'Requests', rows.length],
      ['إجمالي المصروف', 'Paid in all', total.values.paid],
      ...byReason.map((group) => [group.ar, group.en, group.values.paid]),
    ],
    totals: [total, ...byReason.map(({ label, labelAr, labelEn, values }) => ({ label, labelAr, labelEn, values }))],
    meta: {
      from,
      to,
      titleAr: 'صندوق الزمالة',
      noteAr: rows.length ? 'اللي اتصرف محسوب بتاريخ الصرف، واللي لسه بتاريخ الطلب' : 'مفيش طلبات في الفترة دي',
      noteEn: rows.length ? 'What was paid counts on the day it was paid, the rest on the day it was asked for' : 'No requests in this period',
    },
  });
}
