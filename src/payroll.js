import { scopeMatches } from './holiday-scope.js';
import { companyTimezone } from './db.js';
import { computeMetrics, permissionCoverForLate } from './services/attendance.js';
import { shiftForRecord, shiftTimesFor } from './services/shift-times.js';
import { PAY_RULES, loadPayRules, payRuleOn } from './services/pay-rules.js';
import { openDays } from './services/open-days.js';

/**
 * Payroll formula.
 *
 * The per-shift rate is the price of ONE shift, and pay is that rate multiplied
 * by the shifts attended. What an hour late, an hour gone early, an hour of
 * overtime and a day absent cost or pay are numbers the owner, the system manager
 * and the finance manager change on a screen (services/pay-rules.js): each day of
 * work is priced by the number in force on that day, and every line keeps the
 * numbers it was priced with in its snapshot.
 *
 * With `FORMULA_CONFIRMED` false a run could be prepared and snapshotted, but no
 * amount would be written and no run approved.
 */

export const FORMULA_VERSION = 'pay-rules-v5';
export const FORMULA_CONFIRMED = true;

/** Approved leave is paid exactly like an attended shift, unless the day is charged to pay. */
export const LEAVE_COUNTS_AS_PAID = true;

/** A shift with no times is taken as eight hours. */
export const SHIFT_HOURS = 8;

export const PENDING_QUESTIONS = [];

/** Pay basis per employee: chemists are per shift, administrators are not. */
export const PAY_BASES = ['per_shift', 'monthly', 'hourly'];

/**
 * A monthly record is the same shift rate times this many days. The monthly
 * figure is derived, never stored, so one rate stays the single source of truth.
 */
export const MONTHLY_DAYS = 30;

const money = (value) => Math.round(Number(value || 0) * 100) / 100;


/** The counts behind one employee's month, as the snapshot records them. */
export function shiftCountsFor(db, employeeId, from, to) {
  // A day the admin cancelled is not scheduled, not absent and not paid.
  const live = "COALESCE(is_cancelled, 0) = 0";
  const scheduled = db
    .prepare(`SELECT COUNT(*) AS c FROM attendance_records WHERE employee_id = ? AND work_date BETWEEN ? AND ? AND ${live}`)
    .get(employeeId, from, to);
  const attended = db
    .prepare(
      `SELECT COUNT(*) AS c FROM attendance_records
       WHERE employee_id = ? AND work_date BETWEEN ? AND ?
         AND ${live}
         AND (check_in_at IS NOT NULL OR status IN ('present','late','remote','business_trip'))`,
    )
    .get(employeeId, from, to);
  const onLeave = db
    .prepare(
      `SELECT COUNT(*) AS c FROM attendance_records
       WHERE employee_id = ? AND work_date BETWEEN ? AND ? AND status = 'on_leave' AND ${live}`,
    )
    .get(employeeId, from, to);
  // A public holiday is not an absence: the day is closed for the people whose
  // holiday it is, so it costs nothing for them - and stays a working day for
  // everybody else.
  const religionRow = db.prepare('SELECT religion FROM employees WHERE id = ?').get(employeeId);
  const absent = db
    .prepare(
      `SELECT COUNT(*) AS c FROM attendance_records
       WHERE employee_id = ? AND work_date BETWEEN ? AND ? AND status = 'absent' AND ${live}
         AND work_date NOT IN (
           SELECT holiday_date FROM holidays WHERE (scope = 'all' OR scope = COALESCE(?, ''))
         )`,
    )
    .get(employeeId, from, to, religionRow?.religion || null);
  const late = db
    .prepare(
      `SELECT COALESCE(SUM(late_minutes), 0) AS c FROM attendance_records
       WHERE employee_id = ? AND work_date BETWEEN ? AND ? AND ${live}`,
    )
    .get(employeeId, from, to);
  // Early departure counts only on days without an approved permission for it.
  const early = db
    .prepare(
      `SELECT COALESCE(SUM(ar.early_departure_minutes), 0) AS c
       FROM attendance_records ar
       WHERE ar.employee_id = ? AND ar.work_date BETWEEN ? AND ? AND COALESCE(ar.is_cancelled, 0) = 0
         AND NOT EXISTS (
           SELECT 1 FROM permission_requests pr
           WHERE pr.employee_id = ar.employee_id AND pr.request_date = ar.work_date
             AND pr.kind = 'early_departure' AND pr.status = 'approved'
         )`,
    )
    .get(employeeId, from, to);
  const overtime = db
    .prepare(
      `SELECT COALESCE(SUM(overtime_minutes), 0) AS c FROM attendance_records
       WHERE employee_id = ? AND work_date BETWEEN ? AND ? AND ${live}`,
    )
    .get(employeeId, from, to);
  return {
    scheduled: Number(scheduled?.c || 0),
    attended: Number(attended?.c || 0),
    onLeave: Number(onLeave?.c || 0),
    absent: Number(absent?.c || 0),
    lateMinutes: Number(late?.c || 0),
    overtimeMinutes: Number(overtime?.c || 0),
    earlyDepartureMinutes: Number(early?.c || 0),
  };
}


/**
 * How many hours a shift actually lasts, from its own start to its own end,
 * across midnight. The hourly price divides by THIS, never by a fixed eight:
 * 09:00-16:00 is seven hours, 23:00-06:00 is seven hours across midnight.
 * The break is not subtracted: the shift price buys the shift, as before, when
 * an eight-hour shift with a one-hour break divided by eight.
 */
