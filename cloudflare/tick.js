import { runNotificationRules, deliverQueued } from '../src/api/notifications.js';
import { runYearStart } from '../src/services/year-start.js';
import { grantLeaveYearIfDue } from '../src/services/leave-grant.js';
import { dropOldPhotos } from '../src/services/photos.js';

async function step(name, fn) {
  try {
    await fn();
  } catch (error) {
    console.error(`[hrm] ${name} failed:`, error.message);
  }
}

/** Door codes nobody used, a day after they died. A used one stays: a punch points to it. */
export function dropOldCodes(db, now = new Date()) {
  db.prepare('DELETE FROM qr_tokens WHERE used_by_employee_id IS NULL AND expires_at < ?')
    .run(new Date(now.getTime() - 86400000).toISOString());
}

/** Timer work: notifications, yearly start, then today's daily leave grant. */
export async function runTick(db, now = new Date()) {
  await step('notification rules', () => runNotificationRules(db, { now }));
  await step('email delivery', () => deliverQueued(db, 'email'));
  await step('whatsapp delivery', () => deliverQueued(db, 'whatsapp'));
  await step('year start', () => runYearStart(db, now));
  await step('leave grant', () => grantLeaveYearIfDue(db, now));
  await step('old door codes', () => dropOldCodes(db, now));
  await step('old photos', () => dropOldPhotos(db, now));
}
