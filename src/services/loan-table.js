/**
 * What is still to be taken from an employee for his loans, month by month.
 *
 * `layOut` is the only place that works it out: the instalment a payroll month takes,
 * the table on the screens, what the payslip says, the notifications and the reports
 * all read it, so they cannot disagree. From what is left of a loan, its instalment,
 * the month it starts and the months finance set apart (`loan_month_changes`: another
 * amount, or 0 for a postponed one) it makes a list that always adds up to what is left.
 *
 * Loans are repaid one after the other, oldest first, and a month never takes
 * instalments of two: the next one starts the month after the last instalment of the
 * one before it, so it moves by itself whenever that one ends earlier or later.
 *
 * A month takes of its instalment what the pay could cover (`loanTaken` in src/payroll.js).
 * What it could not take is still owed, and comes at the end of the table.
 *
 * Money is counted in whole piastres here and turned into pounds on the way out.
 */
import { DICT } from '../../public/js/dict.js';
import { all, get, run } from '../db.js';
import { roomForLoan } from '../payroll.js';
import { notifyEmployee } from './notify.js';

const piastres = (value) => Math.round(Number(value || 0) * 100);
const pounds = (value) => value / 100;
export const money = (value) => pounds(piastres(value));

/** One installment, to the piastre. The last one absorbs the rounding. */
export function installmentFor(amount, months) {
  const count = Math.max(1, Math.trunc(Number(months) || 1));
  return money(Number(amount) / count);
}

/* -------------------------------- months --------------------------------- */

/** A month is written 2027-03 everywhere, so months compare as text. */
export const periodOf = (year, month) => `${year}-${String(month).padStart(2, '0')}`;
export const isPeriod = (value) => /^\d{4}-(0[1-9]|1[0-2])$/.test(String(value || ''));
export function nextPeriod(period, by = 1) {
  const [year, month] = String(period).split('-').map(Number);
  const at = year * 12 + month - 1 + by;
  return periodOf(Math.floor(at / 12), (at % 12) + 1);
}
const later = (a, b) => (String(a || '') > String(b || '') ? a : b);

const MONTH_NAMES = {
  ar: ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'],
  en: ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'],
};
export function periodText(period, lang = 'ar') {
  if (!isPeriod(period)) return '';
  const [year, month] = period.split('-').map(Number);
  return `${MONTH_NAMES[lang][month - 1]} ${year}`;
}

/* ------------------------------- the facts ------------------------------- */

/** The payroll months: the ones that can no longer change, and the ones being prepared. */
function monthsOf(db) {
  const rows = all(db, 'SELECT id, period_year, period_month, status FROM payroll_runs ORDER BY period_year, period_month');
  const closed = rows.filter((row) => ['approved', 'paid'].includes(row.status)).map((row) => periodOf(row.period_year, row.period_month));
  const drafts = rows.filter((row) => row.status === 'draft').map((row) => periodOf(row.period_year, row.period_month));
  return { closed: new Set(closed), drafts: new Set(drafts), lastClosed: closed.at(-1) || null, firstDraft: drafts[0] || null };
}

/**
 * Everything `layOut` needs about one employee's loans. `freeDrafts` leaves out what the
 * months being prepared have taken, as if they were about to be priced again, and keeps
 * what each of them has for an instalment. `planned` leaves that out too: the table as
 * agreed, for the person himself, who reads a month's figures once it is approved.
 */
