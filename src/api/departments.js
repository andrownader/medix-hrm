import { all, get, run } from '../db.js';
import { badRequest, conflict, notFound } from '../http.js';
import { requirePerm } from './core.js';

/**
 * Departments: the company's own organisational units.
 *
 * A department stands alone. `branch_id` is an optional parent, so the same
 * screen keeps working whether the owner decides departments sit under branches
 * or not; nothing here requires a branch to exist.
 *
 * Nothing is deleted. A department is archived, which hides it from the pickers
 * and keeps every employee, request and report that ever pointed at it.
 */
/**
 * Starter suggestions for a clinical laboratory: the usual operating units.
 * These are suggestions only. Nothing is created from this list until the owner
 * presses add, so no one mistakes them for the lab's real units.
 */
export const UNIT_SUGGESTIONS = [
  { nameAr: 'مزارع', nameEn: 'Culture' },
  { nameAr: 'PCR', nameEn: 'PCR' },
  { nameAr: 'كيمياء', nameEn: 'Chemistry' },
  { nameAr: 'هيماتولوجي', nameEn: 'Haematology' },
  { nameAr: 'مناعة', nameEn: 'Immunology' },
  { nameAr: 'هرمونات', nameEn: 'Hormones' },
  { nameAr: 'سحب عينات', nameEn: 'Sample collection' },
  { nameAr: 'إداريين', nameEn: 'Administration' },
  { nameAr: 'حسابات', nameEn: 'Accounts' },
];

