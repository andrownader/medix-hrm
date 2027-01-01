/**
 * يوم ناقص بصمة: a day with one punch of its two, whose shift is already over.
 *
 * Nobody knows how long he stayed, so the day is neither paid nor an absence until
 * somebody completes it. This is the one place that says which days those are: the
 * month's pricing, the missing-punches page, the reminder and payroll readiness all
 * ask here, so a day is never unpaid on one screen and fine on another.
 *
 * Not open: a shift still running; a day HR wrote with no times at all, or as a
 * mission or work from home, because that is somebody's decision; a day an approved
 * leave already covers; and anybody who is not paid by his attendance.
 */
import { all, companyTimezone, get } from '../db.js';
import { toDateString } from '../time.js';
import { shiftEnd } from './attendance.js';
import { OUTSIDE_ATTENDANCE } from './employee-pay.js';
import { shiftForRecord } from './shift-times.js';

/** SQL over `attendance_records ar`: one punch of the two. */
export const HALF_PUNCHED = '((ar.check_in_at IS NULL) <> (ar.check_out_at IS NULL))';

/** His own shift, for a day that names none: the main one of his list, else the one on his file. */
const HIS_SHIFT = `COALESCE(ar.shift_id,
  (SELECT es.shift_id FROM employee_shifts es WHERE es.employee_id = e.id ORDER BY es.is_primary DESC, es.shift_id LIMIT 1), e.shift_id)`;

/** Whether the shift of a day is over, by his own hours on it and the company's clock. */
function shiftIsOver(db, row, shifts, { now, timeZone }) {
  if (!shifts.has(row.his_shift)) shifts.set(row.his_shift, get(db, 'SELECT * FROM shifts WHERE id = ?', [row.his_shift]));
  const shift = shifts.get(row.his_shift);
  if (!shift) return row.work_date < toDateString(now, timeZone);
  const end = shiftEnd({ shift: shiftForRecord(db, { ...shift, id: row.his_shift }, row), workDate: row.work_date, checkInAt: row.check_in_at, timeZone });
  return end.getTime() <= now.getTime();
}

/** The open days of a period, for one person or for everybody, in the order of their dates. */
export function openDays(db, { from, to, employeeId = null, now = new Date() }) {
  const timeZone = companyTimezone(db);
  const shifts = new Map();
  return all(
    db,
    `SELECT ar.id, ar.employee_id, ar.work_date, ar.check_in_at, ar.check_out_at, ar.shift_start, ar.shift_end, ${HIS_SHIFT} AS his_shift
     FROM attendance_records ar JOIN employees e ON e.id = ar.employee_id
     WHERE ar.work_date BETWEEN ? AND ? ${employeeId == null ? '' : 'AND ar.employee_id = ?'}
       AND COALESCE(ar.is_cancelled, 0) = 0 AND ${HALF_PUNCHED}
       AND ar.status NOT IN ('on_leave', 'remote', 'business_trip')
       AND NOT EXISTS (
         SELECT 1 FROM leave_request_days d JOIN leave_requests r ON r.id = d.leave_request_id
         WHERE d.employee_id = ar.employee_id AND d.work_date = ar.work_date AND r.status = 'approved' AND d.charge <> 'pay'
           AND (d.shift_id IS NULL OR d.shift_id = ${HIS_SHIFT}))
       AND NOT ${OUTSIDE_ATTENDANCE}
     ORDER BY ar.work_date, e.employee_code`,
    employeeId == null ? [from, to] : [from, to, Number(employeeId)],
  )
    .filter((row) => shiftIsOver(db, row, shifts, { now, timeZone }))
    .map((row) => ({
      recordId: Number(row.id),
      employeeId: Number(row.employee_id),
      date: row.work_date,
      shiftId: row.his_shift == null ? null : Number(row.his_shift),
      missing: row.check_in_at == null ? 'in' : 'out',
    }));
}