export function shiftLengthHours(shift) {
  const parse = (value) => {
    const match = String(value || '').match(/^(\d{1,2}):(\d{2})/);
    if (!match) return null;
    return Number(match[1]) * 60 + Number(match[2]);
  };
  const start = parse(shift?.start_time);
  const end = parse(shift?.end_time);
  if (start == null || end == null) return SHIFT_HOURS;
  const span = (end <= start ? end + 1440 : end) - start;
  if (!(span > 0)) return SHIFT_HOURS;
  return span / 60;
}

/** The length in hours of each shift, keyed by shift id. */
export function shiftHoursById(db) {
  const rows = db.prepare('SELECT id, start_time, end_time, break_minutes FROM shifts').all();
  const map = new Map();
  for (const row of rows) map.set(Number(row.id), shiftLengthHours(row));
  return map;
}

/**
 * The price of one shift for one employee, per shift.
 *
 * The owner's model: each shift has its own price for each person, and a person
 * can work more than one shift in a month, so pay is priced day by day from the
 * shift that day actually carried. employees.shift_rate stays as the legacy
 * single price and is only ever used for the employee's assigned shift.
 */
export function shiftRatesFor(db, employeeId) {
  const rows = db
    .prepare('SELECT shift_id, rate FROM employee_shift_rates WHERE employee_id = ?')
    .all(employeeId);
  const map = new Map();
  for (const row of rows) {
    if (row.rate != null) map.set(Number(row.shift_id), Number(row.rate));
  }
  return map;
}

/** The shift the employee is assigned to, when a day does not override it. */
export function assignedShiftId(db, employee) {
  // The list of shifts he works says which one is the main; the shift on the
  // record speaks only for a person with no list.
  const primary = db
    .prepare('SELECT shift_id FROM employee_shifts WHERE employee_id = ? ORDER BY is_primary DESC, shift_id LIMIT 1')
    .get(employee.id);
  if (primary) return Number(primary.shift_id);
  return employee.shift_id ? Number(employee.shift_id) : null;
}

/** How long the employee's own shift lasts: his own hours on it when he has any. */
export function assignedShiftHours(db, employee) {
  const shiftId = assignedShiftId(db, employee);
  const own = shiftTimesFor(db, employee.id).get(shiftId);
  if (own) return shiftLengthHours({ start_time: own.startTime, end_time: own.endTime });
  return shiftHoursById(db).get(shiftId) || SHIFT_HOURS;
}

/**
 * The department each of the employee's shifts is worked in.
 *
 * A person can work shift A in one department and shift B in another, so the
 * department hangs off the shift next to its price; a shift with none has no
 * entry and falls back to the employee's own department.
 */
export function shiftDepartmentsFor(db, employeeId) {
  const rows = db
    .prepare('SELECT shift_id, department_id FROM employee_shift_rates WHERE employee_id = ?')
    .all(employeeId);
  const map = new Map();
  for (const row of rows) {
    if (row.department_id != null) map.set(Number(row.shift_id), Number(row.department_id));
  }
  return map;
}

/** The department a shift-day is worked in: the shift's own, else the employee's. */
export function departmentForShift(db, employee, shiftId) {
  if (shiftId != null) {
    const row = db
      .prepare('SELECT department_id FROM employee_shift_rates WHERE employee_id = ? AND shift_id = ?')
      .get(employee.id, Number(shiftId));
    if (row?.department_id != null) return Number(row.department_id);
  }
  return employee.department_id != null ? Number(employee.department_id) : null;
}

/**
 * Writes the department of one shift for one employee.
 *
 * The department lives on the shift's price row, so a shift with no price yet
 * has no department to keep: the screen saves the two together.
 */
export function setShiftDepartment(db, employeeId, shiftId, departmentId) {
  if (!shiftId) return;
  const value = departmentId == null || departmentId === '' ? null : Number(departmentId);
  db.prepare(
    "UPDATE employee_shift_rates SET department_id = ?, updated_at = datetime('now') WHERE employee_id = ? AND shift_id = ?",
  ).run(value, employeeId, Number(shiftId));
}

/** Writes a price for one employee and one shift. One table, every path. */
export function setShiftRate(db, employeeId, shiftId, rate) {
  if (!shiftId) return;
  if (rate == null || !Number.isFinite(Number(rate))) {
    db.prepare('DELETE FROM employee_shift_rates WHERE employee_id = ? AND shift_id = ?').run(employeeId, shiftId);
    return;
  }
  db.prepare(
    `INSERT INTO employee_shift_rates (employee_id, shift_id, rate, updated_at)
     VALUES (?, ?, ?, datetime('now'))
     ON CONFLICT(employee_id, shift_id) DO UPDATE SET rate = excluded.rate, updated_at = datetime('now')`,
  ).run(employeeId, shiftId, Number(rate));
}

/** The days of approved leave and what each is charged to: free, balance or pay. */
function leaveCharges(db, employeeId, from, to) {
  return db
    .prepare(
      `SELECT d.work_date, d.shift_id, d.charge FROM leave_request_days d
       JOIN leave_requests r ON r.id = d.leave_request_id
       WHERE d.employee_id = ? AND d.work_date BETWEEN ? AND ? AND r.status = 'approved'`,
    )
    .all(employeeId, from, to);
}

