import { all, get, getSetting, run, transaction } from '../db.js';
import { badRequest, forbidden, notFound } from '../http.js';
import { notifyEmployee, notifyUser } from './notify.js';
import { readPolicy, expandChain, defaultChain } from './approval-policy.js';

/**
 * Configurable approval chains.
 *
 * A policy is a JSON array on `approval_policies`, e.g.
 *   [{ "level": 1, "role": "department_manager" }, { "level": 2, "role": "hr_manager" }]
 * Nothing about "employee -> manager -> HR" is hardcoded in the request handlers.
 */

export function policyLevels(db, companyId, requestType) {
  const row = get(
    db,
    'SELECT levels_json FROM approval_policies WHERE company_id = ? AND request_type = ? AND is_active = 1',
    [companyId, requestType],
  );
  let levels = [];
  if (row) {
    try {
      levels = JSON.parse(row.levels_json);
    } catch {
      levels = [];
    }
  }
  if (!Array.isArray(levels) || levels.length === 0) {
    levels = [{ level: 1, role: 'department_manager' }];
  }
  return levels.map((lvl, index) => ({
    level: Number(lvl.level ?? index + 1),
    role: String(lvl.role || 'department_manager'),
  }));
}

/**
 * Resolves the concrete approver employee for a role, given the requester.
 * `context` carries what only the request knows, such as the named substitute.
 */
export function resolveApproverEmployeeId(db, roleKey, requester, context = {}) {
  if (!requester) return null;
  if (roleKey === 'substitute') {
    return context.substituteEmployeeId ? Number(context.substituteEmployeeId) : null;
  }
  if (roleKey === 'owner') {
    // The owner's seat is pinned by an explicit setting, so the first step names
    // the person the owner chose rather than whoever happens to be the first
    // admin account. When the setting is empty, or the person it names has no
    // active account, the seat falls back to the first active super_admin so a
    // chain never stalls on a seat nobody can open.
    const pinned = Number(getSetting(db, 'approvals.owner_employee_id', 0)) || 0;
    if (pinned) {
      const holder = get(db, 'SELECT id FROM users WHERE employee_id = ? AND is_active = 1', [pinned]);
      if (holder) return pinned;
    }
    const row = get(
      db,
      `SELECT u.employee_id FROM users u JOIN roles r ON r.id = u.role_id
       WHERE r.key = 'super_admin' AND u.is_active = 1 AND u.employee_id IS NOT NULL
       ORDER BY u.id LIMIT 1`,
    );
    return row?.employee_id ?? null;
  }
  if (roleKey === 'shift_manager' || roleKey === 'department_manager') {
    // A unit set up with one manager answers with that person, whatever shift
    // the request covers: administration, accounts and sample collection.
    const departmentId = context.departmentId ?? requester.department_id ?? null;
    if (roleKey === 'department_manager' && departmentId) {
      const unit = get(db, 'SELECT manager_scope, manager_employee_id FROM departments WHERE id = ?', [
        Number(departmentId),
      ]);
      if (unit && unit.manager_scope === 'department' && unit.manager_employee_id) {
        if (Number(unit.manager_employee_id) !== Number(requester.id)) return Number(unit.manager_employee_id);
        return null;
      }
    }
    // The general manager of the shift this step covers. When the step names no
    // shift, the employee's own shifts decide (a single-shift person is the
    // normal case).
    const shiftIds = context.shiftId
      ? [Number(context.shiftId)]
      : all(db, 'SELECT shift_id FROM employee_shifts WHERE employee_id = ?', [requester.id]).map(
          (row) => row.shift_id,
        );
    let shiftManager = null;
    for (const shiftId of shiftIds) {
      const row = get(db, 'SELECT manager_employee_id FROM shifts WHERE id = ?', [shiftId]);
      const candidate = row?.manager_employee_id ?? null;
      if (candidate && candidate !== requester.id) {
        shiftManager = candidate;
        break;
      }
    }
    if (!shiftManager && shiftIds.length) {
      shiftManager = get(db, 'SELECT manager_employee_id FROM shifts WHERE id = ?', [shiftIds[0]])
        ?.manager_employee_id ?? null;
    }
    if (shiftManager && shiftManager !== requester.id) return shiftManager;
    if (roleKey === 'shift_manager') return shiftManager;
    // Attendance and permission keep their older fallbacks.
    if (requester.manager_id && requester.manager_id !== requester.id) return requester.manager_id;
    const dept = get(db, 'SELECT manager_employee_id FROM departments WHERE id = ?', [
      requester.department_id,
    ]);
    return dept?.manager_employee_id ?? null;
  }
  if (roleKey === 'finance_manager') {
    const holder = get(
      db,
      `SELECT u.employee_id FROM users u JOIN roles r ON r.id = u.role_id
       WHERE r.key = 'finance_manager' AND u.is_active = 1 AND u.employee_id IS NOT NULL ORDER BY u.id LIMIT 1`,
    );
    return holder?.employee_id ?? null;
  }
  if (roleKey === 'accountant') {
    const holder = get(
      db,
      `SELECT u.employee_id FROM users u JOIN roles r ON r.id = u.role_id
       WHERE r.key = 'accountant' AND u.is_active = 1 AND u.employee_id IS NOT NULL ORDER BY u.id LIMIT 1`,
    );
    if (holder?.employee_id) return holder.employee_id;
    // One person often runs both money seats. When nobody holds the accounts
    // role, the finance manager answers it, and the chain collapses the two
    // steps into the one decision he actually makes.
    const finance = get(
      db,
      `SELECT u.employee_id FROM users u JOIN roles r ON r.id = u.role_id
       WHERE r.key = 'finance_manager' AND u.is_active = 1 AND u.employee_id IS NOT NULL ORDER BY u.id LIMIT 1`,
    );
    return finance?.employee_id ?? null;
  }
  if (roleKey === 'hr_manager' || roleKey === 'super_admin') {
    const row = get(
      db,
      `SELECT u.employee_id FROM users u JOIN roles r ON r.id = u.role_id
       WHERE r.key = ? AND u.is_active = 1 AND u.employee_id IS NOT NULL ORDER BY u.id LIMIT 1`,
      [roleKey],
    );
    return row?.employee_id ?? null;
  }
  return null;
}

