/**
 * صندوق الزمالة: money the lab gives a colleague for a wedding, an engagement, a
 * newborn or a death in the family.
 *
 * He asks for an amount with a reason, and a photo of the paper if he likes. The
 * accounts manager signs, may change the amount first, and hands the cash over against
 * a receipt. It is a gift: nothing of it is ever deducted, and payroll does not know it
 * exists. The accounts manager's own request is signed and paid by the system manager.
 *
 * Only the person, whoever signs it and the holders of `fellowship.view_all` know of a
 * request. To anybody else it does not exist.
 */
import { all, companyTimezone, get, run, transaction } from '../db.js';
import { can } from '../auth.js';
import { badRequest, conflict, forbidden, notFound, readJsonBody } from '../http.js';
import { buildReceiptPdf, poundsText, sendReceipt } from '../receipt-pdf.js';
import { SEATS } from '../services/approval-policy.js';
import { closeApproval, getApproval, maySee, openApproval, personOf, refusalOf, signing } from '../services/approvals.js';
import { FUND_REASONS } from '../services/fund.js';
import { money } from '../services/loan-table.js';
import { notifyEmployee, notifyUser } from '../services/notify.js';
import { keepPhotos, photosOf, readPhotos } from '../services/photos.js';
import { accountsOf, isSystemManager } from '../services/seats.js';
import { toDateString } from '../time.js';
import { requirePerm } from './core.js';
import { dayOf } from './loans.js';

const MOST = 5000000;
/** Three photos made small by the browser, as text. */
const BODY_LIMIT = 3_000_000;

const SELECT = `SELECT f.*, e.employee_code, e.first_name_ar, e.last_name_ar, e.first_name_en, e.last_name_en,
         d.name_ar AS department_ar, d.name_en AS department_en
  FROM fellowship_requests f
  JOIN employees e ON e.id = f.employee_id
  JOIN departments d ON d.id = e.department_id`;
const fundRow = (db, id) => get(db, `${SELECT} WHERE f.id = ?`, [Number(id)]);

const isOwn = (ctx, row) => Boolean(ctx.user.employeeId) && Number(row.employee_id) === Number(ctx.user.employeeId);

/** Who hands the cash over: whoever approves for the fund, or whoever signed this one. */
function handsCash(ctx, row) {
  if (can(ctx.user, 'fellowship.approve')) return true;
  return Boolean(get(ctx.db, "SELECT 1 AS yes FROM approval_steps WHERE approval_request_id = ? AND approver_user_id = ? AND status = 'approved'", [row.approval_request_id, ctx.user.id]));
}

function shape(ctx, row) {
  const paidBy = row.paid_by_user_id ? personOf(ctx.db, row.paid_by_user_id) : null;
  return {
    id: row.id,
    employeeId: row.employee_id,
    employeeCode: row.employee_code,
    nameAr: `${row.first_name_ar} ${row.last_name_ar}`,
    nameEn: `${row.first_name_en} ${row.last_name_en}`,
    departmentAr: row.department_ar,
    departmentEn: row.department_en,
    reason: row.reason,
    amount: money(row.amount),
    // What he gets, once somebody says another figure or approves the one he asked for.
    approvedAmount: row.approved_amount == null ? null : money(row.approved_amount),
    note: row.note,
    status: row.status,
    decisionNote: row.decision_note,
    requestedAt: row.requested_at,
    decidedAt: row.decided_at,
    paidOn: row.paid_on,
    paidByAr: paidBy?.nameAr || null,
    paidByEn: paidBy?.nameEn || null,
    photos: photosOf(ctx.db, 'fellowship', row.id),
    approvalRequestId: row.approval_request_id,
    canCancel: row.status === 'pending' && isOwn(ctx, row),
    canPay: row.status === 'approved' && !row.paid_on && !isOwn(ctx, row) && handsCash(ctx, row),
  };
}

/** The request an address names, for the people who may know of it. */
function visibleRequest(ctx) {
  const row = fundRow(ctx.db, ctx.params.id);
  const seen = row && (isOwn(ctx, row) || can(ctx.user, 'fellowship.view_all') || (row.approval_request_id && maySee(ctx.db, ctx.user, row.approval_request_id)));
  if (!seen) throw notFound('الطلب غير موجود');
  return row;
}