/** The values a rule had during a period, in order: `since` is the day a change counted from. */
function rulesDuring(rules, key, from, to) {
  const changes = [...new Set(rules.filter((rule) => rule.key === key).map((rule) => rule.effective_from))]
    .filter((date) => date > from && date <= to)
    .sort();
  const values = [{ value: payRuleOn(rules, key, from), since: null }];
  for (const date of changes) {
    const value = payRuleOn(rules, key, date);
    if (value !== values.at(-1).value) values.push({ value, since: date });
  }
  return values;
}

/**
 * Every attendance day of the month with the price of the shift it carried.
 * A day with no price for its shift is reported as missing, never priced from
 * another shift and never guessed.
 */
export function dayPricing(db, employee, from, to, options = {}) {
  // Paid for his work and not for his time: no day of his is read, so none is ever
  // absent, late, early, overtime or a holiday worked.
  const outside = Boolean(Number(employee.outside_attendance || 0));
  // Read once for a whole run and passed in; a single calculation reads its own.
  const rules = options.rules || loadPayRules(db);
  const inForce = Object.fromEntries(PAY_RULES.map((rule) => [rule.key, rulesDuring(rules, rule.key, from, to)]));
  const ruleFor = (key, date) => inForce[key].findLast((rule) => rule.since == null || rule.since <= date);
  // What each rule cost or paid, apart for each value it had, so a month with two
  // values explains both.
  const ruleUse = Object.fromEntries(PAY_RULES.map((rule) => [rule.key, new Map()]));
  const applyRule = (key, date, { quantity, price }) => {
    const rule = ruleFor(key, date);
    const amount = quantity * price * rule.value;
    const used = ruleUse[key].get(rule) || { quantity: 0, amount: 0, prices: new Set() };
    used.quantity += quantity;
    used.amount += amount;
    used.prices.add(Math.round(price * 100) / 100);
    ruleUse[key].set(rule, used);
    return amount;
  };
  const charges = outside ? [] : leaveCharges(db, employee.id, from, to);
  const chargeOn = (date, shiftId) =>
    charges.find((row) => row.work_date === date && (row.shift_id == null || Number(row.shift_id) === Number(shiftId)))?.charge ?? null;
  // A monthly employee's plain present day costs nothing to price: only a late
  // arrival, overtime, an early departure or an absence needs the shift's price.
  const needsRateForEveryDay = (options.payBasis || employee.pay_basis || 'per_shift') !== 'monthly';
  const rates = shiftRatesFor(db, employee.id);
  const shiftDepartments = shiftDepartmentsFor(db, employee.id);
  const fallbackDepartment = employee.department_id != null ? Number(employee.department_id) : null;
  const hours = shiftHoursById(db);
  // His own hours on a shift set the hour's price: the shift price buys the
  // hours he works, not the hours of the shift he shares.
  for (const [shiftId, times] of shiftTimesFor(db, employee.id)) {
    hours.set(shiftId, shiftLengthHours({ start_time: times.startTime, end_time: times.endTime }));
  }
  const assigned = outside ? null : assignedShiftId(db, employee);
  // Only the shifts the employee is actually on can carry a price. Unticking a
  // shift keeps its stored price but stops it counting, so payroll follows.
  const members = new Set(
    db.prepare('SELECT shift_id FROM employee_shifts WHERE employee_id = ?').all(employee.id)
      .map((row) => Number(row.shift_id)),
  );
  const legacy = employee.shift_rate != null ? Number(employee.shift_rate) : null;
  // A salary prices a day too: over thirty, as for a holiday or unpaid leave. Somebody
  // paid by the month has no shift price to type, so without it one late morning of
  // his would hold back everybody's month.
  const salaryDay = !outside && !needsRateForEveryDay && Number(employee.monthly_salary) > 0
    ? { rate: Number(employee.monthly_salary) / MONTHLY_DAYS, source: 'salary' }
    : null;
  const rateFor = (shiftId) => {
    if (salaryDay && !(shiftPrice(shiftId).rate > 0)) return salaryDay;
    return shiftPrice(shiftId);
  };
  const shiftPrice = (shiftId) => {
    if (shiftId != null && members.size && !members.has(Number(shiftId))) {
      return { rate: null, source: 'not-a-member' };
    }
    if (shiftId != null && rates.has(Number(shiftId))) return { rate: rates.get(Number(shiftId)), source: 'shift' };
    if (legacy != null && shiftId != null && Number(shiftId) === Number(assigned)) {
      return { rate: legacy, source: 'legacy' };
    }
    return { rate: null, source: 'none' };
  };

  const shiftRows = new Map(db.prepare('SELECT * FROM shifts').all().map((row) => [Number(row.id), row]));
  const timeZone = companyTimezone(db);
  const lateAfterPermission = (row, shiftId) => {
    const shift = shiftRows.get(Number(shiftId));
    if (!row.check_in_at || !shift || !(Number(row.late_minutes) > 0)) return Infinity;
    const { lateMinutes } = computeMetrics({
      shift: shiftForRecord(db, shift, { ...row, employee_id: employee.id }),
      workDate: row.work_date,
      checkInAt: row.check_in_at,
      checkOutAt: null,
      timeZone,
    });
    const covered = permissionCoverForLate(db, employee.id, row.work_date, lateMinutes, shiftId);
    return covered ? lateMinutes - covered : Infinity;
  };

  const rows = outside ? [] : db
    .prepare(
      `SELECT ar.id, ar.work_date, ar.shift_id, ar.status, ar.late_minutes, ar.overtime_minutes,
              ar.early_departure_minutes, ar.worked_minutes, ar.check_in_at, ar.is_cancelled, ar.holiday_substitute,
              ar.shift_start, ar.shift_end,
              CASE WHEN EXISTS (
                SELECT 1 FROM permission_requests pr
                WHERE pr.employee_id = ar.employee_id AND pr.request_date = ar.work_date
                  AND pr.kind = 'early_departure' AND pr.status = 'approved'
              ) THEN 1 ELSE 0 END AS early_covered
       FROM attendance_records ar
       WHERE ar.employee_id = ? AND ar.work_date BETWEEN ? AND ?
       ORDER BY ar.work_date`,
    )
    .all(employee.id, from, to);

  // A public holiday is a closed day for its own people: it is not scheduled, not
  // absent, not paid - except that the ones marked «all» close the day for
  // everyone, and a religious holiday only closes it for that religion.
  // The caller may pass a partial record, so the religion is read from the row
  // itself: the calendar is only as right as this one field.
  const religion =
    employee.religion ??
    db.prepare('SELECT religion FROM employees WHERE id = ?').get(employee.id)?.religion ??
    null;
  const holidayDates = new Set(
    outside ? [] : db
      .prepare('SELECT holiday_date, scope FROM holidays WHERE holiday_date BETWEEN ? AND ?')
      .all(from, to)
      .filter((row) => scopeMatches(row.scope, religion))
      .map((row) => row.holiday_date),
  );

  const days = [];
  const missing = [];
  const byShift = new Map();
  const counts = {
    scheduled: 0, attended: 0, onLeave: 0, absent: 0,
    lateMinutes: 0, overtimeMinutes: 0, earlyDepartureMinutes: 0,
    // The hourly basis is paid from these: minutes actually worked, summed from
    // the punch pair the attendance engine already measured.
    workedMinutes: 0,
    holidayExtraMinutes: 0,
    // Days of leave charged to pay: not paid, and not an absence.
    unpaidLeave: 0,
    // Days with one punch of their two: neither, until somebody completes them.
    openDays: 0,
    openWageDays: 0,
  };
  const open = new Map((outside ? [] : openDays(db, { from, to, employeeId: employee.id, now: options.now })).map((day) => [day.recordId, day]));
  // Days no leave can take from: he came in after all, or the day was cancelled.
  const settled = new Set();
  const settle = (row, shiftId) => settled.add(`${row.work_date}|${shiftId}`).add(`${row.work_date}|`);

  for (const row of rows) {
    if (Number(row.is_cancelled || 0) === 1) {
      settle(row, row.shift_id ?? assigned);
      continue;
    }
    if (open.has(Number(row.id))) {
      // He did come in, so no leave charged to pay takes the same day again.
      settle(row, row.shift_id ?? assigned);
      const day = open.get(Number(row.id));
      Object.assign(day, { holiday: holidayDates.has(row.work_date), rate: rateFor(day.shiftId).rate });
      if (day.holiday) continue;
      counts.scheduled += 1;
      counts.openDays += 1;
      continue;
    }
    if (holidayDates.has(row.work_date)) {
      // By the hour, the hours of a holiday are paid as worked and once more, as
      // the shift is for the others, unless a day off is taken instead.
      if (row.check_in_at != null) {
        const minutes = Math.max(0, Number(row.worked_minutes || 0));
        counts.workedMinutes += minutes;
        if (Number(row.holiday_substitute || 0) !== 1) counts.holidayExtraMinutes += minutes;
      }
      continue;
    }
    counts.scheduled += 1;
    const shiftId = row.shift_id != null ? Number(row.shift_id) : assigned;
    const priced = rateFor(shiftId);
    const attended =
      row.check_in_at != null || ['present', 'late', 'remote', 'business_trip'].includes(row.status);
    // A day of approved leave is never an absence, whatever the record says.
    const charge = attended ? null : chargeOn(row.work_date, shiftId);
    const unpaidLeave = charge === 'pay';
    const onLeave = !attended && !unpaidLeave && (row.status === 'on_leave' || charge != null);
    const absent = row.status === 'absent' && charge == null;
    // An approved permission is not lateness. The record may already carry what is
    // left after one, or not yet, so the lateness is worked out from the punch and
    // the permission comes off it once. The record is never made worse.
    const lateMinutes = Math.min(Math.max(0, Number(row.late_minutes || 0)), lateAfterPermission(row, shiftId));
    const overtimeMinutes = Number(row.overtime_minutes || 0);
    if (attended) counts.workedMinutes += Math.max(0, Number(row.worked_minutes || 0));
    const earlyMinutes = Number(row.early_covered || 0) === 1 ? 0 : Number(row.early_departure_minutes || 0);
    if (attended) {
      counts.attended += 1;
      settle(row, shiftId);
    }
    if (onLeave) counts.onLeave += 1;
    if (absent) counts.absent += 1;
    counts.lateMinutes += lateMinutes;
    counts.overtimeMinutes += overtimeMinutes;
    counts.earlyDepartureMinutes += earlyMinutes;

    const paidDay = attended || (onLeave && LEAVE_COUNTS_AS_PAID);
    const needsRate = needsRateForEveryDay
      ? paidDay || absent
      : absent || lateMinutes > 0 || overtimeMinutes > 0 || earlyMinutes > 0;
    if (needsRate && priced.rate == null) {
      missing.push({ date: row.work_date, shiftId, reason: shiftId == null ? 'no-shift' : 'no-rate' });
    }

    days.push({
      date: row.work_date,
      shiftId,
      status: row.status,
      attended,
      onLeave,
      unpaidLeave,
      absent,
      rate: priced.rate,
      rateSource: priced.source,
      lateMinutes,
      overtimeMinutes,
      earlyMinutes,
    });

    if (priced.rate != null && (paidDay || absent || lateMinutes || overtimeMinutes || earlyMinutes)) {
      const key = shiftId ?? 'none';
      // The day's own times when it has them, so a change made mid-month does
      // not re-price the days already worked.
      const shiftHours = row.shift_start && row.shift_end
        ? shiftLengthHours({ start_time: row.shift_start, end_time: row.shift_end })
        : hours.get(Number(shiftId)) || SHIFT_HOURS;
      const bucket = byShift.get(key) || {
        shiftId, rate: priced.rate, hours: shiftHours, days: 0, paidDays: 0, absenceDays: 0,
        // The department this shift-day was worked in, for the pay line and the
        // department reports: the shift's own, else the employee's.
        departmentId: shiftDepartments.get(Number(shiftId)) ?? fallbackDepartment,
        gross: 0, absenceDeduction: 0, latenessDeduction: 0, overtimeAmount: 0, earlyDeduction: 0,
        lateMinutes: 0, overtimeMinutes: 0, earlyMinutes: 0,
      };
      if (paidDay) {
        bucket.paidDays += 1;
        bucket.gross += priced.rate;
      }
      if (absent) {
        bucket.absenceDays += 1;
        bucket.absenceDeduction += applyRule('absence', row.work_date, { quantity: 1, price: priced.rate });
      }
      const hourly = priced.rate / shiftHours;
      if (lateMinutes) {
        bucket.lateMinutes += lateMinutes;
        bucket.latenessDeduction += applyRule('late', row.work_date, { quantity: lateMinutes / 60, price: hourly });
      }
      if (overtimeMinutes) {
        bucket.overtimeMinutes += overtimeMinutes;
        bucket.overtimeAmount += applyRule('overtime', row.work_date, { quantity: overtimeMinutes / 60, price: hourly });
      }
      if (earlyMinutes) {
        bucket.earlyMinutes += earlyMinutes;
        bucket.earlyDeduction += applyRule('early', row.work_date, { quantity: earlyMinutes / 60, price: hourly });
      }
      bucket.days += 1;
      byShift.set(key, bucket);
    }
  }

  // Counted from the leave itself, so a day with no attendance record counts too.
  // A public holiday costs nothing either.
  const unpaidDates = new Set(
    charges
      .filter((row) => row.charge === 'pay' && !holidayDates.has(row.work_date))
      .filter((row) => !settled.has(`${row.work_date}|${row.shift_id ?? ''}`))
      .map((row) => row.work_date),
  );
  counts.unpaidLeave = unpaidDates.size;

  // By the month a day is one wage, whatever shifts it had: a second shift that was
  // completed, or a leave already charged to pay, has settled that day.
  const wageSettled = new Set([...days.filter((day) => day.attended || day.onLeave).map((day) => day.date), ...unpaidDates]);
  for (const day of open.values()) {
    day.wage = !wageSettled.has(day.date);
    wageSettled.add(day.date);
  }
  counts.openWageDays = [...open.values()].filter((day) => day.wage && !day.holiday).length;

  // A public holiday is PAID (Labour Law 14/2025 art. 129 and decree 294/2025):
  // the day is closed, nobody is absent, and a per-shift employee is paid that
  // day at their own price for the shift they would have worked. If they worked
  // it, the day is doubled — unless a substitute day off was filed instead.
  const holidayPay = [];
  for (const date of [...holidayDates].sort()) {
    // One left open is a holiday he did not work, until it is completed.
    const sameDay = rows.filter((row) => row.work_date === date);
    const record = sameDay.find((row) => !open.has(Number(row.id))) ?? sameDay[0];
    const worked = record && !open.has(Number(record.id))
      ? record.check_in_at != null || ['present', 'late', 'remote', 'business_trip'].includes(record.status)
      : false;
    const substitute = Number(record?.holiday_substitute || 0) === 1;
    const shiftId = record?.shift_id != null ? Number(record.shift_id) : assigned;
    const priced = rateFor(shiftId);
    const multiplier = worked && !substitute ? 2 : 1;
    holidayPay.push({
      date,
      shiftId,
      worked,
      substitute,
      multiplier,
      rate: priced.rate,
      amount: priced.rate == null ? 0 : money(priced.rate * multiplier),
    });
  }
  const holidayTotal = money(holidayPay.reduce((sum, day) => sum + day.amount, 0));

  const shiftBreakdown = [...byShift.values()].map((bucket) => ({
    shiftId: bucket.shiftId,
    departmentId: bucket.departmentId,
    rate: money(bucket.rate),
    hours: bucket.hours,
    hourlyRate: Math.round((bucket.rate / bucket.hours) * 100) / 100,
    days: bucket.days,
    paidDays: bucket.paidDays,
    absenceDays: bucket.absenceDays,
    lateMinutes: bucket.lateMinutes,
    overtimeMinutes: bucket.overtimeMinutes,
    earlyMinutes: bucket.earlyMinutes,
    gross: money(bucket.gross),
    absenceDeduction: money(bucket.absenceDeduction),
    latenessDeduction: money(bucket.latenessDeduction),
    overtimeAmount: money(bucket.overtimeAmount),
    earlyDeduction: money(bucket.earlyDeduction),
  }));

  // The assigned shift's price, resolved exactly like a day's: a shift the
  // employee is not on is not in play, even if it still has a stored price.
  const assignedPrice = rateFor(assigned);
  return {
    outside,
    rules: inForce,
    ruleUse: Object.fromEntries(
      Object.entries(ruleUse).map(([key, uses]) => [
        key,
        [...uses].map(([rule, used]) => ({
          times: rule.value,
          since: rule.since,
          quantity: Math.round(used.quantity * 100) / 100,
          price: used.prices.size === 1 ? [...used.prices][0] : null,
          amount: money(used.amount),
        })),
      ]),
    ),
    days,
    counts,
    missing,
    openDays: [...open.values()],
    shiftBreakdown,
    holidayPay,
    holidayTotal,
    assignedShiftId: assigned,
    assignedRate: assignedPrice.rate,
    assignedRateSource: assignedPrice.source,
    legacyRate: legacy,
    rates,
    members: [...members],
    // Hours worked this month, for the hourly basis. Never negative: a night
    // shift that crosses midnight is measured by the attendance engine, and a
    // pair that would go backwards is already floored there.
    workedMinutes: counts.workedMinutes,
    workedHours: Math.round((counts.workedMinutes / 60) * 100) / 100,
    holidayExtraHours: Math.round((counts.holidayExtraMinutes / 60) * 100) / 100,
  };
}