/**
 * Creates an approval request with its steps and notifies the first approver.
 * Returns the approval_requests id.
 */
/**
 * The leave chain for a request that names shifts: the substitute, then one step
 * per shift (its own general manager), then the owner. Two shifts that share a
 * manager collapse into one step, so nobody approves twice for the same person.
 *
 * A unit that keeps one manager for all its shifts skips the per-shift steps
 * entirely: its manager approves once, then the owner.
 */
export function leaveApprovalLevels(db, shiftIds, options = {}) {
  // The owner's saved chain wins when there is one: the seats before the owner
  // are his to choose. With no saved chain the code's default below applies, so
  // an untouched install behaves exactly as before.
  const saved = options.companyId ? readPolicy(db, options.companyId, 'leave') : null;
  if (saved) {
    let expanded = expandChain(db, saved, { shiftIds }).filter(
      (step) => !(step.role === 'substitute' && options.hasSubstitute === false),
    );
    // A unit that keeps one manager for all its shifts answers with that person
    // once, whatever the chain's manager seat is called.
    if (options.departmentId) {
      const unit = get(db, 'SELECT manager_scope, manager_employee_id FROM departments WHERE id = ?', [
        Number(options.departmentId),
      ]);
      if (unit && unit.manager_scope === 'department' && unit.manager_employee_id) {
        const at = expanded.findIndex((step) => step.role === 'shift_manager' || step.role === 'department_manager');
        if (at !== -1) {
          const rest = expanded.filter((step) => step.role !== 'shift_manager' && step.role !== 'department_manager');
          const ownerAt = rest.findIndex((step) => step.role === 'owner');
          const insertAt = ownerAt === -1 ? rest.length : ownerAt;
          rest.splice(insertAt, 0, { role: 'department_manager', departmentId: Number(options.departmentId) });
          expanded = rest;
        }
      }
    }
    if (!expanded.some((step) => step.role === 'owner')) expanded.push({ role: 'owner' });
    return renumber(expanded);
  }
  return defaultLeaveApprovalLevels(db, shiftIds, options);
}

