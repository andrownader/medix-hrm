/**
 * Who may do what.
 *
 * The role/permission map lives in the database (`role_permissions`), not in
 * code, so the owner can change it from a screen. Code only supplies the
 * catalogue and the defaults a fresh install starts from. Every permission is
 * still enforced server-side by `requirePerm`; this screen edits the data that
 * check reads, it does not replace it.
 */
import { all, get, run } from '../db.js';
import { badRequest, forbidden, notFound } from '../http.js';
import { can } from '../auth.js';

/** Editing the matrix is an owner action, not an HR one. */
function requireOwner(ctx) {
  if (ctx.user.role !== 'super_admin') throw forbidden('Only the owner can change who is allowed to do what');
}

function roleRow(db, key) {
  return get(db, 'SELECT id, key, name_ar, name_en, rank FROM roles WHERE key = ?', [String(key)]);
}

function permissionKeys(db, roleId) {
  return all(
    db,
    `SELECT p.key FROM role_permissions rp JOIN permissions p ON p.id = rp.permission_id
     WHERE rp.role_id = ? ORDER BY p.key`,
    [roleId],
  ).map((row) => row.key);
}

export function accessMatrix(db) {
  const roles = all(db, 'SELECT id, key, name_ar, name_en, rank FROM roles ORDER BY rank DESC, id').map((role) => ({
    key: role.key,
    nameAr: role.name_ar,
    nameEn: role.name_en,
    rank: role.rank,
    permissions: permissionKeys(db, role.id),
  }));
  const permissions = all(db, 'SELECT key, name_ar, name_en FROM permissions ORDER BY key').map((row) => ({
    key: row.key,
    nameAr: row.name_ar,
    nameEn: row.name_en,
  }));
  return { roles, permissions };
}

export function registerAccessRoutes(router) {
  /** The matrix: every role, and every permission it holds. */
  router.get('/api/access/matrix', (ctx) => {
    if (!can(ctx.user, 'users.manage') && ctx.user.role !== 'super_admin') throw forbidden();
    return accessMatrix(ctx.db);
  });

  /**
   * Replaces one role's permissions with exactly the list given.
   *
   * A role with nothing left is refused: a role that can do nothing is a
   * mistake, not a policy, and it would strand whoever holds it.
   */
  router.put('/api/access/roles/:key', async (ctx) => {
    requireOwner(ctx);
    const role = roleRow(ctx.db, ctx.params.key);
    if (!role) throw notFound('Role not found');
    if (role.key === 'super_admin') {
      throw badRequest('The owner role always keeps every permission', { field: 'role' });
    }

    const body = await ctx.body();
    const requested = Array.isArray(body?.permissions) ? body.permissions.map(String) : null;
    if (!requested) throw badRequest('permissions must be a list of permission keys', { field: 'permissions' });
    const known = new Set(all(ctx.db, 'SELECT key FROM permissions').map((row) => row.key));
    const unknown = requested.filter((key) => !known.has(key));
    if (unknown.length) throw badRequest('Unknown permission', { unknown });
    const next = [...new Set(requested)];
    if (next.length === 0) {
      throw badRequest('A role needs at least one permission', { field: 'permissions' });
    }

    const before = permissionKeys(ctx.db, role.id);
    run(ctx.db, 'DELETE FROM role_permissions WHERE role_id = ?', [role.id]);
    const ids = Object.fromEntries(all(ctx.db, 'SELECT id, key FROM permissions').map((row) => [row.key, row.id]));
    for (const key of next) {
      run(ctx.db, 'INSERT OR IGNORE INTO role_permissions (role_id, permission_id) VALUES (?, ?)', [role.id, ids[key]]);
    }
    const after = permissionKeys(ctx.db, role.id);

    run(
      ctx.db,
      `INSERT INTO audit_logs (company_id, actor_user_id, action, entity_type, entity_id, before_json, after_json, ip)
       VALUES (?, ?, 'access.role_permissions', 'role', ?, ?, ?, ?)`,
      [ctx.user.companyId, ctx.user.id, String(role.id), JSON.stringify(before), JSON.stringify(after), ctx.ip],
    );

    return {
      role: { key: role.key, nameAr: role.name_ar, nameEn: role.name_en },
      permissions: after,
      added: after.filter((key) => !before.includes(key)),
      removed: before.filter((key) => !after.includes(key)),
    };
  });
}
