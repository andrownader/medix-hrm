import { all, get, run } from '../db.js';
import { LEAVE_TYPES } from '../leave-types.js';
import { notRepresentative } from './representatives.js';
import { entitlementForShift } from './shift-balances.js';

/**
 * The yearly leave grant.
 *
 * The owner's rule: every employee starts each year with that year's entitlement,
 * taken from their shift, and nothing moves over from the year before. Nobody
 * should have to press anything in January for that to happen, so this runs on the
 * server's own timer.
 *
 * It only ever creates a missing row: a year that has already been granted is left
 * exactly as it is, so running it twice cannot double the days or overwrite a
 * correction somebody made by hand.
 */

const CAP_RULES = new Map(LEAVE_TYPES.map((type) => [type.key, type.capped !== false]));

function cappedTypes(db) {
  return all(db, 'SELECT * FROM leave_types WHERE is_active = 1').filter((type) => {
    const capped = CAP_RULES.get(type.key);
    return capped === undefined ? true : capped;
  });
}

function activeEmployeesWithShifts(db) {
  return all(
    db,
    `SELECT DISTINCT e.id
     FROM employees e
     JOIN employee_shifts es ON es.employee_id = e.id
     WHERE e.archived_at IS NULL AND e.employment_status <> 'terminated' AND ${notRepresentative()}`,
  );
}

/**
 * Give every active employee their balances for one year.
 *
 * Returns how many rows were created, so the caller can decide whether the run is
 * worth an audit line. A year with nothing new to add reports zero and writes
 * nothing, which is what keeps the daily check quiet.
 */
export function grantLeaveYear(db, year, { actorUserId = null } = {}) {
  const types = cappedTypes(db);
  const employees = activeEmployeesWithShifts(db);
  let created = 0;

  for (const employee of employees) {
    const memberships = all(db, 'SELECT shift_id FROM employee_shifts WHERE employee_id = ?', [employee.id]);
    for (const membership of memberships) {
      for (const type of types) {
        const exists = get(
          db,
          `SELECT id FROM leave_balances
           WHERE employee_id = ? AND leave_type_id = ? AND shift_id = ? AND year = ?`,
          [employee.id, type.id, membership.shift_id, year],
        );
        if (exists) continue;
        const entitled = entitlementForShift(db, membership.shift_id, type, year);
        run(
          db,
          `INSERT INTO leave_balances (employee_id, leave_type_id, shift_id, year, entitled_days)
           VALUES (?, ?, ?, ?, ?)`,
          [employee.id, type.id, membership.shift_id, year, entitled],
        );
        created += 1;
      }
    }
  }

  if (created > 0) {
    const company = get(db, 'SELECT id FROM companies ORDER BY id LIMIT 1');
    run(
      db,
      `INSERT INTO audit_logs (company_id, actor_user_id, action, entity_type, entity_id, after_json, ip)
       VALUES (?, ?, 'leave.year.grant', 'leave_balance', ?, ?, NULL)`,
      [
        company?.id || null,
        actorUserId,
        String(year),
        JSON.stringify({ year, rows: created, employees: employees.length }),
      ],
    );
  }

  return { year, created, employees: employees.length };
}

/**
 * Run the grant for the current year at most once a day.
 *
 * The server has no cron, only its own interval timer, so the guard lives here:
 * the first tick of a new year does the work and every later tick that day is a
 * single row lookup.
 */
let lastRun = '';

export function grantLeaveYearIfDue(db, now = new Date()) {
  const year = now.getFullYear();
  const today = now.toISOString().slice(0, 10);
  if (lastRun === today) return { skipped: true, year, created: 0 };
  const result = grantLeaveYear(db, year);
  lastRun = today;
  return result;
}
