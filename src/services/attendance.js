import { all, get, getSetting, run, companyTimezone } from '../db.js';
import { DEFAULT_APPROVAL_FLAGS } from '../defaults.js';
import { shiftForRecord } from './shift-times.js';
import {
  addDays,
  localParts,
  minutesBetween,
  minutesOfDay,
  parseHm,
  toDateString,
  weekdayOf,
  zonedToUtc,
} from '../time.js';

/** Great-circle distance in metres. */
export function distanceMeters(lat1, lon1, lat2, lon2) {
  if ([lat1, lon1, lat2, lon2].some((v) => v === null || v === undefined || Number.isNaN(Number(v)))) {
    return null;
  }
  const R = 6371000;
  const toRad = (deg) => (Number(deg) * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return Math.round(2 * R * Math.asin(Math.sqrt(a)));
}

export function getShift(db, shiftId) {
  if (!shiftId) return null;
  return get(db, 'SELECT * FROM shifts WHERE id = ?', [shiftId]);
}

export function workingDays(shift) {
  try {
    const parsed = JSON.parse(shift?.working_days || '[0,1,2,3,4]');
    return Array.isArray(parsed) ? parsed.map(Number) : [0, 1, 2, 3, 4];
  } catch {
    return [0, 1, 2, 3, 4];
  }
}

export function isWorkingDay(shift, dateString) {
  return workingDays(shift).includes(weekdayOf(dateString));
}

export function isHoliday(db, companyId, dateString) {
  const row = get(
    db,
    'SELECT id FROM holidays WHERE company_id = ? AND holiday_date = ? LIMIT 1',
    [companyId, dateString],
  );
  return Boolean(row);
}

/** Shift geometry in minutes relative to the shift start. */
export function shiftWindow(shift) {
  const startMin = parseHm(shift.start_time);
  const endMinRaw = parseHm(shift.end_time);
  const crossesMidnight = endMinRaw <= startMin;
  const endDelta = (crossesMidnight ? endMinRaw + 1440 : endMinRaw) - startMin;
  const breakMinutes = Number(shift.break_minutes || 0);
  return {
    startMin,
    endDelta,
    crossesMidnight,
    breakMinutes,
    scheduledMinutes: Math.max(0, endDelta - breakMinutes),
    graceMinutes: Number(shift.grace_minutes || 0),
    overtimeThreshold: Number(shift.overtime_after_minutes || 0),
    flexibleWindow: shift.is_flexible ? Number(shift.flexible_window_minutes || 0) : 0,
  };
}

/** How long before a shift a punch is still an early arrival for it. */
const EARLY_ARRIVAL_MS = 2 * 60 * 60 * 1000;

/** The moment the shift of a day starts, as an instant: a punch belongs to the start nearest to it. */
function shiftStart({ geo, workDate, checkInAt, timeZone }) {
  const baseDate = workDate || toDateString(new Date(checkInAt), timeZone);
  let shiftDate = baseDate;
  if (checkInAt) {
    // A shift that crosses midnight may have started the evening before; a shift that
    // starts just after midnight may be punched just before it.
    const away = (date) => new Date(checkInAt).getTime() - new Date(zonedToUtc(date, geo.startMin, timeZone)).getTime();
    if (geo.crossesMidnight) {
      const before = addDays(baseDate, -1);
      if (Math.abs(away(before)) < Math.abs(away(baseDate))) shiftDate = before;
    }
    const next = addDays(baseDate, 1);
    if (away(next) < 0 && away(next) >= -EARLY_ARRIVAL_MS && away(baseDate) > 0) shiftDate = next;
  }
  return new Date(zonedToUtc(shiftDate, geo.startMin, timeZone));
}

/** The moment the shift of a day is over. */
export function shiftEnd({ shift, workDate, checkInAt = null, timeZone }) {
  const geo = shiftWindow(shift);
  return new Date(shiftStart({ geo, workDate, checkInAt, timeZone }).getTime() + geo.endDelta * 60000);
}

/**
 * Computes lateness, early departure, worked time and overtime for one record.
 *
 * The comparison is done between instants, not clock times: the shift start for
 * a given work date is resolved to a real UTC instant in the company timezone.
 * That removes the ambiguity of "22:00 shift, check-in after midnight" without
 * any +/-12h fudging.
 *
 * Pure function: no database access, so it is unit-testable.
 */
export function computeMetrics({ shift, workDate, checkInAt, checkOutAt, timeZone }) {
  const geo = shiftWindow(shift);
  const result = {
    lateMinutes: 0,
    earlyDepartureMinutes: 0,
    workedMinutes: 0,
    overtimeMinutes: 0,
    status: 'present',
    scheduledMinutes: geo.scheduledMinutes,
    shiftStartMin: geo.startMin,
    crossesMidnight: geo.crossesMidnight,
  };
  if (!checkInAt) return result;

  const startInstant = shiftStart({ geo, workDate, checkInAt, timeZone }).getTime();
  const inDelta = (new Date(checkInAt).getTime() - startInstant) / 60000;
  const allowedLate = geo.graceMinutes + geo.flexibleWindow;
  result.lateMinutes = Math.max(0, Math.round(inDelta - allowedLate));

  if (checkOutAt) {
    const outDelta = (new Date(checkOutAt).getTime() - startInstant) / 60000;
    result.earlyDepartureMinutes = Math.max(0, Math.round(geo.endDelta - outDelta));
    const gross = minutesBetween(checkInAt, checkOutAt);
    result.workedMinutes = Math.max(0, gross - geo.breakMinutes);
    const rawOvertime = Math.max(0, result.workedMinutes - geo.scheduledMinutes);
    result.overtimeMinutes = rawOvertime >= geo.overtimeThreshold ? rawOvertime : 0;
  }

  if (result.lateMinutes > 0) result.status = 'late';
  else if (result.earlyDepartureMinutes > 0) result.status = 'early_departure';
  else result.status = 'present';

  return result;
}

/** Reasons this record needs a manager decision, given company policy. */
export function approvalReasons(db, record) {
  const mode = getSetting(db, 'attendance.approval_mode', 'exceptions');
  if (mode === 'none') return [];
  const flags = getSetting(db, 'attendance.approval_flags', DEFAULT_APPROVAL_FLAGS);
  const reasons = [];
  if (mode === 'all') reasons.push('all_checkins');
  if (flags.includes('late') && Number(record.late_minutes) > 0) reasons.push('late');
  if (flags.includes('early_departure') && Number(record.early_departure_minutes) > 0)
    reasons.push('early_departure');
  if (flags.includes('overtime') && Number(record.overtime_minutes) > 0) reasons.push('overtime');
  if (flags.includes('out_of_geofence') && record.out_of_geofence) reasons.push('out_of_geofence');
  return reasons;
}

export function todayFor(db, date = new Date()) {
  return toDateString(date, companyTimezone(db));
}

export { addDays, weekdayOf };

/**
 * An approved permission covers the lateness it was asked for.
 *
 * The owner's rule: a late arrival he has approved is not lateness, so it must
 * not be counted and must not cost a deduction. The permission's own minutes
 * are the cover; it can never turn recorded lateness into more than it was.
 * `early_departure` permissions cover the end of the day, not the start, so they
 * are not counted here.
 */
const LATE_COVERING_KINDS = ['late_arrival', 'hourly', 'work_from_home', 'business_mission', 'external_work'];
/** Permits for the day itself: with no times written they cover all of it. */
const WHOLE_DAY_KINDS = ['work_from_home', 'business_mission', 'external_work'];

export function permissionCoverForLate(db, employeeId, workDate, lateMinutes, shiftId = null) {
  const late = Number(lateMinutes || 0);
  if (!(late > 0)) return 0;
  // A permission covers the day and the shift it names, never another shift.
  // A permission raised without a shift covers the day it names.
  const shift = shiftId == null ? null : Number(shiftId);
  const rows = all(
    db,
    `SELECT kind, minutes, covered_minutes, start_time, end_time FROM permission_requests
     WHERE employee_id = ? AND request_date = ? AND status = 'approved'
       AND kind IN (${LATE_COVERING_KINDS.map(() => '?').join(',')})
       AND (shift_id IS NULL OR ? IS NULL OR shift_id = ?)`,
    [Number(employeeId), String(workDate), ...LATE_COVERING_KINDS, shift, shift],
  );
  let covered = 0;
  for (const row of rows) {
    const paid = Number(row.covered_minutes);
    if (Number.isFinite(paid) && paid >= 0 && row.covered_minutes != null) {
      covered += paid;
      continue;
    }
    const declared = Number(row.minutes);
    if (Number.isFinite(declared) && declared > 0) {
      covered += declared;
      continue;
    }
    const start = parseHm(row.start_time);
    const end = parseHm(row.end_time);
    if (start != null && end != null && end > start) covered += end - start;
    else if (WHOLE_DAY_KINDS.includes(row.kind) && !row.start_time && !row.end_time) return late;
  }
  return Math.min(late, covered);
}

/** Applies the cover to a metrics object, so the record and the payslip agree. */
export function applyPermissionCover(db, employeeId, workDate, metrics, shiftId = null) {
  const covered = permissionCoverForLate(db, employeeId, workDate, metrics.lateMinutes, shiftId);
  if (!covered) return { covered: 0, metrics };
  const lateMinutes = Math.max(0, Number(metrics.lateMinutes) - covered);
  const status = lateMinutes > 0 ? 'late' : Number(metrics.earlyDepartureMinutes) > 0 ? 'early_departure' : 'present';
  return { covered, metrics: { ...metrics, lateMinutes, status } };
}

/**
 * Works the lateness of a day out again from its punches and the permits approved
 * for it now. Signing a permit only ever takes lateness off; when HR takes a permit
 * back (`mayRise`), what it covered comes back too.
 */
export function refreshLateness(db, employeeId, workDate, { mayRise = false } = {}) {
  const records = all(
    db,
    `SELECT * FROM attendance_records
     WHERE employee_id = ? AND work_date = ? AND check_in_at IS NOT NULL AND COALESCE(is_cancelled, 0) = 0`,
    [Number(employeeId), String(workDate)],
  );
  for (const record of records) {
    const shift = getShift(db, record.shift_id) || get(db, 'SELECT * FROM shifts WHERE is_active = 1 ORDER BY id LIMIT 1');
    if (!shift) continue;
    const punched = computeMetrics({
      shift: shiftForRecord(db, shift, record),
      workDate: record.work_date,
      checkInAt: record.check_in_at,
      checkOutAt: record.check_out_at,
      timeZone: companyTimezone(db),
    });
    const { metrics } = applyPermissionCover(db, record.employee_id, record.work_date, punched, record.shift_id);
    const had = Number(record.late_minutes || 0);
    if (metrics.lateMinutes === had || (metrics.lateMinutes > had && !mayRise)) continue;
    // A status somebody chose by hand, such as a business trip, stays.
    const status = ['present', 'late', 'early_departure'].includes(record.status) ? metrics.status : record.status;
    run(db, 'UPDATE attendance_records SET late_minutes = ?, status = ?, updated_at = ? WHERE id = ?', [
      metrics.lateMinutes, status, new Date().toISOString(), record.id,
    ]);
  }
}

/**
 * Whether a shift is open in a department. The owner opens and closes shifts per
 * department; a closed shift accepts no attendance there. A department with no
 * row for the shift is treated as open, so an older record never blocks anyone.
 */
export function shiftOpenInDepartment(db, departmentId, shiftId) {
  if (!departmentId || !shiftId) return true;
  const row = get(db, 'SELECT is_open FROM department_shifts WHERE department_id = ? AND shift_id = ?', [
    departmentId,
    shiftId,
  ]);
  return row ? Number(row.is_open) === 1 : true;
}
