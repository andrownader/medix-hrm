/**
 * Public holidays.
 *
 * A holiday is a paid day for the people it belongs to: nobody is absent on it, and it
 * must not reach payroll as an absence (an absence costs three shifts). Everybody signed
 * in reads the calendar; `holidays.manage` changes it. The days themselves, with where
 * they come from, are in holiday-calendar.js.
 */
import { all, get, run, transaction } from '../db.js';
import { badRequest, conflict, notFound } from '../http.js';
import { can } from '../auth.js';
import { requirePerm } from './core.js';
import { rebuildDraft } from './payroll.js';
import { FIRST_YEAR, LAST_YEAR } from '../holiday-calendar.js';
import { HOLIDAY_SCOPES, normalizeReligion } from '../holiday-scope.js';
import { addHoliday, holidaysBetween, shapeHoliday, withoutReligion, yearPlan } from '../services/holidays.js';
import { changeHolidays, tryOut } from '../services/leave-rework.js';
import { addDays, daysBetween, eachDate, isRealDate } from '../time.js';

/** The longest holiday that is added in one go. */
const MAX_DAYS = 10;
const WHOSE = { all: 'للكل', muslim: 'للمسلمين', christian: 'للمسيحيين' };

/** One log line per change to the calendar: who, what, and the value before it. */
function logHoliday(ctx, action, id, { before = null, after = null, reason = null } = {}) {
  run(
    ctx.db,
    `INSERT INTO audit_logs (company_id, actor_user_id, action, entity_type, entity_id, before_json, after_json, ip)
     VALUES (?, ?, ?, 'holiday', ?, ?, ?, ?)`,
    [
      ctx.user.companyId,
      ctx.user.id,
      action,
      String(id),
      before ? JSON.stringify(before) : null,
      JSON.stringify(reason ? { ...(after || {}), reason } : after || {}),
      ctx.ip || null,
    ],
  );
}

const facts = (holiday) => ({
  name_ar: holiday.nameAr,
  name_en: holiday.nameEn,
  holiday_date: holiday.date,
  is_recurring: holiday.isRecurring,
  scope: holiday.scope,
  is_expected: holiday.isExpected,
});

/** What a form sent about one holiday. Each field is checked only when it was sent. */
function readHoliday(body) {
  const ask = {};
  if (body.date !== undefined || body.holiday_date !== undefined) {
    ask.date = String(body.date || body.holiday_date || '').trim();
    if (!isRealDate(ask.date)) throw badRequest('التاريخ لازم يكون بصيغة YYYY-MM-DD', { field: 'date' });
  }
  if (body.name_ar !== undefined) {
    ask.nameAr = String(body.name_ar || '').trim().slice(0, 120);
    if (!ask.nameAr) throw badRequest('اسم العيد مطلوب', { field: 'name_ar' });
  }
  if (body.name_en !== undefined) ask.nameEn = String(body.name_en || '').trim().slice(0, 120) || ask.nameAr;
  if (body.scope !== undefined) {
    ask.scope = String(body.scope || '').trim();
    if (!HOLIDAY_SCOPES.includes(ask.scope)) {
      throw badRequest('نطاق العيد لازم يكون للكل أو للمسلمين أو للمسيحيين', { field: 'scope' });
    }
  }
  if (body.is_expected !== undefined) ask.isExpected = Boolean(body.is_expected);
  return ask;
}

/** One group has a date off once. Two groups may share it. */
function refuseTaken(db, date, scope, exceptIds = []) {
  const row = all(db, 'SELECT * FROM holidays WHERE holiday_date = ? AND scope = ?', [date, scope]).find((item) => !exceptIds.includes(item.id));
  if (row) {
    throw conflict(`يوم ${date} مسجل عطلة ${WHOSE[scope]} بالفعل: ${row.name_ar}`, { field: 'date', date, holidayId: row.id });
  }
}

/** The expected days in a row that one of them belongs to: a feast is confirmed and moved as one. */
function feastOf(db, row) {
  if (!row.is_expected) return [row];
  const beside = (date) => get(db, 'SELECT * FROM holidays WHERE holiday_date = ? AND scope = ? AND is_expected = 1', [date, row.scope]);
  const days = [row];
  for (let day = beside(addDays(row.holiday_date, -1)); day; day = beside(addDays(day.holiday_date, -1))) days.unshift(day);
  for (let day = beside(addDays(row.holiday_date, 1)); day; day = beside(addDays(day.holiday_date, 1))) days.push(day);
  return days;
}

/** A month still being prepared is priced again when one of its days changes. An approved one is history. */
export function repriceDrafts(ctx, dates) {
  for (const month of new Set(dates.map((date) => date.slice(0, 7)))) {
    const runRow = get(ctx.db, "SELECT * FROM payroll_runs WHERE company_id = ? AND period_year = ? AND period_month = ? AND status = 'draft'", [
      ctx.user.companyId, Number(month.slice(0, 4)), Number(month.slice(5)),
    ]);
    if (runRow) rebuildDraft(ctx.db, runRow);
  }
}

