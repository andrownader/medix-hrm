import { get } from '../db.js';

/**
 * A person's own hours on a shift.
 *
 * The shift has one start and one end for everybody on it. Some people work the
 * same shift at other hours, so a pair can be kept for one person and one shift;
 * with no pair the shift's own times apply. The pair changes nothing else about
 * the shift: its grace, its break and its price stay as they are.
 */

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

export function isShiftTime(value) {
  return TIME.test(String(value ?? ''));
}

/** The shift with one person's own times on it, when he has them. */
export function shiftForEmployee(db, shift, employeeId) {
  if (!shift || !employeeId) return shift;
  const own = get(
    db,
    'SELECT start_time, end_time FROM employee_shift_times WHERE employee_id = ? AND shift_id = ?',
    [Number(employeeId), Number(shift.id)],
  );
  return own ? { ...shift, start_time: own.start_time, end_time: own.end_time, personal_times: true } : shift;
}

/**
 * The shift as it stood on one attendance day. The day keeps the times it was
 * punched on, so changing them later never re-judges a day already worked.
 */
export function shiftForRecord(db, shift, record) {
  if (!shift || !record) return shift;
  if (record.shift_start && record.shift_end) {
    return { ...shift, start_time: record.shift_start, end_time: record.shift_end };
  }
  return shiftForEmployee(db, shift, record.employee_id);
}

/** Every personal pair one employee has, keyed by shift id. */
export function shiftTimesFor(db, employeeId) {
  const rows = db
    .prepare('SELECT shift_id, start_time, end_time FROM employee_shift_times WHERE employee_id = ?')
    .all(Number(employeeId));
  return new Map(rows.map((row) => [Number(row.shift_id), { startTime: row.start_time, endTime: row.end_time }]));
}

/** Keeps a pair for one person and one shift, or drops it when there is none. */
export function setShiftTimes(db, employeeId, shiftId, times) {
  if (!times) {
    db.prepare('DELETE FROM employee_shift_times WHERE employee_id = ? AND shift_id = ?').run(Number(employeeId), Number(shiftId));
    return;
  }
  db.prepare(
    `INSERT INTO employee_shift_times (employee_id, shift_id, start_time, end_time) VALUES (?, ?, ?, ?)
     ON CONFLICT (employee_id, shift_id) DO UPDATE SET
       start_time = excluded.start_time, end_time = excluded.end_time, updated_at = datetime('now')`,
  ).run(Number(employeeId), Number(shiftId), times.startTime, times.endTime);
}