/** The chain the code builds when the owner has not saved one. */
function defaultLeaveApprovalLevels(db, shiftIds, options = {}) {
  // A unit with nobody else in it has no colleague to cover the work, so the
  // substitute step is dropped instead of blocking the request forever. The
  // chain then starts at the manager, exactly like a shift with no manager
  // leaves no dead step.
  const levels = options.hasSubstitute === false ? [] : [{ level: 1, role: 'substitute' }];
  // A unit with a single manager approves once, for every shift its people miss.
  if (options.departmentId) {
    const unit = get(db, 'SELECT manager_scope, manager_employee_id FROM departments WHERE id = ?', [
      Number(options.departmentId),
    ]);
    if (unit && unit.manager_scope === 'department' && unit.manager_employee_id) {
      levels.push({ role: 'department_manager', departmentId: Number(options.departmentId) });
      levels.push({ role: 'owner' });
      return renumber(levels);
    }
  }
  const seen = new Set();
  let level = 2;
  for (const shiftId of shiftIds) {
    const manager = get(db, 'SELECT manager_employee_id FROM shifts WHERE id = ?', [shiftId])
      ?.manager_employee_id;
    // A shift whose manager seat is still empty gets no step: a step that
    // resolves to nobody would sit there and never be approved. The owner step
    // below still closes the chain.
    if (!manager) continue;
    const key = `m:${manager}`;
    if (seen.has(key)) continue;
    seen.add(key);
    levels.push({ level: level++, role: 'shift_manager', shiftId: Number(shiftId) });
  }
  levels.push({ level: level, role: 'owner' });
  return renumber(levels);
}

/**
 * Consecutive steps that land on the same person become one step: he decides
 * once, and the request moves on. Two different people in the same seat shape
 * stay two steps, so nothing else is collapsed.
 */
export function collapseConsecutiveSameApprover(steps) {
  const out = [];
  for (const step of steps) {
    const previous = out[out.length - 1];
    if (
      previous &&
      step.approverEmployeeId &&
      previous.approverEmployeeId === step.approverEmployeeId &&
      previous.status === step.status
    ) {
      previous.alsoRoles = [...(previous.alsoRoles || []), step.role];
      continue;
    }
    out.push({ ...step });
  }
  return out;
}

/** Steps are numbered from one in the order they were built. */
function renumber(levels) {
  return levels.map((level, index) => ({ ...level, level: index + 1 }));
}

/** Whether a named approver has an active login of his own. */
export function approverHasAccount(db, employeeId) {
  if (!employeeId) return false;
  const row = get(db, 'SELECT id FROM users WHERE employee_id = ? AND is_active = 1 LIMIT 1', [Number(employeeId)]);
  return Boolean(row);
}

