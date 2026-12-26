import { all, get, getSetting, run, companyTimezone } from '../db.js';
import { badRequest, conflict, forbidden, notFound } from '../http.js';
import { requirePerm } from './core.js';
import { openApproval, notifyStepApprovers } from '../services/approvals.js';
import { notifyEmployee } from '../services/notify.js';
import { toDateString } from '../time.js';

/**
 * Loans (سلف).
 *
 * The employee asks for an amount over a number of months. The request walks a
 * fixed chain: the lab owner first (who may change the amount or the months
 * before saying yes), then the finance manager, then the accounts manager. The
 * money is released on the last yes, and one installment is taken from each
 * month's payroll until the balance reaches zero.
 *
 * The chain is fixed on purpose: it is the owner's own procedure, not a policy a
 * company configures.
 */
export const LOAN_CHAIN = [
  { level: 1, role: 'owner' },
  { level: 2, role: 'finance_manager' },
  { level: 3, role: 'accountant' },
];

const money = (value) => Math.round(Number(value || 0) * 100) / 100;

/** One installment, to the piastre. The last one absorbs the rounding. */
export function installmentFor(amount, months) {
  const count = Math.max(1, Math.trunc(Number(months) || 1));
  return money(Number(amount) / count);
}

function monthKey(date = new Date(), timezone = 'Africa/Cairo') {
  return toDateString(date, timezone).slice(0, 7);
}

function loanRow(db, id) {
  return get(
    db,
    `SELECT l.*, e.employee_code, e.first_name_ar, e.last_name_ar, e.first_name_en, e.last_name_en,
            d.name_ar AS department_ar, d.name_en AS department_en
     FROM loans l
     JOIN employees e ON e.id = l.employee_id
     JOIN departments d ON d.id = e.department_id
     WHERE l.id = ?`,
    [id],
  );
}

function shapeLoan(db, row) {
  if (!row) return null;
  const paid = all(
    db,
    'SELECT period_year, period_month, amount, applied_at FROM loan_deductions WHERE loan_id = ? ORDER BY period_year, period_month',
    [row.id],
  );
  const applied = paid.filter((item) => item.applied_at);
  return {
    id: row.id,
    employeeId: row.employee_id,
    employeeCode: row.employee_code,
    nameAr: `${row.first_name_ar} ${row.last_name_ar}`,
    nameEn: `${row.first_name_en} ${row.last_name_en}`,
    departmentAr: row.department_ar,
    departmentEn: row.department_en,
    amount: row.amount,
    months: row.months,
    installment: row.installment,
    remainingAmount: money(row.remaining_amount),
    paidInstallments: applied.length,
    status: row.status,
    reason: row.reason,
    decisionNote: row.decision_note,
    firstDeductionMonth: row.first_deduction_month,
    requestedAt: row.requested_at,
    approvedAt: row.approved_at,
    approvalRequestId: row.approval_request_id,
    schedule: paid.map((item) => ({
      year: item.period_year,
      month: item.period_month,
      amount: item.amount,
      applied: Boolean(item.applied_at),
    })),
  };
}

/** A loan already in flight: pending, or approved with money still outstanding. */
function activeLoanFor(db, employeeId) {
  return get(
    db,
    `SELECT * FROM loans
     WHERE employee_id = ? AND (status = 'pending' OR (status = 'approved' AND remaining_amount > 0.009))
     ORDER BY id LIMIT 1`,
    [employeeId],
  );
}