function yearOf(value) {
  const year = Number(value);
  if (!Number.isInteger(year) || year < FIRST_YEAR || year > LAST_YEAR) {
    throw badRequest(`السنة لازم تكون من ${FIRST_YEAR} إلى ${LAST_YEAR}`, { field: 'year' });
  }
  return year;
}

export function registerHolidayRoutes(router) {
  /** The calendar, and which of its days are the reader's own. */
  router.get('/api/holidays', (ctx) => {
    const year = Number(ctx.query.get('year')) || null;
    const items = year ? holidaysBetween(ctx.db, `${year}-01-01`, `${year}-12-31`) : holidaysBetween(ctx.db, '0000', '9999');
    const own = ctx.user.employeeId ? get(ctx.db, 'SELECT religion FROM employees WHERE id = ?', [ctx.user.employeeId]) : null;
    const canManage = can(ctx.user, 'holidays.manage');
    return {
      items,
      count: items.length,
      canManage,
      // Null for an account with no employee file: no day is his or not his.
      me: own ? { religion: normalizeReligion(own.religion) } : null,
      ...(canManage && can(ctx.user, 'employees.view_personal') ? { withoutReligion: withoutReligion(ctx.db).length } : {}),
    };
  });

  /** People whose card does not say which feasts are theirs. */
  router.get('/api/holidays/without-religion', (ctx) => {
    requirePerm(ctx.user, 'holidays.manage');
    requirePerm(ctx.user, 'employees.view_personal');
    const items = withoutReligion(ctx.db);
    return { items, count: items.length };
  });

  /** The year as the law has it, beside what the calendar holds: read before «املأ السنة». */
  router.get('/api/holidays/plan', (ctx) => {
    requirePerm(ctx.user, 'holidays.manage');
    return yearPlan(ctx.db, yearOf(ctx.query.get('year')));
  });

  /**
   * What a change would touch, before it is saved: how many people, whose leave is worked
   * out again, and whose month was already paid. It is carried out and taken back, so the
   * numbers are the real ones. `action` is add, edit, delete or fill; the rest as sent there.
   */
  router.post('/api/holidays/preview', async (ctx) => {
    requirePerm(ctx.user, 'holidays.manage');
    const body = await ctx.body();
    const plan = {
      add: () => adding(ctx, { ...body, name_ar: String(body.name_ar || '').trim() || '-' }),
      edit: () => editing(ctx, body.id, body),
      delete: () => deleting(ctx, body.id),
      fill: () => filling(ctx, body),
    }[body.action];
    if (!plan) throw badRequest('action must be add, edit, delete or fill');
    return tryOut(ctx.db, () => changeHolidays(ctx, plan())).touched;
  });

  /** One day, or several in a row with `to`. */
  router.post('/api/holidays', async (ctx) => {
    requirePerm(ctx.user, 'holidays.manage');
    return carryOut(ctx, adding(ctx, await ctx.body()));
  });

  /** The name, the date, whose it is, and whether the date is sure. `together` does it to the whole feast. */
  router.patch('/api/holidays/:id', async (ctx) => {
    requirePerm(ctx.user, 'holidays.manage');
    return carryOut(ctx, editing(ctx, ctx.params.id, await ctx.body()));
  });

  router.delete('/api/holidays/:id', (ctx) => {
    requirePerm(ctx.user, 'holidays.manage');
    return carryOut(ctx, deleting(ctx, ctx.params.id));
  });

  /**
   * «املأ السنة»: the lines the person left ticked in the preview, with the dates he put.
   * With no lines it adds everything the year is missing. What is there is never touched.
   */
  router.post('/api/holidays/seed-year', async (ctx) => {
    requirePerm(ctx.user, 'holidays.manage');
    return carryOut(ctx, filling(ctx, await ctx.body()));
  });
}

/* -------------------------------- the changes ------------------------------- */
/* Each answers the dates it touches, why, and the writing itself, for `carryOut` or a try. */

function carryOut(ctx, plan) {
  return transaction(ctx.db, () => {
    const { answer, touched, payDates } = changeHolidays(ctx, plan);
    repriceDrafts(ctx, payDates);
    return { ...answer, touched };
  });
}

function adding(ctx, body) {
  const ask = readHoliday({ date: '', name_ar: '', scope: 'all', ...body, ...(body.holiday_date ? { date: body.holiday_date } : {}) });
  const until = body.to ? String(body.to).trim() : ask.date;
  if (!isRealDate(until) || until < ask.date) throw badRequest('آخر يوم لازم يكون بعد أول يوم', { field: 'to' });
  const dates = [...eachDate(ask.date, until)];
  if (dates.length > MAX_DAYS) throw badRequest(`أقصى عدد أيام في المرة الواحدة ${MAX_DAYS}`, { field: 'to' });
  return {
    dates,
    why: { ar: `عطلة جديدة: ${ask.nameAr}`, en: `New holiday: ${ask.nameEn || ask.nameAr}` },
    write: () => {
      const added = dates.map((date) => {
        refuseTaken(ctx.db, date, ask.scope);
        const holiday = addHoliday(ctx.db, ctx.user.companyId, { ...ask, date, isRecurring: Boolean(body.is_recurring) });
        logHoliday(ctx, 'holiday.create', holiday.id, { after: facts(holiday), reason: body.reason ? String(body.reason).slice(0, 300) : null });
        return holiday;
      });
      return { holiday: added[0], items: added };
    },
  };
}