export function readLoans(db, employeeId, { planned = false, freeDrafts = planned, months = monthsOf(db) } = {}) {
  const rows = all(db, "SELECT * FROM loans WHERE employee_id = ? AND status IN ('approved','settled') ORDER BY id", [Number(employeeId)]);
  const of = (sql) => all(db, sql, [Number(employeeId)]);
  const taken = of(
    // What was due is on the payroll line, and only when it was not all taken.
    `SELECT d.loan_id, d.period_year, d.period_month, d.amount, d.applied_at,
            (SELECT json_extract(p.adjustments_json, '$.loan.due') FROM payroll_lines p WHERE p.run_id = d.run_id AND p.employee_id = l.employee_id) AS due
     FROM loan_deductions d
     JOIN loans l ON l.id = d.loan_id WHERE l.employee_id = ? ORDER BY d.period_year, d.period_month`,
  ).filter((row) => row.applied_at || !freeDrafts);
  const changes = of(
    `SELECT c.loan_id, c.period, c.amount, c.reason FROM loan_month_changes c
     JOIN loans l ON l.id = c.loan_id WHERE l.employee_id = ?`,
  );
  const busy = new Set(taken.map((row) => periodOf(row.period_year, row.period_month)));
  const loans = rows.map((row) => {
    const own = taken
      .filter((item) => item.loan_id === row.id)
      .map((item) => ({ period: periodOf(item.period_year, item.period_month), amount: piastres(item.amount), due: piastres(item.due ?? item.amount), applied: Boolean(item.applied_at) }));
    const waiting = own.filter((item) => !item.applied).reduce((sum, item) => sum + item.amount, 0);
    const agreed = Math.max(1, Number(row.months) || 1);
    return {
      id: row.id,
      amount: piastres(row.amount),
      months: agreed,
      installment: piastres(row.installment) || Math.ceil(piastres(row.amount) / agreed),
      remaining: piastres(row.remaining_amount),
      // Not yet taken by any month, one still being prepared included.
      left: row.status === 'approved' ? Math.max(0, piastres(row.remaining_amount) - waiting) : 0,
      open: row.status === 'approved' && piastres(row.remaining_amount) > 0,
      firstMonth: row.first_deduction_month || null,
      taken: own,
      changes: new Map(changes.filter((item) => item.loan_id === row.id).map((item) => [item.period, { amount: piastres(item.amount), reason: item.reason }])),
    };
  });
  const rooms = new Map(
    !freeDrafts || planned
      ? []
      : of(
          `SELECT r.period_year, r.period_month, p.snapshot_json FROM payroll_lines p JOIN payroll_runs r ON r.id = p.run_id
           WHERE p.employee_id = ? AND r.status = 'draft'`,
        ).map((row) => [periodOf(row.period_year, row.period_month), Math.max(0, piastres(roomForLoan(JSON.parse(row.snapshot_json || '{}').breakdown)))]),
  );
  return { loans, busy, rooms, ...months };
}

/** The first month a table may still touch: the one after the last approved, or the one being prepared. */
function openFrom({ lastClosed, firstDraft }) {
  return later(lastClosed ? nextPeriod(lastClosed) : null, firstDraft);
}

/**
 * The rest of every loan, by loan id: `[{ period, amount, postponed, changed }]`, with
 * `due` where a month being prepared has less than its instalment. `from` is the first
 * month that may still take something.
 */
export function layOut({ loans, busy, closed, rooms = new Map(), ...state }, from = openFrom(state)) {
  const tables = new Map();
  let cursor = from;
  for (const loan of loans) {
    const rows = [];
    // What a month could not collect is simply still in here, so it comes at the end: the
    // instalment stays and the loan ends later. This is the one place that decides it; to
    // add it to the next month instead, the first row below would ask for that much more.
    let { left } = loan;
    let period = later(cursor, loan.firstMonth) || new Date().toISOString().slice(0, 7);
    while (left > 0) {
      if (!closed.has(period) && !busy.has(period)) {
        const change = loan.changes.get(period);
        let due = Math.min(left, change ? change.amount : loan.installment);
        // The last instalment carries the piastres that rounding left over, so three
        // instalments never need a fourth of one piastre.
        const tail = left - due;
        if (!change && tail > 0 && tail < due && tail <= Math.ceil(loan.months / 2)) due = left;
        const amount = Math.min(due, rooms.get(period) ?? due);
        rows.push({ period, amount, postponed: due === 0, changed: Boolean(change) && due > 0, ...(amount < due ? { due } : {}) });
        left -= amount;
      }
      period = nextPeriod(period);
    }
    tables.set(loan.id, rows);
    const last = loan.open && later(rows.at(-1)?.period, loan.taken.at(-1)?.period);
    if (last) cursor = later(cursor, nextPeriod(last));
  }
  return tables;
}