export function openApproval(db, { companyId, requestType, requestId, requester, titleAr, titleEn, context = {}, levels: explicitLevels }) {
  let levels = explicitLevels?.length ? explicitLevels : policyLevels(db, companyId, requestType);
  // A chain the owner saved for this request type is expanded per request (a
  // shift-manager seat becomes one step per shift). With no saved chain the
  // code default above stands, so an untouched install keeps its old shape.
  if (!explicitLevels?.length) {
    const saved = readPolicy(db, companyId, requestType);
    if (saved) {
      const shiftIds = context.shiftIds || (context.shiftId ? [context.shiftId] : []);
      levels = expandChain(db, saved, { shiftIds });
    }
  }
  const steps = [];
  for (const level of levels) {
    let approverEmployeeId = resolveApproverEmployeeId(db, level.role, requester, {
      ...context,
      shiftId: level.shiftId ?? context.shiftId,
    });
    // Nobody approves their own request: skip a level that resolves to the requester.
    // A seat with nobody in it stays pending on purpose: for money, a chain that
    // silently loses a step is worse than a request that waits for the role to be
    // filled. The leave chain avoids the shape by not building empty steps at all.
    const status = approverEmployeeId && approverEmployeeId === requester.id ? 'skipped' : 'pending';
    steps.push({ ...level, approverEmployeeId, status, shiftId: level.shiftId ?? null });
  }
  // One person in two consecutive seats is asked once, not twice.
  const collapsed = collapseConsecutiveSameApprover(steps);
  steps.length = 0;
  steps.push(...collapsed.map((step, index) => ({ ...step, level: index + 1 })));

  // A step that names a person with no active login can never be signed: not by
  // that person, and not by the owner, who never signs for a named colleague. A
  // colleague picked as a substitute who has no account therefore used to freeze
  // the whole leave. Such a step is skipped when the chain is built, and the
  // reason is written on the step so the timeline says why. The owner's own step
  // is never skipped, and nothing is skipped if it would leave the request with
  // no step to land on.
  const accountless = steps.filter(
    (step) =>
      step.status === 'pending' &&
      step.role !== 'owner' &&
      step.approverEmployeeId &&
      !approverHasAccount(db, step.approverEmployeeId),
  );
  if (accountless.length) {
    const remaining = steps.filter((step) => step.status === 'pending' && !accountless.includes(step));
    if (remaining.length) {
      for (const step of accountless) {
        step.status = 'skipped';
        step.comment = 'اتخطى تلقائياً: الشخص اللي في الخطوة دي ماعندهوش حساب دخول';
      }
    }
  }

  const firstPending = steps.find((s) => s.status === 'pending');
  const allSkipped = !firstPending;

  const created = run(
    db,
    `INSERT INTO approval_requests
       (company_id, request_type, request_id, requester_employee_id, title_ar, title_en,
        status, current_level, total_levels)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      companyId,
      requestType,
      requestId,
      requester.id,
      titleAr || null,
      titleEn || null,
      allSkipped ? 'approved' : 'pending',
      firstPending ? firstPending.level : steps.length,
      steps.length,
    ],
  );
  const approvalId = created.lastInsertRowid;

  for (const step of steps) {
    run(
      db,
      `INSERT INTO approval_steps
         (approval_request_id, level, approver_role, approver_employee_id, shift_id, status, comment, decided_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        approvalId,
        step.level,
        step.role,
        step.approverEmployeeId,
        step.shiftId ?? null,
        step.status,
        step.comment ?? null,
        step.status === 'skipped' ? new Date().toISOString() : null,
      ],
    );
  }

  if (firstPending) {
    notifyStepApprovers(db, companyId, firstPending, {
      titleAr: 'طلب جديد بانتظار موافقتك',
      titleEn: 'A request is waiting for your approval',
      bodyAr: titleAr || '',
      bodyEn: titleEn || '',
    });
  }

  return approvalId;
}

/**
 * Notifies whoever holds a step: the named employee when the step resolved to
 * one, otherwise every active account with the matching role (the owner step
 * falls back to the admin accounts).
 */
export function notifyStepApprovers(db, companyId, step, payload) {
  // Steps arrive in two shapes: the one openApproval builds, and the row read
  // back from approval_steps.
  const role = step.role ?? step.approver_role;
  const approverEmployeeId = step.approverEmployeeId ?? step.approver_employee_id ?? null;
  const message = { type: 'approval_pending', link: '#/approvals', ...payload };
  if (approverEmployeeId) {
    notifyEmployee(db, approverEmployeeId, message);
    return;
  }
  const roleKey = role === 'owner' ? 'super_admin' : role;
  const users = all(
    db,
    `SELECT u.id FROM users u JOIN roles r ON r.id = u.role_id
     WHERE r.key = ? AND u.is_active = 1 AND (? IS NULL OR u.company_id = ?)`,
    [roleKey, companyId, companyId],
  );
  for (const user of users) notifyUser(db, user.id, message);
}

