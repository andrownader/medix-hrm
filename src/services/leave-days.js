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
import { weeklyOff, worksOn } from './weekly-off.js';

/**
 * Leave days = working days in the range, without weekends and official holidays. `off`
 * is the person's own fixed days off (`weekly-off.js`), which replace the company's.
 */
export function countLeaveDays(db, startDate, endDate, religion = null, off = null) {
  const working = getSetting(db, 'work.working_days', [0, 1, 2, 3, 4]).map(Number);
  // A religious holiday is a working day for everybody else, so a leave that
  // falls on someone else's feast costs that person a day.
  const holidays = new Set(
    all(db, 'SELECT holiday_date, scope FROM holidays WHERE holiday_date BETWEEN ? AND ?', [startDate, endDate])
      .filter((row) => scopeMatches(row.scope, religion))
      .map((row) => row.holiday_date),
  );
  const dates = [...eachDate(startDate, endDate)].filter((date) => worksOn(off, date, working) && !holidays.has(date));
  return { days: dates.length, dates };
}

/** The week, from Saturday, or the month a day belongs to. */
function periodOf(date, period) {
  if (period === 'month') return { key: date.slice(0, 7), from: `${date.slice(0, 7)}-01`, to: `${date.slice(0, 7)}-31` };
  const from = addDays(date, -((weekdayOf(date) + 1) % 7));
  return { key: from, from, to: addDays(from, 6) };
}

const costsNothing = (leaveType) => leaveType.key === 'sick' || !Number(leaveType.deducts_balance);

/** The working days of somebody's leave, by his own religion and his own days off. */
export function leaveDaysOf(db, employeeId, startDate, endDate) {
  const religion = get(db, 'SELECT religion FROM employees WHERE id = ?', [Number(employeeId)])?.religion || null;
  return countLeaveDays(db, startDate, endDate, religion, weeklyOff(db, employeeId));
}

