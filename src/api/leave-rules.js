/**
 * Leave days without a deduction, read and changed on a screen: how many days a
 * week or a month cost nothing, and what the days above that come off. HR, the
 * owner and the system manager change them (`leave_days.manage`). Days only: no
 * amount of money is read or answered here.
 */
import { all, get, run, setSetting, transaction } from '../db.js';
import { badRequest, notFound } from '../http.js';
import { freeLeaveDays, leaveRules } from '../services/leave-rules.js';
import { notRepresentative } from '../services/representatives.js';
import { requirePerm } from './core.js';

/** No period is longer than a month. */
const MOST_DAYS = 31;

function daysFrom(value, field) {
  const days = value === '' || value == null ? NaN : Number(value);
  if (!Number.isInteger(days) || days < 0 || days > MOST_DAYS) {
    throw badRequest(`عدد الأيام رقم صحيح من ٠ لـ ${MOST_DAYS}`, { field });
  }
  return days;
}

function audit(ctx, action, entityType, entityId, before, after) {
  run(
    ctx.db,
    `INSERT INTO audit_logs (company_id, actor_user_id, action, entity_type, entity_id, before_json, after_json, ip)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [ctx.user.companyId, ctx.user.id, action, entityType, entityId, JSON.stringify(before), JSON.stringify(after), ctx.ip || null],
  );
}

const PERSON = `SELECT e.id, e.employee_code, e.first_name_ar, e.last_name_ar, e.first_name_en, e.last_name_en, e.free_leave_days,
         d.name_ar AS department_ar, d.name_en AS department_en, d.is_chemists
  FROM employees e JOIN departments d ON d.id = e.department_id WHERE e.archived_at IS NULL AND ${notRepresentative()}`;

const shapePerson = (row) => ({
  id: row.id,
  code: row.employee_code,
  nameAr: `${row.first_name_ar} ${row.last_name_ar}`,
  nameEn: `${row.first_name_en} ${row.last_name_en}`,
  departmentAr: row.department_ar,
  departmentEn: row.department_en,
  isChemist: Number(row.is_chemists) === 1,
  days: row.free_leave_days == null ? null : Number(row.free_leave_days),
});

export function registerLeaveRuleRoutes(router) {
  router.get('/api/leave-rules', (ctx) => {
    requirePerm(ctx.user, 'leave_days.manage');
    return {
      rules: leaveRules(ctx.db),
      // Whose people follow the chemists' number, for a form that has no person yet.
      chemistDepartments: all(ctx.db, 'SELECT id FROM departments WHERE is_chemists = 1 ORDER BY id').map((row) => row.id),
      people: all(ctx.db, `${PERSON} ORDER BY e.first_name_ar, e.id`).map(shapePerson),
    };
  });

  router.put('/api/leave-rules', async (ctx) => {
    requirePerm(ctx.user, 'leave_days.manage');
    const body = await ctx.body();
    const before = leaveRules(ctx.db);
    if (!['week', 'month'].includes(body.period)) throw badRequest('اختار الأسبوع أو الشهر', { field: 'period' });
    if (!['balance', 'pay'].includes(body.excessFrom)) throw badRequest('اختار الرصيد أو المرتب', { field: 'excessFrom' });
    const after = {
      period: body.period,
      chemistDays: daysFrom(body.chemistDays, 'chemistDays'),
      otherDays: daysFrom(body.otherDays, 'otherDays'),
      excessFrom: body.excessFrom,
    };
    if (JSON.stringify(before) === JSON.stringify(after)) return { rules: after, changed: false };
    transaction(ctx.db, () => {
      setSetting(ctx.db, 'leave.free_period', after.period, ctx.user.id);
      setSetting(ctx.db, 'leave.free_days_chemist', after.chemistDays, ctx.user.id);
      setSetting(ctx.db, 'leave.free_days_other', after.otherDays, ctx.user.id);
      setSetting(ctx.db, 'leave.excess_from', after.excessFrom, ctx.user.id);
      audit(ctx, 'leave.rules.update', 'setting', 'leave.rules', before, after);
    });
    return { rules: after, changed: true };
  });

  /** One person's own number. Empty: he follows his kind again. */
  router.put('/api/leave-rules/people/:id', async (ctx) => {
    requirePerm(ctx.user, 'leave_days.manage');
    const person = get(ctx.db, `${PERSON} AND e.id = ?`, [Number(ctx.params.id)]);
    if (!person) throw notFound('الموظف مش موجود');
    const body = await ctx.body();
    const days = body.days === null || body.days === '' ? null : daysFrom(body.days, 'days');
    const before = person.free_leave_days == null ? null : Number(person.free_leave_days);
    if (before !== days) {
      run(ctx.db, 'UPDATE employees SET free_leave_days = ? WHERE id = ?', [days, person.id]);
      audit(ctx, 'leave.rules.person', 'employee', String(person.id), { freeLeaveDays: before }, { freeLeaveDays: days });
    }
    return { person: shapePerson({ ...person, free_leave_days: days }), counts: freeLeaveDays(ctx.db, person.id) };
  });
}
