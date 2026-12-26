import { get, run } from '../db.js';
import { badRequest, forbidden, notFound } from '../http.js';
import { can } from '../auth.js';
import {
  deviceFromSecret,
  hashSecret,
  issueQrToken,
  listDevices,
  newSecret,
  QR_WINDOW_SECONDS,
  serializeDevice,
} from '../kiosk.js';

function requireAdmin(ctx) {
  if (!can(ctx.user, 'employees.manage')) throw forbidden();
}

function deviceCredentials(ctx) {
  const deviceId = ctx.req.headers['x-kiosk-device'];
  const secret = ctx.req.headers['x-kiosk-secret'];
  const device = deviceFromSecret(ctx.db, deviceId, secret);
  if (!device) throw forbidden();
  return device;
}

export function registerKioskRoutes(router) {
  /* ------------------------- device authorisation ------------------------- */

  router.get('/api/kiosk/devices', (ctx) => {
    requireAdmin(ctx);
    return { windowSeconds: QR_WINDOW_SECONDS, items: listDevices(ctx.db, ctx.user.companyId) };
  });

  /**
   * Authorising a device returns its secret exactly once. The tablet keeps it
   * in localStorage; the server only ever holds its hash.
   */
  router.post('/api/kiosk/devices', async (ctx) => {
    requireAdmin(ctx);
    const body = await ctx.body();
    const label = String(body.label || '').trim();
    if (!label) throw badRequest('Give the device a name', { field: 'label' });
    const branchId = body.branch_id ? Number(body.branch_id) : null;
    const branch = branchId ? get(ctx.db, 'SELECT * FROM branches WHERE id = ?', [branchId]) : null;
    if (!branch) throw badRequest('Choose the branch this device stands in', { field: 'branch_id' });
    const days = Math.min(365, Math.max(1, Number(body.days || 90)));

    const secret = newSecret();
    const inserted = run(
      ctx.db,
      `INSERT INTO kiosk_devices (company_id, branch_id, label, secret_hash, created_by_user_id, expires_at)
       VALUES (?, ?, ?, ?, ?, datetime('now', ?))`,
      [ctx.user.companyId, branch.id, label.slice(0, 80), hashSecret(secret), ctx.user.id, `+${days} days`],
    ).lastInsertRowid;

    run(
      ctx.db,
      `INSERT INTO audit_logs (company_id, actor_user_id, action, entity_type, entity_id, after_json, ip)
       VALUES (?, ?, 'kiosk.authorise', 'kiosk_device', ?, ?, ?)`,
      [ctx.user.companyId, ctx.user.id, String(inserted), JSON.stringify({ label, branchId: branch.id, days }), ctx.ip],
    );

    const device = get(ctx.db, 'SELECT * FROM kiosk_devices WHERE id = ?', [inserted]);
    return { device: serializeDevice(ctx.db, device), secret, kioskUrl: `/kiosk.html?d=${inserted}` };
  });

  /** Re-authorising a device rotates its secret and kills the old one. */
  router.post('/api/kiosk/devices/:id/rotate', (ctx) => {
    requireAdmin(ctx);
    const id = Number(ctx.params.id);
    const device = get(ctx.db, 'SELECT * FROM kiosk_devices WHERE id = ? AND company_id = ?', [id, ctx.user.companyId]);
    if (!device) throw notFound('Device not found');
    const secret = newSecret();
    run(ctx.db, 'UPDATE kiosk_devices SET secret_hash = ?, revoked_at = NULL WHERE id = ?', [hashSecret(secret), id]);
    const fresh = get(ctx.db, 'SELECT * FROM kiosk_devices WHERE id = ?', [id]);
    return { device: serializeDevice(ctx.db, fresh), secret };
  });

  router.post('/api/kiosk/devices/:id/revoke', (ctx) => {
    requireAdmin(ctx);
    const id = Number(ctx.params.id);
    const device = get(ctx.db, 'SELECT * FROM kiosk_devices WHERE id = ? AND company_id = ?', [id, ctx.user.companyId]);
    if (!device) throw notFound('Device not found');
    run(ctx.db, "UPDATE kiosk_devices SET revoked_at = datetime('now') WHERE id = ?", [id]);
    // Every token this device handed out stops working immediately.
    run(
      ctx.db,
      `UPDATE qr_tokens SET used_at = COALESCE(used_at, ?)
       WHERE kiosk_device_id = ? AND used_at IS NULL AND expires_at > ?`,
      [new Date().toISOString(), id, new Date().toISOString()],
    );
    return { ok: true };
  });

  /* ------------------------------ kiosk side ------------------------------ */

  /** The kiosk asks for the current QR. Only an authorised device may. */
  router.post('/api/kiosk/token', (ctx) => {
    const device = deviceCredentials(ctx);
    const issued = issueQrToken(ctx.db, device);
    const branch = get(ctx.db, 'SELECT name_ar, name_en FROM branches WHERE id = ?', [device.branch_id]);
    return {
      token: issued.token,
      tokenId: issued.id,
      expiresAt: issued.expiresAt,
      windowSeconds: QR_WINDOW_SECONDS,
      label: device.label,
      branchAr: branch?.name_ar || null,
      branchEn: branch?.name_en || null,
    };
  });

  router.get('/api/kiosk/whoami', (ctx) => {
    const device = deviceCredentials(ctx);
    const branch = get(ctx.db, 'SELECT name_ar, name_en FROM branches WHERE id = ?', [device.branch_id]);
    return {
      device: serializeDevice(ctx.db, device),
      branchAr: branch?.name_ar || null,
      branchEn: branch?.name_en || null,
      windowSeconds: QR_WINDOW_SECONDS,
    };
  });
}
