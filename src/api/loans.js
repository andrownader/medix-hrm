import { all, companyTimezone, get, getSetting, run, transaction } from '../db.js';
import { badRequest, conflict, forbidden, notFound } from '../http.js';
import { can } from '../auth.js';
import { requirePerm } from './core.js';
import { openApproval, notifyStepApprovers, personOf } from '../services/approvals.js';
import {
  installmentFor,
  isPeriod,
  loanTables,
  money,
  newLoanTable,
  openLoans,
  periodText,
  tableText,
} from '../services/loan-table.js';
import { notifyEmployee } from '../services/notify.js';
import { accountsOf, actsAsOwner, isSystemManager } from '../services/seats.js';
import { buildReceiptPdf, poundsText, sendReceipt } from '../receipt-pdf.js';
import { toDateString } from '../time.js';
import { priceLoansAgain } from './draft-months.js';

/**
 * Loans (سلف).
 *
 * The employee asks for an amount over a number of months. The request walks a
 * fixed chain: the owner first (who may change the amount or the months before
 * saying yes, and so may the system manager in his place), then the finance
 * manager, then the accounts manager. Nobody else learns that it exists. The
 * money is released on the last yes, and one installment is taken from each
 * month's payroll until the balance reaches zero.
 *
 * Somebody who is still repaying one may ask for another: they are repaid one after
 * the other. Once a loan runs, finance may postpone a month or change the instalments,
 * and finance or accounts may record money paid back by hand. Which month takes what is
 * worked out in services/loan-table.js and nowhere else.
 *
 * The chain is fixed on purpose: it is the owner's own procedure, not a policy a
 * company configures.
 */
export const LOAN_CHAIN = [
  { level: 1, role: 'owner' },
  { level: 2, role: 'finance_manager' },
  { level: 3, role: 'accountant' },
];

/** The longest a loan may be repaid over, counted from now. */
const MOST_MONTHS = 120;

const today = (db) => toDateString(new Date(), companyTimezone(db));
const figure = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 });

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

/** What was asked for and what the owner made of it, by loan id: read once for a whole list. */
function changedLoans(db, loanId = null) {
  const changes = new Map();
  for (const row of all(
    db,
    `SELECT entity_id, before_json, after_json FROM audit_logs
     WHERE action = 'loan.adjust' AND entity_type = 'loan' AND (? IS NULL OR entity_id = ?) ORDER BY id`,
    [loanId, String(loanId)],
  )) {
    const id = Number(row.entity_id);
    changes.set(id, { asked: changes.get(id)?.asked || JSON.parse(row.before_json || 'null'), agreed: JSON.parse(row.after_json || 'null') });
  }
  return changes;
}

/**
 * Where a loan stands beside the employee's other ones, for whoever asks for it and
 * whoever signs it: what is left of the open ones, and the months this one runs.
 */
export function loanOutlook(db, loan, { planned = false } = {}) {
  const open = openLoans(db, loan.employee_id, { planned }).filter((item) => item.id !== loan.id);
  const table =
    loan.status === 'pending'
      ? newLoanTable(db, loan.employee_id, { amount: loan.amount, months: loan.months, installment: loan.installment, today: today(db).slice(0, 7), planned })
      : loanTables(db, loan.employee_id, { planned }).get(loan.id);
  return { openLoans: open, openLeft: money(open.reduce((sum, item) => sum + item.left, 0)), starts: table?.starts || null, ends: table?.ends || null };
}

/** The money paid back by hand, a voided payment included. */
function paymentsOf(db, loanId) {
  return all(db, 'SELECT * FROM loan_payments WHERE loan_id = ? ORDER BY id', [loanId]).map((row) => {
    const by = personOf(db, row.recorded_by_user_id);
    const voidedBy = row.voided_at ? personOf(db, row.voided_by_user_id) : null;
    return {
      id: row.id,
      amount: money(row.amount),
      paidOn: row.paid_on,
      note: row.note,
      byAr: by?.nameAr || null,
      byEn: by?.nameEn || null,
      voidedAt: row.voided_at,
      voidedByAr: voidedBy?.nameAr || null,
      voidedByEn: voidedBy?.nameEn || null,
      voidReason: row.void_reason,
    };
  });
}

const isOwn = (ctx, row) => Boolean(ctx.user.employeeId) && Number(row.employee_id) === Number(ctx.user.employeeId);

