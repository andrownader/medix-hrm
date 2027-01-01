/**
 * Deductions a manager asks for.
 *
 * Whoever holds `deductions.request` asks, for the people he manages: a manager for
 * his team, the administrative manager for the managers. The owner decides, or the
 * system manager in his place, and the row says so. Once approved the amount lands
 * on that month's payroll as its own line and on the employee's payslip.
 *
 * A shift or half a shift has a price, and the price is somebody's pay. So whoever
 * asks reads «شفت» or «نص شفت» before and after, never the money, and HR reads the
 * reason and the kind. Only the holders of `employees.view_sensitive` get amounts,
 * with one exception: the fixed amount a person typed himself.
 *
 * Finance (`deductions.any`) makes one of its own on anybody but himself and the owner.
 * It waits for nobody: it is on the month at once, the owner, HR and the employee are
 * told, and until the month is approved finance can take it back.
 */
import { all, get, run, transaction } from '../db.js';
import { can } from '../auth.js';
import { badRequest, conflict, forbidden, notFound } from '../http.js';
import { IN_PEOPLE, managedPeople, peopleParam } from '../services/managers.js';
import { notifyEmployee, notifyUser } from '../services/notify.js';
import { accountsOf, actsAsOwner, isSystemManager } from '../services/seats.js';
import { MONTHLY_DAYS, assignedShiftHours, assignedShiftId } from '../payroll.js';
import { priceAgain, runOf } from './draft-months.js';
import { rebuildDraft } from './payroll.js';

const WHO_ASKS = 'الخصم بيطلبه المدير على فريقه، أو يعمله المدير المالي على أي موظف';
const KINDS = { fixed: ['مبلغ ثابت', 'a fixed amount'], shift: ['شفت', 'a shift'], half_shift: ['نص شفت', 'half a shift'] };

const round = (value) => Math.round(Number(value || 0) * 100) / 100;

/** The owner, or the system manager in his place. */
export function canDecideDeduction(db, user) {
  return actsAsOwner(user);
}

/** Makes one of his own, on anybody, that counts at once. */
const makesDirect = (user) => can(user, 'deductions.any');

const seesMoney = (user) => can(user, 'employees.view_sensitive');
/** HR is told of every deduction, without its money. */
const isTold = (user) => can(user, 'employees.manage');

/**
 * The money a deduction comes to. A fixed amount is the number typed. A shift is the
 * employee's own price for that shift, and half a shift is half of it: never a
 * global figure, never another employee's price. Somebody paid by the month or the
 * hour with no price on his shift loses a day of what he is paid.
 */
export function resolveDeductionAmount(db, employee, kind, amount, shiftId) {
  if (kind === 'fixed') return { amount: round(amount), shiftId: null, source: 'fixed' };
  const target = Number(shiftId || assignedShiftId(db, employee) || 0) || null;
  const own = target
    ? get(db, 'SELECT rate FROM employee_shift_rates WHERE employee_id = ? AND shift_id = ?', [employee.id, target])?.rate
    : null;
  let [rate, source] = [Number(own || 0), 'shift-rate'];
  if (!(rate > 0) && target === Number(employee.shift_id)) [rate, source] = [Number(employee.shift_rate || 0), 'legacy-rate'];
  if (!(rate > 0) && employee.pay_basis === 'monthly') [rate, source] = [Number(employee.monthly_salary || 0) / MONTHLY_DAYS, 'month-day'];
  if (!(rate > 0) && employee.pay_basis === 'hourly') {
    [rate, source] = [Number(employee.hourly_rate || 0) * assignedShiftHours(db, employee), 'hours'];
  }
  if (!(rate > 0)) {
    throw badRequest('الموظف ده لسه مالوش سعر متسجل، فمينفعش الخصم يتحسب بشفت. كلّم المدير المالي.', { field: 'employee_id' });
  }
  return { amount: round(kind === 'half_shift' ? rate / 2 : rate), shiftId: target, source };
}

