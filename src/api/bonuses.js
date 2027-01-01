/**
 * المكافآت والمعايدات: what the owner gives, apart from finance's own incentives.
 *
 * Each is one row of `payroll_adjustments` for one person and one month, with its
 * occasion, so the month pays it like any addition and shows it in a column of its
 * own. While the month is not approved the owner changes it or takes it back, and a
 * month already prepared is priced again at once. Nobody else writes here: finance
 * reads them on the month, and the person hears of his when the month is approved.
 */
import { all, get, run, transaction } from '../db.js';
import { badRequest, conflict, notFound } from '../http.js';
import { IN_PEOPLE, allManagers, peopleParam } from '../services/managers.js';
import { requirePerm } from './core.js';
import { BONUS_KINDS, IS_BONUS, accountName, monthText, rebuildDraft, tellAccounts } from './payroll.js';

const MOST = 1_000_000;
const round = (value) => Math.round(Number(value) * 100) / 100;
const named = (row) => ({ nameAr: `${row.first_name_ar} ${row.last_name_ar}`, nameEn: `${row.first_name_en} ${row.last_name_en}` });

function readMonth(year, month) {
  const period = { year: Number(year), month: Number(month) };
  if (!Number.isInteger(period.year) || period.year < 2000 || period.year > 2100 || !Number.isInteger(period.month) || period.month < 1 || period.month > 12) {
    throw badRequest('اختار الشهر والسنة', { field: 'month' });
  }
  return period;
}

const runOf = (db, { year, month }) => get(db, 'SELECT * FROM payroll_runs WHERE period_year = ? AND period_month = ?', [year, month]) || null;
const isClosed = (runRow) => ['approved', 'paid'].includes(runRow?.status);

/** The month's run, refused once it is approved: its money is settled. */
function openRun(db, period) {
  const runRow = runOf(db, period);
  if (isClosed(runRow)) throw conflict('الشهر ده معتمد، فالمكافآت اللي فيه خلاص ثابتة. اختار شهر لسه ما اتعتمدش.');
  return runRow;
}

function readAmount(value) {
  const amount = value === '' || value == null ? NaN : round(value);
  if (!(amount > 0) || amount > MOST) throw badRequest('اكتب مبلغ أكبر من صفر لكل واحد', { field: 'amount' });
  return amount;
}

function readReason(value) {
  const reason = String(value || '').trim().replace(/\s+/g, ' ').slice(0, 120);
  if (reason.length < 2) throw badRequest('اكتب المناسبة أو السبب', { field: 'reason' });
  return reason;
}

function readKind(value) {
  if (!BONUS_KINDS[value]) throw badRequest('اختار مكافأة أو معايدة', { field: 'kind' });
  return value;
}

const SELECT = `
  SELECT a.id, a.employee_id, a.amount, a.reason_ar, a.source, a.period_year, a.period_month, a.created_by_user_id, a.created_at,
         e.employee_code, e.first_name_ar, e.last_name_ar, e.first_name_en, e.last_name_en,
         d.name_ar AS department_ar, d.name_en AS department_en
  FROM payroll_adjustments a JOIN employees e ON e.id = a.employee_id LEFT JOIN departments d ON d.id = e.department_id
  WHERE a.kind = 'incentive' AND a.${IS_BONUS}`;

const shape = (db, row) => ({
  id: row.id,
  employeeId: row.employee_id,
  code: row.employee_code,
  ...named(row),
  departmentAr: row.department_ar,
  departmentEn: row.department_en,
  kind: row.source,
  reason: row.reason_ar,
  amount: Number(row.amount),
  byAr: accountName(db, row.created_by_user_id),
  byEn: accountName(db, row.created_by_user_id, 'en'),
});

/** The month as the page shows it, newest first. */
function monthOf(db, period) {
  const runRow = runOf(db, period);
  const items = all(db, `${SELECT} AND a.period_year = ? AND a.period_month = ? ORDER BY a.id DESC`, [period.year, period.month]).map((row) => shape(db, row));
  return {
    ...period,
    closed: isClosed(runRow),
    status: runRow?.status || null,
    items,
    total: round(items.reduce((sum, item) => sum + item.amount, 0)),
    people: new Set(items.map((item) => item.employeeId)).size,
  };
}