export function getApproval(db, approvalId) {
  const request = get(db, 'SELECT * FROM approval_requests WHERE id = ?', [approvalId]);
  if (!request) return null;
  const steps = all(db, 'SELECT * FROM approval_steps WHERE approval_request_id = ? ORDER BY level', [
    approvalId,
  ]);
  return { ...request, steps };
}

/**
 * Seats that belong to one person. A manager or a substitute is chosen for this
 * request, so nobody else signs for him. The account seats (owner, finance,
 * accounts, HR) are open to every active account of that role, whoever the step
 * happens to name.
 */
const PERSONAL_SEATS = ['department_manager', 'shift_manager', 'substitute'];

/** Whether `user` may decide the current step of this approval. */
export function canDecide(db, user, approval) {
  if (!approval || approval.status !== 'pending') return false;
  const current = approval.steps.find((s) => s.level === approval.current_level);
  if (!current || current.status !== 'pending') return false;
  // Nobody signs their own request, whatever seat they hold. A loan the owner
  // raises himself therefore waits for another account: it does not quietly
  // become a two-signature loan.
  if (
    approval.requester_employee_id &&
    user.employeeId &&
    Number(approval.requester_employee_id) === Number(user.employeeId)
  ) {
    return false;
  }
  if (current.approver_employee_id) {
    if (Number(current.approver_employee_id) === Number(user.employeeId)) return true;
    if (PERSONAL_SEATS.includes(current.approver_role)) return false;
  }
  // A step held by a role is decided by somebody who actually holds that role.
  // The owner's seat is the super_admin one, which is why the owner signs as an
  // admin account.
  const seatRole = current.approver_role === 'owner' ? 'super_admin' : current.approver_role;
  if (seatRole === user.role) return true;
  // A seat nobody holds at all must not stall the request for ever: the owner
  // steps in as the last resort. A seat that IS held is never signed for them,
  // and this only ever covers the account seats - a substitute or a shift
  // manager is a named person, never a role somebody can cover.
  const ACCOUNT_SEATS = new Set(['owner', 'super_admin', 'finance_manager', 'accountant', 'hr_manager']);
  if (
    user.role === 'super_admin' &&
    ACCOUNT_SEATS.has(current.approver_role) &&
    !seatHasHolder(db, seatRole, approval.company_id)
  ) {
    return true;
  }
  return false;
}

/** Whether any active account holds a seat. An empty seat is the only one the owner may cover. */
function seatHasHolder(db, roleKey, companyId) {
  if (!roleKey) return false;
  const row = get(
    db,
    `SELECT u.id FROM users u JOIN roles r ON r.id = u.role_id
     WHERE r.key = ? AND u.is_active = 1 AND (? IS NULL OR u.company_id = ?) LIMIT 1`,
    [roleKey, companyId, companyId],
  );
  return Boolean(row);
}

/**
 * Records a decision on the current step.
 * `onFinal` is called with (approved:boolean) when the whole request is settled,
 * so each request type applies its own side effects (balance deduction, etc).
 */
