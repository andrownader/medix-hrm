import { all, get, run, getSetting, companyTimezone } from '../db.js';
import { badRequest, conflict, forbidden, notFound } from '../http.js';
import { requirePerm, scopeFor } from './core.js';
import { currentEmployee } from './attendance.js';
import { leaveApprovalLevels, openApproval } from '../services/approvals.js';
import { ensureBalancesForEmployee } from '../services/shift-balances.js';
import { cancelLeave } from '../services/leave-cancel.js';
import { leaveBalanceDrift } from '../services/leave-reconcile.js';
import { overAllowanceMode, permissionBalanceFor, requestMinutes } from '../services/permission-balance.js';
import { notifyEmployee } from '../services/notify.js';
import { eachDate, isRealDate, rangeProblem, toDateString, weekdayOf } from '../time.js';
import { scopeMatches } from '../holiday-scope.js';
import { leaveAdjustmentDays } from '../leave-balances.js';

function companyWorkingDays(db) {
  return getSetting(db, 'work.working_days', [0, 1, 2, 3, 4]).map(Number);
}

function holidaySet(db, from, to, religion = null) {
  const rows = all(
    db,
    'SELECT holiday_date, scope FROM holidays WHERE holiday_date BETWEEN ? AND ?',
    [from, to],
  );
  // A religious holiday is a working day for everybody else, so a leave that
  // falls on someone else's feast costs that person a day.
  return new Set(rows.filter((r) => scopeMatches(r.scope, religion)).map((r) => r.holiday_date));
}

/** Leave days = working days in the range, excluding weekends and official holidays. */
export function countLeaveDays(db, startDate, endDate, religion = null) {
  const working = companyWorkingDays(db);
  const holidays = holidaySet(db, startDate, endDate, religion);
  let days = 0;
  const counted = [];
  for (const date of eachDate(startDate, endDate)) {
    if (!working.includes(weekdayOf(date))) continue;
    if (holidays.has(date)) continue;
    days += 1;
    counted.push(date);
  }
  return { days, dates: counted };
}

/**
 * The substitute predicate, in one place.
 *
 * Settled rule: any colleague in the same unit, on any shift. `SAME_SHIFT_REQUIRED`
 * is the single switch that would tighten it to the same shift, so the rule can
 * change without touching the UI or the validation.
 */
export const SAME_SHIFT_REQUIRED = false;

export function substituteScope(employee) {
  const conditions = ['department_id = ?', 'id <> ?'];
  const params = [employee.department_id, employee.id];
  if (SAME_SHIFT_REQUIRED && employee.shift_id) {
    conditions.push('shift_id = ?');
    params.push(employee.shift_id);
  }
  return { sql: conditions.join(' AND '), params };
}

