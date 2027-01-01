/**
 * What a person is in the company: an employee, a manager of something, or the
 * holder of an office. One choice sets three things together, so they can never
 * disagree: the seats he sits in (`managers.js`), the role of his account, and the
 * pages that role opens.
 *
 * A manager's account always belongs to an employee's file. Only the owner and the
 * system manager may be accounts with nobody behind them.
 */
import { all, get, run, transaction } from '../db.js';
import { badRequest, conflict, notFound } from '../http.js';
import { hashPassword, revokeSessions, temporaryPassword } from '../auth.js';
import { closeApproval } from './approvals.js';
import { cancelLeave } from './leave-cancel.js';
import { managesAnything, positionsOf, readSeats, seatHolder, seatLabel, setPositions, writeSeat } from './managers.js';
import { notifyEmployee, notifyUser } from './notify.js';
import { REPRESENTATIVE } from './representatives.js';
import { accountsOf } from './seats.js';
import { openBalances } from './shift-balances.js';

/** Accounts that may exist with no employee behind them. */
export const ROLES_WITHOUT_A_PERSON = ['owner', 'super_admin'];

/**
 * Roles that may sit in a manager's seat. In a small lab the owner or the system
 * manager runs a shift himself; the other offices are a job of their own.
 */
export const ROLES_WITH_SEATS = ['department_manager', 'owner', 'super_admin'];

const nameOf = (row) => ({ nameAr: `${row.first_name_ar} ${row.last_name_ar}`, nameEn: `${row.first_name_en} ${row.last_name_en}` });

export function accountOf(db, employeeId) {
  return get(
    db,
    `SELECT u.id, u.username, u.email, u.is_active, u.employee_id, r.key AS role, r.name_ar AS role_ar, r.name_en AS role_en
     FROM users u JOIN roles r ON r.id = u.role_id WHERE u.employee_id = ? ORDER BY u.is_active DESC, u.id LIMIT 1`,
    [Number(employeeId || 0)],
  );
}

/** The active system managers besides one account. */
export function otherSystemManagers(db, exceptUserId = 0) {
  return Number(
    get(
      db,
      `SELECT COUNT(*) AS n FROM users u JOIN roles r ON r.id = u.role_id
       WHERE r.key = 'super_admin' AND u.is_active = 1 AND u.id <> ?`,
      [Number(exceptUserId || 0)],
    )?.n || 0,
  );
}

const roleHolds = (db, roleKey, permission) =>
  roleKey === 'super_admin' ||
  Boolean(
    get(
      db,
      `SELECT 1 AS yes FROM role_permissions rp JOIN roles r ON r.id = rp.role_id JOIN permissions p ON p.id = rp.permission_id
       WHERE r.key = ? AND p.key = ?`,
      [roleKey, permission],
    ),
  );

/** Nobody takes the last system manager away, and nobody shuts himself out. */
export function assertMayLeaveRole(ctx, account, nextRole) {
  if (account.role === nextRole) return;
  if (account.role === 'super_admin' && account.is_active && otherSystemManagers(ctx.db, account.id) === 0) {
    throw conflict('ده آخر مدير نظام. حدد مدير نظام تاني الأول، وبعدها غيّر منصبه.');
  }
  if (Number(account.id) === Number(ctx.user.id) && !(roleHolds(ctx.db, nextRole, 'users.manage') && roleHolds(ctx.db, nextRole, 'positions.manage'))) {
    throw conflict('ما ينفعش تشيل منصبك أنت، عشان ما تقفلش على نفسك. اطلبها من مدير نظام تاني.');
  }
}

/** The role brings its own pages, so ticks that belonged to the old one go with it. */
export function setAccountRole(db, userId, roleKey) {
  run(db, 'UPDATE users SET role_id = (SELECT id FROM roles WHERE key = ?) WHERE id = ?', [roleKey, userId]);
  run(db, 'DELETE FROM user_pages WHERE user_id = ?', [userId]);
}

/**
 * After somebody's seats changed: a manager's role comes with the first seat and
 * goes with the last one, and he signs in again so it counts at once.
 */
