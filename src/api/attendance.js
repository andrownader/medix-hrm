import { IN_PEOPLE } from '../services/managers.js';
import { all, get, run, getSetting, companyTimezone, transaction } from '../db.js';
import { badRequest, conflict, forbidden, notFound } from '../http.js';
import { requirePerm, scopeFor } from './core.js';
import {
  approvalReasons,
  applyPermissionCover,
  computeMetrics,
  shiftWindow,
  distanceMeters,
  getShift,
  shiftOpenInDepartment,
  workingDays,
} from '../services/attendance.js';
import { closeApproval, openApproval } from '../services/approvals.js';
import { notRepresentative, refuseRepresentative } from '../services/representatives.js';
import { isHisDayOff, parseWeeklyOff, weeklyOff, worksOn } from '../services/weekly-off.js';
import { notifyEmployee } from '../services/notify.js';
import { consumeQrToken } from '../kiosk.js';
import { addDays, eachDate, isRealDate, minutesOfDay, rangeProblem, toDateString, zonedToUtc } from '../time.js';
import { openDays } from '../services/open-days.js';
import { priceAgain, runOf } from './draft-months.js';
import { departmentForShift } from '../payroll.js';
import { shiftForEmployee, shiftForRecord } from '../services/shift-times.js';

const DEFAULT_METHODS = ['gps', 'qr', 'wifi', 'web', 'fingerprint'];

export function currentEmployee(db, user) {
  if (!user?.employeeId) throw forbidden('هذا الحساب غير مرتبط بملف موظف');
  const employee = get(
    db,
    `SELECT e.*, d.name_ar AS department_ar, d.name_en AS department_en,
            b.name_ar AS branch_ar, b.name_en AS branch_en, b.latitude AS branch_lat,
            b.longitude AS branch_lng, b.geofence_radius_m, b.wifi_ssid
     FROM employees e
     JOIN departments d ON d.id = e.department_id
     JOIN branches b ON b.id = e.branch_id
     WHERE e.id = ?`,
    [user.employeeId],
  );
  if (!employee) throw notFound('ملف الموظف مش موجود');
  return employee;
}

function resolveShift(db, employee) {
  const shift = getShift(db, employee.shift_id);
  if (shift) return shiftForEmployee(db, shift, employee.id);
  const fallback = get(db, 'SELECT * FROM shifts WHERE is_active = 1 ORDER BY id LIMIT 1');
  if (!fallback) throw badRequest('لسه مفيش شفتات متسجلة. كلّم الموارد البشرية');
  return shiftForEmployee(db, fallback, employee.id);
}

/**
 * The shift a first punch of the day belongs to, for a person on more than one:
 * the one running now or starting within the hour, else the nearest start. With
 * one shift, or none, it is the assigned one.
 */
export function shiftForPunch(db, employee, now, tz) {
  const mine = all(
    db,
    `SELECT s.* FROM employee_shifts es JOIN shifts s ON s.id = es.shift_id
     WHERE es.employee_id = ? AND s.is_active = 1 ORDER BY es.is_primary DESC, s.id`,
    [employee.id],
  ).filter((shift) => shiftOpenInDepartment(db, employee.department_id, shift.id));
  if (mine.length < 2) return resolveShift(db, employee);
  const minute = minutesOfDay(now, tz);
  const ranked = mine.map((row) => {
    const shift = shiftForEmployee(db, row, employee.id);
    const window = shiftWindow(shift);
    const since = (minute - window.startMin + 1440) % 1440;
    const until = (window.startMin - minute + 1440) % 1440;
    return { shift, fits: since < window.endDelta || until <= 60, away: Math.min(since, until) };
  });
  const fitting = ranked.filter((row) => row.fits);
  return (fitting.length ? fitting : ranked).sort((a, b) => a.away - b.away)[0].shift;
}

/** The date a punch belongs to: yesterday, during the part of a night shift after midnight. */
function nightDate(shift, now, tz) {
  const today = toDateString(now, tz);
  const window = shiftWindow(shift);
  if (!window.crossesMidnight) return today;
  return minutesOfDay(now, tz) < window.startMin + window.endDelta - 1440 ? addDays(today, -1) : today;
}

/** Yesterday's night shift still waiting for its check-out, up to six hours after its end. */
function openNight(db, employee, now, tz) {
  const record = get(
    db,
    `SELECT * FROM attendance_records
     WHERE employee_id = ? AND work_date = ? AND check_in_at IS NOT NULL AND check_out_at IS NULL
       AND COALESCE(is_cancelled, 0) = 0
     ORDER BY check_in_at DESC LIMIT 1`,
    [employee.id, addDays(toDateString(now, tz), -1)],
  );
  if (!record) return null;
  const window = shiftWindow(shiftOfRecord(db, record, employee));
  if (!window.crossesMidnight) return null;
  return minutesOfDay(now, tz) <= window.startMin + window.endDelta - 1440 + 360 ? record : null;
}

/** The shift of a day already on record, with the times that day was judged by. */
function shiftOfRecord(db, record, employee) {
  const shift = getShift(db, record.shift_id);
  return shift ? shiftForRecord(db, shift, record) : shiftForRecord(db, resolveShift(db, employee), record);
}

export function serializeRecord(row) {
  if (!row) return null;
  return {
    id: row.id,
    employeeId: row.employee_id,
    workDate: row.work_date,
    // The department the day was worked in: the shift's own, else his.
    departmentId: row.department_id ?? null,
    shiftId: row.shift_id ?? null,
    checkInAt: row.check_in_at,
    checkOutAt: row.check_out_at,
    checkInMethod: row.check_in_method,
    checkOutMethod: row.check_out_method,
    workedMinutes: row.worked_minutes,
    lateMinutes: row.late_minutes,
    earlyDepartureMinutes: row.early_departure_minutes,
    overtimeMinutes: row.overtime_minutes,
    status: row.status,
    // A cancelled day keeps its status but stops counting, so the screen has to
    // be told, or it reads as a normal day that quietly never reaches payroll.
    isCancelled: Boolean(row.is_cancelled),
    cancelReason: row.cancel_reason || null,
    approvalStatus: row.approval_status,
    approvalRequestId: row.approval_request_id,
    isRemote: Boolean(row.is_remote),
    // On a public holiday: worked and took a day off instead of double pay.
    holidaySubstitute: Boolean(row.holiday_substitute),
    distanceMeters: row.check_in_distance_m,
    // The punch was taken outside the branch ring: either flagged in flag mode or
    // allowed because the owner cleared this person to punch from anywhere.
    outsideGeofence: Boolean(row.outside_geofence),
    notes: row.notes,
  };
}

