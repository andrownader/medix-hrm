/**
 * Manager-issued deductions.
 *
 * The owner's chain: the manager of a department or a shift raises a deduction
 * against someone under them (amount and reason), it waits for the owner's
 * approval, and once approved it lands on that month's payroll as its own line
 * and on the employee's payslip.
 *
 * Scope is not a permission flag: a manager may only raise a deduction against
 * an employee in a department or shift they manage, checked here on the server.
 */
import { all, get, getSetting, run, transaction } from '../db.js';
import { badRequest, conflict, forbidden, notFound } from '../http.js';
import { requirePerm } from './core.js';
import { fillRunLines } from './payroll.js';

/**
 * Who may decide a deduction.
 *
 * The owner said «الاكونت بتاع رامي لو وافق عليه أوتوماتيك يتخصم»: رامي's own
 * account, and the owner keeps his power too. So it is the super admins plus the
 * person the owner step is pinned to (approvals.owner_employee_id, which is
 * رامي's employee file) — not every finance role, and not every manager.
 */
export function canDecideDeduction(db, user) {
  if (String(user?.role || '') === 'super_admin') return true;
  const pinned = Number(getSetting(db, 'approvals.owner_employee_id', 0)) || 0;
  return Boolean(pinned && user?.employeeId && Number(user.employeeId) === pinned);
}

/** The employees this user manages, through a department or a shift. */
export function managedEmployeeIds(db, user) {
  if (!user.employeeId) return new Set();
  const departmentIds = new Set();
  for (const row of all(db, 'SELECT id FROM departments WHERE manager_employee_id = ?', [user.employeeId])) {
    departmentIds.add(Number(row.id));
  }
  for (const row of all(db, 'SELECT department_id FROM department_shifts WHERE manager_employee_id = ?', [user.employeeId])) {
    departmentIds.add(Number(row.department_id));
  }
  // A shift manager covers the employees on that shift, in the departments that
  // keep the shift open with them as manager.
  for (const row of all(db, 'SELECT id FROM shifts WHERE manager_employee_id = ?', [user.employeeId])) {
    for (const dept of all(db, 'SELECT department_id FROM department_shifts WHERE shift_id = ? AND is_open = 1', [row.id])) {
      departmentIds.add(Number(dept.department_id));
    }
  }
  if (!departmentIds.size) return new Set();
  const ids = new Set();
  for (const departmentId of departmentIds) {
    for (const employee of all(
      db,
      'SELECT id FROM employees WHERE department_id = ? AND archived_at IS NULL AND id <> ?',
      [departmentId, user.employeeId],
    )) {
      ids.add(Number(employee.id));
    }
  }
  return ids;
}


/**
 * The money a deduction comes to. A fixed amount is the number typed. One shift
 * is the employee's own price for that shift, and half a shift is half of it:
 * never a global figure, never another employee's price.
 */
export function resolveDeductionAmount(db, employee, kind, amount, shiftId) {
  if (kind === 'fixed') return { amount: Number(amount), shiftId: null, source: 'fixed' };
  const targetShift = shiftId || employee.shift_id || null;
  if (!targetShift) {
    throw badRequest('الموظف ملوش شفت مسند، فمينفعش الخصم يتحسب بشفت', { field: 'shift_id' });
  }
  const row = get(
    db,
    'SELECT rate FROM employee_shift_rates WHERE employee_id = ? AND shift_id = ?',
    [employee.id, targetShift],
  );
  let rate = row ? Number(row.rate) : null;
  let source = 'shift-rate';
  if (rate == null && Number(employee.shift_id) === Number(targetShift) && employee.shift_rate != null) {
    rate = Number(employee.shift_rate);
    source = 'legacy-rate';
  }
  if (rate == null || !(rate > 0)) {
    throw badRequest('مفيش سعر شفت للموظف على الشفت ده، حدد السعر في كارت الموظف الأول', { field: 'shift_id' });
  }
  return {
    amount: kind === 'half_shift' ? Math.round((rate / 2) * 100) / 100 : Math.round(rate * 100) / 100,
    shiftId: Number(targetShift),
    source,
  };
}

