/**
 * Requests that wait for signatures.
 *
 * A step names a seat, not a person. Who sits in it is asked at the moment somebody
 * opens his list or signs, so a manager's requests go to whoever answers for his
 * people today and come back to him afterwards. `whoSigns` is the only answer to
 * that question: the list, the bulk action, the dashboard, the number on the menu,
 * the notifications and the signature itself all ask it.
 */
import { all, get, run, transaction } from '../db.js';
import { badRequest, forbidden, notFound } from '../http.js';
import { can } from '../auth.js';
import { notifyEmployee, notifyUser, tellOnce } from './notify.js';
import { SEATS, chainFor } from './approval-policy.js';
import { IN_PEOPLE, answeringManagers, leaveOn, managersFor, peopleParam, scopeFor, shiftsOf } from './managers.js';
import { leaveSignedBy } from './photos.js';
import { accountsOf, isSystemManager } from './seats.js';

/** The two names a manager's step has been saved under. */
const MANAGER_SEATS = ['department_manager', 'shift_manager'];
const same = (a, b) => a != null && b != null && Number(a) === Number(b);
const seatName = (role) => SEATS[MANAGER_SEATS.includes(role) ? 'department_manager' : role] || { nameAr: role, nameEn: role };

/* ------------------------------- who signs ------------------------------- */

function accountsOfPeople(db, employeeIds) {
  if (!employeeIds.length) return [];
  return all(
    db,
    `SELECT id AS userId, employee_id AS employeeId FROM users WHERE is_active = 1 AND employee_id ${IN_PEOPLE} ORDER BY id`,
    [peopleParam(employeeIds)],
  );
}

const hasOwner = (db) =>
  Boolean(get(db, "SELECT u.id FROM users u JOIN roles r ON r.id = u.role_id WHERE r.key = 'owner' AND u.is_active = 1 LIMIT 1"));

/** The accounts sitting in a step's seat today, the requester never among them. */
function seated(db, step, requester) {
  const others = (accounts) => accounts.filter((account) => !same(account.employeeId, requester.id));
  if (step.approver_role === 'substitute') {
    return { accounts: others(accountsOfPeople(db, step.approver_employee_id ? [step.approver_employee_id] : [])), why: 'none' };
  }
  if (MANAGER_SEATS.includes(step.approver_role)) {
    const { people, why } = answeringManagers(db, {
      departmentId: requester.department_id,
      shiftId: step.shift_id ?? shiftsOf(db, requester.id)[0] ?? null,
      exceptEmployeeId: requester.id,
    });
    return { accounts: accountsOfPeople(db, people), why };
  }
  let held = step.approver_role === 'owner' && !hasOwner(db) ? [] : accountsOf(db, step.approver_role);
  // One person often runs both money seats.
  if (!held.length && step.approver_role === 'accountant') held = accountsOf(db, 'finance_manager');
  const here = others(held).filter((account) => !account.employeeId || !leaveOn(db, account.employeeId));
  return { accounts: here, why: held.length ? 'away' : 'none' };
}

/**
 * Who must sign a step now. Nobody in the seat, or nobody at work, means the
 * system managers, in that person's place (`standIn`). When the only system manager
 * is the one asking, the owner is left.
 */
export function whoSigns(db, step, requester) {
  const seat = seated(db, step, requester);
  if (seat.accounts.length) return { accounts: seat.accounts, standIn: false, why: null };
  const others = (role) => accountsOf(db, role).filter((account) => !same(account.employeeId, requester.id));
  const system = others('super_admin');
  return system.length
    ? { accounts: system, standIn: step.approver_role !== 'super_admin', why: seat.why }
    : { accounts: others('owner'), standIn: false, why: seat.why };
}

const requesterOf = (db, approval) =>
  get(db, 'SELECT id, department_id FROM employees WHERE id = ?', [approval.requester_employee_id]) || {};

export const currentStep = (approval) =>
  (approval?.status === 'pending' &&
    approval.steps.find((step) => Number(step.level) === Number(approval.current_level) && step.status === 'pending')) ||
  null;

/**
 * What a user may do with a request now, or null.
 *   mine     it waits on him: in his list, in his number, in a bulk action
 *   standIn  his signature would be in somebody else's place
 * A system manager may sign any step of anybody's request, never his own.
 */
export function signing(db, user, approval) {
  const step = currentStep(approval);
  if (!step || same(approval.requester_employee_id, user.employeeId)) return null;
  const who = whoSigns(db, step, requesterOf(db, approval));
  const mine = who.accounts.some((account) => same(account.userId, user.id));
  if (!mine && !isSystemManager(user)) return null;
  return { mine, standIn: isSystemManager(user) && (!mine || who.standIn) };
}

