/**
 * The value of a representative's work for a month, typed by finance.
 *
 * Whoever is paid a share has nothing to multiply until this is written, so the
 * month says who is still missing and is not approved without him. A zero is a value
 * like any other: he sold nothing. It is money, and as private as a salary.
 */
import { all, get, run, transaction } from '../db.js';
import { badRequest, conflict, forbidden } from '../http.js';
import { can } from '../auth.js';
import { IN_PEOPLE, peopleParam } from '../services/managers.js';
import { requirePerm } from './core.js';
import { reprepareDraft } from './payroll.js';

const round = (value) => Math.round(Number(value) * 100) / 100;

function monthOf(ctx, year, month) {
  if (!Number.isInteger(year) || year < 2000 || year > 2100 || !Number.isInteger(month) || month < 1 || month > 12) {
    throw badRequest('اختار الشهر والسنة', { field: 'month' });
  }
  const runRow = get(ctx.db, 'SELECT * FROM payroll_runs WHERE period_year = ? AND period_month = ?', [year, month]);
  const closed = ['approved', 'paid'].includes(runRow?.status);
  // A closed month shows what it was paid on, whatever his card says today.
  const items = closed
    ? all(
        ctx.db,
        `SELECT employee_id, employee_code, employee_name_ar AS name_ar, employee_name_en AS name_en, monthly_salary, work_percent, work_amount
         FROM payroll_lines WHERE run_id = ? AND work_percent > 0 ORDER BY employee_code`,
        [runRow.id],
      )
    : all(
        ctx.db,
        `SELECT e.id AS employee_id, e.employee_code, e.first_name_ar || ' ' || e.last_name_ar AS name_ar,
                e.first_name_en || ' ' || e.last_name_en AS name_en, e.monthly_salary, e.work_percent, w.work_amount
         FROM employees e LEFT JOIN employee_month_work w ON w.employee_id = e.id AND w.period_year = ? AND w.period_month = ?
         WHERE e.pay_by_percent = 1 AND e.work_percent > 0 AND e.archived_at IS NULL AND e.employment_status <> 'terminated' ORDER BY e.employee_code`,
        [year, month],
      );
  return {
    runRow,
    answer: {
      year,
      month,
      closed,
      runId: runRow?.id ?? null,
      canWrite: can(ctx.user, 'payroll.manage') && !closed,
      missing: items.filter((row) => row.work_amount == null).length,
      items: items.map((row) => ({
        employeeId: row.employee_id,
        code: row.employee_code,
        nameAr: row.name_ar,
        nameEn: row.name_en,
        fixed: row.monthly_salary == null ? null : Number(row.monthly_salary),
        percent: Number(row.work_percent),
        workAmount: row.work_amount == null ? null : Number(row.work_amount),
        share: row.work_amount == null ? null : round((Number(row.work_amount) * Number(row.work_percent)) / 100),
      })),
    },
  };
}

export function registerMonthWorkRoutes(router) {
  router.get('/api/payroll/work', (ctx) => {
    requirePerm(ctx.user, 'payroll.view');
    return monthOf(ctx, Number(ctx.query.get('year')), Number(ctx.query.get('month'))).answer;
  });

  /** `items: [{ employee_id, work_amount }]`; an empty value goes back to «not written yet». */
  router.post('/api/payroll/work', async (ctx) => {
    if (!can(ctx.user, 'payroll.manage')) throw forbidden('قيمة الشغل بيكتبها المدير المالي');
    const body = await ctx.body();
    const [year, month] = [Number(body.year), Number(body.month)];
    const { runRow, answer } = monthOf(ctx, year, month);
    if (answer.closed) throw conflict('الشهر ده معتمد، فقيمة الشغل فيه خلاص ثابتة');
    const items = (Array.isArray(body.items) ? body.items : []).map((item) => {
      const empty = item?.work_amount === '' || item?.work_amount == null;
      const amount = empty ? null : round(item.work_amount);
      if (!empty && !(amount >= 0)) throw badRequest('قيمة الشغل لازم تكون رقم من صفر لفوق', { field: 'work_amount' });
      return { employeeId: Number(item?.employee_id), amount };
    });
    if (!items.length) throw badRequest('اكتب قيمة الشغل الأول', { field: 'items' });
    const paidByShare = new Set(
      all(ctx.db, `SELECT id FROM employees WHERE id ${IN_PEOPLE} AND pay_by_percent = 1`, [peopleParam(items.map((item) => item.employeeId))]).map((row) => Number(row.id)),
    );
    if (items.some((item) => !paidByShare.has(item.employeeId))) throw badRequest('الموظف ده مش بيقبض نسبة من شغله', { field: 'items' });
    const before = new Map(answer.items.map((item) => [item.employeeId, item]));
    const changed = items.filter((item) => before.get(item.employeeId)?.workAmount !== item.amount);
    if (changed.length) {
      transaction(ctx.db, () => {
        for (const { employeeId, amount } of changed) {
          if (amount === null) {
            run(ctx.db, 'DELETE FROM employee_month_work WHERE employee_id = ? AND period_year = ? AND period_month = ?', [employeeId, year, month]);
          } else {
            run(
              ctx.db,
              `INSERT INTO employee_month_work (employee_id, period_year, period_month, work_amount, entered_by_user_id) VALUES (?, ?, ?, ?, ?)
               ON CONFLICT (employee_id, period_year, period_month) DO UPDATE SET
                 work_amount = excluded.work_amount, entered_by_user_id = excluded.entered_by_user_id, updated_at = datetime('now')`,
              [employeeId, year, month, amount, ctx.user.id],
            );
          }
          const person = before.get(employeeId);
          run(
            ctx.db,
            `INSERT INTO audit_logs (company_id, actor_user_id, action, entity_type, entity_id, before_json, after_json, ip)
             VALUES (?, ?, 'payroll.work.set', 'employee', ?, ?, ?, ?)`,
            [
              ctx.user.companyId, ctx.user.id, String(employeeId),
              JSON.stringify({ employee_code: person?.code, work_amount: person?.workAmount ?? null }),
              JSON.stringify({ employee_code: person?.code, year, month, work_amount: amount }), ctx.ip || null,
            ],
          );
        }
        reprepareDraft(ctx.db, runRow);
      });
    }
    return monthOf(ctx, year, month).answer;
  });
}