export function decideApproval(db, { approvalId, user, decision, comment, onFinal, ip, batchId }) {
  return transaction(db, () => {
    const approval = getApproval(db, approvalId);
    if (!approval) throw notFound('Approval request not found');
    if (approval.status !== 'pending') throw badRequest('This request has already been decided');
    if (!canDecide(db, user, approval)) throw forbidden('You are not the approver for this step');

    const current = approval.steps.find((s) => s.level === approval.current_level);
    const approved = decision === 'approve';
    const now = new Date().toISOString();

    run(
      db,
      `UPDATE approval_steps SET status = ?, comment = ?, decided_at = ?, approver_user_id = ?
       WHERE id = ?`,
      [approved ? 'approved' : 'rejected', comment || null, now, user.id, current.id],
    );

    // Every decision is its own audit entry, even inside a bulk action, so the
    // record always says who approved this request, at which level, and when.
    run(
      db,
      `INSERT INTO audit_logs (company_id, actor_user_id, action, entity_type, entity_id, after_json, ip)
       VALUES (?, ?, 'approval.decide', 'approval_request', ?, ?, ?)`,
      [
        approval.company_id,
        user.id,
        String(approvalId),
        JSON.stringify({
          decision,
          level: current.level,
          requestType: approval.request_type,
          requestId: approval.request_id,
          batchId: batchId || null,
        }),
        ip || null,
      ],
    );

    if (!approved) {
      // One rejection ends the request: the substitute, the manager and the
      // owner each hold a veto, and the chain does not continue past it.
      run(db, "UPDATE approval_requests SET status = 'rejected', decided_at = ? WHERE id = ?", [
        now,
        approvalId,
      ]);
      notifyEmployee(db, approval.requester_employee_id, {
        type: 'approval_rejected',
        titleAr: 'تم رفض طلبك',
        titleEn: 'Your request was rejected',
        bodyAr: comment || approval.title_ar || '',
        bodyEn: comment || approval.title_en || '',
        link: '#/notifications',
      });
      onFinal?.(false, { ...approval, status: 'rejected' });
      return { status: 'rejected' };
    }

    const next = approval.steps.find((s) => s.level > current.level && s.status === 'pending');
    if (next) {
      run(db, 'UPDATE approval_requests SET current_level = ? WHERE id = ?', [next.level, approvalId]);
      notifyStepApprovers(db, approval.company_id, next, {
        titleAr: 'طلب بانتظار موافقتك',
        titleEn: 'A request is waiting for your approval',
        bodyAr: approval.title_ar || '',
        bodyEn: approval.title_en || '',
      });
      return { status: 'pending', nextLevel: next.level };
    }

    run(db, "UPDATE approval_requests SET status = 'approved', decided_at = ? WHERE id = ?", [
      now,
      approvalId,
    ]);
    notifyEmployee(db, approval.requester_employee_id, {
      type: 'approval_approved',
      titleAr: 'تم اعتماد طلبك',
      titleEn: 'Your request was approved',
      bodyAr: approval.title_ar || '',
      bodyEn: approval.title_en || '',
      link: '#/notifications',
    });
    onFinal?.(true, { ...approval, status: 'approved' });
    return { status: 'approved' };
  });
}

/**
 * SQL for "the step `s` is waiting on this user", with stepIsMineParams(user).
 * The inbox and the dashboard share it, so they can never disagree.
 */
export const STEP_IS_MINE = `(s.approver_employee_id = ?
            OR (s.approver_role = ? AND (s.approver_employee_id IS NULL
                OR s.approver_role NOT IN (${PERSONAL_SEATS.map((seat) => `'${seat}'`).join(', ')})))
            OR (s.approver_role = 'owner' AND ? = 'super_admin')
            OR (s.approver_employee_id IS NULL AND ? = 'super_admin'))`;

export function stepIsMineParams(user) {
  return [user.employeeId ?? -1, user.role, user.role, user.role];
}

/** Pending approvals this user can act on, with request context. */
export function inboxFor(db, user) {
  const rows = all(
    db,
    `SELECT ar.*, e.first_name_ar, e.last_name_ar, e.first_name_en, e.last_name_en,
            e.employee_code, d.name_ar AS department_ar, d.name_en AS department_en,
            s.level AS current_level_no, s.approver_role, s.shift_id AS current_shift_id,
            sh.name_ar AS shift_ar, sh.name_en AS shift_en
     FROM approval_requests ar
     JOIN approval_steps s ON s.approval_request_id = ar.id AND s.level = ar.current_level
     JOIN employees e ON e.id = ar.requester_employee_id
     JOIN departments d ON d.id = e.department_id
     LEFT JOIN shifts sh ON sh.id = s.shift_id
     WHERE ar.status = 'pending' AND s.status = 'pending'
       AND ${STEP_IS_MINE}
     ORDER BY ar.created_at DESC`,
    stepIsMineParams(user),
  );
  return rows;
}