function log(ctx, action, id, before, after) {
  run(
    ctx.db,
    `INSERT INTO audit_logs (company_id, actor_user_id, action, entity_type, entity_id, before_json, after_json, ip)
     VALUES (?, ?, ?, 'fellowship_request', ?, ?, ?, ?)`,
    [ctx.user.companyId, ctx.user.id, action, String(id), before ? JSON.stringify(before) : null, JSON.stringify(after), ctx.ip || null],
  );
}

function readAmount(value) {
  const amount = value === '' || value == null ? NaN : money(value);
  if (!Number.isFinite(amount) || amount <= 0) throw badRequest('اكتب المبلغ', { field: 'amount' });
  if (amount > MOST) throw badRequest('المبلغ كبير بشكل غير معقول', { field: 'amount' });
  return amount;
}

const titles = (reason, amount, asked = amount, by = null) => {
  const [ar, en] = FUND_REASONS[reason];
  return {
    ar: `طلب من صندوق الزمالة (${ar}) ${amount} جنيه${asked === amount ? '' : ` (عدّله ${by.ar}، كان ${asked})`}`,
    en: `Fellowship fund request (${en}) ${amount} EGP${asked === amount ? '' : ` (changed by ${by.en}, was ${asked})`}`,
  };
};

export function registerFellowshipRoutes(router) {
  router.get('/api/fellowship/mine', (ctx) => {
    requirePerm(ctx.user, 'fellowship.request');
    if (!ctx.user.employeeId) return { items: [], canRequest: false };
    return {
      items: all(ctx.db, `${SELECT} WHERE f.employee_id = ? ORDER BY f.id DESC`, [ctx.user.employeeId]).map((row) => shape(ctx, row)),
      canRequest: true,
    };
  });

  /** Every request, for the holders of `fellowship.view_all`. What still has to be done comes first. */
  router.get('/api/fellowship', (ctx) => {
    requirePerm(ctx.user, 'fellowship.view_all');
    const items = all(
      ctx.db,
      `${SELECT} ORDER BY CASE WHEN f.status = 'pending' THEN 0 WHEN f.status = 'approved' AND f.paid_on IS NULL THEN 1 ELSE 2 END, f.id DESC LIMIT 300`,
    ).map((row) => shape(ctx, row));
    return { items };
  });

  router.get('/api/fellowship/:id', (ctx) => ({ request: shape(ctx, visibleRequest(ctx)) }));

  router.post('/api/fellowship', async (ctx) => {
    requirePerm(ctx.user, 'fellowship.request');
    if (!ctx.user.employeeId) throw badRequest('طلب الصندوق بيتقدم من حساب مربوط بملف موظف');
    const body = await readJsonBody(ctx.req, BODY_LIMIT);
    const reason = FUND_REASONS[body.reason] ? String(body.reason) : null;
    if (!reason) throw badRequest('اختار السبب', { field: 'reason' });
    const amount = readAmount(body.amount);
    const note = String(body.note || '').trim().slice(0, 500) || null;
    const photos = readPhotos(body.photos);
    const employee = get(ctx.db, 'SELECT * FROM employees WHERE id = ?', [ctx.user.employeeId]);
    const title = titles(reason, amount);
    const id = transaction(ctx.db, () => {
      const requestId = Number(run(
        ctx.db,
        `INSERT INTO fellowship_requests (company_id, employee_id, reason, amount, note, status, created_by_user_id, requested_at)
         VALUES (?, ?, ?, ?, ?, 'pending', ?, ?)`,
        // The moment as the database writes it, in UTC.
        [ctx.user.companyId, employee.id, reason, amount, note, ctx.user.id, new Date().toISOString().slice(0, 19).replace('T', ' ')],
      ).lastInsertRowid);
      keepPhotos(ctx.db, { kind: 'fellowship', requestId, employeeId: employee.id, photos, userId: ctx.user.id });
      // Nobody signs for himself: whoever approves for the fund is answered by the system manager.
      const signer = can(ctx.user, 'fellowship.approve') && !isSystemManager(ctx.user) ? 'super_admin' : 'accountant';
      const approvalId = openApproval(ctx.db, {
        companyId: ctx.user.companyId,
        requestType: 'fellowship',
        requestId,
        requester: employee,
        titleAr: title.ar,
        titleEn: title.en,
        levels: [{ level: 1, role: signer }],
      });
      run(ctx.db, 'UPDATE fellowship_requests SET approval_request_id = ? WHERE id = ?', [approvalId, requestId]);
      log(ctx, 'fellowship.request', requestId, null, { reason, amount, photos: photos.length });
      return requestId;
    });
    return { request: shape(ctx, fundRow(ctx.db, id)) };
  });

  /** Whoever is about to sign may say another amount first. The person reads both figures with the answer. */
  router.post('/api/fellowship/:id/amount', async (ctx) => {
    const row = visibleRequest(ctx);
    if (isOwn(ctx, row)) throw forbidden('محدش يعدل طلبه بنفسه');
    if (row.status !== 'pending') throw conflict('الطلب ده اتحسم فيه خلاص');
    const may = signing(ctx.db, ctx.user, getApproval(ctx.db, row.approval_request_id));
    if (!may) throw forbidden('تعديل المبلغ لمدير الحسابات قبل ما يوافق');
    const amount = readAmount((await ctx.body()).amount);
    const asked = money(row.amount);
    const by = isSystemManager(ctx.user) ? { ar: 'مدير النظام', en: 'the system manager' } : { ar: 'مدير الحسابات', en: 'the accounts manager' };
    const title = titles(row.reason, amount, asked, by);
    transaction(ctx.db, () => {
      run(ctx.db, 'UPDATE fellowship_requests SET approved_amount = ? WHERE id = ?', [amount === asked ? null : amount, row.id]);
      run(ctx.db, 'UPDATE approval_requests SET title_ar = ?, title_en = ? WHERE id = ?', [title.ar, title.en, row.approval_request_id]);
      log(ctx, 'fellowship.adjust', row.id, { amount: money(row.approved_amount ?? row.amount) }, { amount, asked });
    });
    return { request: shape(ctx, fundRow(ctx.db, row.id)) };
  });

  /** The person may take it back until it is answered. */
  router.post('/api/fellowship/:id/cancel', (ctx) => {
    const row = visibleRequest(ctx);
    if (!isOwn(ctx, row)) throw forbidden();
    if (row.status !== 'pending') throw conflict('الطلب ده اتحسم فيه خلاص');
    transaction(ctx.db, () => {
      run(ctx.db, "UPDATE fellowship_requests SET status = 'cancelled', decided_at = ? WHERE id = ?", [new Date().toISOString(), row.id]);
      closeApproval(ctx.db, row.approval_request_id, { user: ctx.user, status: 'cancelled', comment: 'ألغاه الموظف' });
      log(ctx, 'fellowship.cancel', row.id, { status: 'pending' }, { status: 'cancelled' });
    });
    return { request: shape(ctx, fundRow(ctx.db, row.id)) };
  });

  /** «اتصرفت كاش»: the money was handed over, and on which day. */
  router.post('/api/fellowship/:id/pay', async (ctx) => {
    const row = visibleRequest(ctx);
    if (isOwn(ctx, row)) throw forbidden('محدش يصرف لنفسه. مدير النظام هو اللي بيسجل الصرف.');
    if (!handsCash(ctx, row)) throw forbidden('الصرف من الصندوق لمدير الحسابات');
    if (row.status !== 'approved') throw conflict('الطلب لسه ماتوافقش عليه، فمفيش حاجة تتصرف');
    if (row.paid_on) throw conflict(`اتصرفت قبل كده يوم ${row.paid_on}`);
    const body = await ctx.body();
    const paidOn = dayOf(ctx.db, body.paid_on, {
      from: row.decided_at && toDateString(new Date(row.decided_at), companyTimezone(ctx.db)),
      early: 'التاريخ ده قبل الموافقة على الطلب',
    });
    const amount = money(row.approved_amount);
    transaction(ctx.db, () => {
      run(ctx.db, 'UPDATE fellowship_requests SET paid_on = ?, paid_by_user_id = ? WHERE id = ?', [paidOn, ctx.user.id, row.id]);
      log(ctx, 'fellowship.pay', row.id, null, { amount, paidOn });
      notifyEmployee(ctx.db, row.employee_id, {
        type: 'fellowship_paid',
        titleAr: 'فلوس صندوق الزمالة اتصرفت',
        titleEn: 'The fellowship fund paid you',
        bodyAr: `اتصرفلك ${amount} جنيه كاش يوم ${paidOn} (${FUND_REASONS[row.reason][0]}). مش هتتخصم من مرتبك.`,
        bodyEn: `${amount} EGP was paid to you in cash on ${paidOn} (${FUND_REASONS[row.reason][1]}). It is never deducted from your pay.`,
        link: '#/fellowship',
      });
    });
    return { request: shape(ctx, fundRow(ctx.db, row.id)) };
  });

  /** The receipt he signs when he takes the money. */
  router.get('/api/fellowship/:id/receipt.pdf', (ctx) => {
    const row = visibleRequest(ctx);
    if (!row.paid_on) throw conflict('الإيصال بيطلع بعد تسجيل الصرف');
    const payer = get(ctx.db, 'SELECT r.key AS role FROM users u JOIN roles r ON r.id = u.role_id WHERE u.id = ?', [row.paid_by_user_id ?? -1]);
    return sendReceipt(ctx, {
      name: `fellowship-${row.id}`,
      pdf: buildReceiptPdf(ctx.db, {
        title: 'إيصال صرف من صندوق الزمالة',
        number: `F-${row.id}`,
        date: row.paid_on,
        employee: row,
        amount: row.approved_amount,
        amountLabel: 'المبلغ المصروف',
        rows: [
          ['السبب', FUND_REASONS[row.reason][0]],
          ['المبلغ المطلوب', money(row.amount) === money(row.approved_amount) ? null : poundsText(row.amount)],
          ['ملاحظة', row.note],
          ['صرفه', personOf(ctx.db, row.paid_by_user_id)?.nameAr],
        ],
        statement: 'استلمت المبلغ ده كاش من صندوق الزمالة، وهو مش سلفة ومش هيتخصم من المرتب.',
        // Whoever handed the money over signs for it, in the accounts manager's place or not.
        signatures: ['توقيع المستلم', `توقيع ${(SEATS[payer?.role] || SEATS.accountant).nameAr}`],
        printedBy: personOf(ctx.db, ctx.user.id)?.nameAr,
      }),
    });
  });
}