const isAbout = (row, user) => Boolean(user.employeeId) && Number(row.employee_id) === Number(user.employeeId);

function serialize(row, user) {
  const kind = row.kind || 'fixed';
  const own = kind === 'fixed' && Number(row.requested_by_user_id) === Number(user.id);
  return {
    id: row.id,
    employeeId: row.employee_id,
    employeeCode: row.employee_code,
    nameAr: `${row.first_name_ar} ${row.last_name_ar}`,
    nameEn: `${row.first_name_en} ${row.last_name_en}`,
    // Null is "you may not see it", and the screen shows the kind instead.
    amount: seesMoney(user) || own ? Number(row.amount) : null,
    kind,
    shiftAr: row.shift_ar || null,
    shiftEn: row.shift_en || null,
    reasonAr: row.reason_ar,
    periodYear: row.period_year,
    periodMonth: row.period_month,
    status: row.status,
    requestedByAr: row.requested_by_ar || row.requested_by_role_ar || null,
    requestedByEn: row.requested_by_en || row.requested_by_role_en || null,
    decidedAt: row.decided_at,
    decidedByAr: row.decided_by_ar || row.decided_by_role_ar || null,
    decidedByEn: row.decided_by_en || row.decided_by_role_en || null,
    standIn: Boolean(row.stand_in),
    decisionNote: row.decision_note,
    createdAt: row.created_at,
    // Made by finance. One that was refused afterwards was taken back by finance.
    direct: Boolean(row.direct),
    // The seat it was made from: finance, or the system manager in its place.
    directBy: row.direct ? row.requested_by_role : null,
    takenBack: Boolean(row.direct) && row.status === 'rejected',
    canTakeBack: Boolean(row.direct) && row.status === 'approved' && row.run_status !== 'closed' && makesDirect(user) && !isAbout(row, user),
    canDecide: actsAsOwner(user) && row.status === 'pending' && !decidesForHimself(row, user),
  };
}

/** Nobody decides a deduction he asked for, or one on himself. */
const decidesForHimself = (row, user) =>
  Number(row.requested_by_user_id) === Number(user.id) || isAbout(row, user);

const SELECT = `
  SELECT d.*, e.employee_code, e.first_name_ar, e.last_name_ar, e.first_name_en, e.last_name_en,
         s.name_ar AS shift_ar, s.name_en AS shift_en,
         (rq.first_name_ar || ' ' || rq.last_name_ar) AS requested_by_ar,
         (rq.first_name_en || ' ' || rq.last_name_en) AS requested_by_en,
         rr.key AS requested_by_role, rr.name_ar AS requested_by_role_ar, rr.name_en AS requested_by_role_en,
         (de.first_name_ar || ' ' || de.last_name_ar) AS decided_by_ar,
         (de.first_name_en || ' ' || de.last_name_en) AS decided_by_en,
         dr.name_ar AS decided_by_role_ar, dr.name_en AS decided_by_role_en,
         (SELECT 'closed' FROM payroll_runs pr WHERE pr.period_year = d.period_year AND pr.period_month = d.period_month
            AND pr.status IN ('approved','paid')) AS run_status
  FROM deduction_requests d
  JOIN employees e ON e.id = d.employee_id
  LEFT JOIN shifts s ON s.id = d.shift_id
  LEFT JOIN employees rq ON rq.id = d.requested_by_employee_id
  LEFT JOIN users ru ON ru.id = d.requested_by_user_id
  LEFT JOIN roles rr ON rr.id = ru.role_id
  LEFT JOIN users du ON du.id = d.decided_by_user_id
  LEFT JOIN roles dr ON dr.id = du.role_id
  LEFT JOIN employees de ON de.id = du.employee_id
`;

