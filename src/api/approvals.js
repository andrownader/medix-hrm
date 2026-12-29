import { can } from '../auth.js';
import { all, get, run, getSetting, companyTimezone } from '../db.js';
import { badRequest, conflict, forbidden, notFound } from '../http.js';
import { applyPermissionCover, computeMetrics, getShift } from '../services/attendance.js';
import { shiftForRecord } from '../services/shift-times.js';
import { requirePerm, scopeFor } from './core.js';
import { approverHasAccount, canDecide, decideApproval, getApproval, inboxFor, notifyStepApprovers } from '../services/approvals.js';
import { serializeRecord } from './attendance.js';
import { addDays, eachDate, toDateString, weekdayOf } from '../time.js';
import { isWorkingDay } from '../services/attendance.js';
import { fillRunLines } from './payroll.js';

export function registerApprovalRoutes(router) {
  router.get('/api/approvals/inbox', (ctx) => {
    requirePerm(ctx.user, 'notifications.view');
    const items = inboxFor(ctx.db, ctx.user).map((row) => ({
      id: row.id,
      requestType: row.request_type,
      requestId: row.request_id,
      titleAr: row.title_ar,
      titleEn: row.title_en,
      status: row.status,
      currentLevel: row.current_level,
      totalLevels: row.total_levels,
      approverRole: row.approver_role,
      createdAt: row.created_at,
      requester: {
        id: row.requester_employee_id,
        code: row.employee_code,
        nameAr: `${row.first_name_ar} ${row.last_name_ar}`,
        nameEn: `${row.first_name_en} ${row.last_name_en}`,
        departmentAr: row.department_ar,
        departmentEn: row.department_en,
      },
    }));
    return { items, count: items.length };
  });

  router.get('/api/approvals', (ctx) => {
    const status = ctx.query.get('status') || 'pending';
    const type = ctx.query.get('type');
    const scope = scopeFor(ctx.db, ctx.user);
    const filters = ['ar.status = ?'];
    const params = [status];
    if (type) {
      filters.push('ar.request_type = ?');
      params.push(type);
    }
    if (scope.selfOnly) {
      // Own requests, plus anything this person is an approver on.
      filters.push(
        `(ar.requester_employee_id = ? OR EXISTS (
           SELECT 1 FROM approval_steps s2
           WHERE s2.approval_request_id = ar.id
             AND (s2.approver_employee_id = ? OR s2.approver_role = ?)
         ))`,
      );
      params.push(scope.employeeId, scope.employeeId ?? -1, ctx.user.role);
    } else if (scope.departmentIds) {
      filters.push(`e.department_id IN (${scope.departmentIds.map(() => '?').join(',')})`);
      params.push(...scope.departmentIds);
      // A loan is between the employee and the money seats; its title carries the amount.
      if (!can(ctx.user, 'loans.view_all')) {
        filters.push("(ar.request_type <> 'loan' OR ar.requester_employee_id = ?)");
        params.push(ctx.user.employeeId ?? -1);
      }
    }
    const items = all(
      ctx.db,
      `SELECT ar.*, e.first_name_ar, e.last_name_ar, e.first_name_en, e.last_name_en, e.employee_code,
              d.name_ar AS department_ar, d.name_en AS department_en
       FROM approval_requests ar
       JOIN employees e ON e.id = ar.requester_employee_id
       JOIN departments d ON d.id = e.department_id
       WHERE ${filters.join(' AND ')}
       ORDER BY ar.created_at DESC LIMIT 100`,
      params,
    );
    return {
      items: items.map((row) => ({
        id: row.id,
        requestType: row.request_type,
        requestId: row.request_id,
        titleAr: row.title_ar,
        titleEn: row.title_en,
        status: row.status,
        currentLevel: row.current_level,
        totalLevels: row.total_levels,
        createdAt: row.created_at,
        decidedAt: row.decided_at,
        requester: {
          id: row.requester_employee_id,
          code: row.employee_code,
          nameAr: `${row.first_name_ar} ${row.last_name_ar}`,
          nameEn: `${row.first_name_en} ${row.last_name_en}`,
          departmentAr: row.department_ar,
          departmentEn: row.department_en,
        },
      })),
    };
  });

  router.get('/api/approvals/:id', (ctx) => {
    const approval = getApproval(ctx.db, Number(ctx.params.id));
    if (!approval) throw notFound('Approval request not found');
    const scope = scopeFor(ctx.db, ctx.user);
    const isParticipant = approval.requester_employee_id === ctx.user.employeeId;
    // A step can be held by a role rather than a named employee (the loan chain
    // is: the owner, the finance manager, the accounts manager). Whoever holds
    // the role of the current step must be able to open it, which is the same
    // rule that lets them decide on it. Once the request is settled there is no
    // current step any more, so a holder of any step in the chain keeps read
    // access to what they signed; deciding again is refused by decideApproval.
    const isStepApprover =
      approval.steps.some((s) => s.approver_employee_id === ctx.user.employeeId) ||
      holdsAccountStep(approval, ctx.user) ||
      canDecide(ctx.db, ctx.user, approval);
    // A step holder must be able to open the request they are asked to decide,
    // even when their role is otherwise scoped to their own records.
    if (scope.selfOnly && !isParticipant && !isStepApprover) throw forbidden();
    if (scope.departmentIds && !isParticipant && !isStepApprover) throw forbidden();

    const requester = get(
      ctx.db,
      `SELECT e.*, d.name_ar AS department_ar, d.name_en AS department_en
       FROM employees e JOIN departments d ON d.id = e.department_id WHERE e.id = ?`,
      [approval.requester_employee_id],
    );

    let detail = null;
    // The step the request is standing on, used below to say whether the owner can
    // move it on.
    const currentStep = approval.steps.find((s) => s.level === approval.current_level) || null;
    if (approval.request_type === 'leave') {
      const leave = get(
        ctx.db,
        `SELECT lr.*, lt.name_ar AS type_ar, lt.name_en AS type_en, lt.color,
                s.first_name_ar AS sub_first_ar, s.last_name_ar AS sub_last_ar,
                s.first_name_en AS sub_first_en, s.last_name_en AS sub_last_en,
                s.employee_code AS sub_code, sd.name_ar AS sub_department_ar,
                sd.name_en AS sub_department_en
         FROM leave_requests lr
         JOIN leave_types lt ON lt.id = lr.leave_type_id
         LEFT JOIN employees s ON s.id = lr.substitute_employee_id
         LEFT JOIN departments sd ON sd.id = s.department_id
         WHERE lr.id = ?`,
        [approval.request_id],
      );
      detail = leave
        ? {
            kind: 'leave',
            leaveTypeAr: leave.type_ar,
            leaveTypeEn: leave.type_en,
            color: leave.color,
            startDate: leave.start_date,
            endDate: leave.end_date,
            days: leave.days,
            reason: leave.reason,
            contactDuringLeave: leave.contact_during_leave,
            shifts: all(
              ctx.db,
              `SELECT lrs.shift_id, lrs.days, s.name_ar, s.name_en, s.start_time, s.end_time
               FROM leave_request_shifts lrs JOIN shifts s ON s.id = lrs.shift_id
               WHERE lrs.leave_request_id = ? ORDER BY s.start_time`,
              [leave.id],
            ).map((row) => ({
              id: row.shift_id,
              days: row.days,
              nameAr: row.name_ar,
              nameEn: row.name_en,
              startTime: row.start_time,
              endTime: row.end_time,
            })),
            attachmentNote: leave.attachment_path,
            substitute: leave.substitute_employee_id
              ? {
                  id: leave.substitute_employee_id,
                  code: leave.sub_code,
                  nameAr: `${leave.sub_first_ar} ${leave.sub_last_ar}`,
                  nameEn: `${leave.sub_first_en} ${leave.sub_last_en}`,
                  departmentAr: leave.sub_department_ar,
                  departmentEn: leave.sub_department_en,
                }
              : null,
          }
        : null;
    } else if (approval.request_type === 'attendance') {
      const record = get(ctx.db, 'SELECT * FROM attendance_records WHERE id = ?', [approval.request_id]);
      detail = record ? { kind: 'attendance', record: serializeRecord(record) } : null;
    } else if (approval.request_type === 'permission') {
      const request = get(ctx.db, 'SELECT * FROM permission_requests WHERE id = ?', [approval.request_id]);
      detail = request ? { kind: 'permission', ...request } : null;
    } else if (approval.request_type === 'loan') {
      const loan = get(ctx.db, 'SELECT * FROM loans WHERE id = ?', [approval.request_id]);
      if (loan) {
        const applied = all(
          ctx.db,
          'SELECT period_year, period_month, amount, applied_at FROM loan_deductions WHERE loan_id = ? ORDER BY period_year, period_month',
          [loan.id],
        );
        const employee = get(ctx.db, 'SELECT * FROM employees WHERE id = ?', [loan.employee_id]);
        const currentShift = get(
          ctx.db,
          `SELECT s.name_ar, s.name_en FROM employee_shifts es JOIN shifts s ON s.id = es.shift_id
           WHERE es.employee_id = ? ORDER BY es.is_primary DESC LIMIT 1`,
          [loan.employee_id],
        );
        // Until the money is released, say which month the first installment will
        // come from: the month after the release, as the owner decided.
        const expectedMonth = (() => {
          if (loan.first_deduction_month) return loan.first_deduction_month;
          const today = toDateString(new Date(), companyTimezone(ctx.db));
          const next = new Date(`${today}T00:00:00Z`);
          next.setUTCMonth(next.getUTCMonth() + 1);
          return next.toISOString().slice(0, 7);
        })();
        // The owner may change the amount or the months at his own step. When he
        // does, the number the employee asked for stays on the request, so the
        // finance and accounts steps see both figures instead of only the new one.
        const corrections = all(
          ctx.db,
          `SELECT a.before_json, a.after_json, a.created_at, u.username, u.email, e.first_name_ar, e.last_name_ar
           FROM audit_logs a
           LEFT JOIN users u ON u.id = a.actor_user_id
           LEFT JOIN employees e ON e.id = u.employee_id
           WHERE a.action = 'loan.adjust' AND a.entity_type = 'loan' AND a.entity_id = ?
           ORDER BY a.id`,
          [String(loan.id)],
        ).map((row) => {
          let before = null;
          let after = null;
          try {
            before = JSON.parse(row.before_json || 'null');
          } catch {
            before = null;
          }
          try {
            after = JSON.parse(row.after_json || 'null');
          } catch {
            after = null;
          }
          return {
            at: row.created_at,
            by: [row.first_name_ar, row.last_name_ar].filter(Boolean).join(' ') || row.username || row.email || null,
            fromAmount: before?.amount ?? null,
            fromMonths: before?.months ?? null,
            toAmount: after?.amount ?? null,
            toMonths: after?.months ?? null,
          };
        });
        const firstCorrection = corrections[0] || null;
        detail = {
          kind: 'loan',
          expectedFirstDeductionMonth: expectedMonth,
          id: loan.id,
          amount: loan.amount,
          months: loan.months,
          // What the employee actually asked for, before any correction.
          originalAmount: firstCorrection?.fromAmount ?? loan.amount,
          originalMonths: firstCorrection?.fromMonths ?? loan.months,
          adjusted: corrections.length > 0,
          corrections,
          installment: loan.installment,
          remainingAmount: loan.remaining_amount,
          status: loan.status,
          reason: loan.reason,
          firstDeductionMonth: loan.first_deduction_month,
          requestedAt: loan.requested_at,
          approvedAt: loan.approved_at,
          shiftRate: employee?.shift_rate ?? null,
          shiftAr: currentShift?.name_ar ?? null,
          shiftEn: currentShift?.name_en ?? null,
          canAdjust: Boolean(
            ctx.user.role === 'super_admin' &&
              loan.status === 'pending' &&
              Number(approval.current_level) === 1,
          ),
          deductions: applied.map((row) => ({
            year: row.period_year,
            month: row.period_month,
            amount: row.amount,
            applied: Boolean(row.applied_at),
          })),
        };
      }
    }

    return {
      approval: {
        id: approval.id,
        requestType: approval.request_type,
        requestId: approval.request_id,
        titleAr: approval.title_ar,
        titleEn: approval.title_en,
        status: approval.status,
        currentLevel: approval.current_level,
        totalLevels: approval.total_levels,
        createdAt: approval.created_at,
        decidedAt: approval.decided_at,
        steps: approval.steps.map((s) => ({
          level: s.level,
          approverRole: s.approver_role,
          approverAccounts: s.approver_employee_id
            ? accountUsernamesForEmployee(ctx.db, s.approver_employee_id)
            : accountUsernames(ctx.db, s.approver_role),
          shiftId: s.shift_id,
          shift: s.shift_id
            ? {
                id: s.shift_id,
                nameAr: get(ctx.db, 'SELECT name_ar FROM shifts WHERE id = ?', [s.shift_id])?.name_ar,
                nameEn: get(ctx.db, 'SELECT name_en FROM shifts WHERE id = ?', [s.shift_id])?.name_en,
              }
            : null,
          approverEmployeeId: s.approver_employee_id,
          approver: approverName(ctx.db, s.approver_employee_id),
          status: s.status,
          comment: s.comment,
          decidedAt: s.decided_at,
        })),
      },
      requester: {
        id: requester.id,
        code: requester.employee_code,
        nameAr: `${requester.first_name_ar} ${requester.last_name_ar}`,
        nameEn: `${requester.first_name_en} ${requester.last_name_en}`,
        departmentAr: requester.department_ar,
        departmentEn: requester.department_en,
        jobTitleAr: requester.job_title_ar,
        jobTitleEn: requester.job_title_en,
      },
      detail,
      canDecide: canDecide(ctx.db, ctx.user, approval),
      // A step that names a person with no login can be moved by the owner, and
      // only that kind of step: see the skip-step route below.
      canMoveStep: Boolean(
        ctx.user.role === 'super_admin' &&
          approval.status === 'pending' &&
          currentStep &&
          currentStep.status === 'pending' &&
          currentStep.approver_employee_id &&
          !approverHasAccount(ctx.db, currentStep.approver_employee_id),
      ),
    };
  });

  /**
   * Moving a step that nobody can sign.
   *
   * A step that names a person with no active login cannot be decided by anyone:
   * not by that person, and not by the owner, who never signs for a named
   * colleague. The owner may move that step on, and only that kind of step: a
   * step whose person does have an account is never taken away from them here.
   */
  router.post('/api/approvals/:id/skip-step', async (ctx) => {
    if (ctx.user.role !== 'super_admin') throw forbidden('الخطوة دي بتتحرك من صاحب العمل بس');
    const approval = getApproval(ctx.db, Number(ctx.params.id));
    if (!approval) throw notFound('الطلب غير موجود');
    if (approval.status !== 'pending') throw conflict('الطلب اتقفل خلاص، مفيش خطوة تتحرك');
    const current = approval.steps.find((s) => s.level === approval.current_level);
    if (!current || current.status !== 'pending') throw conflict('مفيش خطوة بانتظار');
    if (!current.approver_employee_id) {
      throw badRequest('الخطوة دي مش مربوطة بشخص، فاعتمدها من هنا على طول');
    }
    if (approverHasAccount(ctx.db, current.approver_employee_id)) {
      throw conflict('الخطوة دي ليها حساب دخول، فصاحبها هو اللي يعتمدها');
    }
    const next = approval.steps.find((s) => s.level > approval.current_level && s.status === 'pending');
    if (!next) {
      throw conflict('دي آخر خطوة، فمينفعش تتخطى: اعمل حساب دخول للشخص اللي فيها');
    }
    const body = await ctx.body().catch(() => ({}));
    const comment = String(
      body.comment || 'اتخطت من صاحب العمل: الشخص اللي في الخطوة دي ماعندهوش حساب دخول',
    ).slice(0, 300);
    run(
      ctx.db,
      'UPDATE approval_steps SET status = ?, comment = ?, decided_at = ?, approver_user_id = ? WHERE id = ?',
      ['skipped', comment, new Date().toISOString(), ctx.user.id, current.id],
    );
    run(ctx.db, 'UPDATE approval_requests SET current_level = ? WHERE id = ?', [next.level, approval.id]);
    run(
      ctx.db,
      `INSERT INTO audit_logs (company_id, actor_user_id, action, entity_type, entity_id, after_json, ip)
       VALUES (?, ?, 'approval.step.skipped', 'approval_request', ?, ?, ?)`,
      [
        ctx.user.companyId,
        ctx.user.id,
        String(approval.id),
        JSON.stringify({ level: current.level, movedTo: next.level, reason: 'no_account' }),
        ctx.ip,
      ],
    );
    notifyStepApprovers(ctx.db, approval.company_id, next, {
      titleAr: 'طلب جديد بانتظار موافقتك',
      titleEn: 'A request is waiting for your approval',
      bodyAr: approval.title_ar || '',
      bodyEn: approval.title_en || '',
    });
    const after = getApproval(ctx.db, approval.id);
    return { ok: true, currentLevel: next.level, canDecide: canDecide(ctx.db, ctx.user, after) };
  });

  /**
   * Bulk approval. Each request is decided on its own, through the same guarded
   * path as a single decision: the level must belong to this approver, the
   * request must still be pending, and every approval writes its own audit row.
   * Whatever cannot be decided is reported back with its reason instead of
   * being quietly counted as done.
   */
  router.post('/api/approvals/bulk', async (ctx) => {
    const body = await ctx.body();
    const decision = body.decision === 'approve' ? 'approve' : null;
    if (!decision) throw badRequest('Bulk decisions are limited to approve');
    const type = body.type ? String(body.type) : null;
    if (type && !['permission', 'leave', 'loan', 'attendance'].includes(type)) {
      throw badRequest('Unknown request type');
    }
    const ids = Array.isArray(body.ids)
      ? [...new Set(body.ids.map(Number).filter((value) => Number.isInteger(value) && value > 0))]
      : [];
    if (!ids.length && !type) throw badRequest('Choose the requests or a request type');
    if (ids.length > 200) throw badRequest('At most 200 requests in one action');

    const candidateIds = ids.length
      ? ids
      : all(
          ctx.db,
          "SELECT id FROM approval_requests WHERE status = 'pending' AND request_type = ? ORDER BY id",
          [type],
        ).map((row) => Number(row.id));

    const batchId = `batch-${Date.now()}-${Math.round(Math.random() * 1e6)}`;
    const results = [];
    for (const approvalId of candidateIds) {
      const approval = getApproval(ctx.db, approvalId);
      if (!approval) {
        results.push({ id: approvalId, ok: false, reason: 'not_found' });
        continue;
      }
      const summary = {
        id: approvalId,
        requestType: approval.request_type,
        titleAr: approval.title_ar,
        titleEn: approval.title_en,
        level: approval.current_level,
        totalLevels: approval.total_levels,
      };
      if (approval.status !== 'pending') {
        results.push({ ...summary, ok: false, reason: 'already_decided', status: approval.status });
        continue;
      }
      if (!canDecide(ctx.db, ctx.user, approval)) {
        results.push({ ...summary, ok: false, reason: 'not_your_level' });
        continue;
      }
      try {
        const decided = decideApproval(ctx.db, {
          approvalId,
          user: ctx.user,
          decision,
          comment: null,
          ip: ctx.ip,
          batchId,
          onFinal: (approved, settled) => applyOutcome(ctx, settled, approved),
        });
        results.push({ ...summary, ok: true, status: decided.status });
      } catch (error) {
        results.push({ ...summary, ok: false, reason: 'failed', message: error.message || 'failed' });
      }
    }

    const approvedCount = results.filter((item) => item.ok).length;
    return {
      batchId,
      decision,
      requested: results.length,
      approved: approvedCount,
      skipped: results.length - approvedCount,
      results,
    };
  });

  router.post('/api/approvals/:id/decide', async (ctx) => {
    const body = await ctx.body();
    const decision = body.decision === 'reject' ? 'reject' : body.decision === 'approve' ? 'approve' : null;
    if (!decision) throw badRequest('decision must be "approve" or "reject"');
    const comment = body.comment ? String(body.comment).slice(0, 500) : null;

    const result = decideApproval(ctx.db, {
      approvalId: Number(ctx.params.id),
      user: ctx.user,
      decision,
      comment,
      onFinal: (approved, approval) => applyOutcome(ctx, approval, approved),
    });
    return result;
  });
}