export function settleAccount(db, employeeId) {
  const account = accountOf(db, employeeId);
  if (!account) return;
  const manages = managesAnything(db, employeeId);
  if (manages && account.role === 'employee') setAccountRole(db, account.id, 'department_manager');
  if (!manages && account.role === 'department_manager') setAccountRole(db, account.id, 'employee');
  // The owner and the system manager see everybody with a seat or without one.
  if (!ROLES_WITHOUT_A_PERSON.includes(account.role)) revokeSessions(db, account.id);
}

/**
 * What a new position brings with it, once it is written. A representative has no
 * leave and no permits, so what he was still waiting for ends; what is behind him
 * stays on his file. Somebody who stops being one gets this year's balances. Either
 * way he is paid in another way, and finance is told.
 */
export function afterRoleChange(ctx, employeeId, before, after) {
  const became = after === REPRESENTATIVE;
  if (!employeeId || before === after || !(became || before === REPRESENTATIVE)) return;
  const { db } = ctx;
  const waiting = (table) => all(db, `SELECT * FROM ${table} WHERE employee_id = ? AND status = 'pending' ORDER BY id`, [employeeId]);
  if (became) {
    for (const leave of waiting('leave_requests')) cancelLeave(db, { leaveId: leave.id, user: ctx.user, ip: ctx.ip, link: '#/dashboard' });
    for (const permit of waiting('permission_requests')) {
      run(db, "UPDATE permission_requests SET status = 'cancelled', decided_at = ? WHERE id = ?", [new Date().toISOString(), permit.id]);
      closeApproval(db, permit.approval_request_id, { user: ctx.user, status: 'cancelled', comment: 'بقى مندوب، والمندوب مالوش أذونات' });
      notifyEmployee(db, employeeId, {
        type: 'permit_corrected', titleAr: 'إذنك اتلغى', titleEn: 'Your permit was cancelled',
        bodyAr: `${permit.request_date}: المندوب مالوش أذونات`, bodyEn: `${permit.request_date}: a representative has no permits`, link: '#/dashboard',
      });
    }
  } else openBalances(db, employeeId);

  notifyEmployee(db, employeeId, {
    type: 'position',
    titleAr: became ? 'منصبك بقى مندوب' : 'ما بقيتش مندوب',
    titleEn: became ? 'You are a representative now' : 'You are no longer a representative',
    bodyAr: became ? 'من غير حضور ولا إجازات ولا أذونات. السلف وصندوق الزمالة وكشف مرتبك زي ما هم.' : 'صفحات الحضور والإجازات والأذونات رجعتلك.',
    bodyEn: became ? 'No attendance, leave or permits. Your loans, the fund and your payslip stay.' : 'Your attendance, leave and permit pages are back.',
    link: '#/dashboard',
  });
  const person = get(db, 'SELECT * FROM employees WHERE id = ?', [employeeId]);
  const money = accountsOf(db, 'finance_manager');
  for (const { userId } of money.length ? money : accountsOf(db, 'super_admin')) {
    notifyUser(db, userId, {
      type: 'employee_pay',
      titleAr: `راجع مرتب ${nameOf(person).nameAr}`,
      titleEn: `Check the pay of ${nameOf(person).nameEn}`,
      bodyAr: became ? 'بقى مندوب: من غير حضور، بمبلغ ثابت أو نسبة أو الاتنين.' : 'ما بقاش مندوب، ورجع يتحاسب بالحضور.',
      bodyEn: became ? 'He is a representative now: no attendance, paid a fixed part, a percentage or both.' : 'He is no longer a representative, and is paid by attendance again.',
      link: `#/employees/${employeeId}/pay`,
    });
  }
}

/** A free sign-in name from the English name, never one that reads as an employee code. */
export function freeUsername(db, base) {
  const clean = String(base || '').toLowerCase().replace(/[^a-z0-9._-]+/g, '.').replace(/^\.+|\.+$/g, '').slice(0, 28) || 'employee';
  const taken = (name) =>
    get(db, 'SELECT id FROM users WHERE username = ? COLLATE NOCASE OR email = ? COLLATE NOCASE', [name, name]) ||
    get(db, 'SELECT id FROM employees WHERE employee_code = ? COLLATE NOCASE', [name]);
  let name = clean;
  for (let i = 2; taken(name); i += 1) name = `${clean}${i}`;
  return name;
}