export const canDecide = (db, user, approval) => Boolean(signing(db, user, approval));

/**
 * Whoever signs a leave, or signed it, sees its medical report. The colleague who stands
 * in signs that he will, not the leave, and he never does.
 */
leaveSignedBy((db, user, leaveId) => {
  const row = get(db, "SELECT id FROM approval_requests WHERE request_type = 'leave' AND request_id = ? ORDER BY id DESC LIMIT 1", [Number(leaveId)]);
  const approval = row && getApproval(db, row.id);
  if (!approval) return false;
  const requester = requesterOf(db, approval);
  return approval.steps.some((step) => {
    if (step.approver_role === 'substitute') return false;
    if (['approved', 'rejected'].includes(step.status)) return same(step.approver_user_id, user.id);
    return step.status === 'pending' && approval.status === 'pending' && whoSigns(db, step, requester).accounts.some((account) => same(account.userId, user.id));
  });
});

export function getApproval(db, approvalId) {
  const request = get(db, 'SELECT * FROM approval_requests WHERE id = ?', [approvalId]);
  if (!request) return null;
  return {
    ...request,
    steps: all(db, 'SELECT * FROM approval_steps WHERE approval_request_id = ? ORDER BY level', [approvalId]),
  };
}

const REQUEST_ROW = `SELECT ar.*, e.first_name_ar, e.last_name_ar, e.first_name_en, e.last_name_en, e.employee_code,
         d.name_ar AS department_ar, d.name_en AS department_en
  FROM approval_requests ar
  JOIN employees e ON e.id = ar.requester_employee_id
  JOIN departments d ON d.id = e.department_id`;

/** The open requests that wait on this user. */
export function inboxFor(db, user) {
  return all(db, `${REQUEST_ROW} WHERE ar.status = 'pending' ORDER BY ar.created_at DESC, ar.id DESC`)
    .map((row) => ({ ...row, steps: getApproval(db, row.id).steps }))
    .filter((row) => signing(db, user, row)?.mine)
    .map((row) => ({ ...row, approver_role: currentStep(row).approver_role }));
}

/* ------------------------------- who reads ------------------------------- */

/** Between the employee and whoever holds the permission, whoever manages him: to anybody else they do not exist. */
const PRIVATE_KINDS = { loan: 'loans.view_all', fellowship: 'fellowship.view_all' };
export const isPrivate = (approval) => approval?.request_type in PRIVATE_KINDS;

/**
 * The requests a user may see: his own, his people's, and any he signed or must
 * sign. Of a loan and of a request to the fund, only his own and what he signs, and
 * whatever its own permission opens.
 */
function visibleTo(db, user) {
  const scope = scopeFor(db, user);
  const took = `EXISTS (SELECT 1 FROM approval_steps s WHERE s.approval_request_id = ar.id
    AND (s.approver_user_id = ? OR s.approver_employee_id = ? OR s.approver_role = ?))`;
  const me = [user.employeeId ?? -1, user.id, user.employeeId ?? -1, seatRole(user)];
  const waiting = peopleParam(inboxFor(db, user).map((row) => row.id));
  const filters = [];
  const params = [];
  if (!scope.all) {
    // The money seats sign every loan, so each is already theirs to read. Finance reads the fund and signs nothing of it.
    const fund = can(user, PRIVATE_KINDS.fellowship) ? " OR ar.request_type = 'fellowship'" : '';
    filters.push(`(ar.requester_employee_id = ? OR ${took} OR ar.id ${IN_PEOPLE}${scope.people ? ` OR e.id ${IN_PEOPLE}` : ''}${fund})`);
    params.push(...me, waiting, ...(scope.people ? [scope.people] : []));
  }
  for (const [kind, permission] of Object.entries(PRIVATE_KINDS)) {
    if (can(user, permission)) continue;
    filters.push(`(ar.request_type <> '${kind}' OR ar.requester_employee_id = ? OR ${took} OR ar.id ${IN_PEOPLE})`);
    params.push(...me, waiting);
  }
  return { filters, params };
}

/** The account seat a role holds: whoever holds it may read what waits for it, and what it signed. */
const seatRole = (user) => (['admin_manager', 'finance_manager', 'accountant', 'hr_manager'].includes(user.role) ? user.role : '-');