/** The parts of a rule's amount, adding up to it exactly: the last part carries the rounding. */
function explained(uses = [], total) {
  if (!(total > 0)) return [];
  const parts = uses.filter((use) => use.amount > 0).sort((a, b) => String(a.since ?? '').localeCompare(String(b.since ?? '')));
  const before = parts.slice(0, -1).reduce((sum, use) => sum + use.amount, 0);
  return parts.map((use, index) => (index === parts.length - 1 ? { ...use, amount: money(total - before) } : use));
}

/**
 * What a month really takes of a loan's instalment. It is taken last: out of the pay with
 * everything else already in it, less an advance that was handed over in cash, because
 * that money is gone. So it is between nothing and the whole instalment, and what it
 * could not take is still owed. It is never written off.
 */
export const loanTaken = (due, room) => money(Math.max(0, Math.min(Number(due || 0), Number(room || 0))));

/** What a line priced before had for the instalment, read back from what it kept. */
export const roomForLoan = (breakdown) =>
  money(Number(breakdown?.rawNet || 0) + Number(breakdown?.loanAmount || 0) - Number(breakdown?.advanceRequested || 0));

/**
 * The month's pay, priced day by day from the shift each day carried.
 * The one pay formula: one rate per day, from the shift each day carried.
 * There is no second one. A copy that priced a whole month from a single shift
 * rate lived here once and drifted - it paid paid leave twice - so it was removed.
 */