/** One loan as the screens read it, its table and payments included. */
function shapeLoan(ctx, row, changes = changedLoans(ctx.db, row?.id)) {
  if (!row) return null;
  const { db } = ctx;
  const change = changes.get(Number(row.id));
  const agreed = change?.agreed || row;
  const adjusted = Boolean(change?.asked) && (Number(change.asked.amount) !== Number(agreed.amount) || Number(change.asked.months) !== Number(agreed.months));
  const running = ['approved', 'settled'].includes(row.status);
  // What a month being prepared could not cover is for whoever prepares it. The person
  // reads his table as planned, and the month as it was once it is approved.
  const planned = !can(ctx.user, 'loans.view_all');
  const table = running ? loanTables(db, row.employee_id, { planned }).get(row.id) : null;
  const payments = running ? paymentsOf(db, row.id) : [];
  // The months that took something, for what they really took.
  const taken = (table?.rows || []).filter((item) => item.past && item.amount > 0);
  const outlook = row.status === 'pending' ? loanOutlook(db, row, { planned }) : null;
  const open = row.status === 'approved' && row.remaining_amount > 0.009;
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
    adjusted,
    requestedAmount: adjusted ? change.asked.amount : row.amount,
    requestedMonths: adjusted ? change.asked.months : row.months,
    remainingAmount: money(row.remaining_amount),
    paidInstallments: taken.length,
    // Of them, how many did not cover the whole instalment.
    partialInstallments: table?.partial || 0,
    // How many instalments it comes to as things stand, which finance and a payment by hand both move.
    totalInstallments: table ? table.total : row.months,
    paidByInstallments: money(taken.reduce((sum, item) => sum + item.amount, 0)),
    paidByHand: money(payments.reduce((sum, item) => sum + (item.voidedAt ? 0 : item.amount), 0)),
    status: row.status,
    reason: row.reason,
    decisionNote: row.decision_note,
    firstDeductionMonth: (table?.taken ? null : table?.starts) || row.first_deduction_month,
    startsMonth: table?.starts || outlook?.starts || null,
    nextMonth: table?.next || null,
    nextAmount: table?.nextAmount ?? null,
    endsMonth: table?.ends || outlook?.ends || null,
    waitsFor: table?.waitsFor || null,
    openLoans: outlook?.openLoans || [],
    openLeft: outlook?.openLeft || 0,
    table: table?.rows || [],
    payments,
    requestedAt: row.requested_at,
    approvedAt: row.approved_at,
    approvalRequestId: row.approval_request_id,
    canReschedule: open && !isOwn(ctx, row) && can(ctx.user, 'loans.reschedule'),
    canRecordPayment: open && !isOwn(ctx, row) && can(ctx.user, 'loans.record_payment'),
    canVoidPayment: running && !isOwn(ctx, row) && can(ctx.user, 'loans.record_payment'),
  };
}

/**
 * The loan a request names, for the people who may know of it: the person himself
 * and whoever signs loans. For anybody else it does not exist, and the answer is
 * the same as for a number that was never used.
 */
function visibleLoan(ctx) {
  const row = loanRow(ctx.db, Number(ctx.params.id));
  if (!row || !(isOwn(ctx, row) || can(ctx.user, 'loans.view_all'))) throw notFound('السلفة غير موجودة');
  return row;
}

/** A request of his that nobody has finished deciding: only one waits at a time. */
const waitingLoanOf = (db, employeeId) => get(db, "SELECT * FROM loans WHERE employee_id = ? AND status = 'pending' ORDER BY id LIMIT 1", [employeeId]);

