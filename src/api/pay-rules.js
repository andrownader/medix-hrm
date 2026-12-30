/**
 * Deduction and overtime numbers, read and changed on a screen.
 *
 * A change is a new row that counts from today, never an edit of an old one: the
 * days before it keep the number they were worked under, and so does every month
 * already approved. The rows are the history of who changed what.
 */
import { all, companyTimezone, run, transaction } from '../db.js';
import { badRequest } from '../http.js';
import { toDateString } from '../time.js';
import { PAY_RULES, loadPayRules, payRuleOn } from '../services/pay-rules.js';
import { requirePerm } from './core.js';
import { rebuildDraft } from './payroll.js';

/** Half steps from nothing to ten times: enough for any rule, and no typing slip empties a salary. */
export const RULE_STEP = 0.5;
export const RULE_MAX = 10;

const today = (db) => toDateString(new Date(), companyTimezone(db));

function describe(db) {
  const rules = loadPayRules(db);
  const date = today(db);
  // Oldest first, so each change can say what the number was before it.
  const before = Object.fromEntries(PAY_RULES.map((rule) => [rule.key, rule.value]));
  const history = all(
    db,
    `SELECT p.id, p.key, p.value, p.effective_from, p.created_at, r.name_ar AS role_ar, r.name_en AS role_en,
            e.first_name_ar, e.last_name_ar, e.first_name_en, e.last_name_en
     FROM pay_rules p
     LEFT JOIN users u ON u.id = p.changed_by_user_id
     LEFT JOIN roles r ON r.id = u.role_id
     LEFT JOIN employees e ON e.id = u.employee_id
     ORDER BY p.id`,
  ).map((row) => {
    const from = before[row.key];
    before[row.key] = Number(row.value);
    return {
      id: row.id,
      key: row.key,
      from,
      to: Number(row.value),
      effectiveFrom: row.effective_from,
      at: row.created_at,
      byAr: `${row.first_name_ar || ''} ${row.last_name_ar || ''}`.trim() || row.role_ar,
      byEn: `${row.first_name_en || ''} ${row.last_name_en || ''}`.trim() || row.role_en,
      roleAr: row.role_ar,
      roleEn: row.role_en,
    };
  });
  return {
    today: date,
    step: RULE_STEP,
    max: RULE_MAX,
    rules: PAY_RULES.map((rule) => ({
      key: rule.key,
      nameAr: rule.nameAr,
      nameEn: rule.nameEn,
      effect: rule.effect,
      unit: rule.unit,
      value: payRuleOn(rules, rule.key, date),
      since: rules.find((row) => row.key === rule.key && row.effective_from <= date)?.effective_from ?? null,
    })),
    history: history.reverse(),
  };
}

export function registerPayRuleRoutes(router) {
  router.get('/api/pay-rules', (ctx) => {
    requirePerm(ctx.user, 'rules.manage');
    return describe(ctx.db);
  });

  /** One number or all four: { values: { late: 2.5 } }. What did not change writes nothing. */
  router.post('/api/pay-rules', async (ctx) => {
    requirePerm(ctx.user, 'rules.manage');
    const values = (await ctx.body())?.values || {};
    const rules = loadPayRules(ctx.db);
    const date = today(ctx.db);
    const changes = [];
    for (const [key, typed] of Object.entries(values)) {
      const rule = PAY_RULES.find((item) => item.key === key);
      if (!rule) throw badRequest('الرقم ده مش معروف', { field: key });
      const value = typed === '' || typed == null ? NaN : Number(typed);
      if (!Number.isFinite(value) || value < 0 || value > RULE_MAX || value % RULE_STEP !== 0) {
        throw badRequest(`«${rule.nameAr}»: اكتب رقم من ٠ إلى ${RULE_MAX}، والنص مسموح`, { field: key });
      }
      const from = payRuleOn(rules, key, date);
      if (value !== from) changes.push({ key, from, to: value });
    }
    if (!changes.length) return { ...describe(ctx.db), changed: 0 };
    transaction(ctx.db, () => {
      for (const { key, from, to } of changes) {
        const id = run(ctx.db, 'INSERT INTO pay_rules (key, value, effective_from, changed_by_user_id) VALUES (?, ?, ?, ?)', [
          key, to, date, ctx.user.id,
        ]).lastInsertRowid;
        run(
          ctx.db,
          `INSERT INTO audit_logs (company_id, actor_user_id, action, entity_type, entity_id, before_json, after_json, ip)
           VALUES (?, ?, 'pay_rule.change', 'pay_rule', ?, ?, ?, ?)`,
          [ctx.user.companyId, ctx.user.id, String(id), JSON.stringify({ [key]: from }), JSON.stringify({ [key]: to, from: date }), ctx.ip || null],
        );
      }
    });
    // A month still being prepared shows the new number at once.
    const drafts = all(
      ctx.db,
      "SELECT * FROM payroll_runs WHERE status = 'draft' AND printf('%04d-%02d', period_year, period_month) >= ?",
      [date.slice(0, 7)],
    );
    for (const draft of drafts) rebuildDraft(ctx.db, draft);
    return { ...describe(ctx.db), changed: changes.length };
  });
}
