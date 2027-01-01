/**
 * Who manages whom. Every list, approval and deduction asks here, so the name on
 * the screen, what a manager sees and what reaches him can never disagree.
 *
 * A department says how it is managed in `departments.manager_scope`, and each way
 * has exactly one place where the names are kept:
 *
 *   shift             the general manager of the shift, over every such department:
 *                     the chemists. `shifts.manager_employee_id`
 *   department        one manager for everybody in it. `departments.manager_employee_id`
 *   department_shift  a manager for each shift of the department.
 *                     `department_shifts.manager_employee_id`
 *   team              several managers who stand in for each other: PCR.
 *                     `department_managers`, for one shift or for all of them
 */
import { all, get, run, companyTimezone } from '../db.js';
import { badRequest } from '../http.js';
import { toDateString } from '../time.js';
import { isRepresentative, representative } from './representatives.js';

export const MANAGER_SCOPES = ['shift', 'department', 'department_shift', 'team'];

/** One bound value instead of one per person: Cloudflare takes a hundred at most. */
export const IN_PEOPLE = 'IN (SELECT value FROM json_each(?))';
export const peopleParam = (ids) => JSON.stringify([...ids].map(Number));

const today = (db) => toDateString(new Date(), companyTimezone(db));
const distinct = (values) => [...new Set(values.filter(Boolean).map(Number))];

/** The shifts a person works; the one on the file when none is listed. */
export function shiftsOf(db, employeeId) {
  const listed = all(db, 'SELECT shift_id FROM employee_shifts WHERE employee_id = ? ORDER BY is_primary DESC, shift_id', [
    Number(employeeId),
  ]).map((row) => Number(row.shift_id));
  if (listed.length) return listed;
  const own = get(db, 'SELECT shift_id FROM employees WHERE id = ?', [Number(employeeId)])?.shift_id;
  return own ? [Number(own)] : [];
}

/**
 * The shifts that say who somebody's managers are. A representative has no shift, so
 * every shift of his department counts for him.
 */
export function shiftsToAnswerOn(db, employeeId) {
  const own = shiftsOf(db, employeeId);
  if (own.length || !isRepresentative(db, employeeId)) return own;
  return all(db, 'SELECT id FROM shifts WHERE is_active = 1 ORDER BY id').map((row) => Number(row.id));
}

/** Everybody who manages a department on a shift, on paper: leave is not looked at. */
export function managersFor(db, { departmentId, shiftId = null }) {
  const unit = departmentId
    ? get(db, 'SELECT id, manager_scope, manager_employee_id FROM departments WHERE id = ?', [Number(departmentId)])
    : null;
  if (!unit) return [];
  if (unit.manager_scope === 'department') return distinct([unit.manager_employee_id]);
  if (unit.manager_scope === 'team') {
    return distinct(
      all(
        db,
        `SELECT employee_id FROM department_managers
         WHERE department_id = ? AND (shift_id IS NULL OR ? IS NULL OR shift_id = ?) ORDER BY id`,
        [unit.id, shiftId, shiftId],
      ).map((row) => row.employee_id),
    );
  }
  if (!shiftId) return [];
  if (unit.manager_scope === 'department_shift') {
    return distinct([
      get(db, 'SELECT manager_employee_id FROM department_shifts WHERE department_id = ? AND shift_id = ?', [
        unit.id,
        Number(shiftId),
      ])?.manager_employee_id,
    ]);
  }
  return distinct([get(db, 'SELECT manager_employee_id FROM shifts WHERE id = ?', [Number(shiftId)])?.manager_employee_id]);
}

/** The approved leave that covers a day, or null. */
export function leaveOn(db, employeeId, date = today(db)) {
  return (
    get(
      db,
      `SELECT id, start_date, end_date, substitute_employee_id FROM leave_requests
       WHERE employee_id = ? AND status = 'approved' AND ? BETWEEN start_date AND end_date ORDER BY id DESC LIMIT 1`,
      [Number(employeeId), date],
    ) || null
  );
}

export const hasAccount = (db, employeeId) =>
  Boolean(get(db, 'SELECT id FROM users WHERE employee_id = ? AND is_active = 1 LIMIT 1', [Number(employeeId)]));

/**
 * Who answers for a department and shift on a day: its managers who are at work
 * and can sign in. In a team, the colleague a manager named takes over while he is
 * away, and so does the rest of the team when he named nobody. An empty list means
 * the system manager answers; `why` says whether nobody is set or they are away.
 */
