import { all, get, run, getSetting, transaction } from '../db.js';
import { badRequest, conflict, forbidden, notFound } from '../http.js';
import { requirePerm } from './core.js';
import { can } from '../auth.js';
import { LEAVE_TYPES } from '../leave-types.js';
import { nameSeat } from '../services/positions.js';

/**
 * Shifts: the working periods the lab runs. Each shift has the manager of its
 * chemists: one name, kept on the shift, for every department managed by shift.
 */
/** The chemists' manager of a shift, written through the one place every screen reads. */
function requireManagerChoice(ctx) {
  if (!can(ctx.user, 'positions.manage')) throw forbidden('مين يبقى مدير بيحدده صاحب العمل أو مدير النظام');
}
function nameShiftManager(ctx, shiftId, employeeId) {
  requireManagerChoice(ctx);
  nameSeat(ctx, { scope: 'shift', departmentId: null, shiftId }, employeeId || null);
}

export function registerShiftRoutes(router) {
  router.get('/api/shifts', (ctx) => {
    const includeInactive = ctx.query.get('include_inactive') === '1';
    const rows = all(
      ctx.db,
      `SELECT s.*,
              m.employee_code AS manager_code,
              m.first_name_ar AS manager_first_ar, m.last_name_ar AS manager_last_ar,
              m.first_name_en AS manager_first_en, m.last_name_en AS manager_last_en,
              (SELECT COUNT(DISTINCT e.id) FROM employee_shifts es
                JOIN employees e ON e.id = es.employee_id JOIN departments d ON d.id = e.department_id
                WHERE es.shift_id = s.id AND d.manager_scope = 'shift' AND e.archived_at IS NULL
                  AND e.employment_status <> 'terminated') AS chemist_count,
              (SELECT COUNT(DISTINCT e.id) FROM employee_shifts es
                JOIN employees e ON e.id = es.employee_id
                WHERE es.shift_id = s.id AND e.archived_at IS NULL
                  AND e.employment_status <> 'terminated') AS employee_count
       FROM shifts s
       LEFT JOIN employees m ON m.id = s.manager_employee_id
       ${includeInactive ? '' : 'WHERE s.is_active = 1'}
       ORDER BY s.start_time, s.id`,
    );
    return {
      items: rows.map((row) => ({
        id: row.id,
        code: row.code,
        nameAr: row.name_ar,
        nameEn: row.name_en,
        startTime: row.start_time,
        endTime: row.end_time,
        breakMinutes: row.break_minutes,
        graceMinutes: row.grace_minutes,
        isActive: Boolean(row.is_active),
        chemistCount: Number(row.chemist_count || 0),
        employeeCount: Number(row.employee_count || 0),
        managerEmployeeId: row.manager_employee_id,
        manager: row.manager_employee_id
          ? {
              id: row.manager_employee_id,
              code: row.manager_code,
              nameAr: `${row.manager_first_ar} ${row.manager_last_ar}`,
              nameEn: `${row.manager_first_en} ${row.manager_last_en}`,
            }
          : null,
      })),
    };
  });

  router.post('/api/shifts', async (ctx) => {
    requirePerm(ctx.user, 'shifts.manage');
    const body = await ctx.body();
    const nameAr = String(body.name_ar || '').trim();
    const nameEn = String(body.name_en || '').trim() || nameAr;
    if (!nameAr) throw badRequest('اسم الشيفت مطلوب', { field: 'name_ar' });
    if (!/^\d{2}:\d{2}$/.test(String(body.start_time || '')) || !/^\d{2}:\d{2}$/.test(String(body.end_time || ''))) {
      throw badRequest('وقت البداية والنهاية مطلوبان (HH:MM)', { field: 'start_time' });
    }
    const code = String(body.code || '').trim().toUpperCase() || nextShiftCode(ctx.db);
    if (get(ctx.db, 'SELECT id FROM shifts WHERE code = ?', [code])) {
      throw conflict('كود الشيفت مستخدم بالفعل', { field: 'code' });
    }
    const managerId = body.manager_employee_id || null;
    if (managerId) requireManagerChoice(ctx);
    return transaction(ctx.db, () => {
    const inserted = run(
      ctx.db,
      `INSERT INTO shifts (company_id, code, name_ar, name_en, start_time, end_time, break_minutes,
                           grace_minutes)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        ctx.user.companyId,
        code,
        nameAr,
        nameEn,
        String(body.start_time),
        String(body.end_time),
        Number(body.break_minutes ?? 60),
        Number(body.grace_minutes ?? 10),
      ],
    );
    audit(ctx, 'shift.create', inserted.lastInsertRowid, { code, nameAr });
    if (managerId) nameShiftManager(ctx, inserted.lastInsertRowid, managerId);
    // A brand new shift starts with the company's entitlement, written down so
    // the settings screen can show and change it before anyone is assigned.
    const year = new Date().getFullYear();
    for (const type of all(ctx.db, 'SELECT id, key FROM leave_types WHERE is_active = 1')) {
      const definition = LEAVE_TYPES.find((candidate) => candidate.key === type.key);
      if (definition && definition.capped === false) continue;
      const entitled = definition
        ? Number(getSetting(ctx.db, definition.entitlementSetting, definition.defaultEntitlement))
        : 0;
      run(
        ctx.db,
        `INSERT OR IGNORE INTO shift_leave_entitlements (shift_id, leave_type_id, year, entitled_days)
         VALUES (?, ?, ?, ?)`,
        [inserted.lastInsertRowid, type.id, year, entitled],
      );
    }
    return { id: inserted.lastInsertRowid, code };
    });
  });

  router.patch('/api/shifts/:id', async (ctx) => {
    const id = Number(ctx.params.id);
    const shift = get(ctx.db, 'SELECT * FROM shifts WHERE id = ?', [id]);
    if (!shift) throw notFound('الشيفت غير موجود');
    const body = await ctx.body();
    const { manager_employee_id: managerId, ...rest } = body;
    if (managerId === undefined || Object.keys(rest).length) requirePerm(ctx.user, 'shifts.manage');
    const changes = {};
    if (body.name_ar != null) {
      const nameAr = String(body.name_ar).trim();
      if (!nameAr) throw badRequest('اسم الشيفت مطلوب', { field: 'name_ar' });
      changes.name_ar = nameAr;
    }
    if (body.name_en != null) changes.name_en = String(body.name_en).trim() || changes.name_ar || shift.name_ar;
    for (const field of ['start_time', 'end_time']) {
      if (body[field] != null) {
        if (!/^\d{2}:\d{2}$/.test(String(body[field]))) {
          throw badRequest('الوقت يجب أن يكون HH:MM', { field });
        }
        changes[field] = String(body[field]);
      }
    }
    // The grace and the break are part of the shift's own terms, so the owner
    // can change them here instead of asking for a new shift.
    for (const [field, max] of [['grace_minutes', 120], ['break_minutes', 240]]) {
      if (body[field] == null) continue;
      const value = Number(body[field]);
      if (!Number.isInteger(value) || value < 0 || value > max) {
        throw badRequest(`القيمة يجب أن تكون رقمًا بين 0 و${max}`, { field });
      }
      changes[field] = value;
    }
    if (body.is_active !== undefined) changes.is_active = body.is_active ? 1 : 0;
    // Closing a shift takes its manager's place away, so it is for whoever chooses
    // managers. The place is emptied: opening the shift again brings nobody back.
    const empties = changes.is_active === 0 && Boolean(shift.manager_employee_id);
    if (empties || managerId !== undefined) requireManagerChoice(ctx);

    const columns = Object.keys(changes);
    transaction(ctx.db, () => {
      if (empties) nameShiftManager(ctx, id, null);
      else if (managerId !== undefined) nameShiftManager(ctx, id, managerId);
      if (!columns.length) return;
      run(
        ctx.db,
        `UPDATE shifts SET ${columns.map((column) => `${column} = ?`).join(', ')} WHERE id = ?`,
        [...columns.map((column) => changes[column]), id],
      );
      audit(ctx, 'shift.update', id, changes);
    });
    return { ok: true, id, changes, ...(columns.length || managerId !== undefined ? {} : { unchanged: true }) };
  });
}

function nextShiftCode(db) {
  const rows = all(db, "SELECT code FROM shifts WHERE code LIKE 'SH-%'");
  let max = 0;
  for (const row of rows) {
    const number = Number(String(row.code).replace(/^SH-/, ''));
    if (Number.isFinite(number) && number > max) max = number;
  }
  return `SH-${String(max + 1).padStart(3, '0')}`;
}

function audit(ctx, action, shiftId, after) {
  run(
    ctx.db,
    `INSERT INTO audit_logs (company_id, actor_user_id, action, entity_type, entity_id, after_json, ip)
     VALUES (?, ?, ?, 'shift', ?, ?, ?)`,
    [ctx.user.companyId, ctx.user.id, action, String(shiftId), JSON.stringify(after), ctx.ip || null],
  );
}
