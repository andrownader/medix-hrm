/**
 * What each day of a leave costs: nothing, a day of the balance, or a day's pay.
 *
 * Each person has a number of days in a week or a month that cost nothing. The days
 * are counted for the person, over his approved and waiting leave, in the order he
 * asked. Those above the number come off his balance or his pay, whichever the
 * setting says. Sick leave costs nothing and uses up nothing.
 *
 * `leave_request_days` keeps the answer for every day of an approved leave: payroll
 * reads it, and a cancelled leave gives back exactly what it took.
 */
import { all, get, getSetting, run } from '../db.js';
import { leaveAdjustmentDays } from '../leave-balances.js';
import { scopeMatches } from '../holiday-scope.js';
import { addDays, eachDate, weekdayOf } from '../time.js';
import { freeLeaveDays, leaveRules } from './leave-rules.js';

/** Leave days = working days in the range, excluding weekends and official holidays. */
export function countLeaveDays(db, startDate, endDate, religion = null) {
  const working = getSetting(db, 'work.working_days', [0, 1, 2, 3, 4]).map(Number);
  // A religious holiday is a working day for everybody else, so a leave that
  // falls on someone else's feast costs that person a day.
  const holidays = new Set(
    all(db, 'SELECT holiday_date, scope FROM holidays WHERE holiday_date BETWEEN ? AND ?', [startDate, endDate])
      .filter((row) => scopeMatches(row.scope, religion))
      .map((row) => row.holiday_date),
  );
  const dates = [...eachDate(startDate, endDate)].filter((date) => working.includes(weekdayOf(date)) && !holidays.has(date));
  return { days: dates.length, dates };
}

/** The week, from Saturday, or the month a day belongs to. */
function periodOf(date, period) {
  if (period === 'month') return { key: date.slice(0, 7), from: `${date.slice(0, 7)}-01`, to: `${date.slice(0, 7)}-31` };
  const from = addDays(date, -((weekdayOf(date) + 1) % 7));
  return { key: from, from, to: addDays(from, 6) };
}

const costsNothing = (leaveType) => leaveType.key === 'sick' || !Number(leaveType.deducts_balance);

/** The person's other leave that touches a stretch of time, sick leave aside, oldest first. */
function otherLeave(db, employeeId, { from, to, exceptId = 0 }) {
  const religion = get(db, 'SELECT religion FROM employees WHERE id = ?', [Number(employeeId)])?.religion || null;
  return all(
    db,
    `SELECT lr.id, lr.status, lr.start_date, lr.end_date FROM leave_requests lr JOIN leave_types lt ON lt.id = lr.leave_type_id
     WHERE lr.employee_id = ? AND lr.status IN ('approved', 'pending') AND lr.id <> ? AND lt.key <> 'sick'
       AND lr.start_date <= ? AND lr.end_date >= ? ORDER BY lr.id`,
    [Number(employeeId), Number(exceptId), to, from],
  ).map((leave) => {
    const written = all(db, 'SELECT DISTINCT work_date, charge FROM leave_request_days WHERE leave_request_id = ? ORDER BY work_date', [leave.id]);
    const days = written.length
      ? written.map((row) => ({ date: row.work_date, charge: row.charge }))
      : countLeaveDays(db, leave.start_date, leave.end_date, religion).dates.map((date) => ({ date, charge: null }));
    return { ...leave, days: days.filter((day) => day.date >= from && day.date <= to) };
  });
}

/** What each of these days costs this person. `leaveId` is the request they belong to, once it exists. */
export function chargeDays(db, { employeeId, leaveType, dates, leaveId = null }) {
  if (costsNothing(leaveType) || !dates.length) return dates.map((date) => ({ date, charge: 'free' }));
  const rules = leaveRules(db);
  const allowed = freeLeaveDays(db, employeeId, rules);
  const taken = new Map();
  const count = (date) => {
    const { key } = periodOf(date, rules.period);
    taken.set(key, (taken.get(key) || 0) + 1);
    return taken.get(key);
  };
  const stretch = { from: periodOf(dates[0], rules.period).from, to: periodOf(dates.at(-1), rules.period).to };
  // Only what he asked for before this one: two requests never push each other out.
  for (const leave of otherLeave(db, employeeId, { ...stretch, exceptId: leaveId || 0 })) {
    if (!leaveId || leave.id < leaveId) for (const day of leave.days) count(day.date);
  }
  return dates.map((date) => ({ date, charge: count(date) <= allowed ? 'free' : rules.excessFrom }));
}

export function sumCharges(charges) {
  const of = (kind) => charges.filter((day) => day.charge === kind).length;
  return { free: of('free'), balance: of('balance'), pay: of('pay') };
}

/** The charges of a request as they stand: written when it was approved, worked out while it waits. */
export function leaveCharges(db, leave) {
  const written = all(db, 'SELECT DISTINCT work_date AS date, charge FROM leave_request_days WHERE leave_request_id = ? ORDER BY work_date', [
    leave.id,
  ]);
  if (written.length) return written;
  // A leave settled before days were written down has no answer to give.
  if (leave.status !== 'pending') return [];
  const leaveType = get(db, 'SELECT * FROM leave_types WHERE id = ?', [leave.leave_type_id]);
  const religion = get(db, 'SELECT religion FROM employees WHERE id = ?', [leave.employee_id])?.religion || null;
  const { dates } = countLeaveDays(db, leave.start_date, leave.end_date, religion);
  return chargeDays(db, { employeeId: leave.employee_id, leaveType, dates, leaveId: leave.id });
}