/** What the approvals page shows of a request to the fund. */
export function fundDetail(ctx, approval) {
  const row = fundRow(ctx.db, approval.request_id);
  return row && { kind: 'fellowship', ...shape(ctx, row), canAdjust: row.status === 'pending' && Boolean(signing(ctx.db, ctx.user, approval)) };
}

/** What follows the signature. Runs in the same transaction. */
export function settleFund(ctx, approval, approved) {
  const row = fundRow(ctx.db, approval.request_id);
  if (!row) return;
  run(
    ctx.db,
    'UPDATE fellowship_requests SET status = ?, decided_at = ?, decision_note = ?, approved_amount = ? WHERE id = ?',
    [
      approved ? 'approved' : 'rejected',
      new Date().toISOString(),
      approved ? null : refusalOf(ctx.db, approval),
      approved ? row.approved_amount ?? row.amount : null,
      row.id,
    ],
  );
  if (!approved) return;
  // Signed in the accounts manager's place: the cash is still his to hand over.
  for (const account of accountsOf(ctx.db, 'accountant')) {
    if (Number(account.userId) === Number(ctx.user.id) || Number(account.employeeId) === Number(row.employee_id)) continue;
    notifyUser(ctx.db, account.userId, {
      type: 'fellowship_to_pay',
      titleAr: 'صندوق الزمالة: مبلغ مستني يتصرف',
      titleEn: 'Fellowship fund: an amount is waiting to be paid',
      bodyAr: approval.title_ar || '',
      bodyEn: approval.title_en || '',
      link: '#/fellowship',
    });
  }
}
