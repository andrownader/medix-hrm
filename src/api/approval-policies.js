/**
 * The approval chains, read by the owner, HR and the system manager, and changed by
 * the system manager. What the customer signed is fixed (services/approval-policy.js):
 * a change can only add signatures to an employee's chain or take them away again.
 */
import { run } from '../db.js';
import { badRequest, forbidden, notFound } from '../http.js';
import { CHAIN_REQUEST_TYPES, policyMatrix, savePolicy } from '../services/approval-policy.js';
import { isSystemManager } from '../services/seats.js';

const TYPES = new Set(CHAIN_REQUEST_TYPES.map((type) => type.key));

export function registerApprovalPolicyRoutes(router) {
  router.get('/api/approval-policies', (ctx) => {
    if (!['super_admin', 'owner', 'hr_manager'].includes(ctx.user.role)) throw forbidden();
    return policyMatrix(ctx.db, ctx.user.companyId);
  });

  router.put('/api/approval-policies/:requestType', async (ctx) => {
    if (!isSystemManager(ctx.user)) throw forbidden('سلاسل الموافقات بيغيرها مدير النظام بس');
    const requestType = String(ctx.params.requestType);
    if (!TYPES.has(requestType)) throw notFound('Unknown request type');

    const body = await ctx.body();
    if (!Array.isArray(body?.levels)) throw badRequest('levels must be a list of steps', { field: 'levels' });
    const of = () => policyMatrix(ctx.db, ctx.user.companyId).requestTypes.find((type) => type.key === requestType);
    const before = of();
    savePolicy(ctx.db, ctx.user.companyId, requestType, body.levels);
    const after = of();
    const roles = (type) => type.levels.map((level) => level.role);
    run(
      ctx.db,
      `INSERT INTO audit_logs (company_id, actor_user_id, action, entity_type, entity_id, before_json, after_json, ip)
       VALUES (?, ?, 'approvals.chain', 'approval_policy', ?, ?, ?, ?)`,
      [
        ctx.user.companyId,
        ctx.user.id,
        requestType,
        JSON.stringify(roles(before)),
        JSON.stringify(roles(after)),
        ctx.ip,
      ],
    );
    return { requestType, levels: after.levels, isCustom: after.isCustom };
  });
}