export function requestsFor(db, user, { status, type, id } = {}) {
  const { filters, params } = visibleTo(db, user);
  for (const [column, value] of [['ar.status', status], ['ar.request_type', type], ['ar.id', id]]) {
    if (value == null) continue;
    filters.push(`${column} = ?`);
    params.push(value);
  }
  return all(
    db,
    `${REQUEST_ROW}${filters.length ? ` WHERE ${filters.join(' AND ')}` : ''} ORDER BY ar.created_at DESC, ar.id DESC LIMIT 100`,
    params,
  );
}

export const maySee = (db, user, approvalId) => requestsFor(db, user, { id: Number(approvalId) }).length > 0;

/* ------------------------------- the steps ------------------------------- */

/** An account as a person: the name on its file, else the name it signs in with. */
export function personOf(db, userId) {
  const row = get(
    db,
    `SELECT u.username, r.key AS role, e.id, e.first_name_ar, e.last_name_ar, e.first_name_en, e.last_name_en
     FROM users u JOIN roles r ON r.id = u.role_id LEFT JOIN employees e ON e.id = u.employee_id WHERE u.id = ?`,
    [Number(userId)],
  );
  if (!row) return null;
  return row.id
    ? { id: row.id, nameAr: `${row.first_name_ar} ${row.last_name_ar}`, nameEn: `${row.first_name_en} ${row.last_name_en}` }
    : { id: null, nameAr: SEATS[row.role]?.nameAr || row.username || '', nameEn: SEATS[row.role]?.nameEn || row.username || '' };
}

function employeeName(db, employeeId) {
  const row = employeeId
    ? get(db, 'SELECT id, first_name_ar, last_name_ar, first_name_en, last_name_en FROM employees WHERE id = ?', [employeeId])
    : null;
  return row && { id: row.id, nameAr: `${row.first_name_ar} ${row.last_name_ar}`, nameEn: `${row.first_name_en} ${row.last_name_en}` };
}

/**
 * The road of a request, for whoever follows it. `state` is one of
 *   approved, rejected, skipped   it is done
 *   now                           its turn
 *   later                         not started
 *   dropped                       never needed: the request ended before it
 */
export function stepsOf(db, approval) {
  const now = currentStep(approval);
  const requester = requesterOf(db, approval);
  return approval.steps.map((step) => {
    const open = step.status === 'pending';
    const who = open && approval.status === 'pending' ? whoSigns(db, step, requester) : null;
    const shift = step.shift_id ? get(db, 'SELECT id, name_ar, name_en FROM shifts WHERE id = ?', [step.shift_id]) : null;
    return {
      level: step.level,
      approverRole: MANAGER_SEATS.includes(step.approver_role) ? 'department_manager' : step.approver_role,
      shift: shift && { id: shift.id, nameAr: shift.name_ar, nameEn: shift.name_en },
      status: step.status,
      state: !open ? step.status : same(step.id, now?.id) ? 'now' : who ? 'later' : 'dropped',
      // Whose turn it is or will be, as things stand today.
      people: who ? who.accounts.map((account) => personOf(db, account.userId)) : [],
      waitsOnSystem: Boolean(who?.standIn),
      why: who?.standIn ? who.why : null,
      decidedBy: step.approver_user_id ? personOf(db, step.approver_user_id) : null,
      standIn: Boolean(step.stand_in),
      inPlaceOf: step.stand_in ? employeeName(db, step.approver_employee_id) : null,
      comment: step.comment,
      decidedAt: step.decided_at,
    };
  });
}

/** Why a request was refused, as the signature that refused it says. */
export const refusalOf = (db, approval) =>
  get(db, "SELECT comment FROM approval_steps WHERE approval_request_id = ? AND status = 'rejected' ORDER BY level DESC LIMIT 1", [approval.id])
    ?.comment || null;

/* ---------------------------------- open ---------------------------------- */

/** Two seats in a row held by one person: he is asked once, in the higher seat. */
const HIGHER = ['substitute', 'accountant', 'finance_manager', 'department_manager', 'admin_manager', 'super_admin', 'owner'];

export function askOnce(steps) {
  const out = [];
  for (const step of steps) {
    const before = out.at(-1);
    // Two managers' steps are two shifts: they stay two, whoever answers for both today.
    if (before?.who && before.who === step.who && before.role !== step.role) {
      if (HIGHER.indexOf(step.role) > HIGHER.indexOf(before.role)) out[out.length - 1] = step;
      continue;
    }
    out.push(step);
  }
  return out;
}