/** Whoever finance may deduct from: everybody at work, managers included, but himself and the owner. */
const anybodyBut = (db, user) =>
  new Set(
    all(
      db,
      `SELECT e.id FROM employees e WHERE e.archived_at IS NULL AND e.employment_status <> 'terminated' AND e.id <> ?
         AND NOT EXISTS (SELECT 1 FROM users u JOIN roles r ON r.id = u.role_id WHERE u.employee_id = e.id AND r.key = 'owner')`,
      [user.employeeId ?? -1],
    ).map((row) => Number(row.id)),
  );

/** The people this account may deduct from or ask for, with the shifts each one works. */
function peopleFor(db, user) {
  const ids = makesDirect(user) ? anybodyBut(db, user) : can(user, 'deductions.request') ? managedPeople(db, user) : new Set();
  if (!ids.size) return [];
  const shifts = new Map();
  for (const row of all(
    db,
    `SELECT es.employee_id, s.id, s.name_ar, s.name_en FROM employee_shifts es JOIN shifts s ON s.id = es.shift_id
     WHERE es.employee_id ${IN_PEOPLE} ORDER BY es.is_primary DESC, s.id`,
    [peopleParam(ids)],
  )) {
    const list = shifts.get(Number(row.employee_id)) || [];
    list.push({ id: row.id, nameAr: row.name_ar, nameEn: row.name_en });
    shifts.set(Number(row.employee_id), list);
  }
  return all(
    db,
    `SELECT id, employee_code, first_name_ar, last_name_ar, first_name_en, last_name_en FROM employees
     WHERE id ${IN_PEOPLE} AND archived_at IS NULL ORDER BY employee_code`,
    [peopleParam(ids)],
  ).map((row) => ({
    id: row.id,
    code: row.employee_code,
    nameAr: `${row.first_name_ar} ${row.last_name_ar}`,
    nameEn: `${row.first_name_en} ${row.last_name_en}`,
    shifts: shifts.get(Number(row.id)) || [],
  }));
}

/** What happened, for a notification: who, what kind and why. Never the money. */
function describe(row) {
  const [ar, en] = KINDS[row.kind || 'fixed'];
  return {
    ar: `خصم ${ar} على ${row.first_name_ar} ${row.last_name_ar}. السبب: ${row.reason_ar}`,
    en: `A deduction of ${en} on ${row.first_name_en} ${row.last_name_en}. Reason: ${row.reason_ar}`,
  };
}

/** Tells a role's accounts, except whoever did it and the person it is about. */
function tell(db, roleKey, user, row, payload) {
  for (const account of accountsOf(db, roleKey)) {
    if (Number(account.userId) === Number(user.id) || Number(account.employeeId) === Number(row.employee_id)) continue;
    notifyUser(db, account.userId, { type: 'deduction', link: '#/deductions', ...payload });
  }
}

function log(ctx, action, id, after) {
  run(
    ctx.db,
    `INSERT INTO audit_logs (company_id, actor_user_id, action, entity_type, entity_id, after_json, ip)
     VALUES (?, ?, ?, 'deduction_request', ?, ?, ?)`,
    [ctx.user.companyId, ctx.user.id, action, String(id), JSON.stringify(after), ctx.ip || null],
  );
}

const lockedRun = (db, year, month, refusal = 'مرتب الشهر ده معتمد خلاص، فمينفعش يتضاف عليه خصم') => {
  const row = runOf(db, year, month);
  if (row && ['approved', 'paid'].includes(row.status)) throw conflict(refusal);
  return row;
};

/** What the form says, before anybody is named: who, why and which month. */
function readForm(body) {
  const form = { employeeId: Number(body.employee_id), reason: String(body.reason_ar || '').trim().slice(0, 300), year: Number(body.year), month: Number(body.month) };
  if (!form.employeeId) throw badRequest('اختار الموظف', { field: 'employee_id' });
  if (form.reason.length < 5) throw badRequest('اكتب سبب الخصم', { field: 'reason_ar' });
  if (!Number.isInteger(form.year) || form.year < 2000 || form.year > 2100 || !Number.isInteger(form.month) || form.month < 1 || form.month > 12) {
    throw badRequest('حدد شهر الخصم', { field: 'period' });
  }
  return form;
}