/**
 * The accounts that hold a role, by username. The owner, the finance manager and
 * the accounts manager approve as accounts, so the chain names "dr.ramy", not an
 * employee record that happens to be linked to the admin login.
 */
function accountUsernames(db, roleKey) {
  if (!roleKey) return [];
  const key = roleKey === 'owner' ? 'super_admin' : roleKey;
  if (!['super_admin', 'finance_manager', 'accountant', 'hr_manager'].includes(key)) return [];
  return all(
    db,
    `SELECT u.username, u.email FROM users u JOIN roles r ON r.id = u.role_id
     WHERE r.key = ? AND u.is_active = 1 ORDER BY u.id`,
    [key],
  ).map((row) => row.username || row.email);
}

/** The account roles: their steps are held by an account, not one employee. */
const ACCOUNT_STEP_ROLE = {
  owner: 'super_admin',
  super_admin: 'super_admin',
  hr_manager: 'hr_manager',
  finance_manager: 'finance_manager',
  accountant: 'accountant',
};

/**
 * Whether this user holds any step of the chain by account role. Used for read
 * access, so an approver can open what they signed after the request settled.
 */
export function holdsAccountStep(approval, user) {
  return (approval.steps || []).some((step) => ACCOUNT_STEP_ROLE[step.approver_role] === user.role);
}