function requireEntitlementAdmin(user) {
  if (!['super_admin', 'hr_manager'].includes(user.role)) {
    throw forbidden('Only the owner or HR can change leave entitlements');
  }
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
    } else if (scope.departmentIds) {
      requirePerm(ctx.user, 'leaves.view_department');
      filters.push(`e.department_id IN (${scope.departmentIds.map(() => '?').join(',')})`);
      params.push(...scope.departmentIds);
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
      `SELECT lr.*, lt.name_ar AS type_ar, lt.name_en AS type_en, lt.color,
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
   * Who may cover a shift for this employee: the substitute must work in the
   * same unit. The predicate lives in one place so it can be tightened (for
   * example to the same shift as well) without touching the UI.
   */
  router.get('/api/leaves/substitutes', (ctx) => {
    requirePerm(ctx.user, 'leaves.request');
    const employee = currentEmployee(ctx.db, ctx.user);
    if (!employee) throw badRequest('هذا الحساب غير مرتبط بملف موظف');
    const scope = substituteScope(employee);
    return {
      departmentId: employee.department_id,
      shiftId: employee.shift_id ?? null,
      items: all(
        ctx.db,
        `SELECT id, employee_code, first_name_ar, last_name_ar, first_name_en, last_name_en,
                job_title_ar, job_title_en, department_id, shift_id,
                EXISTS (SELECT 1 FROM users u WHERE u.employee_id = employees.id AND u.is_active = 1) AS has_account
         FROM employees
         WHERE ${scope.sql}
           AND archived_at IS NULL
           AND employment_status IN ('active', 'probation')
         ORDER BY has_account DESC, first_name_ar`,
        scope.params,
      ).map((row) => ({
        id: row.id,
        code: row.employee_code,
        nameAr: `${row.first_name_ar} ${row.last_name_ar}`,
        nameEn: `${row.first_name_en} ${row.last_name_en}`,
        jobTitleAr: row.job_title_ar,
        jobTitleEn: row.job_title_en,
        sameUnit: Number(row.department_id) === Number(employee.department_id),
        sameShift: row.shift_id != null && Number(row.shift_id) === Number(employee.shift_id),
        // A colleague without a login cannot sign the substitute step, so the
        // picker says so and lists the people who can sign first.
        hasAccount: Boolean(row.has_account),
      })),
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
        throw badRequest('Unknown shift', { field: 'shiftId' });
      }
      if (!get(ctx.db, 'SELECT id FROM leave_types WHERE id = ?', [leaveTypeId])) {
        throw badRequest('Unknown leave type', { field: 'leaveTypeId' });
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
    if (!employeeId) throw badRequest('employee_id is required');
    if (employeeId !== ctx.user.employeeId && !['super_admin', 'hr_manager'].includes(ctx.user.role)) {
      const employee = get(ctx.db, 'SELECT manager_id FROM employees WHERE id = ?', [employeeId]);
      if (employee?.manager_id !== ctx.user.employeeId) throw forbidden();
    }
    const year = Number(ctx.query.get('year') || new Date().getFullYear());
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
    requirePerm(ctx.user, 'leaves.request');
    const employee = currentEmployee(ctx.db, ctx.user);
    const body = await ctx.body();
    const leaveTypeId = Number(body.leave_type_id);
    const startDate = String(body.start_date || '');
    const endDate = String(body.end_date || startDate);
    if (!leaveTypeId || !isRealDate(startDate) || !isRealDate(endDate)) {
      throw badRequest('leave_type_id and start_date (YYYY-MM-DD) are required');
    }
    const leaveRange = rangeProblem(startDate, endDate);
    if (leaveRange) throw badRequest(leaveRange);

    const leaveType = get(ctx.db, 'SELECT * FROM leave_types WHERE id = ? AND is_active = 1', [leaveTypeId]);
    if (!leaveType) throw notFound('Leave type not found');

    // A substitute is needed only when the unit has somebody else in it. A unit
    // of one person has nobody to name, so the request goes ahead and the chain
    // starts at the manager instead of that person never being able to take
    // leave at all.
    const colleagueScope = substituteScope(employee);
    const colleagues = all(
      ctx.db,
      `SELECT id FROM employees WHERE ${colleagueScope.sql}
         AND archived_at IS NULL AND employment_status IN ('active', 'probation') AND id <> ?`,
      [...colleagueScope.params, employee.id],
    );
    const hasSubstitute = colleagues.length > 0;
    const substituteId = Number(body.substitute_employee_id || 0);
    if (!substituteId && hasSubstitute) {
      throw badRequest('اختار زميل من وحدتك يغطي شغلك أثناء الإجازة', { field: 'substitute_employee_id' });
    }
    if (substituteId === employee.id) {
      throw badRequest('مينفعش تختار نفسك كبديل', { field: 'substitute_employee_id' });
    }
    const substitute = substituteId
      ? get(
          ctx.db,
          `SELECT id, department_id, shift_id, employment_status, archived_at FROM employees WHERE id = ?`,
          [substituteId],
        )
      : null;
    if (substituteId && (!substitute || substitute.archived_at)) {
      throw badRequest('البديل اللي اخترته مش موجود', { field: 'substitute_employee_id' });
    }
    if (substituteId && !['active', 'probation'].includes(substitute.employment_status)) {
      throw badRequest('البديل لازم يكون موظف شغال', { field: 'substitute_employee_id' });
    }
    if (substituteId && substitute.department_id !== employee.department_id) {
      throw badRequest('البديل لازم يكون من نفس وحدتك', { field: 'substitute_employee_id' });
    }
    if (substituteId && SAME_SHIFT_REQUIRED && employee.shift_id && substitute.shift_id !== employee.shift_id) {
      throw badRequest('البديل لازم يكون في نفس الشفت', { field: 'substitute_employee_id' });
    }
    // Settled: any colleague in the same unit covers, whatever shift they work.

    // Which of the employee's shifts this request takes them away from.
    const workedShifts = all(
      ctx.db,
      `SELECT s.id FROM employee_shifts es JOIN shifts s ON s.id = es.shift_id
       WHERE es.employee_id = ? AND s.is_active = 1 ORDER BY s.start_time`,
      [employee.id],
    ).map((row) => Number(row.id));
    if (!workedShifts.length) {
      throw badRequest('You are not assigned to a shift yet. Ask HR to assign you first.');
    }
    const requestedShifts = Array.isArray(body.shift_ids)
      ? body.shift_ids.map(Number).filter((id) => Number.isFinite(id))
      : [];
    const shiftIds = requestedShifts.length ? [...new Set(requestedShifts)] : workedShifts;
    const outside = shiftIds.filter((id) => !workedShifts.includes(id));
    if (outside.length) {
      throw badRequest('You can only take leave from a shift you work', { field: 'shift_ids', outside });
    }

    const { days, dates } = countLeaveDays(ctx.db, startDate, endDate, employee.religion || null);
    if (days === 0) throw badRequest('The selected range contains no working days');
    if (leaveType.max_days_per_request && days > leaveType.max_days_per_request) {
      throw badRequest(`This leave type allows at most ${leaveType.max_days_per_request} days per request`);
    }
    if (leaveType.requires_attachment && !body.attachment_note) {
      // File upload is not implemented yet; the note is the placeholder the API records.
      throw badRequest(`${leaveType.name_en} requires a supporting document`);
    }

    const overlap = get(
      ctx.db,
      `SELECT id FROM leave_requests
       WHERE employee_id = ? AND status IN ('pending','approved')
         AND start_date <= ? AND end_date >= ?`,
      [employee.id, endDate, startDate],
    );
    if (overlap) throw conflict('عندك طلب إجازة بالفعل في نفس الفترة دي');

    const year = Number(startDate.slice(0, 4));
    ensureBalancesForEmployee(ctx.db, employee.id, year);
    // Per shift: each named shift needs its own balance for these days.
    const balances = shiftIds.map((shiftId) => ({
      shiftId,
      row: get(
        ctx.db,
        'SELECT * FROM leave_balances WHERE employee_id = ? AND leave_type_id = ? AND shift_id = ? AND year = ?',
        [employee.id, leaveTypeId, shiftId, year],
      ),
    }));
    if (leaveType.deducts_balance) {
      for (const balance of balances) {
        if (!balance.row) continue;
        const available =
          Number(balance.row.entitled_days) + leaveAdjustmentDays(ctx.db, {
            employeeId: employee.id, leaveTypeId, shiftId: balance.shiftId, year,
          }) + Number(balance.row.carried_over) - Number(balance.row.used_days);
        if (days > available) {
          throw badRequest('Not enough leave balance on one of the shifts for this request', {
            shiftId: balance.shiftId,
            requested: days,
            available,
          });
        }
      }
    }

    const inserted = run(
      ctx.db,
      `INSERT INTO leave_requests
         (employee_id, leave_type_id, start_date, end_date, days, reason, contact_during_leave,
          attachment_path, substitute_employee_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        employee.id, leaveTypeId, startDate, endDate, days,
        body.reason ? String(body.reason).slice(0, 500) : null,
        body.contact_during_leave ? String(body.contact_during_leave).slice(0, 100) : null,
        body.attachment_note ? String(body.attachment_note).slice(0, 200) : null,
        substituteId || null,
      ],
    );
    const leaveId = inserted.lastInsertRowid;
    for (const shiftId of shiftIds) {
      run(
        ctx.db,
        'INSERT OR IGNORE INTO leave_request_shifts (leave_request_id, shift_id, days) VALUES (?, ?, ?)',
        [leaveId, shiftId, days],
      );
    }

    const approvalId = openApproval(ctx.db, {
      companyId: ctx.user.companyId,
      requestType: 'leave',
      requestId: leaveId,
      requester: employee,
      titleAr: `طلب ${leaveType.name_ar} - ${employee.first_name_ar} ${employee.last_name_ar} (${days} يوم)`,
      titleEn: `${leaveType.name_en} request - ${employee.first_name_en} ${employee.last_name_en} (${days} days)`,
      context: { substituteEmployeeId: substituteId },
      levels: leaveApprovalLevels(ctx.db, shiftIds, {
        companyId: ctx.user.companyId,
        departmentId: employee.department_id,
        hasSubstitute,
      }),
    });
    run(ctx.db, 'UPDATE leave_requests SET approval_request_id = ? WHERE id = ?', [approvalId, leaveId]);

    notifyEmployee(ctx.db, employee.id, {
      type: 'leave_submitted',
      titleAr: 'تم إرسال طلب الإجازة',
      titleEn: 'Leave request submitted',
      bodyAr: `${leaveType.name_ar} - ${days} يوم`,
      bodyEn: `${leaveType.name_en} - ${days} days`,
      link: '#/leaves',
    });

    return {
      id: leaveId,
      days,
      dates,
      status: 'pending',
      approvalRequestId: approvalId,
      substituteId,
      shiftIds,
      balances: balances
        .filter((balance) => balance.row)
        .map((balance) => ({
          shiftId: balance.shiftId,
          entitled: balance.row.entitled_days,
          used: balance.row.used_days,
          available:
            Number(balance.row.entitled_days) +
            Number(balance.row.carried_over) -
            Number(balance.row.used_days),
        })),
    };
  });

  router.post('/api/leaves/:id/cancel', async (ctx) => {
    const leave = get(ctx.db, 'SELECT * FROM leave_requests WHERE id = ?', [Number(ctx.params.id)]);
    if (!leave) throw notFound('Leave request not found');
    const canCancel =
      leave.employee_id === ctx.user.employeeId || ['super_admin', 'hr_manager'].includes(ctx.user.role);
    if (!canCancel) throw forbidden();
    if (!['pending', 'approved'].includes(leave.status)) throw badRequest('This request cannot be cancelled');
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
    if (!['super_admin', 'hr_manager'].includes(ctx.user.role)) {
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
    } else if (scope.departmentIds) {
      filters.push(`e.department_id IN (${scope.departmentIds.map(() => '?').join(',')})`);
      params.push(...scope.departmentIds);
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
      const person = get(ctx.db, 'SELECT department_id FROM employees WHERE id = ?', [balanceEmployeeId]);
      if (scope.selfOnly || (scope.departmentIds && !scope.departmentIds.map(Number).includes(Number(person?.department_id)))) {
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
                u.username AS raised_by_username, ru.key AS raised_by_role
         FROM permission_requests pr
         JOIN employees e ON e.id = pr.employee_id
         LEFT JOIN users u ON u.id = pr.created_by_user_id
         LEFT JOIN roles ru ON ru.id = u.role_id
         ${where} ORDER BY pr.submitted_at DESC LIMIT 100`,
        params,
      ),
    };
  });

  router.post('/api/permission-requests', async (ctx) => {
    requirePerm(ctx.user, 'permissions.request');
    const body = await ctx.body();
    // HR and the owner raise permissions for other people. Everybody else files
    // their own, and a body that names somebody else is refused rather than
    // quietly ignored.
    const self = currentEmployee(ctx.db, ctx.user);
    const targetId = body.employee_id ? Number(body.employee_id) : null;
    let employee = self;
    if (targetId && Number(targetId) !== Number(self.id)) {
      if (!['super_admin', 'hr_manager'].includes(ctx.user.role)) {
        throw forbidden('مينفعش تعمل إذن لحد تاني');
      }
      const target = get(ctx.db, 'SELECT * FROM employees WHERE id = ? AND archived_at IS NULL', [targetId]);
      if (!target) throw notFound('الموظف مش موجود');
      employee = target;
    }
    const kinds = ['late_arrival', 'early_departure', 'hourly', 'work_from_home', 'business_mission', 'external_work'];
    if (!kinds.includes(body.kind)) throw badRequest(`kind must be one of: ${kinds.join(', ')}`);
    if (!isRealDate(String(body.request_date || ''))) {
      throw badRequest('request_date (YYYY-MM-DD) is required');
    }
    const workedShifts = all(
      ctx.db,
      'SELECT shift_id FROM employee_shifts WHERE employee_id = ?',
      [employee.id],
    ).map((row) => Number(row.shift_id));
    const shiftId = body.shift_id ? Number(body.shift_id) : workedShifts[0] ?? null;
    if (shiftId && !workedShifts.includes(shiftId)) {
      throw badRequest('You can only request a permission on a shift you work', { field: 'shift_id' });
    }
    // Four hours a month, renewed on the first of the next month. The check is
    // here, on the server, so a screen that forgets it cannot spend more: a
    // request whose minutes would take the month past the allowance is refused
    // outright, and the person is told what is left and when it comes back.
    const minutes = requestMinutes({
      minutes: body.minutes,
      start_time: body.start_time,
      end_time: body.end_time,
    });
    const balance = permissionBalanceFor(ctx.db, employee.id, body.request_date);
    if (minutes > balance.remainingMinutes) {
      if (overAllowanceMode(ctx.db) === 'block') {
        const hours = (value) => Math.round((value / 60) * 10) / 10;
        throw conflict(
          `رصيد الأذونات خلص: مسموح ${hours(balance.limitMinutes)} ساعة في الشهر، استخدمت ${hours(
            balance.usedMinutes,
          )}، وفاضل ${hours(balance.remainingMinutes)}. الطلب ده ${hours(minutes)} ساعة. الرصيد بيتجدد أول الشهر الجاي.`,
          {
            balance,
            requestedMinutes: minutes,
            renewsOn: `${balance.month}-01`,
          },
        );
      }
    }
    const coveredMinutes = Math.min(minutes, balance.remainingMinutes);
    const inserted = run(
      ctx.db,
      `INSERT INTO permission_requests
         (employee_id, kind, shift_id, request_date, start_time, end_time, minutes, covered_minutes, reason, created_by_user_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        employee.id, body.kind, shiftId, body.request_date, body.start_time || null, body.end_time || null,
        minutes || null, coveredMinutes || null, body.reason ? String(body.reason).slice(0, 500) : null,
        ctx.user.id,
      ],
    );
    const approvalId = openApproval(ctx.db, {
      companyId: ctx.user.companyId,
      requestType: 'permission',
      requestId: inserted.lastInsertRowid,
      requester: employee,
      titleAr: `طلب إذن - ${employee.first_name_ar} ${employee.last_name_ar}${
        Number(employee.id) !== Number(self.id) ? ' (رفعه غيره)' : ''
      }`,
      titleEn: `Permission request - ${employee.first_name_en} ${employee.last_name_en}${
        Number(employee.id) !== Number(self.id) ? ' (raised for them)' : ''
      }`,
    });
    run(ctx.db, 'UPDATE permission_requests SET approval_request_id = ? WHERE id = ?', [
      approvalId,
      inserted.lastInsertRowid,
    ]);
    return { id: inserted.lastInsertRowid, status: 'pending', approvalRequestId: approvalId };
  });
}