/**
 * What it comes to. A penalty from the list names the kind and the most it may take;
 * one with no amount of its own leaves the amount to whoever fills the form.
 */
function readAmount(db, body, employee) {
  const penalty = body.penalty_id
    ? get(db, 'SELECT * FROM penalty_catalogue WHERE id = ? AND is_active = 1', [Number(body.penalty_id)])
    : null;
  if (body.penalty_id && !penalty) throw badRequest('الجزاء المختار غير موجود', { field: 'penalty_id' });
  const kind = penalty ? penalty.kind : KINDS[body.kind] ? String(body.kind) : 'fixed';
  const ceiling = Number(penalty?.max_amount || 0);
  const typed = Number(penalty?.amount) > 0 ? Number(penalty.amount) : Number(body.amount || 0);
  const warningOnly = penalty && kind === 'fixed' && !(ceiling > 0) && !typed;
  if (kind === 'fixed' && !warningOnly && !(Number.isFinite(typed) && typed > 0)) {
    throw badRequest('اكتب مبلغ الخصم', { field: 'amount' });
  }
  // He typed this one, so it may be said back to him. A shift above the ceiling is
  // held to it when the owner decides: saying so here would give the price away.
  if (kind === 'fixed' && ceiling > 0 && typed > ceiling) {
    throw badRequest(`الجزاء أقصاه ${ceiling} جنيه`, { field: 'amount', ceiling });
  }
  const worksShift = body.shift_id && get(db, 'SELECT 1 AS yes FROM employee_shifts WHERE employee_id = ? AND shift_id = ?', [employee.id, Number(body.shift_id)]);
  if (kind !== 'fixed' && body.shift_id && !worksShift) throw badRequest('الموظف مش شغال في الشفت ده', { field: 'shift_id' });
  const resolved = resolveDeductionAmount(db, employee, kind, typed, body.shift_id ? Number(body.shift_id) : null);
  return { kind, ceiling, shiftId: resolved.shiftId, amount: ceiling > 0 ? Math.min(resolved.amount, ceiling) : resolved.amount };
}

/** The line it makes in the month's pay. */
const addToMonth = (ctx, row) =>
  Number(run(
    ctx.db,
    `INSERT INTO payroll_adjustments (company_id, employee_id, period_year, period_month, kind, amount, reason_ar, created_by_user_id)
     VALUES (?, ?, ?, ?, 'deduction', ?, ?, ?)`,
    [row.company_id, row.employee_id, row.period_year, row.period_month, row.amount, row.reason_ar, ctx.user.id],
  ).lastInsertRowid);

const monthOf = (row) => `${row.period_year}-${String(row.period_month).padStart(2, '0')}`;