function rowOf(ctx, id) {
  const row = get(ctx.db, 'SELECT * FROM holidays WHERE id = ?', [Number(id)]);
  if (!row) throw notFound('العيد غير موجود');
  return row;
}

function editing(ctx, id, body) {
  const row = rowOf(ctx, id);
  const ask = readHoliday(body);
  if (!Object.keys(ask).length) throw badRequest('مفيش حاجة اتغيرت');
  const rows = body.together ? feastOf(ctx.db, row) : [row];
  const ids = rows.map((item) => item.id);
  const moved = ask.date ? daysBetween(row.holiday_date, ask.date) : 0;
  const reason = body.reason ? String(body.reason).slice(0, 300) : null;
  const changed = rows.map((item) => {
    const before = shapeHoliday(item);
    const named = item.id === row.id ? { nameAr: ask.nameAr ?? before.nameAr, nameEn: ask.nameEn ?? before.nameEn } : {};
    return {
      before,
      after: { ...before, ...named, date: addDays(before.date, moved), scope: ask.scope ?? before.scope, isExpected: ask.isExpected ?? before.isExpected },
    };
  });
  return {
    dates: changed.flatMap(({ before, after }) => [before.date, after.date]),
    why: { ar: `عطلة اتغيّرت: ${ask.nameAr ?? row.name_ar}`, en: `Holiday changed: ${ask.nameEn ?? row.name_en}` },
    write: () => {
      for (const { after } of changed) refuseTaken(ctx.db, after.date, after.scope, ids);
      for (const { before, after } of changed) {
        const was = facts(before);
        const is = facts(after);
        const keys = Object.keys(is).filter((key) => is[key] !== was[key]);
        if (!keys.length) continue;
        run(ctx.db, 'UPDATE holidays SET name_ar = ?, name_en = ?, holiday_date = ?, scope = ?, is_expected = ? WHERE id = ?', [
          after.nameAr, after.nameEn, after.date, after.scope, after.isExpected ? 1 : 0, after.id,
        ]);
        const action = keys.join() === 'scope' ? 'holiday.scope' : keys.join() === 'is_expected' && !after.isExpected ? 'holiday.confirm' : 'holiday.update';
        logHoliday(ctx, action, after.id, { before: was, after: is, reason });
      }
      const items = changed.map(({ after }) => after);
      return { holiday: items.find((item) => item.id === row.id), items };
    },
  };
}

function deleting(ctx, id) {
  const row = rowOf(ctx, id);
  return {
    dates: [row.holiday_date],
    why: { ar: `عطلة اتشالت: ${row.name_ar}`, en: `Holiday deleted: ${row.name_en}` },
    write: () => {
      run(ctx.db, 'DELETE FROM holidays WHERE id = ?', [row.id]);
      logHoliday(ctx, 'holiday.delete', row.id, { before: facts(shapeHoliday(row)), reason: ctx.query?.get?.('reason') || null });
      return { ok: true, deleted: row.holiday_date };
    },
  };
}

function filling(ctx, body) {
  const year = yearOf(body.year ?? new Date().getFullYear());
  const missing = () =>
    yearPlan(ctx.db, year)
      .days.filter((day) => !day.held && !day.apart)
      .map((day) => ({ ...day, isExpected: Boolean(day.expected) }));
  const days = Array.isArray(body.days)
    ? body.days.map((day) => ({ isExpected: false, ...readHoliday({ date: '', name_ar: '', name_en: '', scope: '', ...day }) }))
    : missing();
  if (days.length > 60) throw badRequest('عدد الأيام كبير');
  const outside = days.find((day) => !day.date.startsWith(`${year}-`));
  if (outside) throw badRequest(`${outside.nameAr}: التاريخ لازم يكون في سنة ${year}`, { field: 'date', date: outside.date });
  return {
    dates: days.length ? days.map((day) => day.date) : [`${year}-01-01`],
    why: { ar: `عطلات سنة ${year} اتضافت`, en: `The holidays of ${year} were added` },
    write: () => {
      const added = days.map((day) => {
        refuseTaken(ctx.db, day.date, day.scope);
        return addHoliday(ctx.db, ctx.user.companyId, day);
      });
      // The dates this press wrote, so the log says exactly what appeared.
      if (added.length) logHoliday(ctx, 'holiday.seed', year, { after: { year, added: added.length, dates: added.map((day) => `${day.date} ${day.nameAr}`) } });
      return { ok: true, year, added: added.length, items: added };
    },
  };
}