/** The person's other leave that touches a stretch of time, sick leave aside, oldest first. */
function otherLeave(db, employeeId, { from, to, exceptId = 0 }) {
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
      : leaveDaysOf(db, employeeId, leave.start_date, leave.end_date).dates.map((date) => ({ date, charge: null }));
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
  const { dates } = leaveDaysOf(db, leave.employee_id, leave.start_date, leave.end_date);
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

/* --------------- a day that stopped being a leave day, or is one again --------------- */

const isCharged = (charge) => charge === 'balance' || charge === 'pay';

/**
 * Who holds the free places of one week or month once its days changed. `was` and `is` are
 * its days in the order they were asked for; a day nobody wrote a charge for (it waits, or
 * it is older than the charges) has null, and one that has just come back has undefined.
 *
 * The number of places is read from the days themselves, as they were given at the time:
 * HR may have set another number since, and a holiday must not bring that up. `now` is
 * today's number, for a week that never ran out.
 */
function sharePlaces(was, is, now, excessFrom) {
  const atLeast = Math.max(0, ...was.map((day, i) => (day.charge === 'free' ? i + 1 : 0)));
  const firstCharged = was.findIndex((day) => isCharged(day.charge));
  const atMost = firstCharged < 0 ? Infinity : firstCharged;
  if (atLeast <= atMost) {
    const places = Math.min(Math.max(now, atLeast), atMost);
    return is.map((day, i) => ({ ...day, charge: i < places ? 'free' : isCharged(day.charge) ? day.charge : excessFrom }));
  }
  // The number changed between two leaves of the same week, so no one number explains it.
  // Whoever has a place keeps it: a place that is emptied goes to the first charged day, and
  // a day that comes back takes the last place after it.
  const out = is.map((day) => ({ ...day }));
  const stay = new Set(is.map((day) => day.key));
  let empty = was.filter((day) => day.charge === 'free' && !stay.has(day.key)).length;
  out.forEach((day, i) => {
    if (day.charge !== undefined) return;
    const later = out.findLastIndex((other, j) => j > i && other.charge === 'free');
    day.charge = empty > 0 || later >= 0 ? 'free' : excessFrom;
    if (empty > 0) empty -= 1;
    else if (later >= 0) out[later].charge = excessFrom;
  });
  for (const day of out) {
    if (empty < 1 || !isCharged(day.charge)) continue;
    day.charge = 'free';
    empty -= 1;
  }
  return out;
}

/** The days of one leave before and after the change, each with what it costs. */
function openBook(db, leave, flips) {
  const rows = all(db, 'SELECT DISTINCT work_date, charge FROM leave_request_days WHERE leave_request_id = ?', [leave.id]);
  const inside = [...flips].filter(([date]) => date >= leave.start_date && date <= leave.end_date);
  // One approved before days were written down has none, and still has a number of days.
  const written = leave.status === 'approved' && (rows.length > 0 || Number(leave.days) === 0);
  const was = new Map(written ? rows.map((row) => [row.work_date, row.charge]) : leaveDaysOf(db, leave.employee_id, leave.start_date, leave.end_date).dates.map((date) => [date, null]));
  if (!written) for (const [date, works] of inside) works ? was.delete(date) : was.set(date, null);
  const is = new Map(was);
  for (const [date, works] of inside) {
    if (!works) is.delete(date);
    else if (!is.has(date)) is.set(date, written ? undefined : null);
  }
  return { leave, written, was, is, counts: leave.type_key !== 'sick' };
}

/**
 * Works a person's leave out again when some dates stopped being working days for him, or
 * became working days again: a holiday was added, moved or deleted, or his card was put
 * right. `before` and `after` say whether a date is a working day for him.
 *
 * A day that is not a leave day any more goes back to where it came from, and the days of
 * the same week or month that were asked for after it are charged as if it had never been
 * asked for. A day that is one again is taken again. What a leave took under older rules
 * stays as it was. A request that still waits only has its number of days put right: what
 * it costs is worked out when it is approved.
 *
 * Returns the leaves that changed, each with its days: what a day was charged to and is.
 */
export function reworkLeaves(db, employeeId, { dates, before, after }) {
  const flips = new Map(dates.filter((date) => before(date) !== after(date)).map((date) => [date, after(date)]));
  if (!flips.size) return [];
  const rules = leaveRules(db);
  const sorted = [...flips.keys()].sort();
  const books = all(
    db,
    `SELECT lr.*, lt.key AS type_key, lt.deducts_balance FROM leave_requests lr JOIN leave_types lt ON lt.id = lr.leave_type_id
     WHERE lr.employee_id = ? AND lr.status IN ('approved', 'pending') AND lr.start_date <= ? AND lr.end_date >= ? ORDER BY lr.id`,
    [Number(employeeId), periodOf(sorted.at(-1), rules.period).to, periodOf(sorted[0], rules.period).from],
  ).map((leave) => openBook(db, leave, flips));

  const now = Math.floor(freeLeaveDays(db, employeeId, rules));
  const periods = new Map();
  for (const { was, is, counts } of books) {
    if (!counts) continue;
    for (const date of sorted) if (was.has(date) !== is.has(date)) periods.set(periodOf(date, rules.period).key, periodOf(date, rules.period));
  }
  for (const { from, to } of periods.values()) {
    const inOrder = (side) =>
      books.filter((book) => book.counts).flatMap((book) =>
        [...book[side]].filter(([date]) => date >= from && date <= to).sort(([a], [b]) => a.localeCompare(b))
          .map(([date, charge]) => ({ key: `${book.leave.id}|${date}`, date, charge, book })));
    for (const day of sharePlaces(inOrder('was'), inOrder('is'), now, rules.excessFrom)) {
      if (day.book.written) day.book.is.set(day.date, day.charge);
    }
  }
  return books.map((book) => closeBook(db, book)).filter(Boolean);
}

/** Writes down what changed in one leave, and puts its balance right. */
function closeBook(db, { leave, written, was, is }) {
  // Sick leave costs nothing; an old leave took every one of its days from the balance.
  const unwritten = costsNothing(leave) || leave.type_key === 'sick' ? 'free' : 'balance';
  const cost = (side, date) => (side.has(date) ? (written ? side.get(date) ?? 'free' : unwritten) : null);
  const days = [...new Set([...was.keys(), ...is.keys()])].sort()
    .map((date) => ({ date, was: cost(was, date), is: cost(is, date) }))
    .filter((day) => day.was !== day.is);
  if (!days.length) return null;
  const more = is.size - was.size;
  const shifts = shiftsOfLeave(db, leave);
  if (more) {
    run(db, 'UPDATE leave_requests SET days = MAX(0, days + ?) WHERE id = ?', [more, leave.id]);
    run(db, 'UPDATE leave_request_shifts SET days = MAX(0, days + ?) WHERE leave_request_id = ?', [more, leave.id]);
  }
  const result = { leave, days, daysBefore: Number(leave.days), daysAfter: Math.max(0, Number(leave.days) + more) };
  if (leave.status !== 'approved') return result;
  for (const day of written ? days : []) {
    if (day.is === null) run(db, 'DELETE FROM leave_request_days WHERE leave_request_id = ? AND work_date = ?', [leave.id, day.date]);
    else if (day.was !== null) run(db, 'UPDATE leave_request_days SET charge = ? WHERE leave_request_id = ? AND work_date = ?', [day.is, leave.id, day.date]);
    else {
      for (const { shift_id: shiftId } of shifts) {
        run(db, 'INSERT OR IGNORE INTO leave_request_days (leave_request_id, employee_id, shift_id, work_date, charge) VALUES (?, ?, ?, ?, ?)', [
          leave.id, leave.employee_id, shiftId, day.date, day.is,
        ]);
      }
    }
  }
  const taken = days.filter((day) => day.is === 'balance').length - days.filter((day) => day.was === 'balance').length;
  if (taken) moveBalance(db, leave, shifts.map((row) => ({ shiftId: row.shift_id, days: taken })), taken);
  return result;
}

/** Whether the month of a date was approved or paid: its figures are history. */
export const monthIsClosed = (db, date) =>
  Boolean(
    get(db, "SELECT id FROM payroll_runs WHERE period_year = ? AND period_month = ? AND status IN ('approved', 'paid') LIMIT 1", [
      Number(date.slice(0, 4)),
      Number(date.slice(5, 7)),
    ]),
  );
