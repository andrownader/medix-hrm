import crypto from 'node:crypto';
import { defaultPagesForRole, pagesForPermissions } from './pages.js';
import { all, get, getSetting, run } from './db.js';
import { config, sessionSecret } from './config.js';

const SCRYPT_KEYLEN = 64;

/** scrypt password hashing: `scrypt$<salt-hex>$<hash-hex>` */
export function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(String(password), salt, SCRYPT_KEYLEN).toString('hex');
  return `scrypt$${salt}$${hash}`;
}

export function verifyPassword(password, stored) {
  if (!stored || typeof stored !== 'string') return false;
  const [scheme, salt, hash] = stored.split('$');
  if (scheme !== 'scrypt' || !salt || !hash) return false;
  const candidate = crypto.scryptSync(String(password), salt, SCRYPT_KEYLEN);
  const expected = Buffer.from(hash, 'hex');
  if (candidate.length !== expected.length) return false;
  return crypto.timingSafeEqual(candidate, expected);
}

/**
 * A hash that unknown sign-in names are checked against, so the reply time stays even.
 * Stored as a constant so Workers can load this module without hashing at startup.
 */
export const DUMMY_PASSWORD_HASH =
  'scrypt$bcf6e6197e70626cfca7b59e731a8ec7$439834b9cdaa65eb0195e41208263986994b93c706fdee396d0cec07eb9d258eb0fd71cff0b350389656d22a6fc4a1536dc6f7562323473f18e5f2b1f04df84a';

/* ------------------------------ PIN login ------------------------------ */

const WEAK_PINS = new Set([
  '0000', '1111', '2222', '3333', '4444', '5555', '6666', '7777', '8888', '9999',
  '1234', '4321', '1212', '2121', '0123', '9876', '6789', '1122', '1313', '1010',
  '000000', '111111', '222222', '333333', '444444', '555555', '666666', '777777',
  '888888', '999999', '123456', '654321', '121212', '112233', '123123', '000001',
]);

/** A PIN is a short numeric secret, hashed exactly like a password. */
export function hashPin(pin) {
  return hashPassword(String(pin));
}

export function verifyPin(pin, stored) {
  return verifyPassword(String(pin), stored);
}

/** Four to six digits, and not one of the shapes anyone guesses first. */
export function isValidPin(pin) {
  const value = String(pin ?? '').trim();
  if (!/^\d{4,6}$/.test(value)) return false;
  if (WEAK_PINS.has(value)) return false;
  const digits = [...value].map(Number);
  const ascending = digits.every((digit, index) => index === 0 || digit === digits[index - 1] + 1);
  const descending = digits.every((digit, index) => index === 0 || digit === digits[index - 1] - 1);
  return !ascending && !descending;
}

/** A fresh PIN nobody has seen, in the same shape the validator accepts. */
export function generatePin(length = 6) {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    let value = '';
    for (let index = 0; index < length; index += 1) value += String(crypto.randomInt(0, 10));
    if (isValidPin(value)) return value;
  }
  throw new Error('could not generate a PIN');
}

/** A 10-character temporary password with no look-alike letters or digits. */
export function temporaryPassword() {
  const alphabet = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let value = '';
  for (let index = 0; index < 10; index += 1) value += alphabet[crypto.randomInt(0, alphabet.length)];
  return value;
}

export const SESSION_COOKIE = 'hrm_session';

/**
 * A session token is never stored as-is: the database keeps a hash peppered with
 * the server secret, so a stolen copy of the database cannot be replayed.
 */
function hashToken(token) {
  return crypto.createHash('sha256').update(`${sessionSecret()}:${token}`).digest('hex');
}

export function createSession(db, userId, { ip, userAgent } = {}) {
  const token = crypto.randomBytes(32).toString('base64url');
  const expires = new Date(Date.now() + config.sessionHours * 3600 * 1000).toISOString();
  run(
    db,
    `INSERT INTO sessions (user_id, token_hash, expires_at, ip, user_agent)
     VALUES (?, ?, ?, ?, ?)`,
    [userId, hashToken(token), expires, ip || null, userAgent || null],
  );
  return { token, expiresAt: expires };
}

export function revokeSession(db, token) {
  if (!token) return;
  run(db, 'UPDATE sessions SET revoked_at = datetime(\'now\') WHERE token_hash = ? AND revoked_at IS NULL', [
    hashToken(token),
  ]);
}

