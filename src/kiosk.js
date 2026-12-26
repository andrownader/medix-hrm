import crypto from 'node:crypto';
import { all, get, run } from './db.js';

/** How long one QR stays valid. The kiosk draws a new one every window. */
export const QR_WINDOW_SECONDS = 90;

export function hashSecret(secret) {
  return crypto.createHash('sha256').update(String(secret)).digest('hex');
}

export function newSecret() {
  return crypto.randomBytes(32).toString('base64url');
}

/** The token in the QR is random, single-use and stored only as a hash. */
export function issueQrToken(db, device) {
  const token = crypto.randomBytes(24).toString('base64url');
  const expiresAt = new Date(Date.now() + QR_WINDOW_SECONDS * 1000).toISOString();
  const id = run(
    db,
    `INSERT INTO qr_tokens (company_id, branch_id, kiosk_device_id, token_hash, expires_at)
     VALUES (?, ?, ?, ?, ?)`,
    [device.company_id, device.branch_id, device.id, hashSecret(token), expiresAt],
  ).lastInsertRowid;
  return { id, token, expiresAt, windowSeconds: QR_WINDOW_SECONDS };
}

export function deviceFromSecret(db, deviceId, secret) {
  if (!deviceId || !secret) return null;
  const device = get(db, 'SELECT * FROM kiosk_devices WHERE id = ?', [Number(deviceId)]);
  if (!device) return null;
  if (device.revoked_at) return null;
  if (device.expires_at && new Date(device.expires_at).getTime() < Date.now()) return null;
  const expected = Buffer.from(device.secret_hash, 'hex');
  const candidate = Buffer.from(hashSecret(secret), 'hex');
  if (expected.length !== candidate.length || !crypto.timingSafeEqual(expected, candidate)) return null;
  run(db, "UPDATE kiosk_devices SET last_seen_at = datetime('now') WHERE id = ?", [device.id]);
  return device;
}

/**
 * Validates a scanned token for one employee and burns it. Returns the row so
 * the attendance record can be traced back to the token and the device.
 */
export function consumeQrToken(db, token, employee) {
  const row = get(db, 'SELECT * FROM qr_tokens WHERE token_hash = ?', [hashSecret(token)]);
  if (!row) return { error: 'unknown' };
  if (row.used_at) return { error: 'used' };
  if (new Date(row.expires_at).getTime() < Date.now()) return { error: 'expired' };
  if (row.branch_id && employee.branch_id && Number(row.branch_id) !== Number(employee.branch_id)) {
    return { error: 'branch' };
  }
  run(db, "UPDATE qr_tokens SET used_at = datetime('now'), used_by_employee_id = ? WHERE id = ?", [
    employee.id,
    row.id,
  ]);
  return { token: row };
}

export function serializeDevice(db, device) {
  const branch = device.branch_id ? get(db, 'SELECT name_ar, name_en FROM branches WHERE id = ?', [device.branch_id]) : null;
  return {
    id: device.id,
    label: device.label,
    branchId: device.branch_id,
    branchAr: branch?.name_ar || null,
    branchEn: branch?.name_en || null,
    createdAt: device.created_at,
    lastSeenAt: device.last_seen_at,
    expiresAt: device.expires_at,
    revokedAt: device.revoked_at,
    status: device.revoked_at
      ? 'revoked'
      : device.expires_at && new Date(device.expires_at).getTime() < Date.now()
        ? 'expired'
        : 'active',
  };
}

export function listDevices(db, companyId) {
  return all(db, 'SELECT * FROM kiosk_devices WHERE company_id = ? ORDER BY id DESC', [companyId]).map((device) =>
    serializeDevice(db, device),
  );
}
