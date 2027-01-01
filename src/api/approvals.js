import { all, get, run, companyTimezone } from '../db.js';
import { badRequest, forbidden, notFound } from '../http.js';
import { getShift, refreshLateness, workingDays } from '../services/attendance.js';
import { parseWeeklyOff, worksOn } from '../services/weekly-off.js';
import { requirePerm } from './core.js';
import {
  decideApproval,
  getApproval,
  inboxFor,
  isPrivate,
  maySee,
  personOf,
  refusalOf,
  requestsFor,
  signing,
  stepsOf,
  tellWaitingSigners,
} from '../services/approvals.js';
import { fillFreePlaces, leaveCharges, sumCharges, takeLeaveDays } from '../services/leave-days.js';
import { reportFor } from '../services/photos.js';
import { actsAsOwner } from '../services/seats.js';
import { serializeRecord } from './attendance.js';
import { eachDate, toDateString } from '../time.js';
import { nextPeriod } from '../services/loan-table.js';
import { priceLoansAgain } from './draft-months.js';
import { fundDetail, settleFund } from './fellowship.js';
import { loanOutlook } from './loans.js';
import { fillRunLines } from './payroll.js';

/** The database writes its own times in UTC without saying so; the screens read ISO. */
const iso = (value) => (value && !value.includes('T') ? `${value.replace(' ', 'T')}Z` : value);

/** One request in a list. */
const shapeRow = (row) => ({
  id: row.id,
  requestType: row.request_type,
  requestId: row.request_id,
  titleAr: row.title_ar,
  titleEn: row.title_en,
  status: row.status,
  currentLevel: row.current_level,
  totalLevels: row.total_levels,
  createdAt: iso(row.created_at),
  decidedAt: iso(row.decided_at),
  requester: {
    id: row.requester_employee_id,
    code: row.employee_code,
    nameAr: `${row.first_name_ar} ${row.last_name_ar}`,
    nameEn: `${row.first_name_en} ${row.last_name_en}`,
    departmentAr: row.department_ar,
    departmentEn: row.department_en,
  },
});

/** A request the caller may read, or an answer that does not say whether it exists. */
function readable(ctx) {
  const approval = getApproval(ctx.db, Number(ctx.params.id));
  if (!approval || hiddenFrom(ctx, approval)) throw notFound('الطلب ده مش موجود');
  if (!maySee(ctx.db, ctx.user, approval.id)) throw forbidden();
  return approval;
}

/** A loan or a request to the fund that this account may not know of: it answers like a number never used. */
const hiddenFrom = (ctx, approval) => isPrivate(approval) && !maySee(ctx.db, ctx.user, approval.id);

/** For whoever signs a loan from the list: what the employee still owes, and when this one would start. */
function owedBeside(db, row) {
  if (row.request_type !== 'loan' || row.status !== 'pending') return {};
  const loan = get(db, 'SELECT * FROM loans WHERE id = ?', [row.request_id]);
  const outlook = loan && loanOutlook(db, loan);
  return outlook?.openLeft ? { openLeft: outlook.openLeft, startsMonth: outlook.starts } : {};
}

/** What HR put right afterwards on the permit or the day a request was about: who, when and why. */
function correctionsOf(db, approval) {
  const rows =
    approval.request_type === 'permission'
      ? all(
          db,
          `SELECT actor_user_id AS user_id, created_at, json_extract(after_json, '$.reason') AS reason,
                  json_extract(after_json, '$.status') AS status
           FROM audit_logs WHERE action = 'permission.correct' AND entity_type = 'permission_request' AND entity_id = ? ORDER BY id`,
          [String(approval.request_id)],
        )
      : approval.request_type === 'attendance'
        ? all(
            db,
            `SELECT corrected_by_user_id AS user_id, created_at, reason, NULL AS status
             FROM attendance_corrections WHERE attendance_record_id = ? ORDER BY id`,
            [approval.request_id],
          )
        : [];
  return rows.map((row) => ({ by: personOf(db, row.user_id), at: iso(row.created_at), reason: row.reason, status: row.status }));
}