export function registerLoanRoutes(router) {
  /** The employee's own loans, newest first. */
  router.get('/api/loans/mine', (ctx) => {
    if (!ctx.user.employeeId) return { items: [], chain: LOAN_CHAIN };
    const rows = all(
      ctx.db,
      `SELECT l.*, e.employee_code, e.first_name_ar, e.last_name_ar, e.first_name_en, e.last_name_en,
              d.name_ar AS department_ar, d.name_en AS department_en
       FROM loans l
       JOIN employees e ON e.id = l.employee_id
       JOIN departments d ON d.id = e.department_id
       WHERE l.employee_id = ? ORDER BY l.id DESC`,
      [ctx.user.employeeId],
    );
    const active = activeLoanFor(ctx.db, ctx.user.employeeId);
    return {
      items: rows.map((row) => shapeLoan(ctx.db, row)),
      chain: LOAN_CHAIN,
      blocked: Boolean(active),
      blockedBy: active ? active.id : null,
    };
  });

  /** Every loan, for the owner, the finance manager and the accounts manager. */
  router.get('/api/loans', (ctx) => {
    requirePerm(ctx.user, 'loans.view_all');
    const status = ctx.query.get('status');
    const filters = [];
    const params = [];
    if (status) {
      filters.push('l.status = ?');
      params.push(status);
    }
    const rows = all(
      ctx.db,
      `SELECT l.*, e.employee_code, e.first_name_ar, e.last_name_ar, e.first_name_en, e.last_name_en,
              d.name_ar AS department_ar, d.name_en AS department_en
       FROM loans l
       JOIN employees e ON e.id = l.employee_id
       JOIN departments d ON d.id = e.department_id
       ${filters.length ? `WHERE ${filters.join(' AND ')}` : ''}
       ORDER BY CASE l.status WHEN 'pending' THEN 0 WHEN 'approved' THEN 1 ELSE 2 END, l.id DESC
       LIMIT 200`,
      params,
    );
    return { items: rows.map((row) => shapeLoan(ctx.db, row)) };
  });

  router.get('/api/loans/:id', (ctx) => {
    const row = loanRow(ctx.db, Number(ctx.params.id));
    if (!row) throw notFound('Loan not found');
    const mine = ctx.user.employeeId && Number(row.employee_id) === Number(ctx.user.employeeId);
    if (!mine) requirePerm(ctx.user, 'loans.view_all');
    return { loan: shapeLoan(ctx.db, row) };
  });

  /** The employee's request: an amount and a number of months. */
  router.post('/api/loans', async (ctx) => {
    requirePerm(ctx.user, 'loans.request');
    if (!ctx.user.employeeId) throw badRequest('السلف بتتطلب من حساب موظف مربوط بملف موظف');
    const body = await ctx.body();
    const amount = money(body.amount);
    const months = Math.trunc(Number(body.months));
    const reason = body.reason ? String(body.reason).trim().slice(0, 300) : null;

    if (!Number.isFinite(amount) || amount <= 0) throw badRequest('اكتب قيمة السلفة', { field: 'amount' });
    if (!Number.isInteger(months) || months < 1 || months > 120) {
      throw badRequest('عدد الشهور لازم يكون بين ١ و ١٢٠', { field: 'months' });
    }
    if (amount > 5000000) throw badRequest('قيمة السلفة كبيرة بشكل غير معقول', { field: 'amount' });

    const active = activeLoanFor(ctx.db, ctx.user.employeeId);
    if (active) {
      throw conflict('عندك سلفة لسه مفتوحة. لازم تتقفل أو تتلغي قبل طلب سلفة جديدة.', {
        loanId: active.id,
        status: active.status,
      });
    }

    const employee = get(ctx.db, 'SELECT * FROM employees WHERE id = ?', [ctx.user.employeeId]);
    if (!employee) throw notFound('الموظف غير موجود');

    const installment = installmentFor(amount, months);
    const loanId = run(
      ctx.db,
      `INSERT INTO loans (company_id, employee_id, amount, months, installment, remaining_amount,
                          status, reason, created_by_user_id)
       VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, ?)`,
      [ctx.user.companyId, employee.id, amount, months, installment, amount, reason, ctx.user.id],
    ).lastInsertRowid;

    const titleAr = `طلب سلفة ${amount} جنيه على ${months} شهر`;
    const titleEn = `Loan request ${amount} EGP over ${months} months`;
    const approvalId = openApproval(ctx.db, {
      companyId: ctx.user.companyId,
      requestType: 'loan',
      requestId: Number(loanId),
      requester: employee,
      titleAr,
      titleEn,
      levels: LOAN_CHAIN,
    });
    run(ctx.db, 'UPDATE loans SET approval_request_id = ? WHERE id = ?', [approvalId, loanId]);
    // The money seats approve as accounts (mr.taha, mr.kerolos), not payroll
    // employees, so those steps stay role-based: leaving the employee empty means
    // any holder of the role can decide. The owner's step is different: the owner
    // named himself, so when the setting pins him the step keeps his employee and
    // shows رامي by name instead of listing every admin account.
    // Three signatures, whoever raised the loan. When the requester is the
    // owner himself, his own step is not dropped - it stays open for another
    // admin account, and the request says so instead of passing on two names.
    const ownerStep = get(
      ctx.db,
      "SELECT * FROM approval_steps WHERE approval_request_id = ? AND approver_role = 'owner' ORDER BY level LIMIT 1",
      [approvalId],
    );
    if (ownerStep && ownerStep.status === 'skipped') {
      const alternative = get(
        ctx.db,
        `SELECT u.employee_id FROM users u JOIN roles r ON r.id = u.role_id
         WHERE r.key = 'super_admin' AND u.is_active = 1 AND u.employee_id IS NOT NULL
           AND u.employee_id <> ? ORDER BY u.id LIMIT 1`,
        [employee.id],
      );
      run(
        ctx.db,
        "UPDATE approval_steps SET status = 'pending', decided_at = NULL, approver_employee_id = ? WHERE id = ?",
        [alternative?.employee_id ?? null, ownerStep.id],
      );
      run(
        ctx.db,
        "UPDATE approval_requests SET status = 'pending', current_level = ?, decided_at = NULL WHERE id = ?",
        [ownerStep.level, approvalId],
      );
      if (alternative?.employee_id) {
        notifyStepApprovers(
          ctx.db,
          ctx.user.companyId,
          { approver_employee_id: alternative.employee_id, approver_role: 'owner' },
          {
            titleAr: 'طلب سلفة بانتظار توقيعك',
            titleEn: 'A loan is waiting for your signature',
            bodyAr: titleAr,
            bodyEn: titleEn,
          },
        );
      }
    }

    const ownerPin = Number(getSetting(ctx.db, 'approvals.owner_employee_id', 0)) || 0;
    run(
      ctx.db,
      `UPDATE approval_steps SET approver_employee_id = NULL
       WHERE approval_request_id = ? AND approver_role <> 'owner'`,
      [approvalId],
    );
    if (!ownerPin) {
      run(
        ctx.db,
        `UPDATE approval_steps SET approver_employee_id = NULL
         WHERE approval_request_id = ? AND approver_role = 'owner'`,
        [approvalId],
      );
    }

    run(
      ctx.db,
      `INSERT INTO audit_logs (company_id, actor_user_id, action, entity_type, entity_id, after_json, ip)
       VALUES (?, ?, 'loan.request', 'loan', ?, ?, ?)`,
      [ctx.user.companyId, ctx.user.id, String(loanId), JSON.stringify({ amount, months, installment }), ctx.ip || null],
    );

    return { loan: shapeLoan(ctx.db, loanRow(ctx.db, loanId)), approvalId };
  });

  /**
   * The owner may change the amount or the months before approving. Only while the
   * request still sits at the owner's step: once it moves on, the numbers are the
   * ones the next approver saw.
   */
  router.post('/api/loans/:id/adjust', async (ctx) => {
    const row = loanRow(ctx.db, Number(ctx.params.id));
    if (!row) throw notFound('Loan not found');
    if (ctx.user.role !== 'super_admin') throw forbidden('Only the lab owner can change a loan');
    if (row.status !== 'pending') throw conflict('هذا الطلب محسوم، لا يمكن تعديل قيمته');
    const approval = row.approval_request_id
      ? get(ctx.db, 'SELECT * FROM approval_requests WHERE id = ?', [row.approval_request_id])
      : null;
    if (approval && Number(approval.current_level) > 1) {
      throw conflict('الطلب خرج من خطوة صاحب المعمل، لا يمكن تعديل قيمته الآن');
    }

    const body = await ctx.body();
    const amount = body.amount != null ? money(body.amount) : row.amount;
    const months = body.months != null ? Math.trunc(Number(body.months)) : row.months;
    if (!Number.isFinite(amount) || amount <= 0) throw badRequest('قيمة السلفة غير صحيحة', { field: 'amount' });
    if (!Number.isInteger(months) || months < 1 || months > 120) {
      throw badRequest('عدد الشهور لازم يكون بين ١ و ١٢٠', { field: 'months' });
    }

    const installment = installmentFor(amount, months);
    run(
      ctx.db,
      'UPDATE loans SET amount = ?, months = ?, installment = ?, remaining_amount = ? WHERE id = ?',
      [amount, months, installment, amount, row.id],
    );
    if (approval) {
      run(ctx.db, 'UPDATE approval_requests SET title_ar = ?, title_en = ? WHERE id = ?', [
        `طلب سلفة ${amount} جنيه على ${months} شهر`,
        `Loan request ${amount} EGP over ${months} months`,
        approval.id,
      ]);
    }
    run(
      ctx.db,
      `INSERT INTO audit_logs (company_id, actor_user_id, action, entity_type, entity_id, before_json, after_json, ip)
       VALUES (?, ?, 'loan.adjust', 'loan', ?, ?, ?, ?)`,
      [
        ctx.user.companyId,
        ctx.user.id,
        String(row.id),
        JSON.stringify({ amount: row.amount, months: row.months }),
        JSON.stringify({ amount, months, installment }),
        ctx.ip || null,
      ],
    );
    return { loan: shapeLoan(ctx.db, loanRow(ctx.db, row.id)) };
  });

  /** The employee may pull the request back until somebody has decided on it. */
  router.post('/api/loans/:id/cancel', (ctx) => {
    const row = loanRow(ctx.db, Number(ctx.params.id));
    if (!row) throw notFound('Loan not found');
    if (!ctx.user.employeeId || Number(row.employee_id) !== Number(ctx.user.employeeId)) throw forbidden();
    if (row.status !== 'pending') throw conflict('لا يمكن إلغاء طلب محسوم');
    const approval = row.approval_request_id
      ? get(ctx.db, 'SELECT * FROM approval_requests WHERE id = ?', [row.approval_request_id])
      : null;
    if (approval && approval.status === 'pending' && Number(approval.current_level) > 1) {
      throw conflict('الطلب اتوافق عليه من صاحب المعمل، متأخر لإلغائه. كلّم صاحب المعمل.');
    }
    const now = new Date().toISOString();
    run(ctx.db, "UPDATE loans SET status = 'cancelled', decision_note = ? WHERE id = ?", [
      'ألغاه الموظف',
      row.id,
    ]);
    if (approval) {
      run(ctx.db, "UPDATE approval_requests SET status = 'cancelled', decided_at = ? WHERE id = ?", [now, approval.id]);
    }
    return { ok: true };
  });
}