/** Ends every open session for this account, optionally keeping the current one. */
export function revokeSessions(db, userId, exceptToken) {
  if (!userId) return;
  if (exceptToken) {
    run(
      db,
      `UPDATE sessions SET revoked_at = datetime('now')
       WHERE user_id = ? AND revoked_at IS NULL AND token_hash <> ?`,
      [userId, hashToken(exceptToken)],
    );
    return;
  }
  run(db, `UPDATE sessions SET revoked_at = datetime('now') WHERE user_id = ? AND revoked_at IS NULL`, [userId]);
}

/** Counts a wrong current password or PIN the same way a failed sign-in is counted. */
export function recordFailedAttempt(db, userId) {
  const user = get(db, 'SELECT failed_attempts FROM users WHERE id = ?', [userId]);
  if (!user) return;
  const maxAttempts = Number(getSetting(db, 'security.max_failed_logins', 5));
  const attempts = Number(user.failed_attempts || 0) + 1;
  const lockedUntil = attempts >= maxAttempts ? new Date(Date.now() + 15 * 60 * 1000).toISOString() : null;
  run(db, 'UPDATE users SET failed_attempts = ?, locked_until = ? WHERE id = ?', [
    lockedUntil ? 0 : attempts,
    lockedUntil,
    userId,
  ]);
}

export function userFromSession(db, token) {
  if (!token) return null;
  const row = get(
    db,
    `SELECT s.id AS session_id, s.expires_at, u.*, r.key AS role_key, r.name_ar AS role_name_ar,
            r.name_en AS role_name_en, r.rank AS role_rank
     FROM sessions s
     JOIN users u ON u.id = s.user_id
     JOIN roles r ON r.id = u.role_id
     WHERE s.token_hash = ? AND s.revoked_at IS NULL AND u.is_active = 1`,
    [hashToken(token)],
  );
  if (!row) return null;
  if (new Date(row.expires_at).getTime() < Date.now()) return null;
  return withPermissions(db, row);
}

export function loadUser(db, userId) {
  const row = get(
    db,
    `SELECT u.*, r.key AS role_key, r.name_ar AS role_name_ar, r.name_en AS role_name_en, r.rank AS role_rank
     FROM users u JOIN roles r ON r.id = u.role_id WHERE u.id = ?`,
    [userId],
  );
  return row ? withPermissions(db, row) : null;
}

function withPermissions(db, row) {
  const perms = all(
    db,
    `SELECT p.key FROM role_permissions rp JOIN permissions p ON p.id = rp.permission_id
     WHERE rp.role_id = ?`,
    [row.role_id],
  ).map((r) => r.key);
  return {
    id: row.id,
    companyId: row.company_id,
    email: row.email,
    phone: row.phone,
    role: row.role_key,
    roleNameAr: row.role_name_ar,
    roleNameEn: row.role_name_en,
    roleRank: row.role_rank,
    employeeId: row.employee_id,
    mustChangePin: Boolean(row.must_change_pin),
    mustChangePassword: Boolean(row.must_change_password),
    hasPin: Boolean(row.pin_hash),
    hasPassword: Boolean(row.password_hash),
    locale: row.locale,
    theme: row.theme,
    permissions: perms,
    pages: pagesForUser(db, row.id, perms, row.role_key),
  };
}


/**
 * The pages an account may open. Before the page table exists (or before the
 * one-time snapshot has run) this falls back to the pages the account's
 * permissions reveal, so nothing is ever locked out by an un-upgraded database.
 */
function pagesForUser(db, userId, perms, roleKey) {
  try {
    const rows = db
      .prepare('SELECT page_key FROM user_pages WHERE user_id = ?')
      .all(userId)
      .map((row) => row.page_key);
    // The empty sentinel means the owner set this account's pages himself and
    // may have left none ticked. Without it, an account with no rows at all has
    // simply never been configured, and its role's pages apply.
    if (rows.includes('')) return rows.filter(Boolean);
    if (rows.length) return rows;
  } catch {
    /* table not created yet: fall through to the role's pages */
  }
  return defaultPagesForRole(roleKey, perms);
}

export function can(user, permission) {
  if (!user) return false;
  if (user.role === 'super_admin') return true;
  return user.permissions.includes(permission);
}

export function canAny(user, permissions = []) {
  return permissions.some((p) => can(user, p));
}