export function registerDepartmentRoutes(router) {
  /** Starter suggestions, flagged when a unit with that name already exists. */
  router.get('/api/departments/suggestions', (ctx) => {
    requirePerm(ctx.user, 'org.manage');
    const existing = new Set(
      all(ctx.db, 'SELECT name_ar, name_en FROM departments WHERE is_active = 1').flatMap((row) => [
        String(row.name_ar || '').trim().toLowerCase(),
        String(row.name_en || '').trim().toLowerCase(),
      ]),
    );
    return {
      note: 'اقتراحات للبدء فقط، وليست وحداتك الفعلية. أضف ما يناسبك ثم عدّل الاسم أو احذفه.',
      items: UNIT_SUGGESTIONS.map((unit) => ({
        ...unit,
        exists: existing.has(unit.nameAr.trim().toLowerCase()) || existing.has(unit.nameEn.trim().toLowerCase()),
      })),
    };
  });

  router.get('/api/departments', (ctx) => {
    const includeArchived = ctx.query.get('include_archived') === '1';
    const rows = all(
      ctx.db,
      `SELECT d.*,
              b.name_ar AS branch_ar, b.name_en AS branch_en,
              s.name_ar AS shift_ar, s.name_en AS shift_en, s.start_time AS shift_start,
              s.end_time AS shift_end, s.manager_employee_id AS shift_manager_id,
              sm.first_name_ar AS shift_manager_first_ar, sm.last_name_ar AS shift_manager_last_ar,
              sm.first_name_en AS shift_manager_first_en, sm.last_name_en AS shift_manager_last_en,
              dm.first_name_ar AS dept_manager_first_ar, dm.last_name_ar AS dept_manager_last_ar,
              dm.first_name_en AS dept_manager_first_en, dm.last_name_en AS dept_manager_last_en,
              (SELECT COUNT(*) FROM employees e
                WHERE e.department_id = d.id AND e.archived_at IS NULL
                  AND e.employment_status <> 'terminated') AS employee_count
       FROM departments d
       LEFT JOIN branches b ON b.id = d.branch_id
       LEFT JOIN shifts s ON s.id = d.shift_id
       LEFT JOIN employees sm ON sm.id = s.manager_employee_id
       LEFT JOIN employees dm ON dm.id = d.manager_employee_id
       ${includeArchived ? '' : 'WHERE d.is_active = 1'}
       ORDER BY d.is_active DESC, d.name_ar`,
    );
    // A department always shows all its shifts, even one created before the
    // shift rows existed: fill any missing row as open, then read them.
    for (const department of rows) {
      for (const shift of all(ctx.db, 'SELECT id FROM shifts WHERE is_active = 1')) {
        // The manager the department reads today is carried onto the row of the
        // shift it sits on, so nothing looks changed on the first day.
        const carried =
          Number(department.shift_id) === Number(shift.id)
            ? department.manager_scope === 'department'
              ? department.manager_employee_id
              : department.shift_manager_id
            : null;
        run(
          ctx.db,
          'INSERT OR IGNORE INTO department_shifts (department_id, shift_id, is_open, manager_employee_id) VALUES (?, ?, 1, ?)',
          [department.id, shift.id, carried || null],
        );
      }
    }

    // One row per shift per department: open or closed, and who manages it there.
    const shiftRows = all(
      ctx.db,
      `SELECT ds.department_id, ds.shift_id, ds.is_open, ds.manager_employee_id,
              sh.code AS shift_code, sh.name_ar AS shift_name_ar, sh.name_en AS shift_name_en,
              sh.start_time, sh.end_time,
              m.first_name_ar AS manager_first_ar, m.last_name_ar AS manager_last_ar,
              m.first_name_en AS manager_first_en, m.last_name_en AS manager_last_en
       FROM department_shifts ds
       JOIN shifts sh ON sh.id = ds.shift_id
       LEFT JOIN employees m ON m.id = ds.manager_employee_id
       ORDER BY sh.start_time, sh.id`,
    );
    const byDepartment = new Map();
    for (const row of shiftRows) {
      const list = byDepartment.get(Number(row.department_id)) || [];
      list.push({
        shiftId: row.shift_id,
        code: row.shift_code,
        nameAr: row.shift_name_ar,
        nameEn: row.shift_name_en,
        startTime: row.start_time,
        endTime: row.end_time,
        isOpen: Number(row.is_open) === 1,
        manager: row.manager_employee_id
          ? {
              id: row.manager_employee_id,
              nameAr: `${row.manager_first_ar} ${row.manager_last_ar}`,
              nameEn: `${row.manager_first_en} ${row.manager_last_en}`,
            }
          : null,
      });
      byDepartment.set(Number(row.department_id), list);
    }

    return {
      items: rows.map((row) => ({ ...serializeDepartment(row), shiftRows: byDepartment.get(Number(row.id)) || [] })),
      branches: all(ctx.db, 'SELECT id, code, name_ar, name_en FROM branches WHERE is_active = 1 ORDER BY id'),
      shifts: all(ctx.db, 'SELECT id, code, name_ar, name_en, start_time, end_time, manager_employee_id FROM shifts WHERE is_active = 1 ORDER BY start_time'),
    };
  });

  router.post('/api/departments', async (ctx) => {
    requirePerm(ctx.user, 'org.manage');
    const body = await ctx.body();
    const nameAr = String(body.name_ar || '').trim();
    const nameEn = String(body.name_en || '').trim() || nameAr;
    if (!nameAr) throw badRequest('اسم القسم مطلوب', { field: 'name_ar' });

    const duplicate = get(ctx.db, 'SELECT id FROM departments WHERE lower(name_ar) = lower(?) OR lower(name_en) = lower(?)', [
      nameAr,
      nameEn,
    ]);
    if (duplicate) throw conflict('يوجد قسم بهذا الاسم بالفعل');

    const code = String(body.code || '').trim().toUpperCase() || nextDepartmentCode(ctx.db);
    const codeTaken = get(ctx.db, 'SELECT id FROM departments WHERE code = ?', [code]);
    if (codeTaken) throw conflict('كود القسم مستخدم بالفعل', { field: 'code' });

    const shiftId = body.shift_id ? Number(body.shift_id) : null;
    if (shiftId && !get(ctx.db, 'SELECT id FROM shifts WHERE id = ?', [shiftId])) {
      throw badRequest('الشيفت غير موجود', { field: 'shift_id' });
    }
    const branchId = body.branch_id ? Number(body.branch_id) : null;
    if (branchId && !get(ctx.db, 'SELECT id FROM branches WHERE id = ?', [branchId])) {
      throw badRequest('الفرع غير موجود', { field: 'branch_id' });
    }
    const managerScope = body.manager_scope === 'department' ? 'department' : 'shift';
    const managerId = body.manager_employee_id ? Number(body.manager_employee_id) : null;
    if (managerId) {
      const manager = get(ctx.db, 'SELECT id, archived_at FROM employees WHERE id = ?', [managerId]);
      if (!manager || manager.archived_at) throw badRequest('المدير غير موجود', { field: 'manager_employee_id' });
    }

    const inserted = run(
      ctx.db,
      `INSERT INTO departments (company_id, branch_id, shift_id, code, name_ar, name_en, cost_center, is_active, manager_employee_id, manager_scope)
       VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
      [
        ctx.user.companyId,
        branchId,
        shiftId,
        code,
        nameAr,
        nameEn,
        body.cost_center ? String(body.cost_center).slice(0, 60) : null,
        managerId,
        managerScope,
      ],
    );

    // Every department starts with all its shifts, open and unassigned.
    for (const shift of all(ctx.db, 'SELECT id FROM shifts WHERE is_active = 1')) {
      run(
        ctx.db,
        'INSERT OR IGNORE INTO department_shifts (department_id, shift_id, is_open) VALUES (?, ?, 1)',
        [inserted.lastInsertRowid, shift.id],
      );
    }
    audit(ctx, 'department.create', inserted.lastInsertRowid, { code, nameAr, nameEn, shiftId, branchId, managerScope, managerId });
    return { id: inserted.lastInsertRowid, code, nameAr, nameEn };
  });

  router.patch('/api/departments/:id', async (ctx) => {
    requirePerm(ctx.user, 'org.manage');
    const id = Number(ctx.params.id);
    const department = get(ctx.db, 'SELECT * FROM departments WHERE id = ?', [id]);
    if (!department) throw notFound('القسم غير موجود');
    const body = await ctx.body();

    const changes = {};
    if (body.name_ar != null) {
      const nameAr = String(body.name_ar).trim();
      if (!nameAr) throw badRequest('اسم القسم مطلوب', { field: 'name_ar' });
      const duplicate = get(
        ctx.db,
        'SELECT id FROM departments WHERE id <> ? AND lower(name_ar) = lower(?)',
        [id, nameAr],
      );
      if (duplicate) throw conflict('يوجد قسم بهذا الاسم بالفعل');
      changes.name_ar = nameAr;
    }
    if (body.name_en != null) changes.name_en = String(body.name_en).trim() || changes.name_ar || department.name_ar;
    if (body.code != null) {
      const code = String(body.code).trim().toUpperCase();
      if (!code) throw badRequest('كود القسم مطلوب', { field: 'code' });
      const taken = get(ctx.db, 'SELECT id FROM departments WHERE code = ? AND id <> ?', [code, id]);
      if (taken) throw conflict('كود القسم مستخدم بالفعل', { field: 'code' });
      changes.code = code;
    }
    if (body.shift_id !== undefined) {
      const shiftId = body.shift_id ? Number(body.shift_id) : null;
      if (shiftId && !get(ctx.db, 'SELECT id FROM shifts WHERE id = ?', [shiftId])) {
        throw badRequest('الشيفت غير موجود', { field: 'shift_id' });
      }
      changes.shift_id = shiftId;
    }
    if (body.branch_id !== undefined) {
      const branchId = body.branch_id ? Number(body.branch_id) : null;
      if (branchId && !get(ctx.db, 'SELECT id FROM branches WHERE id = ?', [branchId])) {
        throw badRequest('الفرع غير موجود', { field: 'branch_id' });
      }
      changes.branch_id = branchId;
    }
    if (body.cost_center !== undefined) {
      changes.cost_center = body.cost_center ? String(body.cost_center).slice(0, 60) : null;
    }
    if (body.manager_scope !== undefined) {
      if (!['shift', 'department'].includes(String(body.manager_scope))) {
        throw badRequest('نظام المسؤولية غير معروف', { field: 'manager_scope' });
      }
      changes.manager_scope = String(body.manager_scope);
    }
    if (body.manager_employee_id !== undefined) {
      const managerId = body.manager_employee_id ? Number(body.manager_employee_id) : null;
      if (managerId) {
        const manager = get(ctx.db, 'SELECT id, archived_at FROM employees WHERE id = ?', [managerId]);
        if (!manager || manager.archived_at) {
          throw badRequest('المدير غير موجود', { field: 'manager_employee_id' });
        }
      }
      changes.manager_employee_id = managerId;
    }
    // A single-manager unit may be set up before its manager is known: the
    // approval chain then falls back to the shifts, and to the owner after them.
    if (body.is_active !== undefined) changes.is_active = body.is_active ? 1 : 0;

    // Each shift's own state in this department: open or closed, and its manager.
    if (Array.isArray(body.shifts)) {
      for (const row of body.shifts) {
        const shiftId = Number(row.shift_id ?? row.shiftId);
        if (!shiftId) continue;
        if (!get(ctx.db, 'SELECT id FROM shifts WHERE id = ?', [shiftId])) {
          throw badRequest('الشيفت غير موجود', { field: 'shifts', shiftId });
        }
        const managerId =
          row.manager_employee_id === undefined
            ? undefined
            : row.manager_employee_id
              ? Number(row.manager_employee_id)
              : null;
        if (managerId) {
          const manager = get(ctx.db, 'SELECT id, archived_at FROM employees WHERE id = ?', [managerId]);
          if (!manager || manager.archived_at) throw badRequest('المدير غير موجود', { field: 'manager_employee_id' });
        }
        const isOpen = row.is_open === undefined ? undefined : row.is_open ? 1 : 0;
        const existingRow = get(
          ctx.db,
          'SELECT * FROM department_shifts WHERE department_id = ? AND shift_id = ?',
          [id, shiftId],
        );
        if (existingRow) {
          const sets = [];
          const params = [];
          if (managerId !== undefined) {
            sets.push('manager_employee_id = ?');
            params.push(managerId);
          }
          if (isOpen !== undefined) {
            sets.push('is_open = ?');
            params.push(isOpen);
          }
          if (sets.length) {
            run(
              ctx.db,
              `UPDATE department_shifts SET ${sets.join(', ')}, updated_at = datetime('now') WHERE id = ?`,
              [...params, existingRow.id],
            );
          }
        } else {
          run(
            ctx.db,
            `INSERT INTO department_shifts (department_id, shift_id, is_open, manager_employee_id)
             VALUES (?, ?, ?, ?)`,
            [id, shiftId, isOpen === undefined ? 1 : isOpen, managerId === undefined ? null : managerId],
          );
        }
      }
      audit(ctx, 'department.shifts', id, { shifts: body.shifts });
    }

    const columns = Object.keys(changes);
    // A request that only touched the shift rows is not "unchanged": the rows
    // were written above, and a client reading this answer must see that.
    if (!columns.length) return { ok: true, unchanged: !Array.isArray(body.shifts), shiftsUpdated: Array.isArray(body.shifts) };
    run(
      ctx.db,
      `UPDATE departments SET ${columns.map((column) => `${column} = ?`).join(', ')} WHERE id = ?`,
      [...columns.map((column) => changes[column]), id],
    );
    audit(ctx, 'department.update', id, changes);
    return { ok: true, id, changes };
  });

  /** Archive: keeps the history, removes it from every picker. */
  router.post('/api/departments/:id/archive', (ctx) => {
    requirePerm(ctx.user, 'org.manage');
    const id = Number(ctx.params.id);
    const department = get(ctx.db, 'SELECT * FROM departments WHERE id = ?', [id]);
    if (!department) throw notFound('القسم غير موجود');
    if (!department.is_active) return { ok: true, id, isActive: false };

    const active = get(
      ctx.db,
      `SELECT COUNT(*) AS c FROM employees
       WHERE department_id = ? AND archived_at IS NULL AND employment_status <> 'terminated'`,
      [id],
    );
    if (Number(active?.c || 0) > 0) {
      throw conflict('لا يمكن أرشفة قسم به موظفون نشطون. انقل الموظفين إلى قسم آخر أولاً.', {
        activeEmployees: Number(active.c),
      });
    }

    run(ctx.db, 'UPDATE departments SET is_active = 0 WHERE id = ?', [id]);
    audit(ctx, 'department.archive', id, { nameAr: department.name_ar });
    return { ok: true, id, isActive: false };
  });

  router.post('/api/departments/:id/restore', (ctx) => {
    requirePerm(ctx.user, 'org.manage');
    const id = Number(ctx.params.id);
    const department = get(ctx.db, 'SELECT * FROM departments WHERE id = ?', [id]);
    if (!department) throw notFound('القسم غير موجود');
    run(ctx.db, 'UPDATE departments SET is_active = 1 WHERE id = ?', [id]);
    audit(ctx, 'department.restore', id, { nameAr: department.name_ar });
    return { ok: true, id, isActive: true };
  });
}

function nextDepartmentCode(db) {
  const rows = all(db, "SELECT code FROM departments WHERE code LIKE 'D-%'");
  let max = 0;
  for (const row of rows) {
    const number = Number(String(row.code).replace(/^D-/, ''));
    if (Number.isFinite(number) && number > max) max = number;
  }
  return `D-${String(max + 1).padStart(3, '0')}`;
}

function serializeDepartment(row) {
  // The responsible manager depends on how the unit is set up: a shift-driven
  // unit takes the manager of its shift, a unit with one manager keeps its own.
  const scope = row.manager_scope === 'department' ? 'department' : 'shift';
  const shiftManager = row.shift_manager_id
    ? {
        id: row.shift_manager_id,
        nameAr: `${row.shift_manager_first_ar} ${row.shift_manager_last_ar}`,
        nameEn: `${row.shift_manager_first_en} ${row.shift_manager_last_en}`,
      }
    : null;
  const departmentManager = row.manager_employee_id
    ? {
        id: row.manager_employee_id,
        nameAr: `${row.dept_manager_first_ar} ${row.dept_manager_last_ar}`,
        nameEn: `${row.dept_manager_first_en} ${row.dept_manager_last_en}`,
      }
    : null;
  // A single-manager unit shows only its own manager: an empty seat must read as
  // empty, not as somebody else's manager, or nobody knows it still needs filling.
  const manager = scope === 'department' ? departmentManager : shiftManager;
  return {
    id: row.id,
    code: row.code,
    nameAr: row.name_ar,
    nameEn: row.name_en,
    costCenter: row.cost_center,
    isActive: Boolean(row.is_active),
    employeeCount: Number(row.employee_count || 0),
    branchId: row.branch_id,
    branchAr: row.branch_ar,
    branchEn: row.branch_en,
    shiftId: row.shift_id,
    shift: row.shift_id
      ? {
          id: row.shift_id,
          nameAr: row.shift_ar,
          nameEn: row.shift_en,
          startTime: row.shift_start,
          endTime: row.shift_end,
        }
      : null,
    managerScope: scope,
    manager,
    managerSource: scope === 'department' ? (departmentManager ? 'department' : 'shift') : 'shift',
    departmentManager,
    shiftManager,
  };
}

function audit(ctx, action, departmentId, after) {
  run(
    ctx.db,
    `INSERT INTO audit_logs (company_id, actor_user_id, action, entity_type, entity_id, after_json, ip)
     VALUES (?, ?, ?, 'department', ?, ?, ?)`,
    [ctx.user.companyId, ctx.user.id, action, String(departmentId), JSON.stringify(after), ctx.ip || null],
  );
}