function stepsFor(db, { companyId, requestType, requester, context = {}, levels }) {
  const chain = levels?.length
    ? levels
    : chainFor(db, {
        companyId,
        requestType,
        requester,
        shiftIds: context.shiftIds || (context.shiftId ? [context.shiftId] : []),
        substituteEmployeeId: context.substituteEmployeeId,
      });
  return askOnce(
    chain.map((level) => {
      const step = { approver_role: level.role, approver_employee_id: level.approverEmployeeId ?? null, shift_id: level.shiftId ?? null };
      return { ...level, who: seated(db, step, requester).accounts.map((account) => account.userId).join() };
    }),
  ).map((step, index, list) => ({
    ...step,
    level: index + 1,
    // A colleague with no account cannot answer: the request goes on to the manager, and says why.
    skipped: step.role === 'substitute' && !step.who && list.length > 1,
  }));
}

/** The road a request would take if it were sent now, for the person about to send it. */
export function previewSteps(db, { companyId, requestType, requester, context }) {
  const steps = stepsFor(db, { companyId, requestType, requester, context }).map((step) => ({
    id: step.level,
    level: step.level,
    approver_role: step.role,
    approver_employee_id: step.approverEmployeeId ?? null,
    shift_id: step.shiftId ?? null,
    status: step.skipped ? 'skipped' : 'pending',
  }));
  return stepsOf(db, { status: 'pending', current_level: 0, requester_employee_id: requester.id, steps });
}

/**
 * Opens a request with its steps and tells whoever is concerned. Returns its id.
 * `context` carries what only the request knows: the shifts it is about and the
 * substitute it names. A loan and a request to the fund bring their own `levels`.
 */