/** One bonus of an open month, or a refusal. */
function openBonus(db, id) {
  const row = get(db, `${SELECT} AND a.id = ?`, [Number(id)]);
  if (!row) throw notFound('المكافأة دي مش موجودة، يمكن اترجعت');
  return { row, runRow: openRun(db, { year: row.period_year, month: row.period_month }) };
}

/** Writes the log, prices a prepared month again, and tells finance that its figures moved. */
function settle(ctx, runRow, period, action, before, after) {
  run(
    ctx.db,
    `INSERT INTO audit_logs (company_id, actor_user_id, action, entity_type, entity_id, before_json, after_json, ip)
     VALUES (?, ?, ?, 'payroll_adjustment', ?, ?, ?, ?)`,
    [
      ctx.user.companyId, ctx.user.id, action, `${period.year}-${String(period.month).padStart(2, '0')}`,
      before ? JSON.stringify(before) : null, after ? JSON.stringify(after) : null, ctx.ip || null,
    ],
  );
  if (!runRow) return;
  rebuildDraft(ctx.db, runRow);
  tellAccounts(ctx.db, 'finance_manager', ctx.user.id, {
    type: 'payroll_bonus',
    titleAr: 'المكافآت والمعايدات اتغيّرت في كشف الشهر',
    titleEn: 'Bonuses changed on the payroll month',
    bodyAr: `كشف شهر ${monthText(runRow)} اتحسب تاني بالجديد.`,
    bodyEn: `Payroll for ${monthText(runRow)} was worked out again with them.`,
    link: `#/payroll/${runRow.id}`,
  });
}