/* ------------------------------ what it tells ----------------------------- */

/**
 * The whole table of each of an employee's loans, for a screen: what was taken, what the
 * month being prepared takes, and what is to come. `change` lays them out as they would
 * be after something nobody has saved yet.
 *
 * `past` marks a month that can no longer change. Its `state` is `taken`, `partial` or
 * `none` by how much of the instalment the pay covered, or `passed` when finance had
 * postponed it. A month that was not covered, a draft included, carries `due`.
 */
export function loanTables(db, employeeId, { change = (loans) => loans, ...options } = {}) {
  const state = readLoans(db, employeeId, options);
  state.loans = change(state.loans);
  const rest = layOut(state);
  const out = new Map();
  let before = null;
  for (const loan of state.loans) {
    const taken = loan.taken.map((row) => ({
      period: row.period,
      amount: pounds(row.amount),
      state: !row.applied ? 'draft' : row.amount >= row.due ? 'taken' : row.amount ? 'partial' : 'none',
      past: row.applied,
      changed: loan.changes.has(row.period),
      ...(row.amount < row.due ? { due: pounds(row.due) } : {}),
    }));
    // A month that was postponed and has passed is part of the history.
    const passed = [...loan.changes]
      .filter(([period, item]) => item.amount === 0 && state.closed.has(period) && !state.busy.has(period) && period >= (loan.taken[0]?.period || loan.firstMonth || period))
      .map(([period]) => ({ period, amount: 0, state: 'passed', past: true, changed: true }));
    const coming = (rest.get(loan.id) || []).map((row) => ({
      period: row.period,
      amount: pounds(row.amount),
      state: row.postponed ? 'postponed' : state.drafts.has(row.period) ? 'draft' : 'due',
      past: false,
      changed: row.postponed || row.changed,
      ...(row.due ? { due: pounds(row.due) } : {}),
    }));
    const rows = [...taken, ...passed, ...coming]
      .sort((a, b) => a.period.localeCompare(b.period))
      .map((row) => ({ ...row, reason: loan.changes.get(row.period)?.reason || null }));
    const paying = rows.filter((row) => row.amount > 0);
    paying.forEach((row, index) => { row.number = index + 1; });
    const waiting = paying.filter((row) => !row.past);
    out.set(loan.id, {
      rows,
      total: paying.length,
      // Months that took something; `partial` of them not the whole instalment.
      taken: paying.length - waiting.length,
      partial: paying.filter((row) => row.state === 'partial').length,
      starts: paying[0]?.period || null,
      next: waiting[0]?.period || null,
      nextAmount: waiting[0]?.amount ?? null,
      ends: loan.open ? paying.at(-1)?.period || null : null,
      left: pounds(loan.remaining),
      // Still waiting for an older loan to end.
      waitsFor: loan.open && before && paying.length === waiting.length ? before : null,
    });
    if (loan.open) before = loan.id;
  }
  return out;
}

/** The table a new loan would have if it were released now, after whatever is still open. */
export function newLoanTable(db, employeeId, { amount, months, installment = installmentFor(amount, months), today, planned = false }) {
  const id = 'new';
  const first = nextPeriod(today);
  const table = loanTables(db, employeeId, {
    planned,
    change: (loans) => [
      ...loans,
      { id, amount: piastres(amount), months: Number(months) || 1, installment: Math.max(1, piastres(installment)), remaining: piastres(amount), left: piastres(amount), open: true, firstMonth: first, taken: [], changes: new Map() },
    ],
  }).get(id);
  return { starts: table.starts, ends: table.ends, rows: table.rows };
}

/** The loans an employee is still repaying, each with what is left and when it ends. */
export function openLoans(db, employeeId, options = {}) {
  const tables = loanTables(db, employeeId, options);
  return all(
    db,
    "SELECT id, amount, remaining_amount FROM loans WHERE employee_id = ? AND status = 'approved' AND remaining_amount > 0.009 ORDER BY id",
    [Number(employeeId)],
  ).map((row) => ({ id: row.id, amount: money(row.amount), left: money(row.remaining_amount), ends: tables.get(row.id)?.ends || null }));
}