export function computePayFromDays({
  payBasis = 'per_shift',
  pricing,
  monthlySalary,
  hourlyRate = null,
  // A share of the value of his own work, which finance types for the month. The
  // monthly salary is then the fixed part, and it may be empty.
  payByPercent = false,
  workPercent = null,
  workAmount = null,
  insuranceAmount = 0,
  incentiveAmount = 0,
  // What the owner gives: a bonus or a holiday gift, apart from finance's incentives.
  bonusAmount = 0,
  // The instalment that is due. What is taken of it is worked out here, and comes back
  // as `breakdown.loanAmount`.
  loanAmount = 0,
  // A deduction the owner approved for this month: its own line, never folded
  // into another rule.
  deductionAmount = 0,
  deductionItems = [],
  // An advance already paid in cash out of this month's pay. It comes off the
  // top: the month's deductions are then taken from what is left, so the money
  // handed over on payday is (gross - advance) - deductions.
  advanceAmount = 0,
  advancePaidOn = null,
}) {
  const basis = PAY_BASES.includes(payBasis) ? payBasis : 'per_shift';
  const counts = pricing.counts;
  const buckets = pricing.shiftBreakdown;
  const paidShifts = counts.attended + (LEAVE_COUNTS_AS_PAID ? counts.onLeave : 0);
  // A day whose shift has no price is a gap only when the shift price is what
  // pays the day. An hourly line is paid for the hours punched, so an unpriced
  // shift on it is not a missing rate.
  const missingRateDays = basis === 'hourly' ? 0 : pricing.missing.length;

  // By the hour, an hour not worked was never paid: none of the four rules applies.
  const total = (key) => (basis === 'hourly' ? 0 : money(buckets.reduce((sum, b) => sum + b[key], 0)));
  const absenceDeduction = total('absenceDeduction');
  const latenessDeduction = total('latenessDeduction');
  const overtimeAmount = total('overtimeAmount');
  const earlyDepartureDeduction = total('earlyDeduction');
  const uses = {
    absence: explained(pricing.ruleUse?.absence, absenceDeduction),
    late: explained(pricing.ruleUse?.late, latenessDeduction),
    early: explained(pricing.ruleUse?.early, earlyDepartureDeduction),
    overtime: explained(pricing.ruleUse?.overtime, overtimeAmount),
  };
  // The one number a line was priced with, or the last one when the month had two.
  const times = (key) => uses[key].at(-1)?.times ?? pricing.rules?.[key]?.at(-1)?.value ?? null;
  const perShiftGross = money(buckets.reduce((sum, b) => sum + b.gross, 0));

  // The monthly figure is the agreed salary when it is typed, otherwise the
  // price of the assigned shift times the month's days. Never another shift's
  // price: a morning administrator's month is not priced from the night rate.
  const monthly = Number(monthlySalary || 0);
  // Only a shift the employee is actually on can price the month. An unticked
  // shift with an old stored price is not in play and cannot make the line look
  // priced.
  const assignedRate = pricing.assignedRate ?? null;
  const assignedHours =
    (pricing.shiftBreakdown.find((bucket) => Number(bucket.shiftId) === Number(pricing.assignedShiftId)) || {}).hours ||
    SHIFT_HOURS;
  // Why a monthly line has no figure: it needs a typed salary, a priced assigned
  // shift or a share of his work, and it has none of them.
  const byPercent = basis === 'monthly' && Boolean(payByPercent);
  const percent = byPercent ? Number(workPercent || 0) : 0;
  const monthlyFigure = monthly > 0 ? monthly : !byPercent && assignedRate != null ? Number(assignedRate) * MONTHLY_DAYS : null;
  const monthlyMissing = basis === 'monthly' && monthlyFigure == null && !(percent > 0);
  // Nothing typed is not a month without work: a zero is typed like any other value.
  const workMissing = percent > 0 && workAmount == null;
  const workShare = money((Number(workAmount || 0) * percent) / 100);

  // A public holiday, paid.
  //
  // Per-shift: the day is priced from the shift it would have carried, once, and
  // doubled if they worked it - that is the per-shift path and it is unchanged.
  //
  // Monthly: the month already pays every day of the month, holidays included,
  // so a holiday they did NOT work adds nothing - the day was never lost. A
  // holiday they DID work is a day worked on top of a month already paid for, so
  // it earns one extra day's wage. Decree 294/2025 art. 2 does not exempt monthly
  // pay, and the doubling is base day + one more, not a second full day.
  //
  // The day's wage is the monthly figure over the same 30-day divisor payroll
  // uses everywhere else, so the arithmetic can be shown: salary / 30 per worked
  // holiday. A substitute day off, filed instead, pays nothing extra.
  const workedHolidays = (pricing.holidayPay || []).filter((day) => day.worked && !day.substitute);
  const monthlyDayRate = monthlyFigure != null ? money(monthlyFigure / MONTHLY_DAYS) : 0;
  // Leave charged to pay. By the shift or the hour such a day simply earns nothing;
  // a month already pays every day, so it loses one day's wage for each.
  const unpaidLeaveDays = Number(counts.unpaidLeave || 0);
  const unpaidLeaveDeduction =
    basis === 'monthly' && monthlyFigure != null ? money(Math.min(monthlyFigure, monthlyDayRate * unpaidLeaveDays)) : 0;
  // A day left open is the same: one day's wage for a month that pays every day.
  const openDayDeduction =
    basis === 'monthly' && monthlyFigure != null ? money(Math.min(monthlyFigure - unpaidLeaveDeduction, monthlyDayRate * Number(counts.openWageDays || 0))) : 0;
  const holidayAmount = basis === 'hourly'
    ? money(Number(pricing.holidayExtraHours || 0) * Number(hourlyRate || 0))
    : basis === 'monthly' ? money(monthlyDayRate * workedHolidays.length) : money(pricing.holidayTotal || 0);
  // By the hour: what was actually worked times the hour's price. Nothing is
  // deducted for lateness or absence, because an hour not worked was never paid;
  // the month's other deductions (insurance, a loan, an approved penalty) stand.
  const hours = Number(pricing.workedHours || 0);
  const hourlyFigure = Number(hourlyRate || 0);
  const hourlyMissing = basis === 'hourly' && !(hourlyFigure > 0);
  const hourlyGross = money(hours * hourlyFigure);
  const gross = basis === 'hourly'
    ? money(hourlyGross + holidayAmount)
    : basis === 'monthly'
      ? money(Number(monthlyFigure || 0) + workShare + holidayAmount)
      : money(perShiftGross + holidayAmount);
  const insurance = money(insuranceAmount);
  const incentive = money(incentiveAmount);
  const bonus = money(bonusAmount);
  const approvedDeduction = money(deductionAmount);
  const deductionsWith = (instalment) =>
    money(
      basis === 'hourly'
        ? insurance + instalment + approvedDeduction
        : absenceDeduction + latenessDeduction + earlyDepartureDeduction + unpaidLeaveDeduction + openDayDeduction + insurance + instalment + approvedDeduction,
    );
  const loanDue = money(loanAmount);
  const loan = loanTaken(loanDue, money(gross + incentive + bonus + overtimeAmount - deductionsWith(0)) - Number(advanceAmount || 0));
  const deductions = deductionsWith(loan);
  const rawNet = money(gross + incentive + bonus + overtimeAmount - deductions);
  // The advance never pays more than the month could carry: a month that ended
  // smaller than the cash already handed over leaves nothing to pay, and the
  // excess is reported on the line instead of quietly becoming a debt.
  const advance = money(Math.max(0, Math.min(Number(advanceAmount || 0), Math.max(0, rawNet))));
  const advanceExcess = money(Math.max(0, Number(advanceAmount || 0) - advance));
  // The month's net is what the month earned after its deductions; the advance
  // is money already handed over, so what is still to pay is the net less it.
  // Only the other deductions can leave the month below zero: the instalment stops before.
  const writtenOff = rawNet < 0 ? money(-rawNet) : 0;
  const net = Math.max(0, rawNet);
  const payableAmount = money(Math.max(0, net - advance));
  // A paid or deducted day with no price makes the month incomplete.
  const missingRate = missingRateDays > 0 || monthlyMissing || hourlyMissing;

  const breakdown = {
    payBasis: basis,
    // Works outside and has no attendance, so the payslip has no shifts to speak of.
    noAttendance: Boolean(pricing.outside),
    workedHours: basis === 'hourly' ? hours : null,
    hourlyAmount: basis === 'hourly' ? hourlyGross : null,
    missingHourly: hourlyMissing,
    shiftRate: assignedRate != null ? money(assignedRate) : null,
    monthlyDays: basis === 'monthly' ? MONTHLY_DAYS : null,
    monthlySalary: basis === 'monthly' ? monthlyFigure : null,
    monthlySalaryDerived: basis === 'monthly' ? monthly <= 0 && monthlyFigure != null : null,
    byPercent,
    workPercent: byPercent ? percent : null,
    workAmount: byPercent && workAmount != null ? money(workAmount) : null,
    workShare,
    missingWork: workMissing,
    paidShifts,
    leaveCountsAsPaid: LEAVE_COUNTS_AS_PAID,
    attendedDays: counts.attended,
    absentDays: counts.absent,
    leaveDays: counts.onLeave,
    lateMinutes: counts.lateMinutes,
    overtimeMinutes: counts.overtimeMinutes,
    earlyDepartureMinutes: counts.earlyDepartureMinutes,
    unpaidLeaveDays,
    unpaidLeaveDayRate: basis === 'monthly' ? monthlyDayRate : null,
    unpaidLeaveDeduction,
    openDays: Number(counts.openDays || 0),
    openWageDays: Number(counts.openWageDays || 0),
    openDayRate: basis === 'monthly' ? monthlyDayRate : null,
    openDayDeduction,
    // Each with what completing it would bring him. By the hour that waits for the hours.
    openDayList: (pricing.openDays || []).map(({ rate, wage, employeeId, ...day }) => {
      const worth = basis === 'monthly' ? (wage ? monthlyDayRate : 0) : basis === 'hourly' ? null : rate;
      return { ...day, amount: worth == null ? null : money(worth) };
    }),
    shiftHours: assignedHours,
    // The numbers in force during the month, and what each one came to.
    rules: pricing.rules ?? null,
    ruleUse: uses,
    absenceMultiplier: times('absence'),
    latenessMultiplier: times('late'),
    earlyDepartureMultiplier: times('early'),
    overtimeMultiplier: times('overtime'),
    // The hourly price implied by the assigned shift's price. Kept apart from
    // `hourlyRate`, which is the price of an hour for the hourly basis: two
    // different numbers under one key silently overwrote each other.
    hourlyRate: basis === 'hourly'
      ? money(hourlyFigure)
      : assignedRate != null ? Math.round((assignedRate / assignedHours) * 100) / 100 : null,
    shiftHourlyRate: assignedRate != null ? Math.round((assignedRate / assignedHours) * 100) / 100 : null,
    shiftHoursAssigned: assignedHours,
    latenessHours: Math.round((counts.lateMinutes / 60) * 100) / 100,
    overtimeHours: Math.round((counts.overtimeMinutes / 60) * 100) / 100,
    earlyDepartureHours: Math.round((counts.earlyDepartureMinutes / 60) * 100) / 100,
    shiftBreakdown: pricing.shiftBreakdown,
    missingRateDays,
    missingRate,
    missingMonthly: monthlyMissing,
    missingRateDetail: pricing.missing,
    gross,
    holidayPay: pricing.holidayPay || [],
    holidayAmount,
    // The monthly arithmetic, spelled out for the payslip and the report.
    holidayDayRate: basis === 'monthly' ? monthlyDayRate : null,
    holidayWorkedDays: workedHolidays.length,
    absenceDeduction,
    latenessDeduction,
    overtimeAmount,
    earlyDepartureDeduction,
    insuranceAmount: insurance,
    incentiveAmount: incentive,
    bonusAmount: bonus,
    loanAmount: loan,
    loanDue,
    deductionAmount: approvedDeduction,
    deductionItems,
    deductions,
    advanceAmount: advance,
    advanceRequested: money(Number(advanceAmount || 0)),
    advanceExcess,
    advancePaidOn: advance > 0 ? advancePaidOn : null,
    payableAmount,
    rawNet,
    writtenOff,
    net,
    formulaVersion: FORMULA_VERSION,
  };

  if (!FORMULA_CONFIRMED) {
    return { gross: null, deductions: null, net: null, currency: 'EGP', breakdown };
  }
  return { gross, deductions, net, currency: 'EGP', breakdown };
}
