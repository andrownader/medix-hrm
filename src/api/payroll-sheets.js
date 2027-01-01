/** The papers of a month: the whole sheet as a PDF, and the cash sheet on screen, as a PDF and in Excel. */
import { get, run } from '../db.js';
import { badRequest, conflict, notFound } from '../http.js';
import { can } from '../auth.js';
import { buildReportPdf } from '../report-pdf.js';
import { buildXlsx } from '../xlsx.js';
import { printedAt, sendPdf } from '../pdf/send.js';
import { cashLines, cashSheet, monthSheet } from '../payroll-sheets.js';
import { DICT } from '../../public/js/dict.js';
import { requirePerm } from './core.js';
import { accountName, monthText, refreshOpenDays, runLines } from './payroll.js';

function print(ctx, runRow, report, { title, rowHeight, landscape }, filename) {
  const buffer = buildReportPdf(report, {
    title,
    rowHeight,
    landscape,
    companyAr: get(ctx.db, 'SELECT name_ar FROM companies WHERE id = ?', [ctx.user.companyId])?.name_ar,
    printedBy: accountName(ctx.db, ctx.user.id),
    generatedAt: printedAt(),
  });
  log(ctx, runRow, 'payroll.sheet.print', { sheet: report.type, employees: report.rows.length });
  return sendPdf(ctx, buffer, filename);
}

function log(ctx, runRow, action, details) {
  run(
    ctx.db,
    `INSERT INTO audit_logs (company_id, actor_user_id, action, entity_type, entity_id, after_json, ip)
     VALUES (?, ?, ?, 'payroll_run', ?, ?, ?)`,
    [ctx.user.companyId, ctx.user.id, action, String(runRow.id), JSON.stringify({ period: monthText(runRow), ...details }), ctx.ip || null],
  );
}

function monthOf(ctx) {
  const [year, month] = [Number(ctx.query.get('year')), Number(ctx.query.get('month'))];
  if (!Number.isInteger(year) || year < 2000 || year > 2100 || !Number.isInteger(month) || month < 1 || month > 12) {
    throw badRequest('اختار الشهر والسنة', { field: 'month' });
  }
  const runRow = get(ctx.db, 'SELECT * FROM payroll_runs WHERE period_year = ? AND period_month = ?', [year, month]);
  refreshOpenDays(ctx, runRow);
  return { year, month, runRow };
}

/** The cash sheet to take away, or the reason there is none. */
function cashPaper(ctx) {
  requirePerm(ctx.user, 'payroll.view');
  requirePerm(ctx.user, 'payroll.print');
  const { runRow } = monthOf(ctx);
  if (!runRow) throw conflict('الشهر ده لسه ما اتجهزش، فمفيش كشف كاش يتطبع');
  const sheet = cashSheet(runRow, runLines(ctx.db, runRow.id));
  if (!sheet.rows.length) throw conflict('مفيش حد بيقبض كاش في الشهر ده');
  return { runRow, sheet };
}

export function registerPayrollSheetRoutes(router) {
  router.get('/api/payroll/runs/:id/sheet.pdf', (ctx) => {
    requirePerm(ctx.user, 'payroll.view');
    requirePerm(ctx.user, 'payroll.print');
    const runRow = get(ctx.db, 'SELECT * FROM payroll_runs WHERE id = ?', [Number(ctx.params.id)]);
    if (!runRow) throw notFound('كشف المرتبات غير موجود');
    refreshOpenDays(ctx, runRow);
    const report = monthSheet(runRow, runLines(ctx.db, runRow.id));
    return print(ctx, runRow, report, { title: DICT['pay.printTitle'][0] }, `payroll-${monthText(runRow)}.pdf`);
  });

  /** Who is paid in cash this month. `state` says why the list is empty when it is. */
  router.get('/api/payroll/cash', (ctx) => {
    requirePerm(ctx.user, 'payroll.view');
    const { year, month, runRow } = monthOf(ctx);
    const { rows, nothing } = runRow ? cashLines(runLines(ctx.db, runRow.id)) : { rows: [], nothing: [] };
    const person = (line) => ({
      employeeId: line.employeeId,
      code: line.employeeCode,
      nameAr: line.nameAr,
      nameEn: line.nameEn,
      departmentAr: line.departmentAr,
      departmentEn: line.departmentEn,
      amount: line.payableAmount,
      advance: line.advanceAmount,
    });
    return {
      year,
      month,
      runId: runRow?.id ?? null,
      status: runRow?.status ?? null,
      state: !runRow ? 'no-month' : rows.length ? 'ready' : 'no-cash',
      can: { print: can(ctx.user, 'payroll.print'), prepare: can(ctx.user, 'payroll.manage'), changeMethod: can(ctx.user, 'employees.pay_manage') },
      items: rows.map(person),
      nothing: nothing.map(person),
      people: rows.length,
      total: Math.round(rows.reduce((sum, line) => sum + line.payableAmount, 0) * 100) / 100,
    };
  });

  router.get('/api/payroll/cash/sheet.pdf', (ctx) => {
    const { runRow, sheet } = cashPaper(ctx);
    // A list to sign stands upright, with a line tall enough for a signature.
    return print(ctx, runRow, sheet, { title: DICT['cash.title'][0], rowHeight: 26, landscape: false }, `cash-${monthText(runRow)}.pdf`);
  });

  router.get('/api/payroll/cash/export.xlsx', (ctx) => {
    const { runRow, sheet } = cashPaper(ctx);
    const workbook = buildXlsx({
      sheetName: DICT['cash.nav'][0],
      title: `${DICT['cash.title'][0]} ${monthText(runRow)}${sheet.meta.noteAr ? ` — ${sheet.meta.noteAr}` : ''}`,
      // The count of a row is the sheet's own in Excel, and the totals need the first column.
      columns: sheet.columns.filter((column) => column.key !== 'number'),
      rows: sheet.rows,
      totals: sheet.totals,
      summary: [
        { label: sheet.grandTotal.labelAr, value: sheet.grandTotal.net, bold: true, currency: true },
        { label: DICT['cash.people'][0], value: sheet.grandTotal.employees, bold: false },
      ],
    });
    log(ctx, runRow, 'payroll.sheet.print', { sheet: 'payroll-cash-xlsx', employees: sheet.rows.length });
    ctx.res.writeHead(200, {
      'content-type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'content-disposition': `attachment; filename="cash-${monthText(runRow)}.xlsx"`,
      'content-length': workbook.length,
      'cache-control': 'private, no-store',
    });
    ctx.res.end(workbook);
    return undefined;
  });
}