/** The accounts behind a step that names one employee, so the step shows that person only. */
function accountUsernamesForEmployee(db, employeeId) {
  return all(
    db,
    'SELECT username, email FROM users WHERE employee_id = ? AND is_active = 1 ORDER BY id',
    [Number(employeeId)],
  ).map((row) => row.username || row.email);
}

/** The name behind an approval step, so the chain shows people, not just roles. */
function approverName(db, employeeId) {
  if (!employeeId) return null;
  const row = get(
    db,
    `SELECT id, employee_code, first_name_ar, last_name_ar, first_name_en, last_name_en
     FROM employees WHERE id = ?`,
    [employeeId],
  );
  if (!row) return null;
  return {
    id: row.id,
    code: row.employee_code,
    nameAr: `${row.first_name_ar} ${row.last_name_ar}`,
    nameEn: `${row.first_name_en} ${row.last_name_en}`,
  };
}

/** Side effects that belong to each request type, applied once the chain settles. */
/**
 * Rebuilds the draft payroll run for the month a permission belongs to.
 *
 * Only a draft: a run the owner has already approved is history, and quietly
 * changing a number he signed would be worse than the disagreement. The rebuild
 * is audited with its reason, so the change is visible in the log.
 */
function recomputeDraftMonth(ctx, request) {
  if (!request) return null;
  const year = Number(String(request.request_date).slice(0, 4));
  const month = Number(String(request.request_date).slice(5, 7));
  if (!Number.isInteger(year) || !Number.isInteger(month)) return null;
  const runRow = get(
    ctx.db,
    `SELECT * FROM payroll_runs WHERE company_id = ? AND period_year = ? AND period_month = ? AND status = 'draft'`,
    [ctx.user.companyId, year, month],
  );
  if (!runRow) return null;
  run(ctx.db, 'DELETE FROM loan_deductions WHERE run_id = ?', [runRow.id]);
  run(ctx.db, 'DELETE FROM payroll_lines WHERE run_id = ?', [runRow.id]);
  const employees = fillRunLines(ctx.db, runRow.id, year, month);
  run(
    ctx.db,
    `INSERT INTO audit_logs (company_id, actor_user_id, action, entity_type, entity_id, after_json, ip)
     VALUES (?, ?, 'payroll.run.recompute', 'payroll_run', ?, ?, ?)`,
    [
      ctx.user.companyId,
      ctx.user.id,
      String(runRow.id),
      JSON.stringify({ reason: 'permission.approved', permissionRequestId: request.id, year, month, employees }),
      ctx.ip || null,
    ],
  );
  return runRow.id;
}

