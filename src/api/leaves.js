import { IN_PEOPLE } from '../services/managers.js';
import { isRepresentative, refuseRepresentative } from '../services/representatives.js';
import { all, get, run, transaction } from '../db.js';
import { badRequest, conflict, forbidden, notFound, readJsonBody } from '../http.js';
import { can } from '../auth.js';
import { requirePerm, scopeFor } from './core.js';
import { currentEmployee } from './attendance.js';
import { recomputeDraftMonth } from './approvals.js';
import { closeApproval, currentStep, getApproval, openApproval, previewSteps, stepsOf, tellWaitingSigners, whoSigns } from '../services/approvals.js';
import { refreshLateness } from '../services/attendance.js';
import { ensureBalancesForEmployee } from '../services/shift-balances.js';
import { cancelLeave } from '../services/leave-cancel.js';
import { chargeDays, leaveCharges, leaveDaysOf, shortBalances, sumCharges } from '../services/leave-days.js';
import { leaveBalanceDrift } from '../services/leave-reconcile.js';
import { freeLeaveDays, leaveRules } from '../services/leave-rules.js';
import { substitutesFor } from '../services/leave-substitutes.js';
import { holidaysBetween } from '../services/holidays.js';
import { MAX_PHOTOS, keepPhotos, photosOf, readPhotos, reportFor } from '../services/photos.js';
import { overAllowanceMode, permissionBalanceFor, requestMinutes } from '../services/permission-balance.js';
import { notifyEmployee, tellOnce } from '../services/notify.js';
import { isRealDate, rangeProblem } from '../time.js';
import { isShiftTime } from '../services/shift-times.js';
import { scopeMatches } from '../holiday-scope.js';

/** Whose turn it is on an open request, for the lists. */
function turnOf(db, approvalId) {
  const approval = approvalId ? getApproval(db, approvalId) : null;
  return approval?.status === 'pending' ? stepsOf(db, approval).find((step) => step.state === 'now') || null : null;
}

/** Three photos made small by the browser, and the form around them. */
const PHOTO_BODY = 3_000_000;

/** Only a leave that asks for a medical report takes photos of one. */
const takesReport = (leaveType) => Boolean(leaveType.requires_attachment) || leaveType.key === 'sick';

/** The shifts a person works, in the order of the day. */
const workedShifts = (db, employeeId) =>
  all(
    db,
    `SELECT s.id FROM employee_shifts es JOIN shifts s ON s.id = es.shift_id
     WHERE es.employee_id = ? AND s.is_active = 1 ORDER BY s.start_time`,
    [employeeId],
  ).map((row) => Number(row.id));

const idList = (value) => [...new Set((Array.isArray(value) ? value : String(value || '').split(',')).map(Number).filter((id) => id > 0))];

/** The shifts a request names, or all of his when it names none. */
function askedShifts(db, employee, value) {
  const worked = workedShifts(db, employee.id);
  if (!worked.length) throw badRequest('لسه مالكش شفت. كلّم الموارد البشرية تحدده الأول');
  const asked = idList(value);
  const outside = asked.filter((id) => !worked.includes(id));
  if (outside.length) throw badRequest('الإجازة بتكون من شفت انت شغال فيه بس', { field: 'shift_ids', outside });
  return asked.length ? asked : worked;
}

/**
 * A leave somebody asks for, checked and counted: its days, what each one costs, and
 * the shifts whose balance cannot carry it. The form shows it, and sending uses it.
 */
function readLeave(db, employee, ask) {
  refuseRepresentative(db, employee.id, 'leave');
  const leaveTypeId = Number(ask.leave_type_id);
  const startDate = String(ask.start_date || '');
  const endDate = String(ask.end_date || startDate);
  if (!leaveTypeId || !isRealDate(startDate) || !isRealDate(endDate)) {
    throw badRequest('اختار نوع الإجازة وتاريخ البداية');
  }
  const problem = rangeProblem(startDate, endDate);
  if (problem) throw badRequest(problem);
  const leaveType = get(db, 'SELECT * FROM leave_types WHERE id = ? AND is_active = 1', [leaveTypeId]);
  if (!leaveType) throw notFound('نوع الإجازة ده مش موجود');
  const shiftIds = askedShifts(db, employee, ask.shift_ids);
  const { days, dates } = leaveDaysOf(db, employee.id, startDate, endDate);
  if (days === 0) throw badRequest('مفيش أيام شغل في المدة دي: كلها إجازة أسبوعية أو عطلات رسمية');
  if (leaveType.max_days_per_request && days > leaveType.max_days_per_request) {
    throw badRequest(`أقصى مدة في النوع ده ${leaveType.max_days_per_request} يوم في الطلب الواحد`);
  }
  const charges = chargeDays(db, { employeeId: employee.id, leaveType, dates });
  const year = Number(startDate.slice(0, 4));
  ensureBalancesForEmployee(db, employee.id, year);
  const short = shortBalances(db, { employeeId: employee.id, leaveTypeId, shiftIds, year, days: sumCharges(charges).balance });
  return { leaveType, startDate, endDate, shiftIds, days, dates, charges, short, year };
}

function requireEntitlementAdmin(user) {
  if (!can(user, 'leave_days.manage')) throw forbidden('أرصدة الإجازات بيغيّرها صاحب العمل أو الموارد البشرية بس');
}

