/**
 * Public holidays.
 *
 * A holiday is a date the company closes: nobody is absent on it and it must not
 * reach payroll as an absence (an absence costs three shifts). The calendar is
 * the owner's to edit; the fixed-date national holidays ship with it, and the
 * religious ones are added by hand because they follow the moon.
 */
import { all, get, run } from '../db.js';
import { badRequest, conflict, notFound } from '../http.js';
import { requirePerm } from './core.js';
import { isRealDate } from '../time.js';

/** The Egyptian fixed-date national holidays. Certain dates, no moon involved. */
export const FIXED_HOLIDAYS = [
  { date: '01-07', nameAr: 'عيد الميلاد المجيد', nameEn: 'Coptic Christmas' },
  { date: '01-25', nameAr: 'عيد الشرطة', nameEn: 'Police Day' },
  { date: '04-25', nameAr: 'عيد تحرير سيناء', nameEn: 'Sinai Liberation Day' },
  { date: '05-01', nameAr: 'عيد العمال', nameEn: 'Labour Day' },
  { date: '06-30', nameAr: 'ثورة ٣٠ يونيو', nameEn: 'June 30 Revolution' },
  { date: '07-23', nameAr: 'ثورة ٢٣ يوليو', nameEn: 'July 23 Revolution' },
  { date: '10-06', nameAr: 'عيد القوات المسلحة', nameEn: 'Armed Forces Day' },
];

/** The dates in a range, as a Set, for anything that counts days. */
export function holidayDatesBetween(db, from, to) {
  const rows = all(
    db,
    'SELECT holiday_date FROM holidays WHERE holiday_date BETWEEN ? AND ?',
    [from, to],
  );
  return new Set(rows.map((row) => row.holiday_date));
}

export function isHoliday(db, date) {
  return Boolean(get(db, 'SELECT id FROM holidays WHERE holiday_date = ?', [date]));
}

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

export function registerHolidayRoutes(router) {
  router.get('/api/holidays', (ctx) => {
    const year = Number(ctx.query.get('year')) || null;
    const items = all(
      ctx.db,
      `SELECT id, name_ar, name_en, holiday_date, is_recurring
       FROM holidays ${year ? 'WHERE holiday_date LIKE ?' : ''}
       ORDER BY holiday_date`,
      year ? [`${year}-%`] : [],
    ).map((row) => ({
      id: row.id,
      nameAr: row.name_ar,
      nameEn: row.name_en,
      date: row.holiday_date,
      isRecurring: Boolean(row.is_recurring),
    }));
    return { items, count: items.length };
  });

  router.post('/api/holidays', async (ctx) => {
    requirePerm(ctx.user, 'holidays.manage');
    const body = await ctx.body();
    const date = String(body.date || body.holiday_date || '').trim();
    const nameAr = String(body.name_ar || '').trim();
    const nameEn = String(body.name_en || nameAr).trim();
    if (!isRealDate(date)) throw badRequest('التاريخ لازم يكون بصيغة YYYY-MM-DD', { field: 'date' });
    if (!nameAr) throw badRequest('اسم العيد مطلوب', { field: 'name_ar' });
    const existing = get(ctx.db, 'SELECT id FROM holidays WHERE holiday_date = ?', [date]);
    if (existing) throw conflict('التاريخ ده مسجل عيد بالفعل', { field: 'date' });
    const inserted = run(
      ctx.db,
      'INSERT INTO holidays (company_id, name_ar, name_en, holiday_date, is_recurring) VALUES (?, ?, ?, ?, ?)',
      [ctx.user.companyId, nameAr, nameEn, date, body.is_recurring ? 1 : 0],
    );
    logHoliday(ctx, 'holiday.create', inserted.lastInsertRowid, {
      after: { name_ar: nameAr, name_en: nameEn, holiday_date: date, is_recurring: Boolean(body.is_recurring) },
      reason: body.reason ? String(body.reason).slice(0, 300) : null,
    });
    return {
      holiday: { id: inserted.lastInsertRowid, nameAr, nameEn, date, isRecurring: Boolean(body.is_recurring) },
    };
  });

  router.delete('/api/holidays/:id', (ctx) => {
    requirePerm(ctx.user, 'holidays.manage');
    const row = get(ctx.db, 'SELECT * FROM holidays WHERE id = ?', [Number(ctx.params.id)]);
    if (!row) throw notFound('العيد غير موجود');
    run(ctx.db, 'DELETE FROM holidays WHERE id = ?', [row.id]);
    logHoliday(ctx, 'holiday.delete', row.id, {
      before: {
        name_ar: row.name_ar,
        name_en: row.name_en,
        holiday_date: row.holiday_date,
        is_recurring: Boolean(row.is_recurring),
      },
      reason: ctx.query?.get?.('reason') || null,
    });
    return { ok: true, deleted: row.holiday_date };
  });

  /** Add every fixed national holiday of a year that is not in the calendar yet. */
  router.post('/api/holidays/seed-year', async (ctx) => {
    requirePerm(ctx.user, 'holidays.manage');
    const body = await ctx.body().catch(() => ({}));
    const year = Number(body.year) || new Date().getFullYear();
    if (!Number.isInteger(year) || year < 1000 || year > 9999) {
      throw badRequest('year must be a real calendar year');
    }
    let added = 0;
    for (const holiday of FIXED_HOLIDAYS) {
      const date = `${year}-${holiday.date}`;
      const existing = get(ctx.db, 'SELECT id FROM holidays WHERE holiday_date = ?', [date]);
      if (existing) continue;
      run(
        ctx.db,
        'INSERT INTO holidays (company_id, name_ar, name_en, holiday_date, is_recurring) VALUES (?, ?, ?, ?, 1)',
        [ctx.user.companyId, holiday.nameAr, holiday.nameEn, date],
      );
      added += 1;
    }
    if (added > 0) {
      // The dates this press wrote, so the log says exactly what appeared.
      logHoliday(ctx, 'holiday.seed', year, {
        after: {
          year,
          added,
          dates: FIXED_HOLIDAYS.map((holiday) => `${year}-${holiday.date}`),
        },
      });
    }
    return { ok: true, year, added };
  });
}