export function answeringManagers(db, { departmentId, shiftId = null, exceptEmployeeId = null, date = today(db) }) {
  const except = Number(exceptEmployeeId || 0);
  const named = managersFor(db, { departmentId, shiftId }).filter((id) => id !== except);
  const free = (id) => id && id !== except && hasAccount(db, id) && !leaveOn(db, id, date);
  let people = named.filter(free);
  const team = get(db, 'SELECT manager_scope FROM departments WHERE id = ?', [Number(departmentId || 0)])?.manager_scope === 'team';
  if (team) {
    const covers = named.map((id) => leaveOn(db, id, date)?.substitute_employee_id).filter(free);
    people = distinct([...people, ...covers]);
    if (!people.length) people = managersFor(db, { departmentId }).filter(free);
  }
  return { people, why: people.length ? null : named.length ? 'away' : 'none' };
}

/** What a person manages, in the words the screens and the position card use. */
export function positionsOf(db, employeeId) {
  const id = Number(employeeId || 0);
  if (!id) return [];
  return [
    ...all(db, 'SELECT id AS shiftId FROM shifts WHERE manager_employee_id = ? AND is_active = 1 ORDER BY id', [id]).map((row) => ({
      scope: 'shift', departmentId: null, shiftId: Number(row.shiftId),
    })),
    ...all(
      db,
      "SELECT id FROM departments WHERE manager_employee_id = ? AND manager_scope = 'department' AND is_active = 1 ORDER BY id",
      [id],
    ).map((row) => ({ scope: 'department', departmentId: Number(row.id), shiftId: null })),
    ...all(
      db,
      `SELECT ds.department_id, ds.shift_id FROM department_shifts ds JOIN departments d ON d.id = ds.department_id
       WHERE ds.manager_employee_id = ? AND d.manager_scope = 'department_shift' AND d.is_active = 1
       ORDER BY ds.department_id, ds.shift_id`,
      [id],
    ).map((row) => ({ scope: 'department_shift', departmentId: Number(row.department_id), shiftId: Number(row.shift_id) })),
    ...all(
      db,
      `SELECT dm.department_id, dm.shift_id FROM department_managers dm JOIN departments d ON d.id = dm.department_id
       WHERE dm.employee_id = ? AND d.manager_scope = 'team' AND d.is_active = 1 ORDER BY dm.department_id, dm.shift_id`,
      [id],
    ).map((row) => ({
      scope: 'team', departmentId: Number(row.department_id), shiftId: row.shift_id == null ? null : Number(row.shift_id),
    })),
  ];
}

export const managesAnything = (db, employeeId) => positionsOf(db, employeeId).length > 0;

const WORKS = `(EXISTS (SELECT 1 FROM employee_shifts es WHERE es.employee_id = e.id AND es.shift_id = ?)
  OR (e.shift_id = ? AND NOT EXISTS (SELECT 1 FROM employee_shifts es WHERE es.employee_id = e.id))
  OR (e.shift_id IS NULL AND NOT EXISTS (SELECT 1 FROM employee_shifts es WHERE es.employee_id = e.id) AND ${representative()}))`;

/** The people under a manager, himself left out. */
export function teamOf(db, employeeId) {
  const ids = new Set();
  const add = (sql, params) => {
    for (const row of all(db, `SELECT e.id FROM employees e JOIN departments d ON d.id = e.department_id WHERE e.archived_at IS NULL AND ${sql}`, params)) {
      ids.add(Number(row.id));
    }
  };
  for (const seat of positionsOf(db, employeeId)) {
    if (seat.scope === 'shift') add(`d.manager_scope = 'shift' AND ${WORKS}`, [seat.shiftId, seat.shiftId]);
    else if (seat.shiftId) add(`d.id = ? AND ${WORKS}`, [seat.departmentId, seat.shiftId, seat.shiftId]);
    else add('d.id = ?', [seat.departmentId]);
  }
  ids.delete(Number(employeeId));
  return ids;
}

/** Roles whose holder is a manager even when no department names him. */
const OFFICE_ROLES = ['hr_manager', 'finance_manager', 'accountant', 'department_manager'];

