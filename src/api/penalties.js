/**
 * The penalty catalogue.
 *
 * A penalty is chosen from a named list, not typed free-hand: a name, one of the
 * three amounts we already support (fixed EGP, one shift, half a shift) and a
 * ceiling in EGP so nobody can take a whole salary by accident. The deduction
 * path reads this list, so a manager picks «تلف عهدة» instead of inventing 700.
 *
 * The amounts are deduction numbers like the others, so whoever changes those
 * changes these. HR reads the names and the kinds, without the money.
 */
import { all, get, run } from '../db.js';
import { badRequest, conflict, notFound } from '../http.js';
import { can } from '../auth.js';
import { requirePerm } from './core.js';

const KINDS = ['fixed', 'shift', 'half_shift'];

function shape(row) {
  return {
    id: row.id,
    nameAr: row.name_ar,
    nameEn: row.name_en,
    kind: row.kind,
    amount: Number(row.amount || 0),
    maxAmount: Number(row.max_amount || 0),
    isActive: Boolean(row.is_active),
  };
}

export function listPenalties(db, { activeOnly = true } = {}) {
  return all(
    db,
    `SELECT * FROM penalty_catalogue ${activeOnly ? 'WHERE is_active = 1' : ''} ORDER BY id`,
  ).map(shape);
}

/** The starter list, written once, so the screen is never empty. */
const STARTER = [
  ['إنذار كتابي', 'Written warning', 'fixed', 0, 0],
  ['غياب بدون إذن — يوم', 'Unexcused absence — one day', 'shift', 0, 0],
  ['انصراف مبكر — نصف يوم', 'Early leave — half day', 'half_shift', 0, 0],
  ['تلف عهدة', 'Damaged equipment', 'fixed', 0, 1000],
];