/**
 * Exported so the tests can drive the real approval side effects (the leave
 * balance deduction, the attendance status) without going through HTTP.
 */
export function applyOutcome(ctx, approval, approved) {
  const now = new Date().toISOString();
  if (approval.request_type === 'attendance') {
    run(
      ctx.db,
      `UPDATE attendance_records
       SET approval_status = ?, approved_by_user_id = ?, approved_at = ?, updated_at = ?
       WHERE id = ?`,
      [approved ? 'approved' : 'rejected', ctx.user.id, now, now, approval.request_id],
    );
    return;
  }

  if (approval.request_type === 'leave') {
    const leave = get(ctx.db, 'SELECT * FROM leave_requests WHERE id = ?', [approval.request_id]);
    if (!leave) return;
    run(ctx.db, 'UPDATE leave_requests SET status = ?, decided_at = ? WHERE id = ?', [
      approved ? 'approved' : 'rejected',
      now,
      leave.id,
    ]);
    if (!approved) return;

    const leaveType = get(ctx.db, 'SELECT * FROM leave_types WHERE id = ?', [leave.leave_type_id]);
    const year = Number(leave.start_date.slice(0, 4));
    if (leaveType?.deducts_balance) {
      // Every shift the request covers pays its own share of the days.
      const covered = all(
        ctx.db,
        'SELECT shift_id, days FROM leave_request_shifts WHERE leave_request_id = ?',
        [leave.id],
      );
      const rows = covered.length ? covered : [{ shift_id: null, days: leave.days }];
      for (const row of rows) {
        const balance = get(
          ctx.db,
          `SELECT * FROM leave_balances
           WHERE employee_id = ? AND leave_type_id = ? AND year = ? AND shift_id IS ?`,
          [leave.employee_id, leave.leave_type_id, year, row.shift_id],
        );
        if (balance) {
          run(ctx.db, 'UPDATE leave_balances SET used_days = used_days + ? WHERE id = ?', [
            row.days,
            balance.id,
          ]);
        }
      }
      if (leaveType.key === 'regular') {
        run(ctx.db, 'UPDATE employees SET annual_leave_balance = MAX(0, annual_leave_balance - ?) WHERE id = ?', [
          leave.days,
          leave.employee_id,
        ]);
      }
      if (leaveType.key === 'sick') {
        run(ctx.db, 'UPDATE employees SET sick_leave_balance = MAX(0, sick_leave_balance - ?) WHERE id = ?', [
          leave.days,
          leave.employee_id,
        ]);
      }
    }

    // Reflect the leave on the attendance calendar for today onwards.
    const employee = get(ctx.db, 'SELECT * FROM employees WHERE id = ?', [leave.employee_id]);
    const shift = get(ctx.db, 'SELECT * FROM shifts WHERE id = ?', [employee.shift_id]);
    const tz = companyTimezone(ctx.db);
    const today = toDateString(new Date(), tz);
    for (const date of eachDate(leave.start_date, leave.end_date)) {
      if (date < today) continue;
      if (shift && !isWorkingDay(shift, date)) continue;
      const exists = get(
        ctx.db,
        'SELECT id FROM attendance_records WHERE employee_id = ? AND work_date = ? ORDER BY id LIMIT 1',
        [employee.id, date],
      );
      if (exists) continue;
      run(
        ctx.db,
        `INSERT INTO attendance_records (employee_id, work_date, shift_id, branch_id, status, approval_status, notes)
         VALUES (?, ?, ?, ?, 'on_leave', 'auto_approved', ?)`,
        [employee.id, date, employee.shift_id, employee.branch_id, `leave_request:${leave.id}`],
      );
    }
    return;
  }

  if (approval.request_type === 'permission') {
    run(ctx.db, 'UPDATE permission_requests SET status = ?, decided_at = ? WHERE id = ?', [
      approved ? 'approved' : 'rejected',
      now,
      approval.request_id,
    ]);
    // An approved permission is not lateness. When the punch was recorded before
    // the permission was signed, the record is corrected now so the payslip and
    // the screen agree with the approval.
    if (approved) {
      const request = get(ctx.db, 'SELECT * FROM permission_requests WHERE id = ?', [approval.request_id]);
      // Worked out again from the punch, so a second permission for the same day
      // is added to the first one's cover and never taken off twice.
      const records = request
        ? all(
            ctx.db,
            `SELECT * FROM attendance_records
             WHERE employee_id = ? AND work_date = ? AND check_in_at IS NOT NULL AND late_minutes > 0
               AND COALESCE(is_cancelled, 0) = 0 AND (? IS NULL OR shift_id = ?)`,
            [request.employee_id, request.request_date, request.shift_id, request.shift_id],
          )
        : [];
      for (const record of records) {
        const shift = shiftForRecord(
          ctx.db,
          getShift(ctx.db, record.shift_id) || get(ctx.db, 'SELECT * FROM shifts WHERE is_active = 1 ORDER BY id LIMIT 1'),
          record,
        );
        if (!shift) continue;
        const raw = computeMetrics({
          shift,
          workDate: record.work_date,
          checkInAt: record.check_in_at,
          checkOutAt: record.check_out_at,
          timeZone: companyTimezone(ctx.db),
        });
        const { covered, metrics } = applyPermissionCover(ctx.db, record.employee_id, record.work_date, raw, record.shift_id);
        if (!covered || metrics.lateMinutes >= Number(record.late_minutes)) continue;
        run(ctx.db, 'UPDATE attendance_records SET late_minutes = ?, status = ?, updated_at = ? WHERE id = ?', [
          metrics.lateMinutes, metrics.status, now, record.id,
        ]);
      }
      // A month that was prepared before this signature still carries the
      // deduction. Rebuild that draft so the payslip and the permission cannot
      // disagree. An approved or paid month is history and is never rewritten.
      recomputeDraftMonth(ctx, request);
    }
    return;
  }

  if (approval.request_type === 'loan') {
    const loan = get(ctx.db, 'SELECT * FROM loans WHERE id = ?', [approval.request_id]);
    if (!loan) return;
    if (!approved) {
      const rejectedStep = approval.steps?.find((step) => step.status === 'rejected');
      run(ctx.db, "UPDATE loans SET status = 'rejected', decision_note = ? WHERE id = ?", [
        rejectedStep?.comment || null,
        loan.id,
      ]);
      return;
    }
    // The last yes releases the money. The owner decided the first installment
    // comes from the month AFTER the release, so a November loan starts in the
    // December payroll.
    const tz = companyTimezone(ctx.db);
    const released = toDateString(new Date(), tz);
    const next = new Date(`${released}T00:00:00Z`);
    next.setUTCMonth(next.getUTCMonth() + 1);
    // A start month already agreed with finance wins over the automatic one.
    const month = loan.first_deduction_month || next.toISOString().slice(0, 7);
    run(
      ctx.db,
      `UPDATE loans SET status = 'approved', approved_at = ?, first_deduction_month = ?, remaining_amount = ?
       WHERE id = ?`,
      [now, month, loan.amount, loan.id],
    );
  }
}

export { weekdayOf, addDays };