/** A table in words, equal months joined: «من مارس 2027 لحد مايو 2027: 500 جنيه كل شهر، ...». */
export function tableText(rows, lang = 'ar') {
  const figure = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 });
  const groups = [];
  for (const row of rows) {
    const last = groups.at(-1);
    if (last && last.amount === row.amount && nextPeriod(last.to) === row.period) last.to = row.period;
    else groups.push({ from: row.period, to: row.period, amount: row.amount });
  }
  return groups
    .map(({ from, to, amount }) => {
      const [first, last] = [periodText(from, lang), periodText(to, lang)];
      if (lang === 'ar') {
        const when = from === to ? first : `من ${first} لحد ${last}`;
        return amount ? `${when}: ${figure.format(amount)} جنيه${from === to ? '' : ' كل شهر'}` : `${when}: من غير قسط`;
      }
      const when = from === to ? first : `${first} to ${last}`;
      return amount ? `${when}: ${figure.format(amount)} EGP${from === to ? '' : ' a month'}` : `${when}: no instalment`;
    })
    .join(lang === 'ar' ? '، ' : ', ');
}

/**
 * A month that did not cover its instalment, in words: «القسط 2,000، اتخصم منه 1,000، والباقي
 * اترحّل». Nothing for one that did. The screens say the same from the same two sentences.
 */
export function shortText(row, lang = 'ar') {
  if (row?.due == null) return '';
  const figure = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 });
  const words = DICT[row.amount > 0 ? 'loan.shortPart' : 'loan.shortNone'][lang === 'ar' ? 0 : 1];
  return words.replace('{due}', figure.format(row.due)).replace('{taken}', figure.format(row.amount));
}

/* ------------------------------- the payroll ------------------------------ */

/**
 * The installment that is due this month, if any: `{ loan, amount, slipFor }`. Once the
 * month is priced, `slipFor(taken)` is what its payslip says: the whole loan, which
 * instalment this is, what was taken and what is left. `due` is there only when it was not
 * all taken, and a month that took nothing is no instalment, so it has no number.
 */
export function loanInstallmentFor(db, employeeId, year, month) {
  const period = periodOf(year, month);
  const state = readLoans(db, employeeId);
  if (state.busy.has(period)) return null;
  const tables = layOut(state, period);
  for (const loan of state.loans) {
    const rows = tables.get(loan.id);
    const row = rows.find((item) => item.period === period);
    if (!row) continue;
    if (!row.amount) return null;
    return {
      loan: get(db, 'SELECT * FROM loans WHERE id = ?', [loan.id]),
      amount: pounds(row.amount),
      slipFor(amount) {
        const taken = piastres(amount);
        const left = loan.left - taken;
        const rest = layOut({ ...state, busy: new Set([...state.busy, period]), loans: [{ ...loan, left }] }, period).get(loan.id);
        const others = loan.taken.filter((item) => item.amount > 0);
        const count = (rows) => rows.filter((item) => item.amount > 0).length;
        // A later month that is being prepared has been promised its part already.
        const promised = loan.taken.filter((item) => item.period > period && !item.applied).reduce((sum, item) => sum + item.amount, 0);
        return {
          total: pounds(loan.amount),
          number: taken ? others.filter((item) => item.period < period).length + 1 : null,
          months: others.length + (taken ? 1 : 0) + count(rest),
          amount: pounds(taken),
          left: pounds(left + promised),
          ...(taken < row.amount ? { due: pounds(row.amount) } : {}),
        };
      },
    };
  }
  return null;
}

export function recordLoanDeduction(db, { loanId, runId, year, month, amount }) {
  run(
    db,
    `INSERT OR IGNORE INTO loan_deductions (loan_id, run_id, period_year, period_month, amount)
     VALUES (?, ?, ?, ?, ?)`,
    [loanId, runId, year, month, amount],
  );
}