function createAccount(ctx, employee, roleKey) {
  const { db } = ctx;
  const username = freeUsername(db, `${employee.first_name_en}.${employee.last_name_en}`);
  const password = temporaryPassword();
  const email = employee.email && !get(db, 'SELECT id FROM users WHERE lower(email) = lower(?)', [employee.email]) ? employee.email : null;
  run(
    db,
    `INSERT INTO users (company_id, email, username, phone, password_hash, role_id, employee_id, must_change_password)
     VALUES (?, ?, ?, ?, ?, (SELECT id FROM roles WHERE key = ?), ?, 1)`,
    [ctx.user.companyId, email, username, employee.phone || null, hashPassword(password), roleKey, employee.id],
  );
  return { username, password };
}

const named = (db, seats) => seats.map((seat) => ({ ...seat, label: seatLabel(db, seat) }));

/** The position as the card shows it. */
export function positionOf(db, employeeId) {
  const account = accountOf(db, employeeId);
  const role = account || get(db, "SELECT key AS role, name_ar AS role_ar, name_en AS role_en FROM roles WHERE key = 'employee'");
  return {
    role: role.role,
    roleAr: role.role_ar,
    roleEn: role.role_en,
    hasAccount: Boolean(account),
    accountActive: Boolean(account?.is_active),
    seats: named(db, positionsOf(db, employeeId)).map((seat) => ({ ...seat, labelAr: seat.label.ar, labelEn: seat.label.en, label: undefined })),
  };
}

const inWords = (position) => ({
  role: position.roleAr,
  position: position.seats.map((seat) => seat.labelAr).join('، ') || null,
});

function audit(ctx, employeeId, before, after) {
  const person = get(ctx.db, 'SELECT employee_code, first_name_ar, last_name_ar FROM employees WHERE id = ?', [employeeId]);
  const row = (value) => JSON.stringify({ name_ar: `${person.first_name_ar} ${person.last_name_ar}`, employee_code: person.employee_code, ...value });
  run(
    ctx.db,
    `INSERT INTO audit_logs (company_id, actor_user_id, action, entity_type, entity_id, before_json, after_json, ip)
     VALUES (?, ?, 'position.set', 'employee', ?, ?, ?, ?)`,
    [ctx.user.companyId, ctx.user.id, String(employeeId), row(before), row(after), ctx.ip || null],
  );
}

/** Runs a change over everybody it touches, then settles and records each one. */
function changeSeats(ctx, people, change) {
  const { db } = ctx;
  const touched = [...new Set(people.filter(Boolean).map(Number))];
  const before = new Map(touched.map((id) => [id, inWords(positionOf(db, id))]));
  const result = change();
  for (const id of touched) {
    const now = inWords(positionOf(db, id));
    if (now.position === before.get(id).position) continue;
    settleAccount(db, id);
    audit(ctx, id, before.get(id), inWords(positionOf(db, id)));
  }
  return result;
}

/**
 * The position card's save.
 *
 * `role` is what the person is; `seats` says what a manager manages. A seat that
 * somebody else holds is refused with his name until the caller says replace.
 */