function seedIfEmpty(db, companyId) {
  const count = get(db, 'SELECT COUNT(*) AS c FROM penalty_catalogue');
  if (Number(count?.c || 0) > 0) return;
  for (const [nameAr, nameEn, kind, amount, maxAmount] of STARTER) {
    run(
      db,
      `INSERT INTO penalty_catalogue (company_id, name_ar, name_en, kind, amount, max_amount)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [companyId, nameAr, nameEn, kind, amount, maxAmount],
    );
  }
}

/** One log line per change to the catalogue: who, what, and the value before it. */
function logPenalty(ctx, action, id, { before = null, after = null, reason = null } = {}) {
  run(
    ctx.db,
    `INSERT INTO audit_logs (company_id, actor_user_id, action, entity_type, entity_id, before_json, after_json, ip)
     VALUES (?, ?, ?, 'penalty', ?, ?, ?, ?)`,
    [
      ctx.user.companyId,
      ctx.user.id,
      action,
      String(id),
      before ? JSON.stringify(before) : null,
      JSON.stringify(reason ? { ...(after || {}), reason } : after || {}),
      ctx.ip || null,
    ],
  );
}

export function registerPenaltyRoutes(router) {
  router.get('/api/penalties', (ctx) => {
    seedIfEmpty(ctx.db, ctx.user.companyId);
    const money = can(ctx.user, 'rules.manage') || can(ctx.user, 'deductions.request');
    const items = listPenalties(ctx.db, { activeOnly: ctx.query.get('all') !== '1' }).map((item) =>
      money ? item : { ...item, amount: null, maxAmount: null },
    );
    return { items, count: items.length };
  });

  router.post('/api/penalties', async (ctx) => {
    requirePerm(ctx.user, 'rules.manage');
    const body = await ctx.body();
    const nameAr = String(body.name_ar || '').trim();
    const nameEn = String(body.name_en || nameAr).trim();
    const kind = String(body.kind || 'fixed');
    const amount = Number(body.amount || 0);
    const maxAmount = Number(body.max_amount || 0);
    if (!nameAr) throw badRequest('اسم الجزاء مطلوب', { field: 'name_ar' });
    if (!KINDS.includes(kind)) throw badRequest('نوع الجزاء غير معروف', { field: 'kind' });
    if (kind === 'fixed' && !(amount > 0) && !(maxAmount > 0)) {
      throw badRequest('الجزاء الثابت محتاج مبلغ أو حد أقصى', { field: 'amount' });
    }
    if (amount < 0 || maxAmount < 0) throw badRequest('المبالغ لازم تكون موجبة');
    const existing = get(ctx.db, 'SELECT id FROM penalty_catalogue WHERE lower(name_ar) = lower(?)', [nameAr]);
    if (existing) throw conflict('الجزاء ده موجود بالفعل', { field: 'name_ar' });
    const inserted = run(
      ctx.db,
      `INSERT INTO penalty_catalogue (company_id, name_ar, name_en, kind, amount, max_amount)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [ctx.user.companyId, nameAr, nameEn, kind, amount, maxAmount],
    );
    const created = get(ctx.db, 'SELECT * FROM penalty_catalogue WHERE id = ?', [inserted.lastInsertRowid]);
    logPenalty(ctx, 'penalty.create', created.id, {
      after: {
        name_ar: created.name_ar,
        name_en: created.name_en,
        kind: created.kind,
        amount: Number(created.amount || 0),
        max_amount: Number(created.max_amount || 0),
        is_active: Boolean(created.is_active),
      },
      reason: body.reason ? String(body.reason).slice(0, 300) : null,
    });
    return { penalty: shape(created) };
  });

  router.patch('/api/penalties/:id', async (ctx) => {
    requirePerm(ctx.user, 'rules.manage');
    const row = get(ctx.db, 'SELECT * FROM penalty_catalogue WHERE id = ?', [Number(ctx.params.id)]);
    if (!row) throw notFound('الجزاء غير موجود');
    const body = await ctx.body();
    const next = {
      name_ar: body.name_ar != null ? String(body.name_ar).trim() : row.name_ar,
      name_en: body.name_en != null ? String(body.name_en).trim() : row.name_en,
      kind: body.kind != null ? String(body.kind) : row.kind,
      amount: body.amount != null ? Number(body.amount) : row.amount,
      max_amount: body.max_amount != null ? Number(body.max_amount) : row.max_amount,
      is_active: body.is_active != null ? (body.is_active ? 1 : 0) : row.is_active,
    };
    if (!next.name_ar) throw badRequest('اسم الجزاء مطلوب', { field: 'name_ar' });
    if (!KINDS.includes(next.kind)) throw badRequest('نوع الجزاء غير معروف', { field: 'kind' });
    run(
      ctx.db,
      `UPDATE penalty_catalogue SET name_ar = ?, name_en = ?, kind = ?, amount = ?, max_amount = ?, is_active = ?
       WHERE id = ?`,
      [next.name_ar, next.name_en, next.kind, next.amount, next.max_amount, next.is_active, row.id],
    );
    const updated = get(ctx.db, 'SELECT * FROM penalty_catalogue WHERE id = ?', [row.id]);
    const snapshot = (record) => ({
      name_ar: record.name_ar,
      name_en: record.name_en,
      kind: record.kind,
      amount: Number(record.amount || 0),
      max_amount: Number(record.max_amount || 0),
      is_active: Boolean(record.is_active),
    });
    logPenalty(ctx, 'penalty.update', row.id, {
      before: snapshot(row),
      after: snapshot(updated),
      reason: body.reason ? String(body.reason).slice(0, 300) : null,
    });
    return { penalty: shape(updated) };
  });

  router.delete('/api/penalties/:id', (ctx) => {
    requirePerm(ctx.user, 'rules.manage');
    const row = get(ctx.db, 'SELECT * FROM penalty_catalogue WHERE id = ?', [Number(ctx.params.id)]);
    if (!row) throw notFound('الجزاء غير موجود');
    // Off, not gone: a penalty that was used on a payslip must stay readable.
    run(ctx.db, 'UPDATE penalty_catalogue SET is_active = 0 WHERE id = ?', [row.id]);
    logPenalty(ctx, 'penalty.delete', row.id, {
      before: {
        name_ar: row.name_ar,
        name_en: row.name_en,
        kind: row.kind,
        amount: Number(row.amount || 0),
        max_amount: Number(row.max_amount || 0),
        is_active: Boolean(row.is_active),
      },
      after: { is_active: false },
      reason: ctx.query?.get?.('reason') || null,
    });
    return { ok: true, id: row.id };
  });
}