/**
 * Applies one month's installment when a payroll run is approved: the balance goes
 * down, the loan settles at zero, and the employee is told. Idempotent, because a
 * run can be approved only once but a retry must not charge twice.
 */
export function applyLoanDeductions(db, runRow) {
  const pending = all(
    db,
    `SELECT d.*, (SELECT json_extract(p.adjustments_json, '$.loan.due') FROM payroll_lines p JOIN loans l ON l.id = d.loan_id
                  WHERE p.run_id = d.run_id AND p.employee_id = l.employee_id) AS due
     FROM loan_deductions d WHERE d.run_id = ? AND d.applied_at IS NULL`,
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
    const settled = status === 'settled';
    // The pay did not cover it: what was due, what was taken, and that the rest is still his to pay.
    const short = { ar: shortText(deduction), en: shortText(deduction, 'en') };
    notifyEmployee(db, loan.employee_id, {
      type: 'loan_installment',
      titleAr: !short.ar ? 'تم خصم قسط السلفة' : deduction.amount > 0 ? 'اتخصم جزء من قسط السلفة' : 'قسط السلفة ما اتخصمش الشهر ده',
      titleEn: !short.en ? 'Your loan installment was deducted' : deduction.amount > 0 ? 'Part of your loan instalment was deducted' : 'Your loan instalment was not deducted this month',
      bodyAr: short.ar
        ? `${short.ar} لآخر الجدول، عشان مرتب الشهر ماغطاهوش. الباقي من السلفة ${remaining} جنيه.`
        : settled
          ? `اتخصم ${deduction.amount} جنيه، والسلفة اتقفلت خلاص.`
          : `اتخصم ${deduction.amount} جنيه من مرتب الشهر، والباقي ${remaining} جنيه.`,
      bodyEn: short.en
        ? `${short.en} to the end of the table, because the month's pay did not cover it. ${remaining} EGP of the loan is left.`
        : settled
          ? `${deduction.amount} EGP was deducted and the loan is settled.`
          : `${deduction.amount} EGP was deducted; ${remaining} EGP remains.`,
      link: '#/loans',
    });
  }
  return pending.length;
}

/**
 * What a payslip says about the loan its month took from: the whole, which instalment,
 * and what is left. It is kept with the line, so a payslip goes on saying what was true
 * in its month whatever happens to the loan afterwards.
 */
export function loanOnPayslip(db, runId, employeeId) {
  const row = get(
    db,
    `SELECT d.loan_id, d.amount, d.period_year, d.period_month, d.applied_at, l.amount AS total, l.months,
            (SELECT json_extract(p.adjustments_json, '$.loan') FROM payroll_lines p WHERE p.run_id = d.run_id AND p.employee_id = l.employee_id) AS kept
     FROM loan_deductions d JOIN loans l ON l.id = d.loan_id
     WHERE d.run_id = ? AND l.employee_id = ? ORDER BY d.id LIMIT 1`,
    [Number(runId || 0), Number(employeeId || 0)],
  );
  if (!row) return null;
  if (row.kept) return JSON.parse(row.kept);
  // A month approved before the line kept it.
  const until = get(
    db,
    `SELECT COUNT(*) AS count, SUM(amount) AS paid FROM loan_deductions
     WHERE loan_id = ? AND (period_year < ? OR (period_year = ? AND period_month <= ?))`,
    [row.loan_id, row.period_year, row.period_year, row.period_month],
  );
  const at = row.applied_at || new Date().toISOString();
  const byHand = get(
    db,
    'SELECT COALESCE(SUM(amount), 0) AS paid FROM loan_payments WHERE loan_id = ? AND created_at <= ? AND (voided_at IS NULL OR voided_at > ?)',
    [row.loan_id, at, at],
  ).paid;
  return {
    total: money(row.total),
    number: Number(until.count),
    months: Math.max(Number(row.months), Number(until.count)),
    amount: money(row.amount),
    left: Math.max(0, money(row.total - until.paid - byHand)),
  };
}