/** What a user may do with a request: sign it, and whether that is in somebody's place. */
function rights(ctx, approval) {
  const may = signing(ctx.db, ctx.user, approval);
  return { canDecide: Boolean(may), signsForOther: Boolean(may?.standIn) };
}

export function registerApprovalRoutes(router) {
  router.get('/api/approvals/inbox', (ctx) => {
    const items = inboxFor(ctx.db, ctx.user).map((row) => ({ ...shapeRow(row), approverRole: row.approver_role, ...owedBeside(ctx.db, row) }));
    return { items, count: items.length };
  });

  router.get('/api/approvals', (ctx) => {
    const status = ctx.query.get('status') || 'pending';
    const items = requestsFor(ctx.db, ctx.user, { status, type: ctx.query.get('type') || undefined });
    return {
      items: items.map((row) => {
        if (row.status !== 'pending') return shapeRow(row);
        const approval = getApproval(ctx.db, row.id);
        return { ...shapeRow(row), ...owedBeside(ctx.db, row), ...rights(ctx, approval), turn: stepsOf(ctx.db, approval).find((step) => step.state === 'now') || null };
      }),
    };
  });

  /** The road of one request, for whoever asked for it and whoever may read it. */
  router.get('/api/approvals/:id/steps', (ctx) => {
    const approval = readable(ctx);
    return {
      id: approval.id,
      status: approval.status,
      titleAr: approval.title_ar,
      titleEn: approval.title_en,
      createdAt: iso(approval.created_at),
      steps: stepsOf(ctx.db, approval),
      corrections: correctionsOf(ctx.db, approval),
    };
  });

  router.get('/api/approvals/:id', (ctx) => {
    const approval = readable(ctx);
    const requester = get(
      ctx.db,
      `SELECT e.*, d.name_ar AS department_ar, d.name_en AS department_en
       FROM employees e JOIN departments d ON d.id = e.department_id WHERE e.id = ?`,
      [approval.requester_employee_id],
    );

    let detail = null;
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
            charges: sumCharges(leaveCharges(ctx.db, leave)),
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
            report: reportFor(ctx.db, ctx.user, leave),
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
      const permit = get(ctx.db, 'SELECT * FROM permission_requests WHERE id = ?', [approval.request_id]);
      const shift = permit && getShift(ctx.db, permit.shift_id);
      detail = permit
        ? {
            kind: 'permission',
            permitKind: permit.kind,
            date: permit.request_date,
            startTime: permit.start_time,
            endTime: permit.end_time,
            minutes: permit.minutes,
            reason: permit.reason,
            shift: shift && { id: shift.id, nameAr: shift.name_ar, nameEn: shift.name_en },
          }
        : null;
    } else if (approval.request_type === 'loan') {
      const loan = get(ctx.db, 'SELECT * FROM loans WHERE id = ?', [approval.request_id]);
      if (loan) {
        const applied = all(
          ctx.db,
          'SELECT period_year, period_month, amount, applied_at FROM loan_deductions WHERE loan_id = ? ORDER BY period_year, period_month',
          [loan.id],
        );
        const currentShift = get(
          ctx.db,
          `SELECT s.name_ar, s.name_en FROM employee_shifts es JOIN shifts s ON s.id = es.shift_id
           WHERE es.employee_id = ? ORDER BY es.is_primary DESC LIMIT 1`,
          [loan.employee_id],
        );
        // What he still owes on other loans, and the months this one would run: the
        // month after the release, or after the last instalment of the one before it.
        const outlook = loanOutlook(ctx.db, loan);
        // The owner may change the amount or the months at his own step. When he
        // does, the number the employee asked for stays on the request, so the
        // finance and accounts steps see both figures instead of only the new one.
        const corrections = all(
          ctx.db,
          `SELECT a.before_json, a.after_json, a.created_at, r.name_ar AS role_ar, e.first_name_ar, e.last_name_ar
           FROM audit_logs a
           LEFT JOIN users u ON u.id = a.actor_user_id
           LEFT JOIN roles r ON r.id = u.role_id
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
            by: [row.first_name_ar, row.last_name_ar].filter(Boolean).join(' ') || row.role_ar || null,
            fromAmount: before?.amount ?? null,
            fromMonths: before?.months ?? null,
            toAmount: after?.amount ?? null,
            toMonths: after?.months ?? null,
          };
        });
        const firstCorrection = corrections[0] || null;
        detail = {
          kind: 'loan',
          expectedFirstDeductionMonth: outlook.starts || loan.first_deduction_month,
          expectedLastDeductionMonth: outlook.ends,
          openLoans: outlook.openLoans,
          openLeft: outlook.openLeft,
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
          firstDeductionMonth: loan.status === 'pending' ? null : outlook.starts || loan.first_deduction_month,
          requestedAt: loan.requested_at,
          approvedAt: loan.approved_at,
          shiftAr: currentShift?.name_ar ?? null,
          shiftEn: currentShift?.name_en ?? null,
          canAdjust: Boolean(
            actsAsOwner(ctx.user) &&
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
    } else if (approval.request_type === 'fellowship') {
      detail = fundDetail(ctx, approval);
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
        createdAt: iso(approval.created_at),
        decidedAt: iso(approval.decided_at),
        steps: stepsOf(ctx.db, approval),
        corrections: correctionsOf(ctx.db, approval),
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
      ...rights(ctx, approval),
    };
  });

  /**
   * Bulk approval of what waits on the caller: exactly the requests in his list.
   * Signing in somebody's place is done from the request itself, one at a time.
   * Each request goes through the same guarded path as a single decision and
   * writes its own audit row, and whatever is not decided says why.
   */
  router.post('/api/approvals/bulk', async (ctx) => {
    const body = await ctx.body();
    if (body.decision !== 'approve') throw badRequest('القرار الجماعي للموافقة بس. الرفض لكل طلب لوحده ومعاه السبب');
    const type = body.type ? String(body.type) : null;
    if (type && !['permission', 'leave', 'loan', 'attendance', 'fellowship'].includes(type)) {
      throw badRequest('Unknown request type');
    }
    const ids = Array.isArray(body.ids)
      ? [...new Set(body.ids.map(Number).filter((value) => Number.isInteger(value) && value > 0))]
      : [];
    if (!ids.length && !type) throw badRequest('اختار الطلبات أو نوع الطلب');
    if (ids.length > 200) throw badRequest('أقصى عدد في المرة الواحدة 200 طلب');

    const candidateIds = ids.length
      ? ids
      : inboxFor(ctx.db, ctx.user).filter((row) => row.request_type === type).map((row) => Number(row.id));

    const batchId = `batch-${Date.now()}-${Math.round(Math.random() * 1e6)}`;
    const results = [];
    for (const approvalId of candidateIds) {
      const approval = getApproval(ctx.db, approvalId);
      if (!approval || hiddenFrom(ctx, approval)) {
        results.push({ id: approvalId, ok: false, reason: 'not_found' });
        continue;
      }
      const mine = approval.status === 'pending' && signing(ctx.db, ctx.user, approval)?.mine;
      // A request the caller may not read is not described to him.
      if (!mine && !maySee(ctx.db, ctx.user, approvalId)) {
        results.push({ id: approvalId, ok: false, reason: 'not_your_level' });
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
      if (!mine) {
        results.push({ ...summary, ok: false, reason: 'not_your_level' });
        continue;
      }
      try {
        const decided = decideApproval(ctx.db, {
          approvalId,
          user: ctx.user,
          decision: 'approve',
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
      decision: 'approve',
      requested: results.length,
      approved: approvedCount,
      skipped: results.length - approvedCount,
      results,
    };
  });

  router.post('/api/approvals/:id/decide', async (ctx) => {
    const body = await ctx.body();
    const decision = ['approve', 'reject'].includes(body.decision) ? body.decision : null;
    if (!decision) throw badRequest('decision must be "approve" or "reject"');
    const comment = body.comment ? String(body.comment).trim().slice(0, 500) : null;
    // Whoever asked reads why he was refused.
    if (decision === 'reject' && !comment) throw badRequest('اكتب سبب الرفض، صاحب الطلب هيقراه', { field: 'comment' });
    const asked = getApproval(ctx.db, Number(ctx.params.id));
    if (asked && hiddenFrom(ctx, asked)) throw notFound('الطلب ده مش موجود');

    return decideApproval(ctx.db, {
      approvalId: Number(ctx.params.id),
      user: ctx.user,
      decision,
      comment,
      ip: ctx.ip,
      onFinal: (approved, approval) => applyOutcome(ctx, approval, approved),
    });
  });
}

/* ------------------------------ what follows ------------------------------ */

/**
 * Rebuilds the draft payroll run for the month a permit belongs to.
 *
 * Only a draft: a run the owner has already approved is history, and quietly
 * changing a number he signed would be worse than the disagreement. The rebuild
 * is audited with its reason, so the change is visible in the log.
 */
export function recomputeDraftMonth(ctx, request, reason) {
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
      JSON.stringify({ reason, permissionRequestId: request.id, year, month, employees }),
      ctx.ip || null,
    ],
  );
  return runRow.id;
}

/** What each kind of request does once it is settled. Runs in the same transaction as the last signature. */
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
    if (!approved) {
      fillFreePlaces(ctx.db, leave);
      return;
    }
    takeLeaveDays(ctx.db, leave);

    // Reflect the leave on the attendance calendar for today onwards.
    const employee = get(ctx.db, 'SELECT * FROM employees WHERE id = ?', [leave.employee_id]);
    const shift = getShift(ctx.db, employee.shift_id);
    const off = parseWeeklyOff(employee.weekly_off_days);
    const today = toDateString(new Date(), companyTimezone(ctx.db));
    for (const date of eachDate(leave.start_date, leave.end_date)) {
      if (date < today) continue;
      if ((shift || off) && !worksOn(off, date, workingDays(shift))) continue;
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
    // A manager's leave that has already started hands his waiting requests over.
    if (leave.start_date <= today && today <= leave.end_date) tellWaitingSigners(ctx.db);
    return;
  }

  if (approval.request_type === 'permission') {
    run(ctx.db, 'UPDATE permission_requests SET status = ?, decided_at = ? WHERE id = ?', [
      approved ? 'approved' : 'rejected',
      now,
      approval.request_id,
    ]);
    const permit = approved ? get(ctx.db, 'SELECT * FROM permission_requests WHERE id = ?', [approval.request_id]) : null;
    if (permit) {
      // An approved permit is not lateness: a punch recorded before it was signed
      // is corrected now, and so is a month prepared before it.
      refreshLateness(ctx.db, permit.employee_id, permit.request_date);
      recomputeDraftMonth(ctx, permit, 'permission.approved');
    }
    return;
  }

  if (approval.request_type === 'loan') {
    const loan = get(ctx.db, 'SELECT * FROM loans WHERE id = ?', [approval.request_id]);
    if (!loan) return;
    if (!approved) {
      run(ctx.db, "UPDATE loans SET status = 'rejected', decision_note = ? WHERE id = ?", [refusalOf(ctx.db, approval), loan.id]);
      return;
    }
    // The last yes releases the money. The owner decided the first installment
    // comes from the month AFTER the release, so a November loan starts in the
    // December payroll.
    const released = toDateString(new Date(), companyTimezone(ctx.db));
    // A start month already agreed with finance wins over the automatic one.
    // Somebody still repaying another loan starts this one after it: the table moves
    // it by itself, so the month kept here is only the earliest it may start.
    const month = loan.first_deduction_month || nextPeriod(released.slice(0, 7));
    run(
      ctx.db,
      `UPDATE loans SET status = 'approved', approved_at = ?, first_deduction_month = ?, remaining_amount = ?
       WHERE id = ?`,
      [now, month, loan.amount, loan.id],
    );
    priceLoansAgain(ctx, loan.employee_id, { reason: 'loan.approved', whyAr: 'اتصرفت سلفة جديدة', whyEn: 'A new loan was released' });
    return;
  }

  if (approval.request_type === 'fellowship') settleFund(ctx, approval, approved);
}