export function registerDeductionRoutes(router) {
  /** Everything for the deciders, finance and HR; what he asked for himself for a manager. */
  router.get('/api/deductions', (ctx) => {
    const everything = canDecideDeduction(ctx.db, ctx.user) || seesMoney(ctx.user) || isTold(ctx.user);
    if (!everything && !can(ctx.user, 'deductions.request')) throw forbidden('الخصومات للمديرين وصاحب العمل');
    const filters = [];
    const params = [];
    for (const [name, column] of [['year', 'd.period_year'], ['month', 'd.period_month']]) {
      const value = Number(ctx.query.get(name)) || null;
      if (!value) continue;
      filters.push(`${column} = ?`);
      params.push(value);
    }
    if (!everything) {
      filters.push('d.requested_by_user_id = ?');
      params.push(ctx.user.id);
    }
    const where = filters.length ? `WHERE ${filters.join(' AND ')}` : '';
    const items = all(ctx.db, `${SELECT} ${where} ORDER BY d.created_at DESC, d.id DESC LIMIT 200`, params).map((row) => serialize(row, ctx.user));
    const people = peopleFor(ctx.db, ctx.user);
    return {
      items,
      people,
      canRequest: people.length > 0,
      // His own count at once, and he picks from everybody.
      direct: makesDirect(ctx.user),
      canApprove: canDecideDeduction(ctx.db, ctx.user),
      showsMoney: seesMoney(ctx.user),
      pendingCount: items.filter((row) => row.status === 'pending').length,
    };
  });

  router.post('/api/deductions', async (ctx) => {
    if (!can(ctx.user, 'deductions.request')) throw forbidden(WHO_ASKS);
    const body = await ctx.body();
    const { employeeId, reason, year, month } = readForm(body);
    if (!managedPeople(ctx.db, ctx.user).has(employeeId)) {
      throw forbidden('الموظف ده مش تحت مسؤوليتك، فمينفعش تطلب عليه خصم');
    }
    const employee = get(ctx.db, 'SELECT * FROM employees WHERE id = ?', [employeeId]);
    lockedRun(ctx.db, year, month);
    const { kind, ceiling, shiftId, amount } = readAmount(ctx.db, body, employee);

    const id = run(
      ctx.db,
      `INSERT INTO deduction_requests
         (company_id, employee_id, requested_by_user_id, requested_by_employee_id, kind, shift_id, amount, max_amount, reason_ar,
          period_year, period_month, status)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending')`,
      [ctx.user.companyId, employeeId, ctx.user.id, ctx.user.employeeId || null, kind, shiftId, amount, ceiling || null, reason, year, month],
    ).lastInsertRowid;
    const row = get(ctx.db, `${SELECT} WHERE d.id = ?`, [id]);
    log(ctx, 'deduction.create', id, {
      employeeId,
      employeeCode: employee.employee_code,
      amount,
      kind,
      period: `${year}-${String(month).padStart(2, '0')}`,
      reason,
    });
    const words = describe(row);
    const byAr = row.requested_by_ar || row.requested_by_role_ar || '';
    const byEn = row.requested_by_en || row.requested_by_role_en || '';
    tell(ctx.db, 'owner', ctx.user, row, {
      titleAr: 'طلب خصم مستني موافقتك',
      titleEn: 'A deduction is waiting for your approval',
      bodyAr: `${byAr} طالب ${words.ar}`,
      bodyEn: `${byEn} asks: ${words.en}`,
    });
    tell(ctx.db, 'hr_manager', ctx.user, row, {
      titleAr: 'للعلم: طلب خصم جديد',
      titleEn: 'For your information: a new deduction request',
      bodyAr: `${byAr} طالب ${words.ar}`,
      bodyEn: `${byEn} asks: ${words.en}`,
    });
    return { deduction: serialize(row, ctx.user) };
  });

  /** The request, if this account may decide it now. */
  function pendingFor(ctx) {
    if (!canDecideDeduction(ctx.db, ctx.user)) throw forbidden('القرار في الخصم لصاحب العمل');
    const row = get(ctx.db, `${SELECT} WHERE d.id = ?`, [Number(ctx.params.id)]);
    if (!row) throw notFound('الخصم غير موجود');
    if (row.status !== 'pending') throw conflict('الخصم ده اتحسم فيه خلاص');
    if (decidesForHimself(row, ctx.user)) throw forbidden('محدش بيوافق على خصم طلبه بنفسه، أو خصم عليه هو');
    return row;
  }

  /** Tells whoever asked, HR and, when it is taken, the employee. */
  function tellDecision(ctx, row, approved, note) {
    const words = describe(row);
    const byAr = isSystemManager(ctx.user) ? 'مدير النظام بدل صاحب العمل' : 'صاحب العمل';
    const byEn = isSystemManager(ctx.user) ? 'the system manager in place of the owner' : 'the owner';
    const why = note ? ` · ${note}` : '';
    const payload = {
      titleAr: approved ? 'الخصم اتوافق عليه' : 'الخصم اترفض',
      titleEn: approved ? 'The deduction was approved' : 'The deduction was refused',
      bodyAr: `${words.ar}. ${approved ? 'وافق' : 'رفض'}: ${byAr}${why}`,
      bodyEn: `${words.en}. ${approved ? 'Approved' : 'Refused'} by ${byEn}${why}`,
    };
    if (row.requested_by_user_id) notifyUser(ctx.db, row.requested_by_user_id, { type: 'deduction', link: '#/deductions', ...payload });
    tell(ctx.db, 'hr_manager', ctx.user, row, payload);
    if (!approved) return;
    const [kindAr, kindEn] = KINDS[row.kind || 'fixed'];
    notifyEmployee(ctx.db, row.employee_id, {
      type: 'deduction',
      titleAr: 'اتسجل عليك خصم',
      titleEn: 'A deduction was recorded on your pay',
      bodyAr: `خصم ${kindAr} في مرتب شهر ${row.period_month}/${row.period_year}. السبب: ${row.reason_ar}`,
      bodyEn: `A deduction of ${kindEn} in the pay of ${row.period_month}/${row.period_year}. Reason: ${row.reason_ar}`,
      link: '#/my-payslips',
    });
  }

  /** Approving makes it a payroll deduction for that month. */
  router.post('/api/deductions/:id/approve', async (ctx) => {
    const row = pendingFor(ctx);
    const payrollRun = lockedRun(ctx.db, row.period_year, row.period_month);
    // A shift is priced again at the moment it is approved, up to the penalty's ceiling.
    let amount = Number(row.amount);
    if ((row.kind || 'fixed') !== 'fixed') {
      const employee = get(ctx.db, 'SELECT * FROM employees WHERE id = ?', [row.employee_id]);
      amount = resolveDeductionAmount(ctx.db, employee, row.kind, null, row.shift_id).amount;
      if (Number(row.max_amount) > 0) amount = Math.min(amount, Number(row.max_amount));
    }
    const standIn = isSystemManager(ctx.user);
    // One unit: the request, the payroll line it creates and the log entry either
    // all happen or none of them does, so pay never carries a deduction nobody
    // approved.
    const adjustmentId = transaction(ctx.db, () => {
      const adjustment = addToMonth(ctx, { ...row, amount });
      run(
        ctx.db,
        `UPDATE deduction_requests
         SET status = 'approved', amount = ?, decided_by_user_id = ?, decided_at = ?, adjustment_id = ?, stand_in = ?
         WHERE id = ?`,
        [amount, ctx.user.id, new Date().toISOString(), adjustment, standIn ? 1 : 0, row.id],
      );
      log(ctx, 'deduction.approve', row.id, {
        employeeId: row.employee_id,
        amount,
        period: `${row.period_year}-${String(row.period_month).padStart(2, '0')}`,
        adjustmentId: adjustment,
        inPlaceOfOwner: standIn,
      });
      return adjustment;
    });
    // A run that is still a draft must show the deduction the moment it is
    // approved, not only when someone happens to re-prepare the month.
    const refreshed = payrollRun?.status === 'draft' && rebuildDraft(ctx.db, payrollRun) > 0;
    tellDecision(ctx, row, true, null);
    return { ok: true, status: 'approved', adjustmentId, refreshedDraftRun: refreshed };
  });

  router.post('/api/deductions/:id/reject', async (ctx) => {
    const row = pendingFor(ctx);
    const body = await ctx.body().catch(() => ({}));
    const note = String(body?.note || '').trim().slice(0, 300);
    if (!note) throw badRequest('اكتب سبب الرفض', { field: 'note' });
    const standIn = isSystemManager(ctx.user);
    run(
      ctx.db,
      `UPDATE deduction_requests SET status = 'rejected', decided_by_user_id = ?, decided_at = ?, decision_note = ?, stand_in = ?
       WHERE id = ?`,
      [ctx.user.id, new Date().toISOString(), note, standIn ? 1 : 0, row.id],
    );
    log(ctx, 'deduction.reject', row.id, { employeeId: row.employee_id, amount: row.amount, note, inPlaceOfOwner: standIn });
    tellDecision(ctx, row, false, note);
    return { ok: true, status: 'rejected' };
  });

  /* --------------------------- finance's own deduction --------------------------- */

  /** The system manager does it in finance's place, under his own name. */
  const maker = (user) => (isSystemManager(user) ? { ar: 'مدير النظام', en: 'The system manager' } : { ar: 'المدير المالي', en: 'Finance' });
  /** A warning from the list carries no money. */
  const worth = (amount) => (Number(amount) > 0 ? { ar: ` (${amount} جنيه)`, en: ` (${amount} EGP)` } : { ar: '', en: '' });

  /** Tells the owner with the money, and HR without it. */
  function tellDirect(ctx, row, { didAr, didEn, tailAr = '', tailEn = '' }) {
    const words = describe(row);
    const who = maker(ctx.user);
    const titleAr = `${who.ar} ${didAr}`;
    const titleEn = `${who.en} ${didEn}`;
    const sum = worth(row.amount);
    const byAr = row.requested_by_ar || row.requested_by_role_ar || '';
    const byEn = row.requested_by_en || row.requested_by_role_en || '';
    const body = (moneyAr = '', moneyEn = '') => ({
      bodyAr: `${words.ar}${moneyAr}، في مرتب ${row.period_month}/${row.period_year}. عمله: ${byAr}.${tailAr}`,
      bodyEn: `${words.en}${moneyEn}, in the pay of ${row.period_month}/${row.period_year}. Made by ${byEn}.${tailEn}`,
    });
    tell(ctx.db, 'owner', ctx.user, row, { titleAr, titleEn, ...body(sum.ar, sum.en) });
    tell(ctx.db, 'hr_manager', ctx.user, row, { titleAr: `للعلم: ${titleAr}`, titleEn: `For your information: ${titleEn}`, ...body() });
  }

  /** On anybody, and it counts at once: the request, its line in the pay and the log, all of them or none. */
  router.post('/api/deductions/direct', async (ctx) => {
    if (!makesDirect(ctx.user)) throw forbidden(WHO_ASKS);
    const body = await ctx.body();
    const form = readForm(body);
    if (!anybodyBut(ctx.db, ctx.user).has(form.employeeId)) {
      throw forbidden(form.employeeId === Number(ctx.user.employeeId) ? 'محدش يعمل خصم على نفسه' : 'مينفعش خصم على الشخص ده: صاحب العمل، أو موظف ساب الشغل');
    }
    const employee = get(ctx.db, 'SELECT * FROM employees WHERE id = ?', [form.employeeId]);
    const payrollRun = lockedRun(ctx.db, form.year, form.month);
    const { kind, ceiling, shiftId, amount } = readAmount(ctx.db, body, employee);
    const id = transaction(ctx.db, () => {
      const row = {
        company_id: ctx.user.companyId, employee_id: employee.id, period_year: form.year, period_month: form.month, amount, reason_ar: form.reason,
      };
      const adjustment = addToMonth(ctx, row);
      const requestId = run(
        ctx.db,
        `INSERT INTO deduction_requests
           (company_id, employee_id, requested_by_user_id, requested_by_employee_id, kind, shift_id, amount, max_amount, reason_ar,
            period_year, period_month, status, direct, decided_by_user_id, decided_at, adjustment_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'approved', 1, ?, ?, ?)`,
        [
          ctx.user.companyId, employee.id, ctx.user.id, ctx.user.employeeId || null, kind, shiftId, amount, ceiling || null, form.reason,
          form.year, form.month, ctx.user.id, new Date().toISOString(), adjustment,
        ],
      ).lastInsertRowid;
      log(ctx, 'deduction.direct', requestId, { employeeId: employee.id, employeeCode: employee.employee_code, amount, kind, period: monthOf(row), reason: form.reason, adjustmentId: adjustment });
      if (payrollRun) priceAgain(ctx, payrollRun, { reason: 'deduction.direct', whyAr: 'اتعمل خصم جديد', whyEn: 'A new deduction was made' });
      return Number(requestId);
    });
    const row = get(ctx.db, `${SELECT} WHERE d.id = ?`, [id]);
    tellDirect(ctx, row, { didAr: 'عمل خصم', didEn: 'made a deduction' });
    notifyEmployee(ctx.db, row.employee_id, {
      type: 'deduction',
      titleAr: 'اتسجل عليك خصم',
      titleEn: 'A deduction was recorded on your pay',
      bodyAr: `خصم ${KINDS[kind][0]}${worth(amount).ar} في مرتب شهر ${form.month}/${form.year}. السبب: ${form.reason}`,
      bodyEn: `A deduction of ${KINDS[kind][1]}${worth(amount).en} in the pay of ${form.month}/${form.year}. Reason: ${form.reason}`,
      link: '#/my-payslips',
    });
    return { deduction: serialize(row, ctx.user), refreshedDraftRun: payrollRun?.status === 'draft' };
  });

  /** Finance changes its mind while the month is still open. The row stays, and says who and why. */
  router.post('/api/deductions/:id/take-back', async (ctx) => {
    if (!makesDirect(ctx.user)) throw forbidden('الخصم ده يرجّعه المدير المالي بس');
    const row = get(ctx.db, `${SELECT} WHERE d.id = ?`, [Number(ctx.params.id)]);
    if (!row) throw notFound('الخصم غير موجود');
    if (!row.direct) throw conflict('ده طلب من مدير، وقراره لصاحب العمل. اللي بيرجع هو الخصم اللي المدير المالي عمله بنفسه.');
    if (isAbout(row, ctx.user)) throw forbidden('محدش يرجّع خصم عليه هو');
    if (row.status !== 'approved') throw conflict('الخصم ده رجع قبل كده');
    const payrollRun = lockedRun(ctx.db, row.period_year, row.period_month, 'مرتب الشهر ده معتمد خلاص، فالخصم مش بيرجع');
    const reason = String((await ctx.body()).reason || '').trim().slice(0, 300);
    if (reason.length < 3) throw badRequest('اكتب سبب رجوع الخصم', { field: 'reason' });
    transaction(ctx.db, () => {
      run(ctx.db, 'DELETE FROM payroll_adjustments WHERE id = ?', [row.adjustment_id]);
      // The table on the live site knows three states, so one taken back is a direct one that is refused.
      run(
        ctx.db,
        "UPDATE deduction_requests SET status = 'rejected', decision_note = ?, decided_by_user_id = ?, decided_at = ?, adjustment_id = NULL WHERE id = ?",
        [reason, ctx.user.id, new Date().toISOString(), row.id],
      );
      log(ctx, 'deduction.take_back', row.id, { employeeId: row.employee_id, amount: row.amount, period: monthOf(row), reason });
      if (payrollRun) priceAgain(ctx, payrollRun, { reason: 'deduction.take_back', whyAr: 'خصم اترجع', whyEn: 'A deduction was taken back' });
    });
    tellDirect(ctx, row, { didAr: 'رجّع خصم', didEn: 'took a deduction back', tailAr: ` رجع عشان: ${reason}`, tailEn: ` Taken back: ${reason}` });
    notifyEmployee(ctx.db, row.employee_id, {
      type: 'deduction',
      titleAr: 'خصم كان عليك اترجع',
      titleEn: 'A deduction on your pay was taken back',
      bodyAr: `الخصم اللي كان في مرتب شهر ${row.period_month}/${row.period_year}${worth(row.amount).ar} اترجع. السبب: ${reason}`,
      bodyEn: `The deduction in the pay of ${row.period_month}/${row.period_year}${worth(row.amount).en} was taken back. Reason: ${reason}`,
      link: '#/my-payslips',
    });
    return { deduction: serialize(get(ctx.db, `${SELECT} WHERE d.id = ?`, [row.id]), ctx.user) };
  });
}
