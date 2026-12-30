/**
 * The owner and the system manager are two roles. The owner decides; the system
 * manager runs the system, sees and does everything, and signs for somebody who is
 * away, under his own name.
 */
import { all } from '../db.js';

export const isOwner = (user) => user?.role === 'owner';
export const isSystemManager = (user) => user?.role === 'super_admin';
/** May do what the owner does: the owner, or the system manager in his place. */
export const actsAsOwner = (user) => isOwner(user) || isSystemManager(user);

/** The active accounts of a role. The owner's seat falls to the system managers while nobody holds it. */
export function accountsOf(db, roleKey) {
  const read = (key) =>
    all(
      db,
      `SELECT u.id AS userId, u.employee_id AS employeeId FROM users u JOIN roles r ON r.id = u.role_id
       WHERE r.key = ? AND u.is_active = 1 ORDER BY u.id`,
      [key],
    );
  const held = read(roleKey);
  return held.length || roleKey !== 'owner' ? held : read('super_admin');
}