function log(ctx, action, loanId, before, after) {
  run(
    ctx.db,
    `INSERT INTO audit_logs (company_id, actor_user_id, action, entity_type, entity_id, before_json, after_json, ip)
     VALUES (?, ?, ?, 'loan', ?, ?, ?, ?)`,
    [ctx.user.companyId, ctx.user.id, action, String(loanId), before ? JSON.stringify(before) : null, JSON.stringify(after), ctx.ip || null],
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
    const waiting = waitingLoanOf(ctx.db, ctx.user.employeeId);
    const planned = !can(ctx.user, 'loans.view_all');
    const open = openLoans(ctx.db, ctx.user.employeeId, { planned });
    const changes = changedLoans(ctx.db);
    return {
      items: rows.map((row) => shapeLoan(ctx, row, changes)),
      chain: LOAN_CHAIN,
      blocked: Boolean(waiting),
      blockedBy: waiting ? waiting.id : null,
      // For the form: what he still owes, and the month a new one would start.
      openLoans: open,
      openLeft: money(open.reduce((sum, item) => sum + item.left, 0)),
      startsMonth: newLoanTable(ctx.db, ctx.user.employeeId, { amount: 1, months: 1, today: today(ctx.db).slice(0, 7), planned }).starts,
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
    const changes = changedLoans(ctx.db);
    return { items: rows.map((row) => shapeLoan(ctx, row, changes)) };
  });

  router.get('/api/loans/:id', (ctx) => {
    const row = visibleLoan(ctx);
    return { loan: shapeLoan(ctx, row) };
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
    if (!Number.isInteger(months) || months < 1 || months > MOST_MONTHS) {
      throw badRequest('عدد الشهور لازم يكون بين ١ و ١٢٠', { field: 'months' });
    }
    if (amount > 5000000) throw badRequest('قيمة السلفة كبيرة بشكل غير معقول', { field: 'amount' });

    // Owing money does not stop him; a request nobody has answered yet does.
    const waiting = waitingLoanOf(ctx.db, ctx.user.employeeId);
    if (waiting) {
      throw conflict('عندك طلب سلفة لسه مستني الموافقة. استنى القرار أو الغيه قبل ما تبعت طلب جديد.', {
        loanId: waiting.id,
        status: waiting.status,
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
    // The three seats are accounts, not people: a step names nobody, so any holder
    // of the role can sign it. Only an installation with no owner account yet keeps
    // the person an old setting pins to the owner's step.
    const ownerAccount = get(
      ctx.db,
      "SELECT u.id FROM users u JOIN roles r ON r.id = u.role_id WHERE r.key = 'owner' AND u.is_active = 1 LIMIT 1",
    );
    const pinned = !ownerAccount && Number(getSetting(ctx.db, 'approvals.owner_employee_id', 0));
    run(
      ctx.db,
      `UPDATE approval_steps SET approver_employee_id = NULL
       WHERE approval_request_id = ? AND (approver_role <> 'owner' OR ? = 0)`,
      [approvalId, pinned ? 1 : 0],
    );
    // Three signatures, whoever asked. When it is the holder of the owner's seat
    // himself, his step is not dropped: it stays open for another account.
    const ownerStep = get(
      ctx.db,
      "SELECT * FROM approval_steps WHERE approval_request_id = ? AND approver_role = 'owner' ORDER BY level LIMIT 1",
      [approvalId],
    );
    if (ownerStep?.status === 'skipped') {
      const other = accountsOf(ctx.db, 'super_admin').find((account) => account.employeeId && Number(account.employeeId) !== Number(employee.id));
      const step = { approver_employee_id: ownerAccount ? null : other?.employeeId ?? null, approver_role: 'owner' };
      run(
        ctx.db,
        "UPDATE approval_steps SET status = 'pending', decided_at = NULL, approver_employee_id = ? WHERE id = ?",
        [step.approver_employee_id, ownerStep.id],
      );
      run(
        ctx.db,
        "UPDATE approval_requests SET status = 'pending', current_level = ?, decided_at = NULL WHERE id = ?",
        [ownerStep.level, approvalId],
      );
      notifyStepApprovers(ctx.db, ctx.user.companyId, step, {
        titleAr: 'طلب سلفة بانتظار توقيعك',
        titleEn: 'A loan is waiting for your signature',
        bodyAr: titleAr,
        bodyEn: titleEn,
      });
    }

    run(
      ctx.db,
      `INSERT INTO audit_logs (company_id, actor_user_id, action, entity_type, entity_id, after_json, ip)
       VALUES (?, ?, 'loan.request', 'loan', ?, ?, ?)`,
      [ctx.user.companyId, ctx.user.id, String(loanId), JSON.stringify({ amount, months, installment }), ctx.ip || null],
    );

    return { loan: shapeLoan(ctx, loanRow(ctx.db, loanId)), approvalId };
  });

  /**
   * The owner, or the system manager in his place, may change the amount or the
   * months before approving. Only while the request still sits at the owner's step:
   * once it moves on, the numbers are the ones the next approver saw.
   */
  router.post('/api/loans/:id/adjust', async (ctx) => {
    const row = visibleLoan(ctx);
    if (!actsAsOwner(ctx.user)) throw forbidden('تعديل السلفة لصاحب العمل بس');
    if (isOwn(ctx, row)) throw forbidden('محدش يعدل سلفته بنفسه');
    if (row.status !== 'pending') throw conflict('هذا الطلب محسوم، لا يمكن تعديل قيمته');
    const approval = row.approval_request_id
      ? get(ctx.db, 'SELECT * FROM approval_requests WHERE id = ?', [row.approval_request_id])
      : null;
    if (approval && Number(approval.current_level) > 1) {
      throw conflict('الطلب خرج من خطوة صاحب العمل، فقيمته مش بتتعدل دلوقتي');
    }

    const body = await ctx.body();
    const amount = body.amount != null ? money(body.amount) : row.amount;
    const months = body.months != null ? Math.trunc(Number(body.months)) : row.months;
    if (!Number.isFinite(amount) || amount <= 0) throw badRequest('قيمة السلفة غير صحيحة', { field: 'amount' });
    if (!Number.isInteger(months) || months < 1 || months > MOST_MONTHS) {
      throw badRequest('عدد الشهور لازم يكون بين ١ و ١٢٠', { field: 'months' });
    }

    const installment = installmentFor(amount, months);
    run(
      ctx.db,
      'UPDATE loans SET amount = ?, months = ?, installment = ?, remaining_amount = ? WHERE id = ?',
      [amount, months, installment, amount, row.id],
    );
    const standIn = isSystemManager(ctx.user);
    const asked = changedLoans(ctx.db, row.id).get(Number(row.id))?.asked || { amount: row.amount, months: row.months };
    const changed = shapeLoan(ctx, { ...row, amount, months }, new Map([[Number(row.id), { asked, agreed: { amount, months } }]]));
    if (approval) {
      // The next two read the title, in the list and in the notification: it says
      // the new figures, that they were changed, and what was asked for.
      const byAr = standIn ? 'مدير النظام' : 'صاحب العمل';
      const byEn = standIn ? 'the system manager' : 'the owner';
      const wasAr = changed.adjusted ? ` (عدّلها ${byAr}، كانت ${changed.requestedAmount} على ${changed.requestedMonths} شهر)` : '';
      const wasEn = changed.adjusted ? ` (changed by ${byEn}, was ${changed.requestedAmount} over ${changed.requestedMonths} months)` : '';
      run(ctx.db, 'UPDATE approval_requests SET title_ar = ?, title_en = ? WHERE id = ?', [
        `طلب سلفة ${amount} جنيه على ${months} شهر${wasAr}`,
        `Loan request ${amount} EGP over ${months} months${wasEn}`,
        approval.id,
      ]);
    }
    if (changed.adjusted) {
      notifyEmployee(ctx.db, row.employee_id, {
        type: 'loan_changed',
        titleAr: 'طلب السلفة بتاعك اتعدل',
        titleEn: 'Your loan request was changed',
        bodyAr: `بقى ${amount} جنيه على ${months} شهر، القسط ${installment} جنيه. لسه ماشي في الموافقات.`,
        bodyEn: `It is now ${amount} EGP over ${months} months, ${installment} EGP a month. It is still being approved.`,
        link: '#/loans',
      });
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
        JSON.stringify({ amount, months, installment, inPlaceOfOwner: standIn }),
        ctx.ip || null,
      ],
    );
    return { loan: shapeLoan(ctx, loanRow(ctx.db, row.id)) };
  });

  /** The employee may pull the request back until somebody has decided on it. */
  router.post('/api/loans/:id/cancel', (ctx) => {
    const row = visibleLoan(ctx);
    if (!ctx.user.employeeId || Number(row.employee_id) !== Number(ctx.user.employeeId)) throw forbidden();
    if (row.status !== 'pending') throw conflict('لا يمكن إلغاء طلب محسوم');
    const approval = row.approval_request_id
      ? get(ctx.db, 'SELECT * FROM approval_requests WHERE id = ?', [row.approval_request_id])
      : null;
    if (approval && approval.status === 'pending' && Number(approval.current_level) > 1) {
      throw conflict('صاحب العمل وافق على الطلب خلاص، فمينفعش يتلغي من هنا. كلّمه.');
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

  /* ------------------------- while it is being repaid ------------------------ */

  /** The loan finance or accounts is about to change: one that runs, and never his own. */
  function runningLoan(ctx, permission, refusal) {
    const row = visibleLoan(ctx);
    if (!can(ctx.user, permission)) throw forbidden(refusal);
    if (isOwn(ctx, row)) throw forbidden('محدش يعدل سلفته بنفسه');
    return row;
  }

  /**
   * Finance postpones a month (`period` and `amount: 0`), changes what one month takes
   * (`period` and `amount`), puts a month back as planned (`amount: null`), or changes
   * the rest (`installment` or `rest_months`). With `preview` nothing is saved: the
   * answer is the table it would make.
   */
  router.post('/api/loans/:id/schedule', async (ctx) => {
    const row = runningLoan(ctx, 'loans.reschedule', 'ترحيل السلف وتعديل الجدول للمدير المالي');
    if (row.status !== 'approved') throw conflict(row.status === 'settled' ? 'السلفة دي اتسددت خلاص' : 'السلفة لسه مااتصرفتش، فمالهاش جدول يتعدل');
    const body = await ctx.body();
    const before = tableNow(ctx.db, row);
    const change = readChange(row, body, before);
    if (body.preview) {
      return { preview: true, ...tryOut(ctx.db, () => { change.write(ctx); return tableAnswer(ctx.db, row); }) };
    }
    const reason = reasonOf(body);
    transaction(ctx.db, () => {
      change.write(ctx, reason);
      const after = tableNow(ctx.db, row);
      if (JSON.stringify(figures(after)) === JSON.stringify(figures(before))) throw badRequest('الجدول زي ما هو، مفيش حاجة اتغيرت');
      priceLoansAgain(ctx, row.employee_id, { reason: 'loan.schedule', whyAr: 'جدول سداد سلفة اتغير', whyEn: "A loan's schedule changed" });
      log(ctx, 'loan.schedule', row.id, { installment: row.installment, months: row.months, table: figures(before) }, { ...change.after, reason, table: figures(after) });
      notifyEmployee(ctx.db, row.employee_id, {
        type: 'loan_schedule',
        titleAr: 'جدول سداد السلفة اتغير',
        titleEn: 'Your loan schedule changed',
        bodyAr: `${change.ar}. السبب: ${reason}. الجدول الجديد: ${tableText(coming(after))}.${nextLoanText(ctx.db, row, 'ar')}`,
        bodyEn: `${change.en}. Reason: ${reason}. The new schedule: ${tableText(coming(after), 'en')}.${nextLoanText(ctx.db, row, 'en')}`,
        link: `#/loans/${row.id}`,
      });
    });
    return { loan: shapeLoan(ctx, loanRow(ctx.db, row.id)), ...tableAnswer(ctx.db, row) };
  });

  /** Money the employee paid back by hand. It comes off what is left; the instalment stays, so the loan ends sooner. */
  router.post('/api/loans/:id/payments', async (ctx) => {
    const row = runningLoan(ctx, 'loans.record_payment', 'تسجيل السداد للمدير المالي ومدير الحسابات');
    if (row.status !== 'approved') throw conflict(row.status === 'settled' ? 'السلفة دي اتسددت خلاص' : 'السلفة لسه مااتصرفتش، فمفيش حاجة تتسدد');
    const body = await ctx.body();
    const amount = body.amount === '' || body.amount == null ? NaN : money(body.amount);
    const left = money(row.remaining_amount);
    if (!Number.isFinite(amount) || amount <= 0) throw badRequest('اكتب المبلغ اللي اتسدد', { field: 'amount' });
    if (amount > left) throw badRequest(`الباقي من السلفة ${figure.format(left)} جنيه بس`, { field: 'amount', left });
    const paidOn = dayOf(ctx.db, body.paid_on, { from: row.approved_at && toDateString(new Date(row.approved_at), companyTimezone(ctx.db)), early: 'التاريخ ده قبل صرف السلفة' });
    const note = String(body.note || '').trim().slice(0, 300) || null;
    const remaining = money(left - amount);
    const settled = remaining <= 0.009;

    const paymentId = transaction(ctx.db, () => {
      const id = Number(run(
        ctx.db,
        'INSERT INTO loan_payments (loan_id, amount, paid_on, note, recorded_by_user_id, created_at) VALUES (?, ?, ?, ?, ?, ?)',
        [row.id, amount, paidOn, note, ctx.user.id, new Date().toISOString()],
      ).lastInsertRowid);
      run(ctx.db, 'UPDATE loans SET remaining_amount = ?, status = ? WHERE id = ?', [remaining, settled ? 'settled' : 'approved', row.id]);
      priceLoansAgain(ctx, row.employee_id, { reason: 'loan.payment', whyAr: 'اتسجل سداد جزء من سلفة', whyEn: 'A part payment of a loan was recorded' });
      log(ctx, 'loan.payment', row.id, { left }, { paymentId: id, amount, paidOn, note, left: remaining });
      const table = tableNow(ctx.db, row);
      const [restAr, restEn] = settled
        ? ['والسلفة اتقفلت خلاص', 'and the loan is settled']
        : [`والباقي ${figure.format(remaining)} جنيه، وآخر قسط ${periodText(table?.ends)}`, `${figure.format(remaining)} EGP is left and the last instalment is ${periodText(table?.ends, 'en')}`];
      notifyEmployee(ctx.db, row.employee_id, {
        type: 'loan_payment',
        titleAr: 'اتسجل سداد من السلفة',
        titleEn: 'A payment of your loan was recorded',
        bodyAr: `سددت ${figure.format(amount)} جنيه بإيدك يوم ${paidOn}، ${restAr}.${nextLoanText(ctx.db, row, 'ar')}`,
        bodyEn: `You paid ${figure.format(amount)} EGP by hand on ${paidOn}; ${restEn}.${nextLoanText(ctx.db, row, 'en')}`,
        link: `#/loans/${row.id}`,
      });
      return id;
    });
    return { loan: shapeLoan(ctx, loanRow(ctx.db, row.id)), paymentId };
  });

  const paymentOf = (ctx, row) => {
    const payment = get(ctx.db, 'SELECT * FROM loan_payments WHERE id = ? AND loan_id = ?', [Number(ctx.params.paymentId), row.id]);
    if (!payment) throw notFound('السداد ده مش موجود');
    return payment;
  };

  /** A mistake is voided, never erased, and gives the amount back to the loan. */
  router.post('/api/loans/:id/payments/:paymentId/void', async (ctx) => {
    const row = runningLoan(ctx, 'loans.record_payment', 'تسجيل السداد للمدير المالي ومدير الحسابات');
    const payment = paymentOf(ctx, row);
    if (payment.voided_at) throw conflict('السداد ده اتلغى قبل كده');
    const reason = reasonOf(await ctx.body());
    const remaining = money(row.remaining_amount + payment.amount);
    transaction(ctx.db, () => {
      run(ctx.db, 'UPDATE loan_payments SET voided_at = ?, voided_by_user_id = ?, void_reason = ? WHERE id = ?', [
        new Date().toISOString(), ctx.user.id, reason, payment.id,
      ]);
      run(ctx.db, "UPDATE loans SET remaining_amount = ?, status = 'approved' WHERE id = ?", [remaining, row.id]);
      priceLoansAgain(ctx, row.employee_id, { reason: 'loan.payment_void', whyAr: 'اتلغى سداد جزء من سلفة', whyEn: 'A part payment of a loan was voided' });
      log(ctx, 'loan.payment_void', row.id, { left: money(row.remaining_amount) }, { paymentId: payment.id, amount: money(payment.amount), reason, left: remaining });
      notifyEmployee(ctx.db, row.employee_id, {
        type: 'loan_payment',
        titleAr: 'اتلغى سداد كان متسجل على السلفة',
        titleEn: 'A recorded loan payment was voided',
        bodyAr: `سداد ${figure.format(payment.amount)} جنيه بتاريخ ${payment.paid_on} اتلغى. السبب: ${reason}. الباقي دلوقتي ${figure.format(remaining)} جنيه.${nextLoanText(ctx.db, row, 'ar')}`,
        bodyEn: `The payment of ${figure.format(payment.amount)} EGP on ${payment.paid_on} was voided. Reason: ${reason}. ${figure.format(remaining)} EGP is left now.${nextLoanText(ctx.db, row, 'en')}`,
        link: `#/loans/${row.id}`,
      });
    });
    return { loan: shapeLoan(ctx, loanRow(ctx.db, row.id)) };
  });

  /** The receipt of a payment, to print and sign. */
  router.get('/api/loans/:id/payments/:paymentId/receipt.pdf', (ctx) => {
    const row = visibleLoan(ctx);
    const payment = paymentOf(ctx, row);
    if (payment.voided_at) throw conflict('السداد ده اتلغى، فمالوش إيصال');
    const sum = (sql, ...params) => Number(get(ctx.db, sql, [row.id, ...params]).sum || 0);
    // What was left when it was paid, so the paper says the same whenever it is printed.
    const left = money(
      row.amount
        - sum('SELECT SUM(amount) AS sum FROM loan_deductions WHERE loan_id = ? AND applied_at IS NOT NULL AND applied_at <= ?', payment.created_at)
        - sum('SELECT SUM(amount) AS sum FROM loan_payments WHERE loan_id = ? AND voided_at IS NULL AND id <= ?', payment.id),
    );
    return sendReceipt(ctx, {
      name: `loan-payment-${payment.id}`,
      pdf: buildReceiptPdf(ctx.db, {
        title: 'إيصال سداد من سلفة',
        number: `L-${payment.id}`,
        date: payment.paid_on,
        employee: row,
        amount: payment.amount,
        amountLabel: 'المبلغ المسدد',
        rows: [
          ['أصل السلفة', poundsText(row.amount)],
          ['الباقي قبل السداد', poundsText(left + payment.amount)],
          ['الباقي بعد السداد', left > 0 ? poundsText(left) : 'السلفة اتقفلت'],
          ['ملاحظة', payment.note],
          ['سجّله', personOf(ctx.db, payment.recorded_by_user_id)?.nameAr],
        ],
        statement: 'المبلغ ده اتدفع كاش سداد من السلفة، ومش هيتخصم من المرتب.',
        signatures: ['توقيع الموظف', 'توقيع المستلم'],
        printedBy: personOf(ctx.db, ctx.user.id)?.nameAr,
      }),
    });
  });
}

/* --------------------------- changing the schedule -------------------------- */

const reasonOf = (body) => {
  const reason = String(body.reason || '').trim().slice(0, 300);
  if (reason.length < 3) throw badRequest('اكتب السبب، الموظف هيقراه', { field: 'reason' });
  return reason;
};

/** A day that has come, and not before `from`. */
export function dayOf(db, value, { from = null, early = '' } = {}) {
  const day = String(value || '');
  const at = /^\d{4}-\d{2}-\d{2}$/.test(day) ? new Date(`${day}T00:00:00Z`) : null;
  // The 31st of a month that has 30 days is not a day.
  if (!at || Number.isNaN(at.getTime()) || at.toISOString().slice(0, 10) !== day) throw badRequest('اختار التاريخ', { field: 'paid_on' });
  if (day > today(db)) throw badRequest('التاريخ ده لسه ماجاش', { field: 'paid_on' });
  if (from && day < from) throw badRequest(early, { field: 'paid_on' });
  return day;
}

/** The table as it is before the months being prepared are fixed, so their instalments can still move. */
const tableNow = (db, row) => loanTables(db, row.employee_id, { freeDrafts: true }).get(row.id);
const figures = (table) => (table?.rows || []).map((item) => [item.period, item.amount, ...(item.due ? [item.due] : [])]);
const coming = (table) => (table?.rows || []).filter((item) => !item.past);

/** The loan that waits for this one to end, if he has one. */
function nextLoan(db, row) {
  const [next] = openLoans(db, row.employee_id).filter((item) => item.id > row.id);
  return next ? { id: next.id, amount: next.amount, starts: loanTables(db, row.employee_id, { freeDrafts: true }).get(next.id)?.starts } : null;
}

function nextLoanText(db, row, lang) {
  const next = nextLoan(db, row);
  if (!next) return '';
  return lang === 'ar'
    ? ` والسلفة اللي بعدها (${figure.format(next.amount)} جنيه) أول قسط فيها ${periodText(next.starts)}.`
    : ` Your next loan (${figure.format(next.amount)} EGP) starts in ${periodText(next.starts, 'en')}.`;
}

const tableAnswer = (db, row) => {
  const table = tableNow(db, row);
  return { table: table.rows, endsMonth: table.ends, left: table.left, next: nextLoan(db, row) };
};

/** Does something, answers what it made, and takes it back. */
function tryOut(db, work) {
  const undo = new Error('undo');
  let answer;
  try {
    transaction(db, () => {
      answer = work();
      throw undo;
    });
  } catch (error) {
    if (error !== undo) throw error;
  }
  return answer;
}

/** What finance asked for, checked against the table as it is: how to write it, and how to say it. */
function readChange(row, body, table) {
  const given = (value) => (value === '' || value == null ? NaN : money(value));
  const open = coming(table);
  const left = money(row.remaining_amount);

  if (body.period !== undefined) {
    const period = String(body.period || '');
    if (!isPeriod(period)) throw badRequest('اختار الشهر', { field: 'period' });
    const at = open.findIndex((item) => item.period === period);
    if (at < 0) {
      const taken = table.rows.some((item) => item.period === period);
      if (taken) throw conflict('مرتب الشهر ده معتمد خلاص، فقسطه مش بيتغير', { field: 'period' });
      throw badRequest('الشهر ده مش في جدول السلفة', { field: 'period' });
    }
    const nameAr = periodText(period);
    const nameEn = periodText(period, 'en');
    if (body.amount === null) {
      return {
        write: (ctx) => run(ctx.db, 'DELETE FROM loan_month_changes WHERE loan_id = ? AND period = ?', [row.id, period]),
        after: { period, amount: null },
        ar: `قسط ${nameAr} رجع زي باقي الجدول`,
        en: `The ${nameEn} instalment is back to the plan`,
      };
    }
    const amount = given(body.amount);
    if (!Number.isFinite(amount) || amount < 0) throw badRequest('اكتب مبلغ الشهر', { field: 'amount' });
    const most = money(left - open.slice(0, at).reduce((sum, item) => sum + item.amount, 0));
    if (amount > most) throw badRequest(`أقصى مبلغ للشهر ده ${figure.format(most)} جنيه، وده كل الباقي`, { field: 'amount', most });
    return {
      write: (ctx, reason = null) =>
        run(
          ctx.db,
          `INSERT INTO loan_month_changes (loan_id, period, amount, reason, changed_by_user_id) VALUES (?, ?, ?, ?, ?)
           ON CONFLICT (loan_id, period) DO UPDATE SET amount = excluded.amount, reason = excluded.reason,
             changed_by_user_id = excluded.changed_by_user_id, created_at = datetime('now')`,
          [row.id, period, amount, reason, ctx.user.id],
        ),
      after: { period, amount },
      ar: amount ? `قسط ${nameAr} بقى ${figure.format(amount)} جنيه` : `قسط ${nameAr} اترحّل`,
      en: amount ? `The ${nameEn} instalment is now ${figure.format(amount)} EGP` : `The ${nameEn} instalment was postponed`,
    };
  }

  // The rest of it. Postponed months stay postponed; a month with an amount of its own
  // goes back to the plan, or the months asked for would not come out.
  const byMonths = body.rest_months !== undefined;
  const count = byMonths ? Number(body.rest_months) : 0;
  if (byMonths && !(Number.isInteger(count) && count >= 1 && count <= MOST_MONTHS)) {
    throw badRequest('عدد الشهور لازم يكون بين ١ و ١٢٠', { field: 'rest_months' });
  }
  const installment = byMonths ? installmentFor(left, count) : given(body.installment);
  if (!Number.isFinite(installment) || installment <= 0) throw badRequest('اكتب القسط الجديد', { field: 'installment' });
  if (installment > left) throw badRequest(`القسط أكبر من الباقي كله (${figure.format(left)} جنيه)`, { field: 'installment', left });
  const whole = Math.floor(left / installment + 1e-9);
  const months = byMonths ? count : Math.max(1, money(left - whole * installment) > 0 ? whole + 1 : whole);
  if (months > MOST_MONTHS) throw badRequest('القسط ده صغير، والسداد هيعدي ١٢٠ شهر', { field: 'installment' });
  const taken = table.rows.filter((item) => item.past && item.amount > 0).length;
  return {
    write: (ctx) => {
      run(ctx.db, 'UPDATE loans SET installment = ?, months = ? WHERE id = ?', [installment, taken + months, row.id]);
      for (const item of open) run(ctx.db, 'DELETE FROM loan_month_changes WHERE loan_id = ? AND period = ? AND amount > 0', [row.id, item.period]);
    },
    after: { installment, restMonths: months },
    ar: `القسط بقى ${figure.format(installment)} جنيه من أول ${periodText(open[0]?.period)}`,
    en: `The instalment is ${figure.format(installment)} EGP from ${periodText(open[0]?.period, 'en')}`,
  };
}
