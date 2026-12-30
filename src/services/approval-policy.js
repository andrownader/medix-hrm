/**
 * Who signs a request, and in what order.
 *
 * The chain depends on who asks. For an employee it is what the customer signed:
 * his substitute, his manager, the owner. A permit and a day punched outside the
 * branch need one signature, the manager's. Those seats are fixed. The screen may
 * add signatures between the manager and the end, and nothing else.
 * Whoever manages somebody has a chain of his own, below, that no screen changes.
 *
 * A chain names seats, never people: who sits in one is asked when somebody signs
 * (services/approvals.js). A request keeps the chain it was opened with.
 */
import { all, get, run } from '../db.js';
import { badRequest } from '../http.js';
import { DEFAULT_CHAINS } from '../defaults.js';
import { allManagers, managersFor, positionsOf, shiftsOf } from './managers.js';

/** The seats a chain may name, with the words the screens and the notifications use. */
export const SEATS = {
  substitute: { nameAr: 'البديل', nameEn: 'Substitute' },
  department_manager: { nameAr: 'المدير المباشر', nameEn: 'Direct manager' },
  admin_manager: { nameAr: 'المدير الإداري', nameEn: 'Administrative manager' },
  hr_manager: { nameAr: 'مدير الموارد البشرية', nameEn: 'HR manager' },
  finance_manager: { nameAr: 'المدير المالي', nameEn: 'Finance manager' },
  accountant: { nameAr: 'مدير الحسابات', nameEn: 'Accounts manager' },
  owner: { nameAr: 'صاحب العمل', nameEn: 'Owner' },
  super_admin: { nameAr: 'مدير النظام', nameEn: 'System manager' },
};

export const CHAIN_REQUEST_TYPES = [
  { key: 'leave', nameAr: 'الإجازات', nameEn: 'Leaves' },
  { key: 'permission', nameAr: 'الأذونات', nameEn: 'Permits' },
  { key: 'attendance', nameAr: 'حضور من بره الفرع', nameEn: 'Attendance outside the branch' },
];

/** An employee's chain: these seats stay, whatever is saved. */
const FIXED = {
  leave: { first: ['substitute', 'department_manager'], last: ['owner'] },
  permission: { first: ['department_manager'], last: [] },
  attendance: { first: ['department_manager'], last: [] },
};

/** Everybody who is not an ordinary employee. A permit and an attendance day are one signature. */
export const MANAGER_CHAINS = {
  manager: { leave: ['admin_manager', 'owner'], permission: ['admin_manager'], attendance: ['admin_manager'] },
  team_manager: { leave: ['substitute', 'admin_manager', 'owner'], permission: ['admin_manager'], attendance: ['admin_manager'] },
  admin_manager: { leave: ['owner'], permission: ['owner'], attendance: ['owner'] },
  owner: { leave: ['super_admin'], permission: ['super_admin'], attendance: ['super_admin'] },
};

/** The manager's seat had two names before one place answered for it. */
const seatKey = (role) => {
  const key = String(role || '').trim();
  return key === 'shift_manager' ? 'department_manager' : key;
};

const fixedFor = (requestType) => FIXED[requestType] || { first: [], last: ['owner'] };

/** The seats the screen may add to a chain: not the fixed ones, and not one that names a person. */
export function extraSeats(requestType) {
  const { first, last } = fixedFor(requestType);
  return ['admin_manager', 'hr_manager', 'finance_manager', 'accountant', 'owner'].filter(
    (role) => !first.includes(role) && !last.includes(role),
  );
}

/** The seats of a saved list, with the fixed ones in their places. */
function withFixed(requestType, roles) {
  const { first, last } = fixedFor(requestType);
  const extras = extraSeats(requestType);
  return [...first, ...new Set(roles.map(seatKey).filter((role) => extras.includes(role))), ...last];
}

/** An employee's chain of one kind of request, as saved or as an installation starts. */
export function employeeChain(db, companyId, requestType) {
  const row = get(db, 'SELECT levels_json FROM approval_policies WHERE company_id = ? AND request_type = ? AND is_active = 1', [
    Number(companyId),
    String(requestType),
  ]);
  let saved = null;
  try {
    saved = JSON.parse(row?.levels_json || 'null');
  } catch {
    /* an unreadable chain is the one an installation starts with */
  }
  const roles = Array.isArray(saved) ? saved.map((level) => level?.role) : DEFAULT_CHAINS[requestType] || [];
  return withFixed(requestType, roles);
}