/**
 * Applies one month's installment when a payroll run is approved: the balance goes
 * down, the loan settles at zero, and the employee is told. Idempotent, because a
 * run can be approved only once but a retry must not charge twice.
 */
export function applyLoanDeductions(db, runRow) {
  const pending = all(
    db,
    'SELECT * FROM loan_deductions WHERE run_id = ? AND applied_at IS NULL',
    [runRow.id],
  );
  for (const deduction of pending) {
    const loan = get(db, 'SELECT * FROM loans WHERE id = ?', [deduction.loan_id]);
    if (!loan) continue;
    const remaining = Math.max(0, money(loan.remaining_amount - deduction.amount));
    const status = remaining <= 0.009 ? 'settled' : loan.status;
    run(db, 'UPDATE loans SET remaining_amount = ?, status = ? WHERE id = ?', [remaining, status, loan.id]);
    run(db, 'UPDATE loan_deductions SET applied_at = ? WHERE id = ?', [
      new Date().toISOString(),
      deduction.id,
    ]);
    notifyEmployee(db, loan.employee_id, {
      type: 'loan_installment',
      titleAr: 'تم خصم قسط السلفة',
      titleEn: 'Your loan installment was deducted',
      bodyAr:
        status === 'settled'
          ? `اتخصم ${deduction.amount} جنيه، والسلفة اتقفلت خلاص.`
          : `اتخصم ${deduction.amount} جنيه من مرتب الشهر، والباقي ${remaining} جنيه.`,
      bodyEn:
        status === 'settled'
          ? `${deduction.amount} EGP was deducted and the loan is settled.`
          : `${deduction.amount} EGP was deducted; ${remaining} EGP remains.`,
      link: '#/loans',
    });
  }
  return pending.length;
}

/** The installment this month's run should take, if any. */
export function loanInstallmentFor(db, employeeId, year, month) {
  const key = `${year}-${String(month).padStart(2, '0')}`;
  const loan = get(
    db,
    `SELECT * FROM loans
     WHERE employee_id = ? AND status = 'approved' AND remaining_amount > 0.009
       AND (first_deduction_month IS NULL OR first_deduction_month <= ?)
     ORDER BY id LIMIT 1`,
    [employeeId, key],
  );
  if (!loan) return null;
  const already = get(
    db,
    'SELECT * FROM loan_deductions WHERE loan_id = ? AND period_year = ? AND period_month = ?',
    [loan.id, year, month],
  );
  if (already) return null;
  return { loan, amount: Math.min(money(loan.installment), money(loan.remaining_amount)) };
}

export function recordLoanDeduction(db, { loanId, runId, year, month, amount }) {
  run(
    db,
    `INSERT OR IGNORE INTO loan_deductions (loan_id, run_id, period_year, period_month, amount)
     VALUES (?, ?, ?, ?, ?)`,
    [loanId, runId, year, month, amount],
  );
}

export { monthKey };