/** The shifts whose balance cannot carry this many days. */
export function shortBalances(db, { employeeId, leaveTypeId, shiftIds, year, days }) {
  if (!(days > 0)) return [];
  return shiftIds.flatMap((shiftId) => {
    const row = get(
      db,
      'SELECT * FROM leave_balances WHERE employee_id = ? AND leave_type_id = ? AND shift_id = ? AND year = ?',
      [employeeId, leaveTypeId, shiftId, year],
    );
    if (!row) return [];
    const available =
      Number(row.entitled_days) + leaveAdjustmentDays(db, { employeeId, leaveTypeId, shiftId, year }) +
      Number(row.carried_over) - Number(row.used_days);
    return days > available ? [{ shiftId, requested: days, available }] : [];
  });
}

/** Takes days off the balance of each shift, or gives them back when the number is negative. */
function moveBalance(db, leave, byShift, days) {
  const year = Number(String(leave.start_date).slice(0, 4));
  for (const { shiftId, days: count } of byShift) {
    run(
      db,
      `UPDATE leave_balances SET used_days = MAX(0, used_days + ?)
       WHERE employee_id = ? AND leave_type_id = ? AND year = ? AND shift_id IS ?`,
      [count, leave.employee_id, leave.leave_type_id, year, shiftId],
    );
  }
  // The older number kept on the employee himself.
  const key = get(db, 'SELECT key FROM leave_types WHERE id = ?', [leave.leave_type_id])?.key;
  const column = { regular: 'annual_leave_balance', sick: 'sick_leave_balance' }[key];
  if (column && days) run(db, `UPDATE employees SET ${column} = MAX(0, ${column} - ?) WHERE id = ?`, [days, leave.employee_id]);
}

const shiftsOfLeave = (db, leave) => {
  const rows = all(db, 'SELECT shift_id, days FROM leave_request_shifts WHERE leave_request_id = ?', [leave.id]);
  return rows.length ? rows : [{ shift_id: null, days: leave.days }];
};

/** An approved leave: writes what each day costs and takes the balance days off the balance. */
export function takeLeaveDays(db, leave) {
  const charges = leaveCharges(db, { ...leave, status: 'pending' });
  const shifts = shiftsOfLeave(db, leave);
  for (const { shift_id: shiftId } of shifts) {
    for (const { date, charge } of charges) {
      run(
        db,
        'INSERT OR IGNORE INTO leave_request_days (leave_request_id, employee_id, shift_id, work_date, charge) VALUES (?, ?, ?, ?, ?)',
        [leave.id, leave.employee_id, shiftId, date, charge],
      );
    }
  }
  const { balance } = sumCharges(charges);
  if (balance) moveBalance(db, leave, shifts.map((row) => ({ shiftId: row.shift_id, days: balance })), balance);
  return sumCharges(charges);
}

/** A cancelled leave: gives back exactly what it took. Returns the days given back for each shift. */
export function returnLeaveDays(db, leave) {
  const shifts = shiftsOfLeave(db, leave);
  const written = leaveCharges(db, leave);
  // A leave approved before days were written down took all of them.
  const back = written.length ? sumCharges(written).balance : null;
  const returned = shifts.map((row) => ({ shiftId: row.shift_id, days: back ?? Number(row.days) })).filter((row) => row.days > 0);
  if (returned.length) {
    moveBalance(db, leave, returned.map((row) => ({ ...row, days: -row.days })), -(back ?? Number(leave.days)));
  }
  run(db, 'DELETE FROM leave_request_days WHERE leave_request_id = ?', [leave.id]);
  return returned;
}

/**
 * A leave that was refused or cancelled leaves its free place empty. Another leave
 * of the same week or month that was charged takes it, unless its month is closed.
 */
export function fillFreePlaces(db, gone) {
  const rules = leaveRules(db);
  const allowed = Math.floor(freeLeaveDays(db, gone.employee_id, rules));
  if (allowed < 1) return;
  const periods = new Map([...eachDate(gone.start_date, gone.end_date)].map((date) => {
    const period = periodOf(date, rules.period);
    return [period.key, period];
  }));
  for (const period of periods.values()) {
    const others = otherLeave(db, gone.employee_id, { ...period, exceptId: gone.id });
    const days = others.flatMap((leave) => leave.days.map((day) => ({ ...day, leave })));
    for (const day of days.filter((row) => ['balance', 'pay'].includes(row.charge))) {
      // Taken: a day that costs nothing already, and one still waiting that was asked for first.
      const taken = days.filter((row) => row.charge === 'free' || (row.charge === null && row.leave.id < day.leave.id)).length;
      if (taken >= allowed || monthIsClosed(db, day.date)) continue;
      const leave = get(db, 'SELECT * FROM leave_requests WHERE id = ?', [day.leave.id]);
      run(db, "UPDATE leave_request_days SET charge = 'free' WHERE leave_request_id = ? AND work_date = ?", [leave.id, day.date]);
      if (day.charge === 'balance') {
        moveBalance(db, leave, shiftsOfLeave(db, leave).map((row) => ({ shiftId: row.shift_id, days: -1 })), -1);
      }
      day.charge = 'free';
    }
  }
}

const monthIsClosed = (db, date) =>
  Boolean(
    get(db, "SELECT id FROM payroll_runs WHERE period_year = ? AND period_month = ? AND status IN ('approved', 'paid') LIMIT 1", [
      Number(date.slice(0, 4)),
      Number(date.slice(5, 7)),
    ]),
  );
