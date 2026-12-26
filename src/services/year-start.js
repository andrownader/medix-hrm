import { get, run, transaction } from '../db.js';
import { grantLeaveYear } from './leave-grant.js';
import { backfillLeaveBalances, ensureHolidayCalendar, ensureShiftEntitlements } from '../migrations.js';

/**
 * Once-a-year leave and holiday work. Remembered as `year_start.<year>` so a
 * later run in the same year does nothing, including putting back a holiday
 * the owner deleted.
 */
export function runYearStart(db, now = new Date()) {
  const year = now.getFullYear();
  const key = `year_start.${year}`;
  if (get(db, 'SELECT value FROM app_meta WHERE key = ?', [key])) {
    return { year, ran: false };
  }

  return transaction(db, () => {
    if (get(db, 'SELECT value FROM app_meta WHERE key = ?', [key])) {
      return { year, ran: false };
    }
    grantLeaveYear(db, year);
    ensureShiftEntitlements(db, year);
    backfillLeaveBalances(db, year);
    ensureHolidayCalendar(db, [year + 1]);
    run(db, 'INSERT OR REPLACE INTO app_meta (key, value) VALUES (?, ?)', [key, now.toISOString()]);
    return { year, ran: true };
  });
}
