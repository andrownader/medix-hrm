/**
 * The approval chains, read and written by the owner.
 *
 * Reading is open to the owner and HR (HR needs to know who approves what);
 * writing is the owner's alone. The last step is always the owner's and no
 * request can take it away.
 */
import { run } from '../db.js';
import { badRequest, forbidden, notFound } from '../http.js';
import { policyMatrix, savePolicy, CHAIN_REQUEST_TYPES } from '../services/approval-policy.js';

const TYPES = new Set(CHAIN_REQUEST_TYPES.map((type) => type.key));

export function registerApprovalPolicyRoutes(router) {
  router.get('/api/approval-policies', (ctx) => {
    if (!['super_admin', 'hr_manager'].includes(ctx.user.role)) throw forbidden();
    return policyMatrix(ctx.db, ctx.user.companyId);
  });

  router.put('/api/approval-policies/:requestType', async (ctx) => {
    if (ctx.user.role !== 'super_admin') throw forbidden('Only the owner can change the approval chain');
    const requestType = String(ctx.params.requestType);
    if (!TYPES.has(requestType)) throw notFound('Unknown request type');

    const body = await ctx.body();
    if (!Array.isArray(body?.levels)) throw badRequest('levels must be a list of steps', { field: 'levels' });
    const before = policyMatrix(ctx.db, ctx.user.companyId).requestTypes.find((type) => type.key === requestType);
    const levels = savePolicy(ctx.db, ctx.user.companyId, requestType, body.levels);

    run(
      ctx.db,
      `INSERT INTO audit_logs (company_id, actor_user_id, action, entity_type, entity_id, before_json, after_json, ip)
       VALUES (?, ?, 'approvals.chain', 'approval_policy', ?, ?, ?, ?)`,
      [
        ctx.user.companyId,
        ctx.user.id,
        requestType,
        JSON.stringify(before?.levels || []),
        JSON.stringify(levels),
        ctx.ip,
      ],
    );

    return {
      requestType,
      levels,
      // Said plainly so the screen can show it: the owner step is added back if
      // the saved list left it out.
      ownerStepEnforced: levels[levels.length - 1]?.role === 'owner',
    };
  });
}