export function registerLeaveRoutes(router) {
  router.get('/api/leaves', (ctx) => {
    const scope = scopeFor(ctx.db, ctx.user);
    const filters = [];
    const params = [];
    if (scope.selfOnly) {
      requirePerm(ctx.user, 'leaves.view_self');
      filters.push('lr.employee_id = ?');
      params.push(scope.employeeId);
    } else if (scope.people) {
      requirePerm(ctx.user, 'leaves.view_department');
      filters.push(`e.id ${IN_PEOPLE}`);
      params.push(scope.people);
    } else {
      requirePerm(ctx.user, 'leaves.view_all');
    }
    const status = ctx.query.get('status');
    if (status) {
      filters.push('lr.status = ?');
      params.push(status);
    }
    const where = filters.length ? `WHERE ${filters.join(' AND ')}` : '';
    const items = all(
      ctx.db,
      `SELECT lr.*, lt.name_ar AS type_ar, lt.name_en AS type_en, lt.color, lt.key AS type_key, lt.requires_attachment AS type_report,
              e.employee_code, e.first_name_ar, e.last_name_ar, e.first_name_en, e.last_name_en,
              d.name_ar AS department_ar, d.name_en AS department_en,
              s.first_name_ar AS sub_first_ar, s.last_name_ar AS sub_last_ar,
              s.first_name_en AS sub_first_en, s.last_name_en AS sub_last_en
       FROM leave_requests lr
       JOIN leave_types lt ON lt.id = lr.leave_type_id
       JOIN employees e ON e.id = lr.employee_id
       JOIN departments d ON d.id = e.department_id
       LEFT JOIN employees s ON s.id = lr.substitute_employee_id
       ${where}
       ORDER BY lr.submitted_at DESC LIMIT 100`,
      params,
    );
    return {
      items: items.map((row) => ({
        id: row.id,
        leaveTypeAr: row.type_ar,
        leaveTypeEn: row.type_en,
        color: row.color,
        startDate: row.start_date,
        endDate: row.end_date,
        days: row.days,
        reason: row.reason,
        status: row.status,
        submittedAt: row.submitted_at,
        shifts: all(
          ctx.db,
          `SELECT lrs.shift_id, lrs.days, s.name_ar, s.name_en
           FROM leave_request_shifts lrs JOIN shifts s ON s.id = lrs.shift_id
           WHERE lrs.leave_request_id = ?`,
          [row.id],
        ).map((shift) => ({
          id: shift.shift_id,
          days: shift.days,
          nameAr: shift.name_ar,
          nameEn: shift.name_en,
        })),
        substitute: row.substitute_employee_id
          ? {
              id: row.substitute_employee_id,
              nameAr: `${row.sub_first_ar} ${row.sub_last_ar}`,
              nameEn: `${row.sub_first_en} ${row.sub_last_en}`,
            }
          : null,
        decidedAt: row.decided_at,
        approvalRequestId: row.approval_request_id,
        charges: sumCharges(leaveCharges(ctx.db, row)),
        turn: row.status === 'pending' ? turnOf(ctx.db, row.approval_request_id) : null,
        report: reportFor(ctx.db, ctx.user, row),
        // The person may still add photos of the report while the request waits.
        photosLeft:
          row.employee_id === ctx.user.employeeId && row.status === 'pending' && takesReport({ key: row.type_key, requires_attachment: row.type_report })
            ? MAX_PHOTOS - photosOf(ctx.db, 'leave', row.id).length
            : 0,
        employee: {
          id: row.employee_id,
          code: row.employee_code,
          nameAr: `${row.first_name_ar} ${row.last_name_ar}`,
          nameEn: `${row.first_name_en} ${row.last_name_en}`,
          departmentAr: row.department_ar,
          departmentEn: row.department_en,
        },
      })),
    };
  });

  /**
   * Who may be named the substitute for these shifts (services/leave-substitutes.js).
   * Sending a request checks against this same list.
   */
  router.get('/api/leaves/substitutes', (ctx) => {
    requirePerm(ctx.user, 'leaves.request');
    const employee = currentEmployee(ctx.db, ctx.user);
    const { kind, people } = substitutesFor(ctx.db, employee, idList(ctx.query.get('shift_ids')));
    return {
      kind,
      items: people.map((row) => ({
        id: row.id,
        code: row.employee_code,
        nameAr: `${row.first_name_ar} ${row.last_name_ar}`,
        nameEn: `${row.first_name_en} ${row.last_name_en}`,
        jobTitleAr: row.job_title_ar,
        jobTitleEn: row.job_title_en,
        // A colleague without a login cannot sign the substitute step, so the
        // picker says so and lists the people who can sign first.
        hasAccount: Boolean(row.has_account),
        // Works some of the shifts asked about, not all.
        partly: Boolean(row.partly),
      })),
    };
  });

  /** Before sending: how many days cost nothing, what the rest come off, and who will sign. */
  router.get('/api/leaves/preview', (ctx) => {
    requirePerm(ctx.user, 'leaves.request');
    const employee = currentEmployee(ctx.db, ctx.user);
    const leave = readLeave(ctx.db, employee, Object.fromEntries(ctx.query));
    const rules = leaveRules(ctx.db);
    const named = Number(ctx.query.get('substitute_employee_id')) || null;
    return {
      days: leave.days,
      charges: leave.charges,
      ...sumCharges(leave.charges),
      excessFrom: rules.excessFrom,
      period: rules.period,
      allowed: freeLeaveDays(ctx.db, employee.id, rules),
      isSick: leave.leaveType.key === 'sick',
      // His official holidays inside the leave: they are not counted, and the form says which.
      holidays: holidaysBetween(ctx.db, leave.startDate, leave.endDate).filter((day) => scopeMatches(day.scope, employee.religion)),
      short: leave.short.map((row) => {
        const shift = get(ctx.db, 'SELECT name_ar, name_en FROM shifts WHERE id = ?', [row.shiftId]);
        return { ...row, nameAr: shift?.name_ar, nameEn: shift?.name_en };
      }),
      steps: previewSteps(ctx.db, {
        companyId: ctx.user.companyId,
        requestType: 'leave',
        requester: employee,
        context: { shiftIds: leave.shiftIds, substituteEmployeeId: named },
      }),
    };
  });

  /**
   * Entitlements per shift and leave type, editable by the owner or HR so a
   * number like this never needs a code change. Every change is audited.
   */
  router.get('/api/leave-entitlements', (ctx) => {
    requireEntitlementAdmin(ctx.user);
    const year = Number(ctx.query.get('year') || new Date().getFullYear());
    return {
      year,
      shifts: all(ctx.db, 'SELECT id, name_ar, name_en, start_time, end_time FROM shifts WHERE is_active = 1 ORDER BY start_time').map(
        (row) => ({
          id: row.id,
          nameAr: row.name_ar,
          nameEn: row.name_en,
          startTime: row.start_time,
          endTime: row.end_time,
        }),
      ),
      types: all(ctx.db, 'SELECT id, key, name_ar, name_en FROM leave_types WHERE is_active = 1 ORDER BY id').map(
        (row) => ({ id: row.id, key: row.key, nameAr: row.name_ar, nameEn: row.name_en }),
      ),
      rows: all(
        ctx.db,
        `SELECT s.id AS shift_id, t.id AS leave_type_id,
                COALESCE(
                  se.entitled_days,
                  (SELECT lb.entitled_days FROM leave_balances lb
                    WHERE lb.shift_id = s.id AND lb.leave_type_id = t.id AND lb.year = ?
                    ORDER BY lb.id DESC LIMIT 1),
                  0
                ) AS entitled_days,
                (SELECT COUNT(DISTINCT lb2.employee_id) FROM leave_balances lb2
                  WHERE lb2.shift_id = s.id AND lb2.leave_type_id = t.id AND lb2.year = ?) AS employees
         FROM shifts s
         CROSS JOIN leave_types t
         LEFT JOIN shift_leave_entitlements se
           ON se.shift_id = s.id AND se.leave_type_id = t.id AND se.year = ?
         WHERE s.is_active = 1 AND t.is_active = 1
         ORDER BY s.id, t.id`,
        [year, year, year],
      ).map((row) => ({
        shiftId: row.shift_id,
        leaveTypeId: row.leave_type_id,
        entitledDays: row.entitled_days,
        employees: row.employees,
      })),
    };
  });

  router.patch('/api/leave-entitlements', async (ctx) => {
    requireEntitlementAdmin(ctx.user);
    const body = await ctx.body();
    const year = Number(body.year || new Date().getFullYear());
    const entries = Array.isArray(body.entries) ? body.entries : [];
    if (!entries.length) throw badRequest('entries is required');
    const changed = [];
    for (const entry of entries) {
      const shiftId = Number(entry.shiftId);
      const leaveTypeId = Number(entry.leaveTypeId);
      const days = Number(entry.entitledDays);
      if (!Number.isFinite(shiftId) || !Number.isFinite(leaveTypeId) || !Number.isFinite(days) || days < 0) {
        throw badRequest('Each entry needs shiftId, leaveTypeId and a non-negative entitledDays');
      }
      if (!get(ctx.db, 'SELECT id FROM shifts WHERE id = ?', [shiftId])) {
        throw badRequest('الشفت ده مش موجود', { field: 'shiftId' });
      }
      if (!get(ctx.db, 'SELECT id FROM leave_types WHERE id = ?', [leaveTypeId])) {
        throw badRequest('نوع الإجازة ده مش موجود', { field: 'leaveTypeId' });
      }
      const before = get(
        ctx.db,
        'SELECT entitled_days FROM shift_leave_entitlements WHERE shift_id = ? AND leave_type_id = ? AND year = ?',
        [shiftId, leaveTypeId, year],
      );
      // The shift keeps the number itself, so a shift with no employees yet can
      // still be given one; the balances of whoever works it follow along.
      run(
        ctx.db,
        `INSERT INTO shift_leave_entitlements (shift_id, leave_type_id, year, entitled_days)
         VALUES (?, ?, ?, ?)
         ON CONFLICT (shift_id, leave_type_id, year)
         DO UPDATE SET entitled_days = excluded.entitled_days`,
        [shiftId, leaveTypeId, year, days],
      );
      const updated = run(
        ctx.db,
        'UPDATE leave_balances SET entitled_days = ? WHERE shift_id = ? AND leave_type_id = ? AND year = ?',
        [days, shiftId, leaveTypeId, year],
      );
      changed.push({
        shiftId,
        leaveTypeId,
        from: before ? before.entitled_days : null,
        to: days,
        rows: updated.changes,
      });
    }
    // Only a real change goes to the audit log: opening a shift and pressing
    // save again must not fill it with empty entries.
    const actual = changed.filter(
      (entry) => entry.rows > 0 || entry.from === null || Number(entry.from) !== Number(entry.to),
    );
    if (actual.length) {
      run(
        ctx.db,
        `INSERT INTO audit_logs (company_id, actor_user_id, action, entity_type, entity_id, before_json, after_json, ip)
         VALUES (?, ?, 'leave.entitlement.update', 'leave_entitlement', ?, ?, ?, ?)`,
        [
          ctx.user.companyId,
          ctx.user.id,
          String(year),
          JSON.stringify(actual.map((entry) => ({ ...entry, to: entry.from }))),
          JSON.stringify(actual),
          ctx.ip || null,
        ],
      );
    }
    return { ok: true, year, changed };
  });

  /** The shifts this employee works: a leave request names the ones it misses. */
  router.get('/api/leaves/shifts', (ctx) => {
    requirePerm(ctx.user, 'leaves.request');
    const employee = currentEmployee(ctx.db, ctx.user);
    if (!employee) throw badRequest('هذا الحساب غير مرتبط بملف موظف');
    return {
      items: all(
        ctx.db,
        `SELECT s.id, s.code, s.name_ar, s.name_en, s.start_time, s.end_time, s.manager_employee_id
         FROM employee_shifts es JOIN shifts s ON s.id = es.shift_id
         WHERE es.employee_id = ? AND s.is_active = 1
         ORDER BY s.start_time`,
        [employee.id],
      ).map((row) => ({
        id: row.id,
        code: row.code,
        nameAr: row.name_ar,
        nameEn: row.name_en,
        startTime: row.start_time,
        endTime: row.end_time,
      })),
    };
  });

  /* --------------------- a correction for one person ------------------ */
  /**
   * A balance correction for one employee: extra days agreed with him, or days
   * taken back. Owner and HR only, with a reason, additive to the shift's own
   * entitlement, and every change written to the audit log.
   */
  router.get('/api/employees/:id/leave-adjustments', (ctx) => {
    requireEntitlementAdmin(ctx.user);
    const employeeId = Number(ctx.params.id);
    const year = Number(ctx.query.get('year') || new Date().getFullYear());
    return {
      year,
      items: all(
        ctx.db,
        `SELECT la.*, lt.name_ar, lt.name_en, lt.key, sh.name_ar AS shift_ar, sh.name_en AS shift_en,
                u.username AS created_by_username
         FROM leave_adjustments la
         JOIN leave_types lt ON lt.id = la.leave_type_id
         LEFT JOIN shifts sh ON sh.id = la.shift_id
         LEFT JOIN users u ON u.id = la.created_by_user_id
         WHERE la.employee_id = ? AND la.year = ?
         ORDER BY la.created_at DESC, la.id DESC`,
        [employeeId, year],
      ),
    };
  });

  router.post('/api/employees/:id/leave-adjustments', async (ctx) => {
    requireEntitlementAdmin(ctx.user);
    const employeeId = Number(ctx.params.id);
    const employee = get(ctx.db, 'SELECT * FROM employees WHERE id = ? AND archived_at IS NULL', [employeeId]);
    if (!employee) throw notFound('الموظف مش موجود');
    refuseRepresentative(ctx.db, employeeId, 'leave');
    const body = await ctx.body();
    const leaveTypeId = Number(body.leaveTypeId ?? body.leave_type_id);
    const year = Number(body.year || new Date().getFullYear());
    const days = Number(body.days);
    const reason = String(body.reason || '').trim();
    const shiftId = body.shiftId ?? body.shift_id ? Number(body.shiftId ?? body.shift_id) : null;
    if (!get(ctx.db, 'SELECT id FROM leave_types WHERE id = ?', [leaveTypeId])) {
      throw badRequest('نوع الإجازة مش معروف', { field: 'leaveTypeId' });
    }
    if (!Number.isFinite(days) || days === 0) {
      throw badRequest('اكتب عدد أيام زيادة أو نقص (مش صفر)', { field: 'days' });
    }
    if (reason.length < 5) throw badRequest('اكتب سبب التعديل (٥ حروف على الأقل)', { field: 'reason' });

    const before = Number(
      get(
        ctx.db,
        `SELECT COALESCE(SUM(days), 0) AS days FROM leave_adjustments
         WHERE employee_id = ? AND leave_type_id = ? AND year = ? AND (shift_id IS NULL OR shift_id = ?)`,
        [employeeId, leaveTypeId, year, shiftId],
      )?.days || 0,
    );
    const inserted = run(
      ctx.db,
      `INSERT INTO leave_adjustments (employee_id, leave_type_id, shift_id, year, days, reason, created_by_user_id)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [employeeId, leaveTypeId, shiftId, year, days, reason.slice(0, 300), ctx.user.id],
    );
    run(
      ctx.db,
      `INSERT INTO audit_logs (company_id, actor_user_id, action, entity_type, entity_id, before_json, after_json, ip)
       VALUES (?, ?, 'leave.balance.adjust', 'employee', ?, ?, ?, ?)`,
      [
        ctx.user.companyId,
        ctx.user.id,
        String(employeeId),
        JSON.stringify({ year, leaveTypeId, shiftId, adjustedDays: before }),
        JSON.stringify({ year, leaveTypeId, shiftId, days, reason, adjustedDays: before + days }),
        ctx.ip || null,
      ],
    );
    return { id: inserted.lastInsertRowid, year, adjustedDays: before + days };
  });

  router.delete('/api/employees/:id/leave-adjustments/:adjustmentId', (ctx) => {
    requireEntitlementAdmin(ctx.user);
    const employeeId = Number(ctx.params.id);
    const adjustment = get(ctx.db, 'SELECT * FROM leave_adjustments WHERE id = ? AND employee_id = ?', [
      Number(ctx.params.adjustmentId),
      employeeId,
    ]);
    if (!adjustment) throw notFound('التعديل مش موجود');
    run(ctx.db, 'DELETE FROM leave_adjustments WHERE id = ?', [adjustment.id]);
    run(
      ctx.db,
      `INSERT INTO audit_logs (company_id, actor_user_id, action, entity_type, entity_id, before_json, after_json, ip)
       VALUES (?, ?, 'leave.balance.adjust.remove', 'employee', ?, ?, NULL, ?)`,
      [ctx.user.companyId, ctx.user.id, String(employeeId), JSON.stringify(adjustment), ctx.ip || null],
    );
    return { ok: true };
  });

  router.get('/api/leaves/balances', (ctx) => {
    const employeeId = Number(ctx.query.get('employee_id') || ctx.user.employeeId);
    if (!employeeId) throw badRequest('اختار الموظف');
    const scope = scopeFor(ctx.db, ctx.user);
    if (employeeId !== ctx.user.employeeId && !scope.all && !scope.peopleIds?.includes(employeeId)) throw forbidden();
    const year = Number(ctx.query.get('year') || new Date().getFullYear());
    if (isRepresentative(ctx.db, employeeId)) return { year, balances: [] };
    ensureBalancesForEmployee(ctx.db, employeeId, year);

    // Capped types carry a balance per shift: اعتيادي and عارضة.
    const rows = all(
      ctx.db,
      `SELECT lb.*, lt.name_ar, lt.name_en, lt.key,
              sh.name_ar AS shift_ar, sh.name_en AS shift_en
       FROM leave_balances lb
       JOIN leave_types lt ON lt.id = lb.leave_type_id
       LEFT JOIN shifts sh ON sh.id = lb.shift_id
       WHERE lb.employee_id = ? AND lb.year = ?
       ORDER BY sh.start_time, lt.id`,
      [employeeId, year],
    ).map((row) => {
      // A correction for this person, on this type and shift, sits on top of the
      // shift's own number - it never replaces it.
      const adjusted = Number(
        get(
          ctx.db,
          `SELECT COALESCE(SUM(days), 0) AS days FROM leave_adjustments
           WHERE employee_id = ? AND leave_type_id = ? AND year = ?
             AND (shift_id IS NULL OR shift_id = ?)`,
          [employeeId, row.leave_type_id, year, row.shift_id],
        )?.days || 0,
      );
      return {
        ...row,
        shiftId: row.shift_id,
        shiftAr: row.shift_ar,
        shiftEn: row.shift_en,
        adjusted,
        entitled_days: Number(row.entitled_days) + adjusted,
        baseEntitledDays: Number(row.entitled_days),
        available: Number(row.entitled_days) + adjusted + Number(row.carried_over) - Number(row.used_days),
        unlimited: false,
      };
    });

    // مرضي has no entitlement and no cap: show the days taken per shift instead.
    const uncapped = all(ctx.db, "SELECT id, key, name_ar, name_en FROM leave_types WHERE is_active = 1 AND key = 'sick'");
    for (const type of uncapped) {
      const taken = all(
        ctx.db,
        `SELECT lrs.shift_id, SUM(lrs.days) AS days
         FROM leave_requests lr
         JOIN leave_request_shifts lrs ON lrs.leave_request_id = lr.id
         WHERE lr.employee_id = ? AND lr.leave_type_id = ? AND lr.status = 'approved'
           AND substr(lr.start_date, 1, 4) = ?
         GROUP BY lrs.shift_id`,
        [employeeId, type.id, String(year)],
      );
      for (const shift of all(ctx.db, 'SELECT id, name_ar, name_en FROM shifts WHERE is_active = 1 ORDER BY start_time')) {
        const match = taken.find((row) => Number(row.shift_id) === Number(shift.id));
        rows.push({
          id: null,
          employee_id: employeeId,
          leave_type_id: type.id,
          shift_id: shift.id,
          year,
          entitled_days: null,
          used_days: Number(match?.days || 0),
          carried_over: 0,
          name_ar: type.name_ar,
          name_en: type.name_en,
          key: type.key,
          shift_ar: shift.name_ar,
          shift_en: shift.name_en,
          shiftId: shift.id,
          shiftAr: shift.name_ar,
          shiftEn: shift.name_en,
          available: null,
          unlimited: true,
        });
      }
    }

    return { year, balances: rows };
  });

  router.post('/api/leaves', async (ctx) => {
    refuseRepresentative(ctx.db, ctx.user.employeeId, 'leave');
    requirePerm(ctx.user, 'leaves.request');
    const employee = currentEmployee(ctx.db, ctx.user);
    const body = await readJsonBody(ctx.req, PHOTO_BODY);
    const { leaveType, startDate, endDate, shiftIds, days, dates, charges, short, year } = readLeave(ctx.db, employee, body);
    const photos = readPhotos(body.photos);
    if (photos.length && !takesReport(leaveType)) throw badRequest('الصور للإجازة المرضية بس', { field: 'photos' });
    const note = String(body.attachment_note || '').trim().slice(0, 200);
    // A photo of the report is as good as its number.
    if (leaveType.requires_attachment && !note && !photos.length) {
      throw badRequest(`${leaveType.name_ar} محتاجة التقرير الطبي: صوّره أو اكتب بياناته`, { field: 'photos' });
    }

    // Whoever has nobody to name sends the request without a substitute, and it
    // starts at his manager. A manager outside a team never names one.
    const { kind, people } = substitutesFor(ctx.db, employee, shiftIds);
    const named = Number(body.substitute_employee_id || 0);
    if (named && ['employee', 'team_manager'].includes(kind) && !people.some((person) => Number(person.id) === named)) {
      throw badRequest(
        kind === 'team_manager' ? 'البديل لازم يكون مدير تاني من نفس القسم' : 'البديل لازم يكون شغال معاك في نفس القسم والفرع والشفت',
        { field: 'substitute_employee_id' },
      );
    }
    if (people.length && !named) {
      throw badRequest(
        kind === 'team_manager' ? 'اختار مدير تاني من قسمك يمسك مكانك' : 'اختار زميل من نفس القسم والفرع والشفت يغطي شغلك أثناء الإجازة',
        { field: 'substitute_employee_id' },
      );
    }
    const substituteId = people.length ? named : null;

    const overlap = get(
      ctx.db,
      `SELECT id FROM leave_requests
       WHERE employee_id = ? AND status IN ('pending','approved')
         AND start_date <= ? AND end_date >= ?`,
      [employee.id, endDate, startDate],
    );
    if (overlap) throw conflict('عندك طلب إجازة بالفعل في نفس الفترة دي');
    if (short.length) {
      throw badRequest('رصيد الإجازات مش مكفي الأيام دي', short[0]);
    }

    return transaction(ctx.db, () => {
      const leaveId = run(
        ctx.db,
        `INSERT INTO leave_requests
           (employee_id, leave_type_id, start_date, end_date, days, reason, contact_during_leave,
            attachment_path, substitute_employee_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          employee.id, leaveType.id, startDate, endDate, days,
          body.reason ? String(body.reason).slice(0, 500) : null,
          body.contact_during_leave ? String(body.contact_during_leave).slice(0, 100) : null,
          note || null,
          substituteId,
        ],
      ).lastInsertRowid;
      for (const shiftId of shiftIds) {
        run(
          ctx.db,
          'INSERT OR IGNORE INTO leave_request_shifts (leave_request_id, shift_id, days) VALUES (?, ?, ?)',
          [leaveId, shiftId, days],
        );
      }
      keepPhotos(ctx.db, { kind: 'leave', requestId: leaveId, employeeId: employee.id, photos, userId: ctx.user.id });
      const approvalId = openApproval(ctx.db, {
        companyId: ctx.user.companyId,
        requestType: 'leave',
        requestId: leaveId,
        requester: employee,
        titleAr: `طلب ${leaveType.name_ar} - ${employee.first_name_ar} ${employee.last_name_ar} (${days} يوم)`,
        titleEn: `${leaveType.name_en} request - ${employee.first_name_en} ${employee.last_name_en} (${days} days)`,
        context: { shiftIds, substituteEmployeeId: substituteId },
      });
      run(ctx.db, 'UPDATE leave_requests SET approval_request_id = ? WHERE id = ?', [approvalId, leaveId]);
      const balances = shiftIds
        .map((shiftId) =>
          get(ctx.db, 'SELECT * FROM leave_balances WHERE employee_id = ? AND leave_type_id = ? AND shift_id = ? AND year = ?', [
            employee.id, leaveType.id, shiftId, year,
          ]),
        )
        .filter(Boolean);
      return {
        id: leaveId,
        days,
        dates,
        ...sumCharges(charges),
        status: 'pending',
        approvalRequestId: approvalId,
        substituteId,
        shiftIds,
        balances: balances.map((row) => ({
          shiftId: row.shift_id,
          entitled: row.entitled_days,
          used: row.used_days,
          available: Number(row.entitled_days) + Number(row.carried_over) - Number(row.used_days),
        })),
      };
    });
  });

  /** Photos of the report the person took after he sent the request, while it still waits. */
  router.post('/api/leaves/:id/photos', async (ctx) => {
    const leave = get(
      ctx.db,
      `SELECT lr.*, lt.key, lt.requires_attachment, lt.name_ar AS type_ar, lt.name_en AS type_en
       FROM leave_requests lr JOIN leave_types lt ON lt.id = lr.leave_type_id WHERE lr.id = ?`,
      [Number(ctx.params.id)],
    );
    if (!leave || leave.employee_id !== ctx.user.employeeId) throw notFound('طلب الإجازة مش موجود');
    const photos = readPhotos((await readJsonBody(ctx.req, PHOTO_BODY)).photos);
    if (!photos.length) throw badRequest('اختار صورة الأول', { field: 'photos' });
    if (leave.status !== 'pending') throw conflict('الطلب خلص، مش هينفع تضيف له صور');
    if (!takesReport(leave)) throw badRequest('الصور للإجازة المرضية بس', { field: 'photos' });
    const there = photosOf(ctx.db, 'leave', leave.id).length;
    if (there + photos.length > MAX_PHOTOS) throw badRequest(`أقصى عدد للصور ${MAX_PHOTOS}، وعندك ${there}`, { field: 'photos' });
    return transaction(ctx.db, () => {
      keepPhotos(ctx.db, { kind: 'leave', requestId: leave.id, employeeId: leave.employee_id, photos, userId: ctx.user.id });
      run(
        ctx.db,
        `INSERT INTO audit_logs (company_id, actor_user_id, action, entity_type, entity_id, after_json, ip)
         VALUES (?, ?, 'leave.photo.add', 'leave_request', ?, ?, ?)`,
        [ctx.user.companyId, ctx.user.id, String(leave.id), JSON.stringify({ photos: photos.length }), ctx.ip || null],
      );
      // Whoever the request waits on may have been waiting for the report. Never the substitute.
      const step = currentStep(getApproval(ctx.db, leave.approval_request_id));
      if (step && step.approver_role !== 'substitute') {
        const signers = whoSigns(ctx.db, step, currentEmployee(ctx.db, ctx.user)).accounts.map((account) => account.userId);
        tellOnce(ctx.db, ctx.user.companyId, `report:${leave.id}:${there + photos.length}`, signers, {
          type: 'leave_report',
          titleAr: 'اتضافت صورة التقرير الطبي لطلب مستني موافقتك',
          titleEn: 'A photo of the medical report was added to a request waiting for you',
          bodyAr: `${leave.type_ar}: ${leave.start_date}`,
          bodyEn: `${leave.type_en}: ${leave.start_date}`,
          link: `#/approvals/${leave.approval_request_id}`,
        });
      }
      return { photos: photosOf(ctx.db, 'leave', leave.id) };
    });
  });

  router.post('/api/leaves/:id/cancel', async (ctx) => {
    const leave = get(ctx.db, 'SELECT * FROM leave_requests WHERE id = ?', [Number(ctx.params.id)]);
    if (!leave) throw notFound('طلب الإجازة ده مش موجود');
    const canCancel =
      leave.employee_id === ctx.user.employeeId || ['super_admin', 'hr_manager'].includes(ctx.user.role);
    if (!canCancel) throw forbidden();
    // An approved leave already took its days. Cancelling gives them back, in
    // the same transaction as the status change.
    return cancelLeave(ctx.db, { leaveId: leave.id, user: ctx.user, ip: ctx.ip });
  });

  /**
   * Does every balance agree with the leaves approved against it?
   *
   * Read-only on purpose: a difference is either a lost refund or a deduction
   * that never landed, and only a person can say which side is wrong.
   */
  router.get('/api/leaves/balance-check', (ctx) => {
    if (!can(ctx.user, 'leave_days.manage')) {
      throw forbidden('مطابقة الأرصدة لصاحب العمل أو الموارد البشرية');
    }
    const year = ctx.query.get('year') ? Number(ctx.query.get('year')) : null;
    return leaveBalanceDrift(ctx.db, { companyId: ctx.user.companyId, year });
  });

  /* ------------------------- permission requests --------------------- */
  router.get('/api/permission-requests', (ctx) => {
    const scope = scopeFor(ctx.db, ctx.user);
    const filters = [];
    const params = [];
    if (scope.selfOnly) {
      filters.push('pr.employee_id = ?');
      params.push(scope.employeeId);
    } else if (scope.people) {
      filters.push(`e.id ${IN_PEOPLE}`);
      params.push(scope.people);
    }
    const where = filters.length ? `WHERE ${filters.join(' AND ')}` : '';
    // Whose allowance the screen should show: the person named, or the reader's
    // own. A month with no requests reads as a full four hours, which is right.
    const balanceEmployeeId = ctx.query.get('employee_id')
      ? Number(ctx.query.get('employee_id'))
      : scope.selfOnly
        ? scope.employeeId
        : ctx.user.employeeId ?? null;
    // The same reach as the list below: never somebody outside it.
    if (balanceEmployeeId && balanceEmployeeId !== ctx.user.employeeId) {
      if (scope.selfOnly || (scope.people && !scope.peopleIds.includes(Number(balanceEmployeeId)))) {
        throw forbidden();
      }
    }
    const balance = balanceEmployeeId
      ? permissionBalanceFor(ctx.db, balanceEmployeeId, ctx.query.get('month') || new Date().toISOString().slice(0, 10))
      : null;
    return {
      balance,
      items: all(
        ctx.db,
        `SELECT pr.*, e.employee_code, e.first_name_ar, e.last_name_ar, e.first_name_en, e.last_name_en,
                re.first_name_ar || ' ' || re.last_name_ar AS raised_by_ar, re.first_name_en || ' ' || re.last_name_en AS raised_by_en,
                ru.key AS raised_by_role, ru.name_ar AS raised_by_role_ar, ru.name_en AS raised_by_role_en
         FROM permission_requests pr
         JOIN employees e ON e.id = pr.employee_id
         LEFT JOIN users u ON u.id = pr.created_by_user_id
         LEFT JOIN roles ru ON ru.id = u.role_id
         LEFT JOIN employees re ON re.id = u.employee_id
         ${where} ORDER BY pr.submitted_at DESC, pr.id DESC LIMIT 100`,
        params,
      ).map((row) => ({
        ...row,
        // Who raised it, by name; an account with no employee behind it goes by its role.
        raisedByAr: row.raised_by_ar || row.raised_by_role_ar || null,
        raisedByEn: row.raised_by_en || row.raised_by_role_en || null,
        turn: row.status === 'pending' ? turnOf(ctx.db, row.approval_request_id) : null,
      })),
    };
  });

  router.post('/api/permission-requests', async (ctx) => {
    refuseRepresentative(ctx.db, ctx.user.employeeId, 'permit');
    requirePerm(ctx.user, 'permissions.request');
    const body = await ctx.body();
    // HR and the system manager raise permits for other people. Everybody else
    // files his own, and a body that names somebody else is refused rather than
    // quietly ignored.
    const target = body.employee_id ? Number(body.employee_id) : ctx.user.employeeId;
    const forOther = Number(target) !== Number(ctx.user.employeeId);
    if (forOther && !can(ctx.user, 'permissions.manage')) throw forbidden('مينفعش تعمل إذن لحد تاني');
    const employee = forOther
      ? get(ctx.db, 'SELECT * FROM employees WHERE id = ? AND archived_at IS NULL', [target])
      : currentEmployee(ctx.db, ctx.user);
    if (!employee) throw notFound('الموظف مش موجود');
    refuseRepresentative(ctx.db, employee.id, 'permit');
    // Written down as already agreed: no signature is asked for, so it says why.
    const settled = body.status === 'approved';
    if (settled && !forOther) throw forbidden('إذنك لازم يوافق عليه حد غيرك');
    const why = settled ? correctionReason(body.reason) : null;
    const permit = readPermit(ctx.db, employee, body);

    return transaction(ctx.db, () => {
      const id = run(
        ctx.db,
        `INSERT INTO permission_requests
           (employee_id, kind, shift_id, request_date, start_time, end_time, minutes, covered_minutes, reason,
            created_by_user_id, status, decided_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          employee.id, permit.kind, permit.shiftId, permit.date, permit.startTime, permit.endTime,
          permit.minutes, permit.coveredMinutes, body.reason ? String(body.reason).slice(0, 500) : null, ctx.user.id,
          settled ? 'approved' : 'pending', settled ? new Date().toISOString() : null,
        ],
      ).lastInsertRowid;
      if (settled) {
        const row = get(ctx.db, 'SELECT * FROM permission_requests WHERE id = ?', [id]);
        auditPermit(ctx, 'permission.add', null, row, why);
        permitChanged(ctx, null, row);
        tellAboutPermit(ctx.db, row, 'سجلنا لك إذن', 'A permit was added for you', why);
        return { id, status: 'approved', approvalRequestId: null };
      }
      const name = { ar: `${employee.first_name_ar} ${employee.last_name_ar}`, en: `${employee.first_name_en} ${employee.last_name_en}` };
      const approvalId = openApproval(ctx.db, {
        companyId: ctx.user.companyId,
        requestType: 'permission',
        requestId: id,
        requester: employee,
        titleAr: `طلب إذن - ${name.ar}${forOther ? ' (رفعه غيره)' : ''}`,
        titleEn: `Permission request - ${name.en}${forOther ? ' (raised for them)' : ''}`,
        context: { shiftId: permit.shiftId },
      });
      run(ctx.db, 'UPDATE permission_requests SET approval_request_id = ? WHERE id = ?', [approvalId, id]);
      return { id, status: 'pending', approvalRequestId: approvalId };
    });
  });

  /**
   * HR and the system manager put a permit right: its kind, day, times or status,
   * with the reason in the audit log. The lateness of the day follows. Nobody
   * changes his own.
   */
  router.patch('/api/permission-requests/:id', async (ctx) => {
    requirePerm(ctx.user, 'permissions.manage');
    const before = get(ctx.db, 'SELECT * FROM permission_requests WHERE id = ?', [Number(ctx.params.id)]);
    if (!before) throw notFound('الإذن مش موجود');
    if (ctx.user.employeeId && Number(before.employee_id) === Number(ctx.user.employeeId)) {
      throw forbidden('مينفعش تعدل إذنك بنفسك');
    }
    const body = await ctx.body();
    const why = correctionReason(body.reason);
    const status = body.status ?? before.status;
    const allowed = ['approved', 'rejected', 'cancelled', ...(before.status === 'pending' ? ['pending'] : [])];
    if (!allowed.includes(status)) throw badRequest('الحالة دي مينفعش تتحط على الإذن ده', { field: 'status' });
    const employee = get(ctx.db, 'SELECT * FROM employees WHERE id = ?', [before.employee_id]);
    const permit = readPermit(ctx.db, employee, {
      kind: body.kind ?? before.kind,
      request_date: body.request_date ?? before.request_date,
      shift_id: body.shift_id ?? before.shift_id,
      start_time: body.start_time === undefined ? before.start_time : body.start_time,
      end_time: body.end_time === undefined ? before.end_time : body.end_time,
      minutes: body.minutes === undefined ? before.minutes : body.minutes,
    }, { before, counts: ['pending', 'approved'].includes(status) });

    return transaction(ctx.db, () => {
      run(
        ctx.db,
        `UPDATE permission_requests
         SET kind = ?, shift_id = ?, request_date = ?, start_time = ?, end_time = ?, minutes = ?, covered_minutes = ?,
             status = ?, decided_at = ? WHERE id = ?`,
        [
          permit.kind, permit.shiftId, permit.date, permit.startTime, permit.endTime, permit.minutes, permit.coveredMinutes,
          status, status === before.status ? before.decided_at : new Date().toISOString(), before.id,
        ],
      );
      const after = get(ctx.db, 'SELECT * FROM permission_requests WHERE id = ?', [before.id]);
      auditPermit(ctx, 'permission.correct', before, after, why);
      if (status !== before.status) {
        closeApproval(ctx.db, before.approval_request_id, { user: ctx.user, status, comment: why });
      }
      // The step follows the permit to its new shift, and so does whoever signs it.
      if (status === 'pending' && Number(after.shift_id) !== Number(before.shift_id)) {
        run(ctx.db, "UPDATE approval_steps SET shift_id = ? WHERE approval_request_id = ? AND status = 'pending' AND shift_id IS NOT NULL", [
          after.shift_id, before.approval_request_id,
        ]);
        tellWaitingSigners(ctx.db);
      }
      permitChanged(ctx, before, after);
      tellAboutPermit(ctx.db, after, 'إذنك اتعدل', 'Your permit was corrected', why);
      return { permit: after };
    });
  });
}

/* -------------------------------- permits -------------------------------- */

const PERMIT_KINDS = ['late_arrival', 'early_departure', 'hourly', 'work_from_home', 'business_mission', 'external_work'];
/** Permits for part of a day: with no time they would cover nothing. */
const TIMED_KINDS = ['late_arrival', 'early_departure', 'hourly'];

function correctionReason(value) {
  const reason = String(value || '').trim();
  if (reason.length < 5) throw badRequest('اكتب السبب (٥ حروف على الأقل)', { field: 'reason' });
  return reason.slice(0, 500);
}

/**
 * A permit's fields, checked, with the part of it this month's allowance covers.
 * `before` is the permit being corrected, and `counts` whether it will still stand:
 * one that is refused or cancelled spends nothing.
 */
function readPermit(db, employee, body, { before = null, counts = true } = {}) {
  if (!PERMIT_KINDS.includes(body.kind)) throw badRequest(`kind must be one of: ${PERMIT_KINDS.join(', ')}`, { field: 'kind' });
  if (!isRealDate(String(body.request_date || ''))) throw badRequest('اكتب تاريخ الإذن', { field: 'request_date' });
  const worked = all(db, 'SELECT shift_id FROM employee_shifts WHERE employee_id = ?', [employee.id]).map((row) => Number(row.shift_id));
  const shiftId = body.shift_id ? Number(body.shift_id) : worked[0] ?? null;
  if (shiftId && !worked.includes(shiftId) && shiftId !== Number(before?.shift_id)) {
    throw badRequest('الإذن بيكون على شفت انت شغال فيه بس', { field: 'shift_id' });
  }
  for (const field of ['start_time', 'end_time']) {
    if (body[field] && !isShiftTime(body[field])) throw badRequest('اكتب الوقت بالشكل ده 09:30', { field });
  }
  const minutes = Math.round(requestMinutes(body));
  if (minutes > 24 * 60) throw badRequest('الإذن أطول من يوم', { field: 'minutes' });
  if (TIMED_KINDS.includes(body.kind) && !(minutes > 0)) {
    throw badRequest('اكتب عدد الدقائق، أو من الساعة كام للساعة كام', { field: 'minutes' });
  }
  // The month's allowance, renewed on the first of the next month. The check is
  // here, on the server, so a screen that forgets it cannot spend more.
  const balance = permissionBalanceFor(db, employee.id, body.request_date, { excludeRequestId: before?.id });
  // Correcting a permit that stands, without asking for more, spends nothing new.
  const spent =
    ['pending', 'approved'].includes(before?.status) &&
    before.request_date.slice(0, 7) === String(body.request_date).slice(0, 7) &&
    minutes <= requestMinutes(before);
  if (counts && !spent && minutes > balance.remainingMinutes && overAllowanceMode(db) === 'block') {
    const hours = (value) => Math.round((value / 60) * 10) / 10;
    throw conflict(
      `رصيد الأذونات خلص: مسموح ${hours(balance.limitMinutes)} ساعة في الشهر، استخدمت ${hours(
        balance.usedMinutes,
      )}، وفاضل ${hours(balance.remainingMinutes)}. الطلب ده ${hours(minutes)} ساعة. الرصيد بيتجدد أول الشهر الجاي.`,
      { balance, requestedMinutes: minutes, renewsOn: `${balance.month}-01` },
    );
  }
  return {
    kind: body.kind,
    date: String(body.request_date),
    shiftId,
    startTime: body.start_time || null,
    endTime: body.end_time || null,
    minutes: minutes || null,
    coveredMinutes: Math.min(minutes, balance.coverLeft) || null,
  };
}

function auditPermit(ctx, action, before, after, reason) {
  const facts = (row) =>
    row && {
      employeeId: row.employee_id, kind: row.kind, date: row.request_date, shiftId: row.shift_id,
      startTime: row.start_time, endTime: row.end_time, minutes: row.minutes, status: row.status,
    };
  run(
    ctx.db,
    `INSERT INTO audit_logs (company_id, actor_user_id, action, entity_type, entity_id, before_json, after_json, ip)
     VALUES (?, ?, ?, 'permission_request', ?, ?, ?, ?)`,
    [
      ctx.user.companyId, ctx.user.id, action, String(after.id), before ? JSON.stringify(facts(before)) : null,
      JSON.stringify({ ...facts(after), reason }), ctx.ip || null,
    ],
  );
}

/** A permit HR changed: the days it touched are judged again, and so are their draft months. */
function permitChanged(ctx, before, after) {
  const touched = [before, after].filter((row) => row?.status === 'approved');
  // What an approved permit covered comes back when it is taken away or made shorter.
  const mayRise = before?.status === 'approved';
  for (const date of new Set(touched.map((row) => row.request_date))) refreshLateness(ctx.db, after.employee_id, date, { mayRise });
  const months = new Map(touched.map((row) => [row.request_date.slice(0, 7), row]));
  for (const row of months.values()) recomputeDraftMonth(ctx, row, before ? 'permission.corrected' : 'permission.added');
}

function tellAboutPermit(db, permit, titleAr, titleEn, reason) {
  notifyEmployee(db, permit.employee_id, {
    type: 'permit_corrected', titleAr, titleEn,
    bodyAr: `${permit.request_date}: ${reason}`, bodyEn: `${permit.request_date}: ${reason}`, link: '#/permits',
  });
}
