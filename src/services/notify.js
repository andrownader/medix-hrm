import { all, get, run } from '../db.js';

/**
 * In-app notifications. Email and WhatsApp channels are deliberately not wired:
 * the table and call sites are the extension points (see README "Not built yet").
 */
export function notifyUser(db, userId, payload) {
  if (!userId) return null;
  const { type, titleAr, titleEn, bodyAr = '', bodyEn = '', link = null } = payload;
  const res = run(
    db,
    `INSERT INTO notifications (user_id, type, title_ar, title_en, body_ar, body_en, link)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [userId, type, titleAr, titleEn, bodyAr, bodyEn, link],
  );
  return res.lastInsertRowid;
}

/**
 * Tells each account once. `key` names what is being said, and an account that was
 * already told it is passed over, however many times or ways it comes up.
 */
export function tellOnce(db, companyId, key, userIds, payload) {
  let told = 0;
  for (const userId of new Set(userIds.filter(Boolean).map(Number))) {
    const kept = run(
      db,
      `INSERT OR IGNORE INTO notification_outbox
         (company_id, kind, channel, user_id, title_ar, title_en, body_ar, body_en, link, status, dedupe_key, sent_at)
       VALUES (?, ?, 'in_app', ?, ?, ?, ?, ?, ?, 'sent', ?, ?)`,
      [
        companyId, payload.type, userId, payload.titleAr, payload.titleEn, payload.bodyAr || null, payload.bodyEn || null,
        payload.link || null, `${key}:${userId}`, new Date().toISOString(),
      ],
    );
    if (!kept.changes) continue;
    notifyUser(db, userId, payload);
    told += 1;
  }
  return told;
}

export function notifyEmployee(db, employeeId, payload) {
  const user = get(db, 'SELECT id FROM users WHERE employee_id = ? AND is_active = 1', [employeeId]);
  if (!user) return null;
  return notifyUser(db, user.id, payload);
}

export function notifyRole(db, companyId, roleKey, payload) {
  const users = all(
    db,
    `SELECT u.id FROM users u JOIN roles r ON r.id = u.role_id
     WHERE r.key = ? AND u.company_id = ? AND u.is_active = 1`,
    [roleKey, companyId],
  );
  return users.map((u) => notifyUser(db, u.id, payload));
}

export function unreadCount(db, userId) {
  const row = get(
    db,
    'SELECT COUNT(*) AS c FROM notifications WHERE user_id = ? AND read_at IS NULL',
    [userId],
  );
  return Number(row?.c || 0);
}