/** Every manager in every branch: the people under the administrative manager. */
export function allManagers(db) {
  const ids = new Set(
    all(
      db,
      `SELECT u.employee_id AS id FROM users u JOIN roles r ON r.id = u.role_id JOIN employees e ON e.id = u.employee_id
       WHERE u.is_active = 1 AND e.archived_at IS NULL AND r.key IN (${OFFICE_ROLES.map((key) => `'${key}'`).join(', ')})`,
    ).map((row) => Number(row.id)),
  );
  for (const row of all(
    db,
    `SELECT manager_employee_id AS id FROM shifts WHERE is_active = 1
     UNION SELECT manager_employee_id FROM departments WHERE manager_scope = 'department' AND is_active = 1
     UNION SELECT ds.manager_employee_id FROM department_shifts ds JOIN departments d ON d.id = ds.department_id
           WHERE d.manager_scope = 'department_shift' AND d.is_active = 1
     UNION SELECT dm.employee_id FROM department_managers dm JOIN departments d ON d.id = dm.department_id
           WHERE d.manager_scope = 'team' AND d.is_active = 1`,
  )) {
    if (row.id) ids.add(Number(row.id));
  }
  return ids;
}

/** The people a signed-in manager answers for: his team, or every manager for the administrative one. */
export function managedPeople(db, user) {
  if (!user?.employeeId) return new Set();
  const ids = user.role === 'admin_manager' ? allManagers(db) : teamOf(db, user.employeeId);
  ids.delete(Number(user.employeeId));
  return ids;
}

/**
 * Whose records an account may read: everybody, the people it manages with its own
 * file, or its own file only.
 */
export function scopeFor(db, user) {
  if (['super_admin', 'owner', 'hr_manager'].includes(user.role)) return { all: true };
  if (['department_manager', 'admin_manager'].includes(user.role)) {
    const ids = managedPeople(db, user);
    if (user.employeeId) ids.add(Number(user.employeeId));
    return { peopleIds: [...ids], people: peopleParam(ids) };
  }
  return { selfOnly: true, employeeId: user.employeeId };
}

/* ------------------------------ giving a seat ----------------------------- */

const SEAT_COLUMNS = {
  shift: (seat) => ['shifts', 'id = ?', [seat.shiftId]],
  department: (seat) => ['departments', 'id = ?', [seat.departmentId]],
  department_shift: (seat) => ['department_shifts', 'department_id = ? AND shift_id = ?', [seat.departmentId, seat.shiftId]],
};

/** Who holds a seat now. PCR has room for several, so nobody there is in the way. */
export function seatHolder(db, seat) {
  if (seat.scope === 'team') return null;
  const [table, where, params] = SEAT_COLUMNS[seat.scope](seat);
  const id = get(db, `SELECT manager_employee_id AS id FROM ${table} WHERE ${where}`, params)?.id;
  return id ? Number(id) : null;
}

/** Puts a name in a seat, or empties it with null, in the one place its kind is read from. */
export function writeSeat(db, seat, employeeId) {
  if (seat.scope === 'team') {
    if (!employeeId) return;
    const has = get(db, 'SELECT id FROM department_managers WHERE department_id = ? AND employee_id = ? AND shift_id IS ?', [
      seat.departmentId, employeeId, seat.shiftId ?? null,
    ]);
    if (!has) {
      run(db, 'INSERT INTO department_managers (department_id, shift_id, employee_id) VALUES (?, ?, ?)', [
        seat.departmentId, seat.shiftId ?? null, employeeId,
      ]);
    }
    return;
  }
  if (seat.scope === 'department_shift') {
    run(db, 'INSERT OR IGNORE INTO department_shifts (department_id, shift_id, is_open) VALUES (?, ?, 1)', [seat.departmentId, seat.shiftId]);
  }
  const [table, where, params] = SEAT_COLUMNS[seat.scope](seat);
  run(db, `UPDATE ${table} SET manager_employee_id = ? WHERE ${where}`, [employeeId || null, ...params]);
}

/** Whether a name sits anywhere at all, a closed shift or an archived department included. */
export const sitsAnywhere = (db, employeeId) =>
  Boolean(
    get(
      db,
      `SELECT 1 AS yes FROM (SELECT manager_employee_id AS id FROM shifts UNION ALL SELECT manager_employee_id FROM departments
         UNION ALL SELECT manager_employee_id FROM department_shifts UNION ALL SELECT employee_id FROM department_managers)
       WHERE id = ? LIMIT 1`,
      [Number(employeeId || 0)],
    ),
  );