function serialize(row) {
  return {
    id: row.id,
    employeeId: row.employee_id,
    employeeCode: row.employee_code,
    nameAr: `${row.first_name_ar} ${row.last_name_ar}`,
    nameEn: `${row.first_name_en} ${row.last_name_en}`,
    amount: row.amount,
    kind: row.kind || 'fixed',
    shiftId: row.shift_id ?? null,
    reasonAr: row.reason_ar,
    periodYear: row.period_year,
    periodMonth: row.period_month,
    status: row.status,
    requestedByAr: row.requested_by_ar || null,
    decidedAt: row.decided_at,
    decisionNote: row.decision_note,
    createdAt: row.created_at,
  };
}

const SELECT = `
  SELECT d.*, e.employee_code, e.first_name_ar, e.last_name_ar, e.first_name_en, e.last_name_en,
         (rq.first_name_ar || ' ' || rq.last_name_ar) AS requested_by_ar
  FROM deduction_requests d
  JOIN employees e ON e.id = d.employee_id
  LEFT JOIN employees rq ON rq.id = d.requested_by_employee_id
`;

export function registerDeductionRoutes(router) {
  /** The list a manager or the owner sees: their own, or everything to decide. */
  router.get('/api/deductions', (ctx) => {
    const year = Number(ctx.query.get('year')) || null;
    const month = Number(ctx.query.get('month')) || null;
    const isOwner = canDecideDeduction(ctx.db, ctx.user);
    const filters = [];
    const params = [];
    if (year) {
      filters.push('d.period_year = ?');
      params.push(year);
    }
    if (month) {
      filters.push('d.period_month = ?');
      params.push(month);
    }
    if (!isOwner) {
      // A manager sees what they raised; nothing else.
      filters.push('d.requested_by_user_id = ?');
      params.push(ctx.user.id);
    }
    const where = filters.length ? `WHERE ${filters.join(' AND ')}` : '';
    const items = all(ctx.db, `${SELECT} ${where} ORDER BY d.created_at DESC LIMIT 200`, params).map(serialize);
    return {
      items,
      canApprove: isOwner,
      pendingCount: items.filter((row) => row.status === 'pending').length,
    };
  });

  /** A manager raises a deduction against someone under them. */
  router.post('/api/deductions', async (ctx) => {
    requirePerm(ctx.user, 'employees.view_department');
    const body = await ctx.body();
    const employeeId = Number(body.employee_id);
    const kind = ['fixed', 'shift', 'half_shift'].includes(String(body.kind)) ? String(body.kind) : 'fixed';
    const fromCatalogue = Boolean(body.penalty_id);
    const amount = Number(body.amount);
    const reason = String(body.reason_ar || '').trim();
    const year = Number(body.year);
    const month = Number(body.month);
    if (!employeeId) throw badRequest('اختار الموظف', { field: 'employee_id' });
    if (kind === 'fixed' && !fromCatalogue && (!Number.isFinite(amount) || amount <= 0)) {
      throw badRequest('اكتب مبلغ الخصم', { field: 'amount' });
    }
    if (reason.length < 5) throw badRequest('اكتب سبب الخصم', { field: 'reason_ar' });
    if (!Number.isFinite(year) || !Number.isFinite(month) || month < 1 || month > 12) {
      throw badRequest('حدد شهر الخصم', { field: 'period' });
    }
    const employee = get(ctx.db, 'SELECT * FROM employees WHERE id = ?', [employeeId]);
    if (!employee) throw notFound('الموظف غير موجود');
    // Only someone under this manager.
    const managed = managedEmployeeIds(ctx.db, ctx.user);
    if (!managed.has(Number(employeeId))) {
      throw forbidden('الموظف ده مش تحت مسؤوليتك، فمينفعش تعمل عليه خصم');
    }
    const existingRun = get(ctx.db, 'SELECT * FROM payroll_runs WHERE period_year = ? AND period_month = ?', [year, month]);
    if (existingRun && ['approved', 'paid'].includes(existingRun.status)) {
      throw conflict('مرتب الشهر ده معتمد خلاص، فمينفعش يتضاف عليه خصم');
    }
    // A penalty from the catalogue names the kind and the ceiling; a free-hand
    // deduction carries its own amount. Either way the ceiling is enforced here,
    // not in the browser.
    let penalty = null;
    if (body.penalty_id) {
      penalty = get(ctx.db, 'SELECT * FROM penalty_catalogue WHERE id = ? AND is_active = 1', [Number(body.penalty_id)]);
      if (!penalty) throw badRequest('الجزاء المختار غير موجود', { field: 'penalty_id' });
    }
    const effectiveKind = penalty ? penalty.kind : kind;
    const effectiveAmount = penalty ? Number(penalty.amount || 0) : amount;
    // The money is resolved now and shown to the approver; a shift-based
    // deduction is re-priced at approval so a changed price is respected.
    const resolved = resolveDeductionAmount(
      ctx.db,
      employee,
      effectiveKind,
      effectiveAmount,
      body.shift_id ? Number(body.shift_id) : null,
    );
    const ceiling = penalty ? Number(penalty.max_amount || 0) : Number(body.max_amount || 0);
    if (ceiling > 0 && resolved.amount > ceiling) {
      throw badRequest(
        `الجزاء أقصاه ${ceiling} جنيه، والمحسوب ${resolved.amount}`,
        { field: 'amount', ceiling },
      );
    }
    const inserted = run(ctx.db,
      `INSERT INTO deduction_requests
         (company_id, employee_id, requested_by_user_id, requested_by_employee_id, kind, shift_id, amount, reason_ar,
          period_year, period_month, status)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending')`,
      [
        ctx.user.companyId,
        employeeId,
        ctx.user.id,
        ctx.user.employeeId || null,
        effectiveKind,
        resolved.shiftId,
        resolved.amount,
        reason,
        year,
        month,
      ],
    );
    const created = get(ctx.db, `${SELECT} WHERE d.id = ?`, [inserted.lastInsertRowid]);
    // A deduction takes money off someone's pay: the log has to name who raised it.
    run(
      ctx.db,
      `INSERT INTO audit_logs (company_id, actor_user_id, action, entity_type, entity_id, after_json, ip)
       VALUES (?, ?, 'deduction.create', 'deduction_request', ?, ?, ?)`,
      [
        ctx.user.companyId,
        ctx.user.id,
        String(inserted.lastInsertRowid),
        JSON.stringify({
          employeeId,
          employeeCode: employee.employee_code,
          amount: resolved.amount,
          kind: effectiveKind,
          period: `${year}-${String(month).padStart(2, '0')}`,
          reason,
        }),
        ctx.ip || null,
      ],
    );
    return { deduction: serialize(created) };
  });

  /** The owner approves: the amount becomes a payroll deduction for that month. */
  router.post('/api/deductions/:id/approve', async (ctx) => {
    if (!canDecideDeduction(ctx.db, ctx.user)) throw forbidden('اعتماد الخصم لصاحب العمل أو رامي');
    const id = Number(ctx.params.id);
    const row = get(ctx.db, 'SELECT * FROM deduction_requests WHERE id = ?', [id]);
    if (!row) throw notFound('الخصم غير موجود');
    if (row.status !== 'pending') throw conflict('الخصم ده اتحسم فيه خلاص');
    const payrollRun = get(
      ctx.db,
      'SELECT * FROM payroll_runs WHERE period_year = ? AND period_month = ?',
      [row.period_year, row.period_month],
    );
    if (payrollRun && ['approved', 'paid'].includes(payrollRun.status)) {
      throw conflict('مرتب الشهر ده معتمد خلاص، فمينفعش يتضاف عليه خصم');
    }
    // Re-price a shift-based deduction at the moment it is approved.
    let approvedAmount = Number(row.amount);
    if ((row.kind || 'fixed') !== 'fixed') {
      const employee = get(ctx.db, 'SELECT * FROM employees WHERE id = ?', [row.employee_id]);
      const resolved = resolveDeductionAmount(ctx.db, employee, row.kind, null, row.shift_id);
      approvedAmount = resolved.amount;
      run(ctx.db, 'UPDATE deduction_requests SET amount = ? WHERE id = ?', [approvedAmount, id]);
    }
    // One unit: the request, the payroll line it creates and the log entry either
    // all happen or none of them does, so pay never carries a deduction nobody
    // approved.
    const adjustmentId = transaction(ctx.db, () => {
      const adjustment = run(ctx.db,
        `INSERT INTO payroll_adjustments (company_id, employee_id, period_year, period_month, kind, amount, reason_ar, created_by_user_id)
         VALUES (?, ?, ?, ?, 'deduction', ?, ?, ?)`,
        [row.company_id, row.employee_id, row.period_year, row.period_month, approvedAmount, row.reason_ar, ctx.user.id],
      );
      run(ctx.db,
        `UPDATE deduction_requests
         SET status = 'approved', decided_by_user_id = ?, decided_at = ?, adjustment_id = ?
         WHERE id = ?`,
        [ctx.user.id, new Date().toISOString(), adjustment.lastInsertRowid, id],
      );
      run(
        ctx.db,
        `INSERT INTO audit_logs (company_id, actor_user_id, action, entity_type, entity_id, after_json, ip)
         VALUES (?, ?, 'deduction.approve', 'deduction_request', ?, ?, ?)`,
        [
          ctx.user.companyId,
          ctx.user.id,
          String(id),
          JSON.stringify({
            employeeId: row.employee_id,
            amount: approvedAmount,
            period: `${row.period_year}-${String(row.period_month).padStart(2, '0')}`,
            adjustmentId: adjustment.lastInsertRowid,
          }),
          ctx.ip || null,
        ],
      );
      return adjustment.lastInsertRowid;
    });
    // A run that is still a draft must show the deduction the moment it is
    // approved, not only when someone happens to re-prepare the month.
    let refreshed = false;
    if (payrollRun && payrollRun.status === 'draft') {
      run(ctx.db, 'DELETE FROM loan_deductions WHERE run_id = ?', [payrollRun.id]);
      run(ctx.db, 'DELETE FROM payroll_lines WHERE run_id = ?', [payrollRun.id]);
      fillRunLines(ctx.db, payrollRun.id, row.period_year, row.period_month);
      refreshed = true;
    }
    return { ok: true, status: 'approved', adjustmentId, refreshedDraftRun: refreshed };
  });

  router.post('/api/deductions/:id/reject', async (ctx) => {
    if (!canDecideDeduction(ctx.db, ctx.user)) throw forbidden('الرفض لصاحب العمل أو رامي');
    const id = Number(ctx.params.id);
    const row = get(ctx.db, 'SELECT * FROM deduction_requests WHERE id = ?', [id]);
    if (!row) throw notFound('الخصم غير موجود');
    if (row.status !== 'pending') throw conflict('الخصم ده اتحسم فيه خلاص');
    const body = await ctx.body().catch(() => ({}));
    run(ctx.db,
      `UPDATE deduction_requests SET status = 'rejected', decided_by_user_id = ?, decided_at = ?, decision_note = ?
       WHERE id = ?`,
      [ctx.user.id, new Date().toISOString(), body.note ? String(body.note).slice(0, 300) : null, id],
    );
    run(
      ctx.db,
      `INSERT INTO audit_logs (company_id, actor_user_id, action, entity_type, entity_id, after_json, ip)
       VALUES (?, ?, 'deduction.reject', 'deduction_request', ?, ?, ?)`,
      [
        ctx.user.companyId,
        ctx.user.id,
        String(id),
        JSON.stringify({ employeeId: row.employee_id, amount: row.amount, note: body.note || null }),
        ctx.ip || null,
      ],
    );
    return { ok: true, status: 'rejected' };
  });
}