export function savePolicy(db, companyId, requestType, levels) {
  if (!Array.isArray(levels)) throw badRequest('levels must be a list of steps', { field: 'levels' });
  const roles = levels.map((level) => seatKey(level?.role)).filter(Boolean);
  const { first, last } = fixedFor(requestType);
  const allowed = [...first, ...extraSeats(requestType), ...last];
  const unknown = roles.filter((role) => !allowed.includes(role));
  if (unknown.length) throw badRequest('Unknown approval seat', { unknown });
  // Moving the owner is refused, not put right in silence: the screen must not
  // believe it saved a chain that is not the one that runs.
  if (last.includes('owner') && roles.includes('owner') && roles.at(-1) !== 'owner') {
    throw badRequest('The owner step is the last step and cannot be moved', { field: 'levels' });
  }
  const chain = withFixed(requestType, roles).map((role, index) => ({ role, level: index + 1 }));
  run(
    db,
    `INSERT INTO approval_policies (company_id, request_type, levels_json, is_active, updated_at)
     VALUES (?, ?, ?, 1, datetime('now'))
     ON CONFLICT (company_id, request_type)
     DO UPDATE SET levels_json = excluded.levels_json, is_active = 1, updated_at = datetime('now')`,
    [Number(companyId), String(requestType), JSON.stringify(chain)],
  );
  return chain;
}

/** Everything the screen of the chains shows: the employees' chains, and the managers' that never change. */
export function policyMatrix(db, companyId) {
  const seat = (role) => ({ role, ...SEATS[role] });
  return {
    roles: Object.keys(SEATS).map((key) => ({ key, ...SEATS[key] })),
    requestTypes: CHAIN_REQUEST_TYPES.map((type) => {
      const { first, last } = fixedFor(type.key);
      const chain = employeeChain(db, companyId, type.key);
      return {
        ...type,
        levels: chain.map((role, index) => ({
          level: index + 1,
          ...seat(role),
          fixed: first.includes(role) || last.includes(role),
        })),
        extras: extraSeats(type.key).map((key) => ({ key, ...SEATS[key] })),
        isCustom: chain.length > first.length + last.length,
      };
    }),
    managers: Object.entries(MANAGER_CHAINS).map(([who, chains]) => ({
      who,
      leave: chains.leave.map(seat),
      permission: chains.permission.map(seat),
    })),
  };
}

/* ------------------------------ one request ------------------------------ */

/** What a person is when he asks: an ordinary employee, or one of the managers. */
export function requesterKind(db, employeeId) {
  const roles = all(
    db,
    'SELECT r.key FROM users u JOIN roles r ON r.id = u.role_id WHERE u.employee_id = ? AND u.is_active = 1',
    [Number(employeeId)],
  ).map((row) => row.key);
  if (roles.includes('owner')) return 'owner';
  if (roles.includes('admin_manager')) return 'admin_manager';
  if (positionsOf(db, employeeId).some((seat) => seat.scope === 'team')) return 'team_manager';
  return allManagers(db).has(Number(employeeId)) ? 'manager' : 'employee';
}

/** The manager's steps: one for each shift, and one for all the shifts that have the same manager. */
function managerSteps(db, requester, shiftIds) {
  const departmentId = requester.department_id;
  const scope = get(db, 'SELECT manager_scope FROM departments WHERE id = ?', [Number(departmentId || 0)])?.manager_scope;
  if (scope === 'department' || !shiftIds.length) return [{ role: 'department_manager', shiftId: null }];
  const seen = new Set();
  const steps = [];
  for (const shiftId of shiftIds) {
    const who = managersFor(db, { departmentId, shiftId }).filter((id) => id !== Number(requester.id)).sort().join();
    if (seen.has(who)) continue;
    seen.add(who);
    steps.push({ role: 'department_manager', shiftId: Number(shiftId) });
  }
  return steps;
}

/** The steps of one request, for the person who asks. */
export function chainFor(db, { companyId, requestType, requester, shiftIds, substituteEmployeeId = null }) {
  const kind = requesterKind(db, requester.id);
  const roles = MANAGER_CHAINS[kind]?.[requestType] || employeeChain(db, companyId, requestType);
  const shifts = (shiftIds?.length ? shiftIds : shiftsOf(db, requester.id)).map(Number);
  return roles.flatMap((role) => {
    if (role === 'department_manager') return managerSteps(db, requester, shifts);
    if (role !== 'substitute') return [{ role }];
    // Nobody to name: the request starts at the manager.
    return substituteEmployeeId ? [{ role, approverEmployeeId: Number(substituteEmployeeId) }] : [];
  });
}