export function givePosition(ctx, employeeId, { role: roleKey, seats: asked = [], replace = false }) {
  const { db } = ctx;
  const id = Number(employeeId);
  const employee = get(db, 'SELECT * FROM employees WHERE id = ?', [id]);
  if (!employee) throw notFound('الموظف غير موجود');
  if (employee.archived_at) throw badRequest('الموظف ده في الأرشيف');
  if (!get(db, 'SELECT id FROM roles WHERE key = ?', [String(roleKey || '')])) throw badRequest('اختار المنصب', { field: 'role' });
  const seats = ROLES_WITH_SEATS.includes(roleKey) ? readSeats(db, asked) : [];
  if (roleKey === 'department_manager' && !seats.length) throw badRequest('حدد هو مدير إيه: القسم والشفت', { field: 'seats' });

  const account = accountOf(db, id);
  if (account) assertMayLeaveRole(ctx, account, roleKey);

  const held = seats
    .map((seat) => ({ seat, holder: seatHolder(db, seat) }))
    .filter((row) => row.holder && row.holder !== id)
    .map(({ seat, holder }) => {
      const label = seatLabel(db, seat);
      return { employeeId: holder, ...nameOf(get(db, 'SELECT * FROM employees WHERE id = ?', [holder])), seatAr: label.ar, seatEn: label.en };
    });
  if (held.length && !replace) {
    throw conflict(`المكان ده فيه مدير دلوقتي: ${held.map((row) => `${row.nameAr} (${row.seatAr})`).join('، ')}`, { held });
  }

  let created = null;
  transaction(db, () => {
    const before = inWords(positionOf(db, id));
    changeSeats(ctx, held.map((row) => row.employeeId), () => setPositions(db, id, seats));
    if (!account && roleKey !== 'employee') created = createAccount(ctx, employee, roleKey);
    else if (account && account.role !== roleKey) setAccountRole(db, account.id, roleKey);
    const after = inWords(positionOf(db, id));
    if (JSON.stringify(before) === JSON.stringify(after)) return;
    if (account && (before.role !== after.role || !ROLES_WITHOUT_A_PERSON.includes(roleKey))) revokeSessions(db, account.id);
    audit(ctx, id, before, after);
  });
  afterRoleChange(ctx, id, account?.role || 'employee', roleKey);
  return { position: positionOf(db, id), replaced: held, account: created };
}

/** Somebody who may sit in a manager's seat, or a clear word about why not. */
export function assertMayManage(db, employeeId) {
  const person = get(db, 'SELECT first_name_ar, last_name_ar, archived_at FROM employees WHERE id = ?', [Number(employeeId)]);
  if (!person || person.archived_at) throw badRequest('المدير غير موجود', { field: 'manager_employee_id' });
  const account = accountOf(db, employeeId);
  if (account && account.role !== 'employee' && !ROLES_WITH_SEATS.includes(account.role)) {
    throw badRequest(`${person.first_name_ar} ${person.last_name_ar} منصبه ${account.role_ar}. غيّر منصبه من كارته الأول.`, {
      field: 'manager_employee_id',
    });
  }
}

/** An employee's id, or null for nobody. Anything else is a mistake, never an empty seat. */
function readPerson(value) {
  if (value === null || value === undefined || value === '' || value === 0) return null;
  const id = Number(value);
  if (!Number.isInteger(id) || id < 1) throw badRequest('المدير غير موجود', { field: 'manager_employee_id' });
  return id;
}

/**
 * The departments and shifts pages: a name for a seat, or nobody. The same place
 * the position card writes, with the same effect on both accounts.
 */
export function nameSeat(ctx, seat, employeeId) {
  const next = readPerson(employeeId);
  const holder = seatHolder(ctx.db, seat);
  if (holder === next) return;
  if (next) assertMayManage(ctx.db, next);
  changeSeats(ctx, [holder, next], () => writeSeat(ctx.db, seat, next));
}

/** Everybody who manages a department together: PCR. The list given is the whole list. */
export function nameTeam(ctx, departmentId, rows) {
  const { db } = ctx;
  const current = all(db, 'SELECT employee_id, shift_id FROM department_managers WHERE department_id = ?', [departmentId]);
  const old = new Set(current.map((row) => Number(row.employee_id)));
  const seats = rows.map((row) => ({
    employeeId: readPerson(row?.employee_id ?? row?.employeeId),
    seat: readSeats(db, [{ departmentId, shiftId: row?.shift_id ?? row?.shiftId ?? null }])[0],
  }));
  for (const row of seats) if (!old.has(row.employeeId)) assertMayManage(db, row.employeeId || 0);
  changeSeats(ctx, [...old, ...seats.map((row) => row.employeeId)], () => {
    run(db, 'DELETE FROM department_managers WHERE department_id = ?', [departmentId]);
    for (const row of seats) writeSeat(db, row.seat, row.employeeId);
  });
}

export { changeSeats };