export function registerBonusRoutes(router) {
  /** Who can be picked: everybody at work, who is a manager, and the departments. No pay with any of them. */
  router.get('/api/bonuses/people', (ctx) => {
    requirePerm(ctx.user, 'bonuses.manage');
    const managers = allManagers(ctx.db);
    // The month being prepared, when there is one: what is given now is paid with it.
    const open = get(ctx.db, "SELECT period_year AS year, period_month AS month FROM payroll_runs WHERE status = 'draft' ORDER BY period_year DESC, period_month DESC LIMIT 1");
    return {
      open,
      people: all(
        ctx.db,
        `SELECT e.id, e.employee_code, e.first_name_ar, e.last_name_ar, e.first_name_en, e.last_name_en, e.department_id,
                d.name_ar AS department_ar, d.name_en AS department_en
         FROM employees e LEFT JOIN departments d ON d.id = e.department_id
         WHERE e.company_id = ? AND e.archived_at IS NULL AND e.employment_status <> 'terminated' ORDER BY e.employee_code`,
        [ctx.user.companyId],
      ).map((row) => ({
        id: row.id,
        code: row.employee_code,
        ...named(row),
        departmentId: row.department_id,
        departmentAr: row.department_ar,
        departmentEn: row.department_en,
        manager: managers.has(Number(row.id)),
      })),
    };
  });

  router.get('/api/bonuses', (ctx) => {
    requirePerm(ctx.user, 'bonuses.manage');
    return monthOf(ctx.db, readMonth(ctx.query.get('year'), ctx.query.get('month')));
  });

  /** One occasion for one person or many, each with his own amount. All of them are written, or none. */
  router.post('/api/bonuses', async (ctx) => {
    requirePerm(ctx.user, 'bonuses.manage');
    const body = await ctx.body();
    const period = readMonth(body.year, body.month);
    const kind = readKind(body.kind);
    const reason = readReason(body.reason);
    const items = (Array.isArray(body.items) ? body.items : []).map((item) => ({ employeeId: Number(item?.employee_id), amount: readAmount(item?.amount) }));
    if (!items.length) throw badRequest('اختار موظف واحد على الأقل', { field: 'items' });
    const ids = new Set(items.map((item) => item.employeeId));
    if (ids.size !== items.length) throw badRequest('فيه موظف متكرر في القايمة', { field: 'items' });
    const runRow = openRun(ctx.db, period);
    const working = all(
      ctx.db,
      `SELECT id FROM employees WHERE id ${IN_PEOPLE} AND company_id = ? AND archived_at IS NULL AND employment_status <> 'terminated'`,
      [peopleParam(ids), ctx.user.companyId],
    );
    if (working.length !== ids.size) throw badRequest('فيه موظف في القايمة مش على قوة العمل', { field: 'items' });
    // The same occasion twice for one person is a second press, not a second gift.
    const had = all(
      ctx.db,
      `${SELECT} AND a.period_year = ? AND a.period_month = ? AND a.source = ? AND a.reason_ar = ? AND a.employee_id ${IN_PEOPLE}`,
      [period.year, period.month, kind, reason, peopleParam(ids)],
    ).map((row) => named(row).nameAr);
    if (had.length) {
      const rest = had.length > 3 ? ` وغيرهم ${had.length - 3}` : '';
      throw conflict(`«${reason}» متسجلة قبل كده في الشهر ده لـ ${had.slice(0, 3).join('، ')}${rest}. غيّرها من القايمة، أو اكتب مناسبة تانية.`);
    }
    transaction(ctx.db, () => {
      for (const item of items) {
        run(
          ctx.db,
          `INSERT INTO payroll_adjustments (company_id, employee_id, period_year, period_month, kind, amount, reason_ar, created_by_user_id, source)
           VALUES (?, ?, ?, ?, 'incentive', ?, ?, ?, ?)`,
          [ctx.user.companyId, item.employeeId, period.year, period.month, item.amount, reason, ctx.user.id, kind],
        );
      }
      const total = round(items.reduce((sum, item) => sum + item.amount, 0));
      settle(ctx, runRow, period, 'payroll.bonus.add', null, { ...period, kind, reason, employees: items.length, total });
    });
    return monthOf(ctx.db, period);
  });

  router.patch('/api/bonuses/:id', async (ctx) => {
    requirePerm(ctx.user, 'bonuses.manage');
    const body = await ctx.body();
    const { row, runRow } = openBonus(ctx.db, ctx.params.id);
    const next = {
      amount: body.amount === undefined ? Number(row.amount) : readAmount(body.amount),
      reason: body.reason === undefined ? row.reason_ar : readReason(body.reason),
      kind: body.kind === undefined ? row.source : readKind(body.kind),
    };
    const period = { year: row.period_year, month: row.period_month };
    transaction(ctx.db, () => {
      run(ctx.db, "UPDATE payroll_adjustments SET amount = ?, reason_ar = ?, source = ?, updated_at = datetime('now') WHERE id = ?", [
        next.amount, next.reason, next.kind, row.id,
      ]);
      settle(ctx, runRow, period, 'payroll.bonus.change',
        { employee_code: row.employee_code, amount: Number(row.amount), reason: row.reason_ar, kind: row.source },
        { employee_code: row.employee_code, ...next });
    });
    return monthOf(ctx.db, period);
  });

  /** Takes back one or several of the same month, as `{ ids: [...] }`. */
  router.post('/api/bonuses/take-back', async (ctx) => {
    requirePerm(ctx.user, 'bonuses.manage');
    const body = await ctx.body();
    const ids = new Set((Array.isArray(body.ids) ? body.ids : []).map(Number).filter(Boolean));
    if (!ids.size) throw badRequest('اختار اللي هيترجع', { field: 'ids' });
    const rows = all(ctx.db, `${SELECT} AND a.id ${IN_PEOPLE}`, [peopleParam(ids)]);
    if (rows.length !== ids.size) throw notFound('المكافأة دي مش موجودة، يمكن اترجعت');
    const [first] = rows;
    const period = { year: first.period_year, month: first.period_month };
    if (rows.some((row) => row.period_year !== period.year || row.period_month !== period.month)) throw badRequest('اختار من شهر واحد', { field: 'ids' });
    const runRow = openRun(ctx.db, period);
    transaction(ctx.db, () => {
      run(ctx.db, `DELETE FROM payroll_adjustments WHERE id ${IN_PEOPLE}`, [peopleParam(ids)]);
      settle(ctx, runRow, period, 'payroll.bonus.remove', {
        ...period, reason: [...new Set(rows.map((row) => row.reason_ar))].join('، '), employees: rows.length, total: round(rows.reduce((sum, row) => sum + Number(row.amount), 0)),
      }, null);
    });
    return monthOf(ctx.db, period);
  });
}