/** Every place a name can sit, whether its department still reads it or not. */
export function leaveAllSeats(db, employeeId) {
  const id = Number(employeeId);
  run(db, 'UPDATE shifts SET manager_employee_id = NULL WHERE manager_employee_id = ?', [id]);
  run(db, 'UPDATE departments SET manager_employee_id = NULL WHERE manager_employee_id = ?', [id]);
  run(db, 'UPDATE department_shifts SET manager_employee_id = NULL WHERE manager_employee_id = ?', [id]);
  run(db, 'DELETE FROM department_managers WHERE employee_id = ?', [id]);
}

/** Empties a department that changes the way it is managed. Returns who sat there. */
export function clearDepartmentSeats(db, departmentId) {
  const people = distinct([
    get(db, 'SELECT manager_employee_id AS id FROM departments WHERE id = ?', [departmentId])?.id,
    ...all(db, 'SELECT manager_employee_id AS id FROM department_shifts WHERE department_id = ?', [departmentId]).map((row) => row.id),
    ...all(db, 'SELECT employee_id AS id FROM department_managers WHERE department_id = ?', [departmentId]).map((row) => row.id),
  ]);
  run(db, 'UPDATE departments SET manager_employee_id = NULL WHERE id = ?', [departmentId]);
  run(db, 'UPDATE department_shifts SET manager_employee_id = NULL WHERE department_id = ?', [departmentId]);
  run(db, 'DELETE FROM department_managers WHERE department_id = ?', [departmentId]);
  return people;
}

/**
 * The seats a screen asked for, checked against how each department is managed.
 * The kind of a seat is the department's own, never the caller's word for it.
 */
export function readSeats(db, asked) {
  const seats = new Map();
  for (const row of Array.isArray(asked) ? asked : []) {
    const departmentId = Number(row?.departmentId ?? row?.department_id) || null;
    const shiftId = Number(row?.shiftId ?? row?.shift_id) || null;
    const unit = departmentId
      ? get(db, 'SELECT id, name_ar, manager_scope FROM departments WHERE id = ? AND is_active = 1', [departmentId])
      : null;
    if (departmentId && !unit) throw badRequest('القسم مش موجود', { field: 'seats' });
    if (shiftId && !get(db, 'SELECT id FROM shifts WHERE id = ? AND is_active = 1', [shiftId])) {
      throw badRequest('الشفت مش موجود', { field: 'seats' });
    }
    const scope = unit ? unit.manager_scope : 'shift';
    if (unit && scope === 'shift') {
      throw badRequest(`${unit.name_ar} مديره هو مدير الشفت. اختار «مدير الكيميائيين» وحدد الشفت.`, { field: 'seats' });
    }
    if (['shift', 'department_shift'].includes(scope) && !shiftId) throw badRequest('اختار الشفت اللي هو مديره', { field: 'seats' });
    const seat = { scope, departmentId: unit ? departmentId : null, shiftId: scope === 'department' ? null : shiftId };
    seats.set(`${scope}:${seat.departmentId}:${seat.shiftId}`, seat);
  }
  // Managing every shift of a department already covers each of them.
  return [...seats.values()].filter(
    (seat) => !(seat.scope === 'team' && seat.shiftId && seats.has(`team:${seat.departmentId}:null`)),
  );
}

/**
 * What a person manages from now on: exactly these seats, whatever he had before.
 * Whoever sat in one of them loses it; returns their ids. The caller asks before
 * replacing somebody, and settles the accounts (`services/positions.js`).
 */
export function setPositions(db, employeeId, seats) {
  const id = Number(employeeId);
  const replaced = distinct(seats.map((seat) => seatHolder(db, seat))).filter((holder) => holder !== id);
  leaveAllSeats(db, id);
  for (const seat of seats) writeSeat(db, seat, id);
  return replaced;
}

/** A seat in words, in both languages. */
export function seatLabel(db, seat) {
  const unit = seat.departmentId ? get(db, 'SELECT name_ar, name_en FROM departments WHERE id = ?', [seat.departmentId]) : null;
  const shift = seat.shiftId ? get(db, 'SELECT name_ar, name_en FROM shifts WHERE id = ?', [seat.shiftId]) : null;
  const every = seat.scope === 'team' && !shift;
  return {
    ar: [unit ? unit.name_ar : 'الكيميائيين', shift ? shift.name_ar : every ? 'كل الشفتات' : null].filter(Boolean).join(' · '),
    en: [unit ? unit.name_en : 'Chemists', shift ? shift.name_en : every ? 'all shifts' : null].filter(Boolean).join(' · '),
  };
}