export function openApproval(db, { companyId, requestType, requestId, requester, titleAr, titleEn, context = {}, levels }) {
  const steps = stepsFor(db, { companyId, requestType, requester, context, levels });
  const approvalId = run(
    db,
    `INSERT INTO approval_requests
       (company_id, request_type, request_id, requester_employee_id, title_ar, title_en, status, current_level, total_levels)
     VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, ?)`,
    [
      companyId, requestType, requestId, requester.id, titleAr || null, titleEn || null,
      steps.find((step) => !step.skipped).level, steps.length,
    ],
  ).lastInsertRowid;
  for (const step of steps) {
    run(
      db,
      `INSERT INTO approval_steps
         (approval_request_id, level, approver_role, approver_employee_id, shift_id, status, comment, decided_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        approvalId, step.level, step.role, step.approverEmployeeId ?? null, step.shiftId ?? null,
        step.skipped ? 'skipped' : 'pending',
        step.skipped ? 'اتخطت تلقائياً: البديل ماعندهوش حساب دخول' : null,
        step.skipped ? new Date().toISOString() : null,
      ],
    );
  }

  const approval = getApproval(db, approvalId);
  const turn = tellSigners(db, approval);
  // The punch answers the employee itself, so an attendance day says it once.
  if (requestType !== 'attendance') {
    tellRequester(db, approval, 'sent', {
      type: 'request_sent',
      titleAr: 'طلبك اتبعت',
      titleEn: 'Your request was sent',
      bodyAr: `${titleAr || ''}. ${turn.ar}`,
      bodyEn: `${titleEn || ''}. ${turn.en}`,
    });
  }
  tellHr(db, approval, 'sent', { except: turn.userIds });
  return approvalId;
}

/* --------------------------------- decide --------------------------------- */

/**
 * Records a decision on the current step. `onFinal(approved, approval)` runs when
 * the request is settled, so each kind of request applies its own effects.
 */
export function decideApproval(db, { approvalId, user, decision, comment, onFinal, ip, batchId }) {
  return transaction(db, () => {
    const approval = getApproval(db, approvalId);
    if (!approval) throw notFound('الطلب ده مش موجود');
    if (approval.status !== 'pending') throw badRequest('الطلب ده اتاخد فيه قرار خلاص');
    const may = signing(db, user, approval);
    if (!may) throw forbidden('الخطوة دي مش عليك');

    const current = currentStep(approval);
    const approved = decision === 'approve';
    const now = new Date().toISOString();
    // The step keeps who signed. In a manager's seat it also keeps whose seat it was.
    const inPlaceOf = MANAGER_SEATS.includes(current.approver_role)
      ? may.standIn
        ? onlyManager(db, current, requesterOf(db, approval))
        : user.employeeId
      : current.approver_employee_id;
    run(
      db,
      `UPDATE approval_steps
       SET status = ?, comment = ?, decided_at = ?, approver_user_id = ?, approver_employee_id = ?, stand_in = ? WHERE id = ?`,
      [approved ? 'approved' : 'rejected', comment || null, now, user.id, inPlaceOf ?? null, may.standIn ? 1 : 0, current.id],
    );
    // Every decision is its own audit entry, even inside a bulk action, so the
    // record always says who approved this request, at which level, and when.
    run(
      db,
      `INSERT INTO audit_logs (company_id, actor_user_id, action, entity_type, entity_id, after_json, ip)
       VALUES (?, ?, 'approval.decide', 'approval_request', ?, ?, ?)`,
      [
        approval.company_id, user.id, String(approvalId),
        JSON.stringify({
          decision,
          level: current.level,
          seat: current.approver_role,
          standIn: may.standIn,
          requestType: approval.request_type,
          requestId: approval.request_id,
          batchId: batchId || null,
        }),
        ip || null,
      ],
    );

    const next = approved ? approval.steps.find((step) => step.level > current.level && step.status === 'pending') : null;
    const by = signature(db, user, current, may.standIn, inPlaceOf);
    if (next) {
      run(db, 'UPDATE approval_requests SET current_level = ? WHERE id = ?', [next.level, approvalId]);
      const turn = tellSigners(db, getApproval(db, approvalId));
      tellRequester(db, approval, `step:${current.id}`, {
        type: 'approval_progress',
        titleAr: `${by.ar} وافق على طلبك`,
        titleEn: `${by.en} approved your request`,
        bodyAr: `${approval.title_ar || ''}. ${turn.ar}`,
        bodyEn: `${approval.title_en || ''}. ${turn.en}`,
      });
      return { status: 'pending', nextLevel: next.level };
    }

    const status = approved ? 'approved' : 'rejected';
    run(db, 'UPDATE approval_requests SET status = ?, decided_at = ? WHERE id = ?', [status, now, approvalId]);
    const reason = comment ? `: ${comment}` : '';
    tellRequester(db, approval, 'ended', {
      type: `approval_${status}`,
      titleAr: approved ? 'تم اعتماد طلبك' : 'تم رفض طلبك',
      titleEn: approved ? 'Your request was approved' : 'Your request was rejected',
      bodyAr: `${approval.title_ar || ''}. ${by.ar} ${approved ? 'وافق، وده آخر توقيع' : 'رفض'}${reason}`,
      bodyEn: `${approval.title_en || ''}. ${by.en} ${approved ? 'approved, and that was the last signature' : 'refused'}${reason}`,
    });
    tellHr(db, approval, status, { except: [user.id] });
    onFinal?.(approved, { ...approval, status });
    return { status };
  });
}

/** Whose seat a system manager signs for: the manager on paper, when there is only one. */
function onlyManager(db, step, requester) {
  const named = managersFor(db, {
    departmentId: requester.department_id,
    shiftId: step.shift_id ?? shiftsOf(db, requester.id)[0] ?? null,
  }).filter((id) => !same(id, requester.id));
  return named.length === 1 ? named[0] : null;
}

/**
 * Ends a request without a signature: it was cancelled, or HR settled what it was
 * about. The step it stood on, if it was still open, says who and why.
 */
export function closeApproval(db, approvalId, { user, status, comment = null }) {
  const approval = approvalId ? getApproval(db, approvalId) : null;
  if (!approval) return;
  const step = currentStep(approval);
  const now = new Date().toISOString();
  run(db, 'UPDATE approval_requests SET status = ?, decided_at = ? WHERE id = ?', [status, now, approval.id]);
  if (step) {
    run(db, "UPDATE approval_steps SET status = 'skipped', comment = ?, decided_at = ?, approver_user_id = ? WHERE id = ?", [
      comment, now, user.id, step.id,
    ]);
  }
  tellHr(db, approval, status, { except: [user.id] });
}

/* ------------------------------ notifications ------------------------------ */

const listed = (names, or) => names.filter(Boolean).join(or);

/** Who is next, in words: the seat and whoever answers in it today. */
function turnOf(db, approval) {
  const step = currentStep(approval);
  const who = whoSigns(db, step, requesterOf(db, approval));
  const seat = who.standIn ? SEATS.super_admin : seatName(step.approver_role);
  const people = who.accounts.map((account) => personOf(db, account.userId));
  const ar = listed(people.map((person) => person.nameAr), ' أو ');
  const en = listed(people.map((person) => person.nameEn), ' or ');
  return {
    step,
    userIds: who.accounts.map((account) => account.userId),
    ar: `الدور دلوقتي على ${seat.nameAr}${ar && ar !== seat.nameAr ? ` (${ar})` : ''}`,
    en: `Next: ${seat.nameEn}${en && en !== seat.nameEn ? ` (${en})` : ''}`,
  };
}

/** Tells whoever must sign the step a request stands on. Safe to repeat: each is told once for a step. */
function tellSigners(db, approval) {
  const turn = turnOf(db, approval);
  const told = tellOnce(db, approval.company_id, `sign:${turn.step.id}`, turn.userIds, {
    type: 'approval_pending',
    titleAr: 'طلب بانتظار موافقتك',
    titleEn: 'A request is waiting for your approval',
    bodyAr: approval.title_ar || '',
    bodyEn: approval.title_en || '',
    link: '#/approvals',
  });
  return { ...turn, told };
}

/**
 * Tells whoever answers for an open request today and was not told yet: a manager
 * went on leave, a seat changed hands. Run by the timer and when a leave starts.
 */
export function tellWaitingSigners(db) {
  let told = 0;
  for (const { id } of all(db, "SELECT id FROM approval_requests WHERE status = 'pending'")) {
    const approval = getApproval(db, id);
    if (currentStep(approval)) told += tellSigners(db, approval).told;
  }
  return told;
}

const OWN_PAGE = { leave: '#/leaves', permission: '#/permits', loan: '#/loans', fellowship: '#/fellowship', attendance: '#/attendance/me' };

function tellRequester(db, approval, what, payload) {
  const accounts = accountsOfPeople(db, [approval.requester_employee_id]).map((account) => account.userId);
  tellOnce(db, approval.company_id, `request:${approval.id}:${what}`, accounts, {
    link: OWN_PAGE[approval.request_type] || '#/notifications',
    ...payload,
  });
}

const HR_WORDS = {
  sent: ['اتبعت', 'was sent'],
  approved: ['اتعمد', 'was approved'],
  rejected: ['اترفض', 'was refused'],
  cancelled: ['اتلغى', 'was cancelled'],
};

/** HR is told of leave and permits, for information: it does not sign them. */
function tellHr(db, approval, what, { except = [] } = {}) {
  if (!['leave', 'permission'].includes(approval.request_type)) return;
  const accounts = accountsOf(db, 'hr_manager').filter((account) => !same(account.employeeId, approval.requester_employee_id));
  tellOnce(
    db,
    approval.company_id,
    `hr:${approval.id}:${what}`,
    accounts.map((account) => account.userId).filter((id) => !except.some((other) => same(other, id))),
    {
      type: 'request_info',
      titleAr: `للعلم: طلب ${approval.request_type === 'leave' ? 'إجازة' : 'إذن'} ${HR_WORDS[what][0]}`,
      titleEn: `For information: a ${approval.request_type === 'leave' ? 'leave' : 'permit'} request ${HR_WORDS[what][1]}`,
      bodyAr: approval.title_ar || '',
      bodyEn: approval.title_en || '',
      link: approval.request_type === 'leave' ? '#/leaves' : '#/permits',
    },
  );
}

/** A signature in words: «name», or «the system manager in place of the seat». */
function signature(db, user, step, standIn, inPlaceOf) {
  const person = personOf(db, user.id) || {};
  const seat = seatName(step.approver_role);
  if (!standIn) {
    return {
      ar: person.nameAr && person.nameAr !== seat.nameAr ? `${person.nameAr} (${seat.nameAr})` : seat.nameAr,
      en: person.nameEn && person.nameEn !== seat.nameEn ? `${person.nameEn} (${seat.nameEn})` : seat.nameEn,
    };
  }
  const absent = employeeName(db, inPlaceOf);
  return {
    ar: `مدير النظام، مكان ${absent ? `${absent.nameAr} (${seat.nameAr})` : seat.nameAr}،`,
    en: `The system manager, in place of ${absent ? `${absent.nameEn} (${seat.nameEn})` : seat.nameEn},`,
  };
}

/** Tells the holders of a seat, or the person a step names. For requests that keep their own steps. */
export function notifyStepApprovers(db, companyId, step, payload) {
  const message = { type: 'approval_pending', link: '#/approvals', ...payload };
  const named = step.approverEmployeeId ?? step.approver_employee_id ?? null;
  if (named) return notifyEmployee(db, named, message);
  for (const account of accountsOf(db, step.role ?? step.approver_role)) notifyUser(db, account.userId, message);
  return null;
}