function logEvent(db, ctx, { employee, kind, occurredAt, workDate, method, lat, lng, accuracy, distance, result, reason, recordId }) {
  run(
    db,
    `INSERT INTO attendance_events
       (employee_id, kind, occurred_at, work_date, method, latitude, longitude, accuracy_m, distance_m,
        branch_id, ip, user_agent, result, reason, attendance_record_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      employee.id, kind, occurredAt, workDate, method, lat ?? null, lng ?? null, accuracy ?? null,
      distance ?? null, employee.branch_id, ctx.ip, ctx.userAgent, result, reason ?? null, recordId ?? null,
    ],
  );
}

function validateMethod(db, method) {
  const methods = getSetting(db, 'attendance.methods', DEFAULT_METHODS);
  if (!methods.includes(method)) {
    throw badRequest(`طريقة التسجيل دي مقفولة من الإعدادات`, { allowed: methods });
  }
}

/**
 * GPS is a signal, never a gate. A fix inside the branch ring is "inside", a
 * fix outside it is flagged, and a fix that cannot be measured against anything
 * is "unavailable" so the record never looks verified when it was not. That
 * second case covers both a phone with no fix and a branch whose point was never
 * set: before, a fix with no branch point came out as "inside", which claimed
 * something the app had no way to know.
 */
export function geofenceFor(db, employee, body) {
  const lat = body.latitude != null ? Number(body.latitude) : null;
  const lng = body.longitude != null ? Number(body.longitude) : null;
  const hasFix = Number.isFinite(lat) && Number.isFinite(lng);
  const hasBranchPoint = employee.branch_lat != null && employee.branch_lng != null;
  const distance =
    hasFix && hasBranchPoint ? distanceMeters(lat, lng, employee.branch_lat, employee.branch_lng) : null;
  const radius = Number(employee.geofence_radius_m || 400);
  const outside = distance != null && distance > radius;
  const locationStatus = !hasFix || !hasBranchPoint ? 'unavailable' : outside ? 'outside' : 'inside';
  return { lat, lng, distance, radius, outside, locationStatus, hasFix, hasBranchPoint };
}

export function registerAttendanceRoutes(router) {
  /* ---------------------- today, for the signed-in employee ---------- */
  router.get('/api/attendance/today', (ctx) => {
    const employee = currentEmployee(ctx.db, ctx.user);
    refuseRepresentative(ctx.db, employee.id, 'attendance');
    const off = parseWeeklyOff(employee.weekly_off_days);
    const tz = companyTimezone(ctx.db);
    const today = toDateString(new Date(), tz);
    // Every record today, because a day can carry more than one shift. `record`
    // stays the one the card shows: the latest shift of the day.
    const todaysRecords = all(
      ctx.db,
      `SELECT ar.*, sh.code AS shift_code, sh.name_ar AS shift_name_ar, sh.name_en AS shift_name_en
       FROM attendance_records ar LEFT JOIN shifts sh ON sh.id = ar.shift_id
       WHERE ar.employee_id = ? AND ar.work_date = ? AND COALESCE(ar.is_cancelled, 0) = 0 ORDER BY ar.shift_id, ar.id`,
      [employee.id, today],
    );
    // A night still open from yesterday is the one to close, while it lasts.
    const record = todaysRecords.length
      ? todaysRecords[todaysRecords.length - 1]
      : openNight(ctx.db, employee, new Date(), tz);
    const shift = record ? shiftOfRecord(ctx.db, record, employee) : shiftForPunch(ctx.db, employee, new Date(), tz);
    return {
      date: today,
      records: todaysRecords.map((row) => ({
        ...serializeRecord(row),
        shiftId: row.shift_id,
        shiftAr: row.shift_name_ar,
        shiftEn: row.shift_name_en,
        shiftCode: row.shift_code,
      })),
      employee: {
        id: employee.id,
        nameAr: `${employee.first_name_ar} ${employee.last_name_ar}`,
        nameEn: `${employee.first_name_en} ${employee.last_name_en}`,
        branchAr: employee.branch_ar,
        branchEn: employee.branch_en,
      },
      shift: {
        id: shift.id,
        nameAr: shift.name_ar,
        nameEn: shift.name_en,
        start: shift.start_time,
        end: shift.end_time,
        graceMinutes: shift.grace_minutes,
        breakMinutes: shift.break_minutes,
      },
      workingDay: worksOn(off, today, workingDays(shift)),
      // His own fixed day off. He can still come in, and it is a normal day if he does.
      dayOff: Boolean(off) && !worksOn(off, today, []),
      record: serializeRecord(record),
      canCheckIn: !record?.check_in_at,
      canCheckOut: Boolean(record?.check_in_at) && !record?.check_out_at,
      geofence: {
        latitude: employee.branch_lat,
        longitude: employee.branch_lng,
        radiusMeters: employee.geofence_radius_m,
        enforcement: getSetting(ctx.db, 'attendance.geofence_enforcement', 'flag'),
      },
      methods: getSetting(ctx.db, 'attendance.methods', DEFAULT_METHODS),
    };
  });

  /* ------------------------------ check in --------------------------- */
  router.post('/api/attendance/check-in', async (ctx) => {
    refuseRepresentative(ctx.db, ctx.user.employeeId, 'attendance');
    requirePerm(ctx.user, 'attendance.check_self');
    const employee = currentEmployee(ctx.db, ctx.user);
    const body = await ctx.body();
    const method = String(body.method || 'web');
    validateMethod(ctx.db, method);

    const tz = companyTimezone(ctx.db);
    const now = new Date();
    const wanted = body.shift_id
      ? shiftForEmployee(ctx.db, getShift(ctx.db, Number(body.shift_id)), employee.id)
      : shiftForPunch(ctx.db, employee, now, tz);
    if (!wanted) throw badRequest('الشفت المطلوب مش موجود');
    // Someone late for a night shift arrives after midnight: the day is the one
    // the shift started on, or tomorrow's shift would find its day already taken.
    const today = nightDate(wanted, now, tz);
    // Which shift is this check-in for? A person can work two shifts in one
    // day, so an explicit shift wins. If he already has a record today he must
    // say which shift this is; a genuine second tap on the same shift is caught
    // below as an already-checked-in shift, not as a new record.
    const todaysAll = all(
      ctx.db,
      `SELECT id, shift_id, check_in_at, check_out_at, status, is_cancelled
       FROM attendance_records WHERE employee_id = ? AND work_date = ?`,
      [employee.id, today],
    );
    // A day HR cancelled is not a punch: it must not count as "already checked
    // in" nor make the next tap ask which shift. It is revived instead of
    // inserted, because a person has one row per day and shift.
    const todays = todaysAll.filter((row) => !Number(row.is_cancelled || 0));
    let shift = null;
    if (body.shift_id) {
      shift = wanted;
    } else if (todays.length) {
      const choices = all(
        ctx.db,
        'SELECT id, code, name_ar, name_en FROM shifts WHERE is_active = 1 ORDER BY start_time, id',
      );
      throw conflict('عندك سجل النهاردة بالفعل — اختار الشفت اللي بتبدأه', {
        needsShift: true,
        shifts: choices.map((row) => ({ id: row.id, code: row.code, nameAr: row.name_ar, nameEn: row.name_en })),
      });
    } else {
      shift = wanted;
    }
    // A shift the owner closed in this department accepts no attendance.
    if (!shiftOpenInDepartment(ctx.db, employee.department_id, shift.id)) {
      throw conflict('الشفت ده مقفول في قسمك، فمينفعش يتسجل عليه حضور', {
        shiftId: shift.id,
        shiftAr: shift.name_ar,
        closed: true,
      });
    }
    const existing = todaysAll.find((row) => Number(row.shift_id) === Number(shift.id));

    const existingLive = existing && !Number(existing.is_cancelled || 0);
    if (existingLive && existing.check_in_at) {
      logEvent(ctx.db, ctx, {
        employee, kind: 'check_in', occurredAt: now.toISOString(), workDate: today, method,
        result: 'rejected', reason: 'already_checked_in', recordId: existing.id,
      });
      throw conflict('سجلت حضورك في الشفت ده خلاص', {
        checkInAt: existing.check_in_at,
        shiftId: shift.id,
        shiftAr: shift.name_ar,
      });
    }
    if (existingLive && existing.status === 'on_leave') {
      throw conflict('انت في إجازة معتمدة النهارده');
    }

    // The double-tap window guards the SAME shift. A real second shift minutes
    // after the first is not a double tap, so it is allowed through.
    const duplicateWindow = Number(getSetting(ctx.db, 'attendance.duplicate_window_minutes', 2));
    const recent = get(
      ctx.db,
      `SELECT ae.id, ar.shift_id
       FROM attendance_events ae
       LEFT JOIN attendance_records ar ON ar.id = ae.attendance_record_id
       WHERE ae.employee_id = ? AND ae.kind = 'check_in' AND ae.result = 'accepted' AND ae.occurred_at >= ?
         -- A punch HR cancelled is not a double tap: the person is punching again
         -- because the first one was wrong.
         AND COALESCE(ar.is_cancelled, 0) = 0
       ORDER BY ae.occurred_at DESC LIMIT 1`,
      [employee.id, new Date(now.getTime() - duplicateWindow * 60000).toISOString()],
    );
    if (recent && Number(recent.shift_id) === Number(shift.id)) {
      throw conflict('حضورك لسه متسجل حالاً، استنى لحظة');
    }

    const geo = geofenceFor(ctx.db, employee, body);

    // The owner's decision: the ring is a gate now, not a signal. A punch from
    // outside it is refused, and so is a punch with no usable fix at all -
    // otherwise turning the location off would walk straight through the gate.
    // Nothing is recorded as attendance; the attempt itself is logged so the
    // record can say why the day has no punch. Someone whose phone genuinely
    // cannot get a fix is entered by HR through the manual record screen.
    const enforcement = getSetting(ctx.db, 'attendance.geofence_enforcement', 'flag');
    // A person the owner has cleared to punch from anywhere steps past the ring;
    // everyone else is still held to it. The record keeps where it was taken.
    const exemptFromRing = Number(employee.allow_any_location) === 1;
    if (enforcement === 'block' && !exemptFromRing) {
      if (!geo.hasFix || !geo.hasBranchPoint) {
        logEvent(ctx.db, ctx, {
          employee,
          kind: 'check_in',
          occurredAt: now.toISOString(),
          workDate: today,
          method,
          lat: geo.lat,
          lng: geo.lng,
          accuracy: body.accuracy,
          distance: geo.distance,
          result: 'rejected',
          reason: 'no_location',
        });
        throw badRequest(
          'محتاجين نعرف مكانك عشان نسجل الحضور. اسمح للمتصفح بالوصول للموقع، وشغل الـGPS، وحاول تاني. لو موبايلك مش قادر يحدد الموقع خلي مديرك أو الموارد البشرية يسجل حضورك يدوي.',
        );
      }
      if (geo.outside) {
        logEvent(ctx.db, ctx, {
          employee,
          kind: 'check_in',
          occurredAt: now.toISOString(),
          workDate: today,
          method,
          lat: geo.lat,
          lng: geo.lng,
          accuracy: body.accuracy,
          distance: geo.distance,
          result: 'rejected',
          reason: 'out_of_geofence',
        });
        throw conflict(
          `إنت بعيد عن ${employee.branch_ar} ${Math.round(geo.distance)} متر والمسموح ${geo.radius} متر. لازم تكون جوه النطاق عشان تسجل حضورك.`,
          { distanceMeters: Math.round(geo.distance), radiusMeters: geo.radius },
        );
      }
    }

    // A QR check-in has to come from a live token issued to a device at this branch.
    let qrTokenId = null;
    let kioskDeviceId = null;
    if (method === 'qr') {
      const token = String(body.qr_token || '').trim();
      if (!token) throw badRequest('الكود مش واصل. صوّره تاني');
      const consumed = consumeQrToken(ctx.db, token, employee);
      if (consumed.error === 'expired') throw badRequest('الكود ده انتهى. صوّر الكود الظاهر دلوقتي');
      if (consumed.error === 'used') throw badRequest('الكود ده اتستخدم قبل كده. صوّر الكود الظاهر دلوقتي');
      if (consumed.error === 'branch') throw badRequest('الكود ده بتاع فرع تاني');
      if (consumed.error) throw badRequest('الكود ده مش معروف');
      qrTokenId = consumed.token.id;
      kioskDeviceId = consumed.token.kiosk_device_id;
    }

    // An approved permission for today covers the lateness it was asked for, so
    // a late arrival he approved is neither flagged nor deducted.
    const rawMetrics = computeMetrics({ shift, workDate: today, checkInAt: now.toISOString(), checkOutAt: null, timeZone: tz });
    const { metrics } = applyPermissionCover(ctx.db, employee.id, today, rawMetrics, shift.id);
    const notes =
      geo.locationStatus === 'unavailable'
        ? 'location unavailable at check-in'
        : geo.outside
          ? `check-in ${geo.distance}m from branch (limit ${geo.radius}m)`
          : null;

    let recordId;
    if (existing) {
      run(
        ctx.db,
        `UPDATE attendance_records
         SET check_out_at = NULL, check_out_method = NULL,
             check_in_at = ?, check_in_method = ?, check_in_lat = ?, check_in_lng = ?, check_in_accuracy_m = ?,
             check_in_distance_m = ?, shift_id = ?, late_minutes = ?, worked_minutes = 0,
             early_departure_minutes = 0, overtime_minutes = 0, status = ?, approval_status = 'auto_approved',
             notes = ?, location_status = ?, qr_token_id = ?, kiosk_device_id = ?, outside_geofence = ?,
             is_cancelled = 0, cancel_reason = NULL, shift_start = ?, shift_end = ?, updated_at = ?
         WHERE id = ?`,
        [
          now.toISOString(), method, geo.lat, geo.lng, body.accuracy ?? null, geo.distance, shift.id,
          metrics.lateMinutes, metrics.status, notes, geo.locationStatus, qrTokenId, kioskDeviceId,
          geo.outside ? 1 : 0, shift.start_time, shift.end_time, now.toISOString(), existing.id,
        ],
      );
      recordId = existing.id;
    } else {
      const inserted = run(
        ctx.db,
        `INSERT INTO attendance_records
           (employee_id, work_date, shift_id, department_id, check_in_at, check_in_method, check_in_lat, check_in_lng,
            check_in_accuracy_m, check_in_distance_m, branch_id, is_remote, worked_minutes, late_minutes,
            status, approval_status, notes, location_status, qr_token_id, kiosk_device_id, outside_geofence,
            shift_start, shift_end)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, 'auto_approved', ?, ?, ?, ?, ?, ?, ?)`,
        [
          employee.id, today, shift.id, departmentForShift(ctx.db, employee, shift.id),
          now.toISOString(), method, geo.lat, geo.lng, body.accuracy ?? null,
          geo.distance, employee.branch_id, geo.locationStatus === 'unavailable' ? 1 : 0,
          metrics.lateMinutes, metrics.status, notes, geo.locationStatus, qrTokenId, kioskDeviceId,
          geo.outside ? 1 : 0, shift.start_time, shift.end_time,
        ],
      );
      recordId = inserted.lastInsertRowid;
    }

    logEvent(ctx.db, ctx, {
      employee, kind: 'check_in', occurredAt: now.toISOString(), workDate: today, method,
      lat: geo.lat, lng: geo.lng, accuracy: body.accuracy, distance: geo.distance,
      result: 'accepted', reason: geo.outside && exemptFromRing ? 'outside_allowed' : null, recordId,
    });

    const record = get(ctx.db, 'SELECT * FROM attendance_records WHERE id = ?', [recordId]);
    // A punch taken under the owner's clearance is not an exception to approve.
    const approval = maybeOpenApproval(ctx, employee, record, {
      outOfGeofence: geo.outside && !exemptFromRing,
    });

    notifyEmployee(ctx.db, employee.id, {
      type: metrics.lateMinutes > 0 ? 'late_arrival' : 'check_in',
      titleAr: metrics.lateMinutes > 0 ? 'تم تسجيل حضورك متأخراً' : 'تم تسجيل حضورك',
      titleEn: metrics.lateMinutes > 0 ? 'You checked in late' : 'Checked in successfully',
      bodyAr: [
        metrics.lateMinutes > 0 ? `التأخير ${metrics.lateMinutes} دقيقة` : `وقت الحضور ${shift.start_time}`,
        approval.status === 'pending' ? 'واليوم في انتظار موافقة مديرك' : null,
      ].filter(Boolean).join('، '),
      bodyEn: [
        metrics.lateMinutes > 0 ? `${metrics.lateMinutes} minutes late` : `Shift starts at ${shift.start_time}`,
        approval.status === 'pending' ? 'and the day waits for your manager' : null,
      ].filter(Boolean).join(', '),
      link: '#/attendance/me',
    });

    return {
      record: serializeRecord(get(ctx.db, 'SELECT * FROM attendance_records WHERE id = ?', [recordId])),
      employeeName: `${employee.first_name_ar} ${employee.last_name_ar}`,
      employeeCode: employee.employee_code,
      shiftName: shift.name_ar,
      lateMinutes: metrics.lateMinutes,
      outsideGeofence: geo.outside,
      distanceMeters: geo.distance,
      locationStatus: geo.locationStatus,
      method,
      approval,
    };
  });

  /* ----------------------------- check out --------------------------- */
  router.post('/api/attendance/check-out', async (ctx) => {
    refuseRepresentative(ctx.db, ctx.user.employeeId, 'attendance');
    requirePerm(ctx.user, 'attendance.check_self');
    const employee = currentEmployee(ctx.db, ctx.user);
    const body = await ctx.body();
    const method = String(body.method || 'web');
    validateMethod(ctx.db, method);

    const tz = companyTimezone(ctx.db);
    const now = new Date();
    const today = toDateString(now, tz);
    // The record to close: the shift named, or the latest one still open, so a
    // two-shift day closes the shift he is actually finishing.
    let record = body.shift_id
      ? get(
          ctx.db,
          'SELECT * FROM attendance_records WHERE employee_id = ? AND work_date = ? AND shift_id = ?',
          [employee.id, today, Number(body.shift_id)],
        )
      : get(
          ctx.db,
          `SELECT * FROM attendance_records
           WHERE employee_id = ? AND work_date = ? AND check_in_at IS NOT NULL AND check_out_at IS NULL
             AND COALESCE(is_cancelled, 0) = 0
           ORDER BY check_in_at DESC LIMIT 1`,
          [employee.id, today],
        );
    // A shift that crosses midnight is checked out on the NEXT calendar day, so
    // the open record can belong to yesterday. Look there before refusing.
    let nightRecord = record;
    if (!nightRecord?.check_in_at) {
      const yesterday = addDays(today, -1);
      const candidate = get(
        ctx.db,
        `SELECT * FROM attendance_records
         WHERE employee_id = ? AND work_date = ? AND check_in_at IS NOT NULL AND check_out_at IS NULL
           AND COALESCE(is_cancelled, 0) = 0
         ORDER BY check_in_at DESC LIMIT 1`,
        [employee.id, yesterday],
      );
      if (candidate) {
        const candidateShift = shiftOfRecord(ctx.db, candidate, employee);
        if (shiftWindow(candidateShift).crossesMidnight) nightRecord = candidate;
      }
    }
    if (nightRecord && nightRecord !== record) {
      record = nightRecord;
    }
    if (record && Number(record.is_cancelled || 0) === 1) {
      // The day was cancelled: there is nothing open to close.
      record = null;
    }
    if (!record?.check_in_at) {
      logEvent(ctx.db, ctx, {
        employee, kind: 'check_out', occurredAt: now.toISOString(), workDate: today, method,
        result: 'rejected', reason: 'no_check_in',
      });
      throw conflict('سجل حضورك الأول وبعدين الانصراف');
    }
    if (record.check_out_at) {
      throw conflict('سجلت انصرافك النهارده خلاص', { checkOutAt: record.check_out_at });
    }

    const shift = shiftOfRecord(ctx.db, record, employee);
    const geo = geofenceFor(ctx.db, employee, body);
    // The same gate as check-in. The owner's decision: a punch is only a punch at
    // the branch, in both directions. The manual path stays open on purpose - a
    // day left open because the phone died is closed by HR, not by a bypass here.
    const enforcement = getSetting(ctx.db, 'attendance.geofence_enforcement', 'flag');
    const exemptFromRing = Number(employee.allow_any_location) === 1;
    if (enforcement === 'block' && !exemptFromRing) {
      if (!geo.hasFix || !geo.hasBranchPoint) {
        logEvent(ctx.db, ctx, {
          employee,
          kind: 'check_out',
          occurredAt: now.toISOString(),
          workDate: today,
          method,
          lat: geo.lat,
          lng: geo.lng,
          accuracy: body.accuracy,
          distance: geo.distance,
          result: 'rejected',
          reason: 'no_location',
        });
        throw badRequest(
          'محتاجين نعرف مكانك عشان نسجل الانصراف. اسمح للمتصفح بالوصول للموقع، وشغل الـGPS، وحاول تاني. لو موبايلك مش قادر يحدد الموقع، اطلب من مديرك أو الموارد البشرية يقفلوا اليوم يدوي.',
        );
      }
      if (geo.outside) {
        logEvent(ctx.db, ctx, {
          employee,
          kind: 'check_out',
          occurredAt: now.toISOString(),
          workDate: today,
          method,
          lat: geo.lat,
          lng: geo.lng,
          accuracy: body.accuracy,
          distance: geo.distance,
          result: 'rejected',
          reason: 'out_of_geofence',
        });
        throw conflict(
          `إنت بعيد عن ${employee.branch_ar} ${Math.round(geo.distance)} متر والمسموح ${geo.radius} متر. لازم تكون جوه النطاق عشان تسجل انصرافك. قرب من الفرع وحاول تاني، ولو مش قادر، مديرك أو الموارد البشرية بيقفلوا اليوم يدوي.`,
          { distanceMeters: Math.round(geo.distance), radiusMeters: geo.radius },
        );
      }
    }
    const rawMetrics = computeMetrics({
      shift,
      workDate: record.work_date,
      checkInAt: record.check_in_at,
      checkOutAt: now.toISOString(),
      timeZone: tz,
    });
    const { metrics } = applyPermissionCover(ctx.db, employee.id, record.work_date, rawMetrics, record.shift_id);

    run(
      ctx.db,
      `UPDATE attendance_records
       SET check_out_at = ?, check_out_method = ?, worked_minutes = ?, late_minutes = ?,
           early_departure_minutes = ?, overtime_minutes = ?, status = ?, updated_at = ?,
           outside_geofence = CASE WHEN ? = 1 THEN 1 ELSE outside_geofence END
       WHERE id = ?`,
      [
        now.toISOString(), method, metrics.workedMinutes, metrics.lateMinutes,
        metrics.earlyDepartureMinutes, metrics.overtimeMinutes, metrics.status, now.toISOString(),
        geo.outside ? 1 : 0, record.id,
      ],
    );

    logEvent(ctx.db, ctx, {
      employee, kind: 'check_out', occurredAt: now.toISOString(), workDate: today, method,
      lat: geo.lat, lng: geo.lng, accuracy: body.accuracy, distance: geo.distance,
      result: 'accepted', reason: geo.outside && exemptFromRing ? 'outside_allowed' : null, recordId: record.id,
    });

    const updated = get(ctx.db, 'SELECT * FROM attendance_records WHERE id = ?', [record.id]);
    const approval =
      updated.approval_status === 'pending'
        ? { id: updated.approval_request_id, status: 'pending', reasons: ['existing'] }
        : maybeOpenApproval(ctx, employee, updated, { outOfGeofence: geo.outside && !exemptFromRing });

    notifyEmployee(ctx.db, employee.id, {
      type: 'check_out',
      titleAr: 'تم تسجيل انصرافك',
      titleEn: 'Checked out successfully',
      bodyAr: `إجمالي ساعات العمل ${(metrics.workedMinutes / 60).toFixed(1)}`,
      bodyEn: `Total worked hours ${(metrics.workedMinutes / 60).toFixed(1)}`,
      link: '#/attendance/me',
    });

    return {
      record: serializeRecord(get(ctx.db, 'SELECT * FROM attendance_records WHERE id = ?', [record.id])),
      metrics,
      approval,
    };
  });

  /* ------------------------------- list ------------------------------ */
  router.get('/api/attendance', (ctx) => {
    const scope = scopeFor(ctx.db, ctx.user);
    if (scope.selfOnly) requirePerm(ctx.user, 'attendance.view_self');
    else if (scope.people) requirePerm(ctx.user, 'attendance.view_department');
    else requirePerm(ctx.user, 'attendance.view_all');

    const from = ctx.query.get('from') || defaultRangeStart(ctx.db);
    const to = ctx.query.get('to') || toDateString(new Date(), companyTimezone(ctx.db));
    const attendanceRange = rangeProblem(from, to);
    if (attendanceRange) throw badRequest(attendanceRange);
    const page = Math.max(1, Number(ctx.query.get('page') || 1));
    const pageSize = Math.min(200, Math.max(5, Number(ctx.query.get('pageSize') || 25)));

    const filters = ['ar.work_date BETWEEN ? AND ?'];
    const params = [from, to];

    if (scope.selfOnly) {
      filters.push('ar.employee_id = ?');
      params.push(scope.employeeId);
    } else if (scope.people) {
      filters.push(`e.id ${IN_PEOPLE}`);
      params.push(scope.people);
    }
    const employeeId = ctx.query.get('employee_id');
    const departmentId = ctx.query.get('department_id');
    const branchId = ctx.query.get('branch_id');
    const shiftId = ctx.query.get('shift_id');
    const status = ctx.query.get('status');
    const approvalStatus = ctx.query.get('approval_status');
    const search = ctx.query.get('search');
    if (employeeId) {
      filters.push('ar.employee_id = ?');
      params.push(Number(employeeId));
    }
    if (departmentId) {
      filters.push('e.department_id = ?');
      params.push(Number(departmentId));
    }
    if (branchId) {
      filters.push('e.branch_id = ?');
      params.push(Number(branchId));
    }
    if (shiftId) {
      // Shift is a real dimension: an employee may work more than one shift.
      filters.push('EXISTS (SELECT 1 FROM employee_shifts es WHERE es.employee_id = e.id AND es.shift_id = ?)');
      params.push(Number(shiftId));
    }
    if (status) {
      filters.push('ar.status = ?');
      params.push(status);
    }
    if (approvalStatus) {
      filters.push('ar.approval_status = ?');
      params.push(approvalStatus);
    }
    if (search) {
      filters.push(
        `(instr(lower(e.first_name_ar), lower(?)) > 0 OR instr(lower(e.last_name_ar), lower(?)) > 0
          OR instr(lower(e.first_name_en), lower(?)) > 0 OR instr(lower(e.last_name_en), lower(?)) > 0
          OR instr(lower(e.employee_code), lower(?)) > 0)`,
      );
      params.push(search, search, search, search, search);
    }

    const where = filters.join(' AND ');
    const total = get(
      ctx.db,
      `SELECT COUNT(*) AS c FROM attendance_records ar JOIN employees e ON e.id = ar.employee_id WHERE ${where}`,
      params,
    );
    const rows = all(
      ctx.db,
      `SELECT ar.*, e.employee_code, e.first_name_ar, e.last_name_ar, e.first_name_en, e.last_name_en,
              d.name_ar AS department_ar, d.name_en AS department_en, b.name_ar AS branch_ar, b.name_en AS branch_en,
              sh.name_ar AS shift_ar, sh.name_en AS shift_en
       FROM attendance_records ar
       JOIN employees e ON e.id = ar.employee_id
       JOIN departments d ON d.id = e.department_id
       JOIN branches b ON b.id = e.branch_id
       LEFT JOIN shifts sh ON sh.id = COALESCE(ar.shift_id, e.shift_id)
       WHERE ${where}
       ORDER BY ar.work_date DESC, ar.check_in_at DESC NULLS LAST, e.employee_code
       LIMIT ? OFFSET ?`,
      [...params, pageSize, (page - 1) * pageSize],
    );

    const summary = get(
      ctx.db,
      `SELECT COUNT(*) AS records,
              SUM(CASE WHEN ar.status IN ('present','late','remote') THEN 1 ELSE 0 END) AS present,
              SUM(CASE WHEN ar.status = 'late' THEN 1 ELSE 0 END) AS late,
              SUM(CASE WHEN ar.status = 'absent'
                        AND ar.work_date NOT IN (
                          SELECT h.holiday_date FROM holidays h
                          WHERE h.scope = 'all' OR h.scope = COALESCE(e.religion, '')
                        )
                        THEN 1 ELSE 0 END) AS absent,
              SUM(CASE WHEN ar.status = 'on_leave' THEN 1 ELSE 0 END) AS on_leave,
              SUM(ar.late_minutes) AS late_minutes,
              SUM(ar.overtime_minutes) AS overtime_minutes,
              SUM(ar.worked_minutes) AS worked_minutes
       FROM attendance_records ar JOIN employees e ON e.id = ar.employee_id WHERE ${where}`,
      params,
    );

    // One person's own list: his fixed days off that nobody wrote anything on, so the
    // screen shows them as his day off and not as a hole.
    const one = scope.selfOnly ? Number(scope.employeeId) : Number(employeeId) || null;
    const maySee = scope.selfOnly || scope.all || scope.peopleIds?.includes(one);
    const off = one && maySee && !status && !approvalStatus ? weeklyOff(ctx.db, one) : null;
    const noted = new Set(off ? all(ctx.db, 'SELECT work_date FROM attendance_records WHERE employee_id = ? AND work_date BETWEEN ? AND ?', [one, from, to]).map((row) => row.work_date) : []);

    return {
      from,
      to,
      page,
      pageSize,
      daysOff: off ? [...eachDate(from, to)].filter((date) => !worksOn(off, date, []) && !noted.has(date)) : [],
      total: Number(total?.c || 0),
      summary: {
        records: Number(summary?.records || 0),
        present: Number(summary?.present || 0),
        late: Number(summary?.late || 0),
        absent: Number(summary?.absent || 0),
        onLeave: Number(summary?.on_leave || 0),
        lateMinutes: Number(summary?.late_minutes || 0),
        overtimeMinutes: Number(summary?.overtime_minutes || 0),
        workedHours: Math.round((Number(summary?.worked_minutes || 0) / 60) * 10) / 10,
      },
      rows: rows.map((row) => ({
        ...serializeRecord(row),
        employeeCode: row.employee_code,
        nameAr: `${row.first_name_ar} ${row.last_name_ar}`,
        nameEn: `${row.first_name_en} ${row.last_name_en}`,
        departmentAr: row.department_ar,
        departmentEn: row.department_en,
        shiftId: row.shift_id,
        shiftAr: row.shift_ar,
        shiftEn: row.shift_en,
        branchAr: row.branch_ar,
        branchEn: row.branch_en,
      })),
    };
  });

  /* ---------------------------- one record --------------------------- */
  router.get('/api/attendance/:id', (ctx) => {
    const record = get(ctx.db, 'SELECT * FROM attendance_records WHERE id = ?', [Number(ctx.params.id)]);
    if (!record) throw notFound('يوم الحضور ده مش موجود');
    const employee = get(ctx.db, 'SELECT * FROM employees WHERE id = ?', [record.employee_id]);
    const scope = scopeFor(ctx.db, ctx.user);
    const own = ctx.user.employeeId === record.employee_id;
    if (!own && !scope.all && !scope.peopleIds?.includes(Number(record.employee_id))) throw forbidden();
    return {
      record: serializeRecord(record),
      employee: {
        id: employee.id,
        code: employee.employee_code,
        nameAr: `${employee.first_name_ar} ${employee.last_name_ar}`,
        nameEn: `${employee.first_name_en} ${employee.last_name_en}`,
      },
      events: all(ctx.db, 'SELECT * FROM attendance_events WHERE attendance_record_id = ? ORDER BY occurred_at', [
        record.id,
      ]),
      corrections: all(
        ctx.db,
        'SELECT * FROM attendance_corrections WHERE attendance_record_id = ? ORDER BY created_at DESC',
        [record.id],
      ),
    };
  });

  /* --------------------------- HR correction ------------------------- */
  /**
   * The days an admin has to fix: one punch of two, or a day with neither. Cancelled
   * days are not in this list because they are decided, and a shift still running is
   * not missing anything yet. The `unpaid` ones come first: they are not paid until
   * somebody completes them. It starts with last month, whose days are the ones that
   * matter while its pay is being prepared.
   */
  router.get('/api/attendance-missing', (ctx) => {
    requirePerm(ctx.user, 'attendance.manage');
    const tz = companyTimezone(ctx.db);
    const today = toDateString(new Date(), tz);
    const from = ctx.query.get('from') || `${addDays(`${today.slice(0, 7)}-01`, -1).slice(0, 7)}-01`;
    const to = ctx.query.get('to') || today;
    const missingRange = rangeProblem(from, to);
    if (missingRange) throw badRequest(missingRange);
    const open = new Set(openDays(ctx.db, { from, to }).map((day) => day.recordId));
    const closed = new Set(
      all(ctx.db, "SELECT period_year, period_month FROM payroll_runs WHERE status IN ('approved', 'paid')").map((row) => `${row.period_year}-${String(row.period_month).padStart(2, '0')}`),
    );
    const rows = all(
      ctx.db,
      `SELECT ar.id, ar.work_date, ar.status, ar.check_in_at, ar.check_out_at, ar.is_cancelled,
              e.id AS employee_id, e.employee_code, e.first_name_ar, e.last_name_ar,
              e.first_name_en, e.last_name_en, d.name_ar AS department_ar, d.name_en AS department_en
       FROM attendance_records ar
       JOIN employees e ON e.id = ar.employee_id
       LEFT JOIN departments d ON d.id = e.department_id
       WHERE ar.work_date BETWEEN ? AND ?
         AND COALESCE(ar.is_cancelled, 0) = 0
         AND (ar.check_in_at IS NULL OR ar.check_out_at IS NULL)
         AND (ar.status NOT IN ('on_leave', 'holiday') OR ar.id IN (SELECT value FROM json_each(?)))
         -- Nobody is called absent on his fixed day off. One he came in on and left open still waits.
         AND NOT (ar.status = 'absent' AND ar.check_in_at IS NULL AND ar.check_out_at IS NULL AND ${isHisDayOff('ar.work_date')})
         AND ${notRepresentative()}
       ORDER BY ar.work_date DESC, e.employee_code`,
      [from, to, JSON.stringify([...open])],
    );
    const decided = (row) => ['remote', 'business_trip'].includes(row.status);
    const isOpen = (row) => open.has(Number(row.id));
    const shown = rows
      .filter((row) => isOpen(row) || !(row.check_in_at || row.check_out_at) || decided(row))
      .sort((a, b) => isOpen(b) - isOpen(a));
    return {
      from,
      to,
      // Not paid as they stand, in a month whose pay is still open.
      unpaid: shown.filter((row) => isOpen(row) && !closed.has(row.work_date.slice(0, 7))).length,
      items: shown.map((row) => ({
        id: row.id,
        employeeId: row.employee_id,
        employeeCode: row.employee_code,
        nameAr: `${row.first_name_ar} ${row.last_name_ar}`,
        nameEn: `${row.first_name_en} ${row.last_name_en}`,
        departmentAr: row.department_ar,
        departmentEn: row.department_en,
        workDate: row.work_date,
        status: row.status,
        checkInAt: row.check_in_at,
        checkOutAt: row.check_out_at,
        missing: !row.check_in_at ? 'in' : 'out',
        unpaid: isOpen(row),
        // Its month is approved, so nothing written here changes its pay.
        monthClosed: closed.has(row.work_date.slice(0, 7)),
      })),
    };
  });

  /** Cancelling a day removes it from pay and from absence, with a reason kept. */
  router.post('/api/attendance/:id/cancel', async (ctx) => {
    requirePerm(ctx.user, 'attendance.manage');
    const body = await ctx.body();
    const reason = String(body.reason || '').trim();
    if (reason.length < 5) throw badRequest('اكتب سبب إلغاء اليوم (5 حروف على الأقل)');
    const record = get(ctx.db, 'SELECT * FROM attendance_records WHERE id = ?', [Number(ctx.params.id)]);
    if (!record) throw notFound('يوم الحضور ده مش موجود');
    notOwnDay(ctx.user, record.employee_id);
    const before = { ...record };
    run(
      ctx.db,
      // The day is cancelled by its flag, not by its status: the status column
      // has a fixed list and keeps what actually happened that day, while every
      // count and every payroll line already skips a cancelled record.
      `UPDATE attendance_records SET is_cancelled = 1, cancel_reason = ?, updated_at = ?
       WHERE id = ?`,
      [reason, new Date().toISOString(), record.id],
    );
    const after = get(ctx.db, 'SELECT * FROM attendance_records WHERE id = ?', [record.id]);
    run(
      ctx.db,
      `INSERT INTO attendance_corrections (attendance_record_id, corrected_by_user_id, reason, before_json, after_json)
       VALUES (?, ?, ?, ?, ?)`,
      [record.id, ctx.user.id, `cancelled: ${reason}`, JSON.stringify(before), JSON.stringify(after)],
    );
    run(
      ctx.db,
      `INSERT INTO audit_logs (company_id, actor_user_id, action, entity_type, entity_id, before_json, after_json, ip)
       VALUES (?, ?, 'attendance.cancel', 'attendance_record', ?, ?, ?, ?)`,
      [ctx.user.companyId, ctx.user.id, String(record.id), JSON.stringify(before), JSON.stringify(after), ctx.ip],
    );
    if (before.approval_status === 'pending') {
      closeApproval(ctx.db, record.approval_request_id, { user: ctx.user, status: 'cancelled', comment: `اليوم اتلغى: ${reason}` });
    }
    priceDayAgain(ctx, before, after);
    return { record: serializeRecord(after) };
  });

  router.post('/api/attendance/:id/correct', async (ctx) => {
    requirePerm(ctx.user, 'attendance.manage');
    const body = await ctx.body();
    const reason = String(body.reason || '').trim();
    if (reason.length < 5) throw badRequest('اكتب سبب التصحيح (5 حروف على الأقل)');
    const record = get(ctx.db, 'SELECT * FROM attendance_records WHERE id = ?', [Number(ctx.params.id)]);
    if (!record) throw notFound('يوم الحضور ده مش موجود');
    notOwnDay(ctx.user, record.employee_id);
    const after = correctDay(ctx, record, body, reason);
    priceDayAgain(ctx, record, after);
    return { record: serializeRecord(after), correction: { reason } };
  });

  /* --------------------- HR manual record entry ---------------------- */
  router.post('/api/attendance/records', async (ctx) => {
    requirePerm(ctx.user, 'attendance.manage');
    const body = await ctx.body();
    const employeeId = Number(body.employee_id);
    const workDate = String(body.work_date || '');
    if (!employeeId || !isRealDate(workDate)) {
      throw badRequest('اختار الموظف والتاريخ');
    }
    // A forgotten punch is written with its times, and then it says why.
    const punched = Boolean(body.check_in_time || body.check_out_time);
    const reason = String(body.reason || '').trim();
    notOwnDay(ctx.user, employeeId);
    if (punched && !body.check_in_time) throw badRequest('اكتب وقت الحضور', { field: 'check_in_time' });
    if (punched && reason.length < 5) throw badRequest('اكتب السبب (٥ حروف على الأقل)', { field: 'reason' });
    const employee = get(ctx.db, 'SELECT * FROM employees WHERE id = ?', [employeeId]);
    if (!employee) throw notFound('الموظف غير موجود');
    refuseRepresentative(ctx.db, employeeId, 'attendance');
    // One record per day per shift: a second shift on the same date is allowed,
    // a duplicate of the same shift is not.
    const shiftId = body.shift_id ? Number(body.shift_id) : employee.shift_id;
    if (!shiftOpenInDepartment(ctx.db, employee.department_id, shiftId)) {
      throw conflict('الشفت ده مقفول في قسم الموظف، فمينفعش يتسجل عليه حضور', {
        shiftId,
        closed: true,
      });
    }
    const existing = get(
      ctx.db,
      'SELECT id FROM attendance_records WHERE employee_id = ? AND work_date = ? AND shift_id IS ?',
      [employeeId, workDate, shiftId],
    );
    if (existing) throw conflict('اليوم ده متسجل قبل كده على نفس الشفت. صححه من سجلات الحضور', { recordId: existing.id });

    const status = body.status || (punched ? 'present' : 'on_leave');
    // The day and its times are written together, or neither is.
    const written = transaction(ctx.db, () => {
      const inserted = run(
        ctx.db,
        `INSERT INTO attendance_records (employee_id, work_date, shift_id, department_id, branch_id, status, approval_status, notes)
         VALUES (?, ?, ?, ?, ?, ?, 'auto_approved', ?)`,
        [
          employeeId, workDate, shiftId, departmentForShift(ctx.db, employee, shiftId),
          employee.branch_id, status, body.notes || null,
        ],
      );
      const record = get(ctx.db, 'SELECT * FROM attendance_records WHERE id = ?', [inserted.lastInsertRowid]);
      run(
        ctx.db,
        `INSERT INTO audit_logs (company_id, actor_user_id, action, entity_type, entity_id, after_json, ip)
         VALUES (?, ?, 'attendance.add', 'attendance_record', ?, ?, ?)`,
        [ctx.user.companyId, ctx.user.id, String(record.id), JSON.stringify({ employeeId, workDate, shiftId, status, reason: reason || null }), ctx.ip],
      );
      return punched ? correctDay(ctx, record, body, reason) : record;
    });
    priceDayAgain(ctx, null, written);
    return { record: serializeRecord(written) };
  });
}

/* -------------------------------------------------------------------- */
/* helpers                                                              */
/* -------------------------------------------------------------------- */

/** Whoever corrects days corrects other people's: his own is for another HR account or the system manager. */
function notOwnDay(user, employeeId) {
  if (user.employeeId && Number(employeeId) === Number(user.employeeId)) {
    throw forbidden('مينفعش تعدل يومك بنفسك، خلي حد تاني من الموارد البشرية أو مدير النظام يعدله');
  }
}

/** What a day's pay is worked out from. */
const PAID_BY = ['check_in_at', 'check_out_at', 'worked_minutes', 'late_minutes', 'early_departure_minutes', 'overtime_minutes', 'status', 'is_cancelled', 'holiday_substitute', 'shift_start', 'shift_end'];

/**
 * A day HR wrote, completed or cancelled is in the pay at once: a month still being
 * prepared is priced again, and comes back to finance when the owner already had it.
 * An approved month stays as it is, and so does any month whose day did not change.
 */
function priceDayAgain(ctx, before, after) {
  if (before && PAID_BY.every((key) => (before[key] ?? null) === (after[key] ?? null))) return;
  const [year, month] = after.work_date.split('-');
  const employee = get(ctx.db, 'SELECT employee_code FROM employees WHERE id = ?', [after.employee_id]);
  transaction(ctx.db, () =>
    priceAgain(ctx, runOf(ctx.db, year, month), {
      reason: 'attendance-day',
      whyAr: `يوم ${after.work_date} للموظف ${employee.employee_code} اتعدل في الحضور`,
      whyEn: `The attendance of ${employee.employee_code} on ${after.work_date} was changed`,
    }));
}

/** Writes one day over again as HR gives it, with the reason, the audit entry and a word to the employee. */
function correctDay(ctx, record, body, reason) {
  const { db } = ctx;
  const employee = get(db, 'SELECT * FROM employees WHERE id = ?', [record.employee_id]);
  // A day keeps the times it was punched on. HR can ask for today's instead,
  // for a day judged before the person's hours were set right.
  const shift = shiftOfRecord(
    db,
    body.use_current_times ? { ...record, shift_start: null, shift_end: null } : record,
    employee,
  );
  const tz = companyTimezone(db);

  const before = { ...record };
  const checkInAt =
    body.check_in_time === undefined
      ? record.check_in_at
      : body.check_in_time
        ? zonedToUtc(record.work_date, toMinutes(body.check_in_time), tz)
        : null;
  let checkOutAt =
    body.check_out_time === undefined
      ? record.check_out_at
      : body.check_out_time
        ? zonedToUtc(record.work_date, toMinutes(body.check_out_time), tz)
        : null;

  // A night shift (23:00-06:00) checks out on the next calendar day. The clock
  // time alone looks "before" the check-in, so the date moves, not the time.
  if (checkInAt && checkOutAt && new Date(checkOutAt) <= new Date(checkInAt) && body.check_out_time) {
    if (shiftWindow(shift).crossesMidnight) {
      checkOutAt = zonedToUtc(addDays(record.work_date, 1), toMinutes(body.check_out_time), tz);
    }
  }
  if (checkInAt && checkOutAt && new Date(checkOutAt) <= new Date(checkInAt)) {
    throw badRequest('وقت الانصراف لازم يكون بعد وقت الحضور');
  }

  const rawMetrics = checkInAt
    ? computeMetrics({ shift, workDate: record.work_date, checkInAt, checkOutAt, timeZone: tz })
    : { lateMinutes: 0, earlyDepartureMinutes: 0, workedMinutes: 0, overtimeMinutes: 0, status: body.status || 'absent' };
  // A correction is a punch like any other: an approved permission for the day
  // covers its lateness here too, so a day entered by hand and a day punched by
  // the employee cannot disagree about what lateness means.
  const { metrics } = applyPermissionCover(db, record.employee_id, record.work_date, rawMetrics, record.shift_id);

  // A day with a check-in is no absence, and late or not is what the clock says:
  // the form sends the old status back with the new time. The rest is HR's word.
  const status = checkInAt && ['present', 'late', 'early_departure', 'absent', undefined, null, ''].includes(body.status)
    ? metrics.status
    : body.status || metrics.status;

  run(
    db,
    `UPDATE attendance_records
     SET check_in_at = ?, check_out_at = ?, worked_minutes = ?, late_minutes = ?, early_departure_minutes = ?,
         overtime_minutes = ?, status = ?, notes = ?, approval_status = 'auto_approved',
         holiday_substitute = ?, shift_start = ?, shift_end = ?, updated_at = ?
     WHERE id = ?`,
    [
      checkInAt, checkOutAt, metrics.workedMinutes, metrics.lateMinutes, metrics.earlyDepartureMinutes,
      metrics.overtimeMinutes, status, `HR correction: ${reason}`,
      body.holiday_substitute ? 1 : 0, shift.start_time, shift.end_time,
      new Date().toISOString(), record.id,
    ],
  );

  const after = get(db, 'SELECT * FROM attendance_records WHERE id = ?', [record.id]);
  run(
    db,
    `INSERT INTO attendance_corrections (attendance_record_id, corrected_by_user_id, reason, before_json, after_json)
     VALUES (?, ?, ?, ?, ?)`,
    [record.id, ctx.user.id, reason, JSON.stringify(before), JSON.stringify(after)],
  );
  run(
    db,
    `INSERT INTO audit_logs (company_id, actor_user_id, action, entity_type, entity_id, before_json, after_json, ip)
     VALUES (?, ?, 'attendance.correct', 'attendance_record', ?, ?, ?, ?)`,
    [ctx.user.companyId, ctx.user.id, String(record.id), JSON.stringify(before), JSON.stringify(after), ctx.ip],
  );
  // The day is settled here, so nobody is asked about it any more.
  if (before.approval_status === 'pending') {
    closeApproval(db, record.approval_request_id, { user: ctx.user, status: 'approved', comment: `اليوم اتصحح: ${reason}` });
  }
  notifyEmployee(db, employee.id, {
    type: 'attendance_corrected',
    titleAr: 'تم تعديل سجل حضورك',
    titleEn: 'Your attendance record was corrected',
    bodyAr: reason,
    bodyEn: reason,
    link: '#/attendance/me',
  });
  return after;
}

function toMinutes(value) {
  const [h, m] = String(value).split(':').map(Number);
  if (Number.isNaN(h)) throw badRequest('اكتب الوقت بالساعة والدقيقة');
  return h * 60 + (m || 0);
}

function defaultRangeStart(db) {
  const today = toDateString(new Date(), companyTimezone(db));
  return `${today.slice(0, 7)}-01`;
}

function maybeOpenApproval(ctx, employee, record, { outOfGeofence }) {
  const reasons = approvalReasons(ctx.db, { ...record, out_of_geofence: outOfGeofence });
  if (reasons.length === 0) {
    if (record.approval_status === 'auto_approved' || record.approval_status === 'not_required') {
      return { id: null, status: record.approval_status, reasons: [] };
    }
    return { id: record.approval_request_id, status: record.approval_status, reasons: [] };
  }
  const approvalId = openApproval(ctx.db, {
    companyId: ctx.user.companyId,
    requestType: 'attendance',
    requestId: record.id,
    requester: employee,
    context: { shiftId: record.shift_id },
    titleAr: `سجل حضور ${employee.first_name_ar} ${employee.last_name_ar} - ${record.work_date} (${reasonLabelsAr(reasons)})`,
    titleEn: `Attendance ${employee.first_name_en} ${employee.last_name_en} - ${record.work_date} (${reasons.join(', ')})`,
  });
  run(ctx.db, "UPDATE attendance_records SET approval_status = 'pending', approval_request_id = ? WHERE id = ?", [
    approvalId,
    record.id,
  ]);
  return { id: approvalId, status: 'pending', reasons };
}

function reasonLabelsAr(reasons) {
  const map = {
    late: 'تأخير',
    early_departure: 'انصراف مبكر',
    overtime: 'عمل إضافي',
    out_of_geofence: 'خارج نطاق الفرع',
    all_checkins: 'كل الحضور',
  };
  return reasons.map((r) => map[r] || r).join('، ');
}
