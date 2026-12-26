import { runNotificationRules, deliverQueued } from '../src/api/notifications.js';
import { runYearStart } from '../src/services/year-start.js';
import { grantLeaveYearIfDue } from '../src/services/leave-grant.js';

async function step(name, fn) {
  try {
    await fn();
  } catch (error) {
    console.error(`[hrm] ${name} failed:`, error.message);
  }
}

/** Timer work: notifications, yearly start, then today's daily leave grant. */
export async function runTick(db, now = new Date()) {
  await step('notification rules', () => runNotificationRules(db, { now }));
  await step('email delivery', () => deliverQueued(db, 'email'));
  await step('whatsapp delivery', () => deliverQueued(db, 'whatsapp'));
  await step('year start', () => runYearStart(db, now));
  await step('leave grant', () => grantLeaveYearIfDue(db, now));
}
