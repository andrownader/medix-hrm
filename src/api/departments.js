import { all, get, run, transaction } from '../db.js';
import { badRequest, conflict, forbidden, notFound } from '../http.js';
import { can } from '../auth.js';
import { LAB_DEPARTMENTS } from '../defaults.js';
import { MANAGER_SCOPES, allManagers, clearDepartmentSeats, hasAccount, managersFor } from '../services/managers.js';
import { nameSeat, nameTeam, settleAccount } from '../services/positions.js';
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
 *
 * Each department says how it is managed, and the names shown here are read from,
 * and written to, the one place `services/managers.js` reads. The department itself
 * belongs to whoever runs the departments (HR); who manages it belongs to whoever
 * chooses the managers (the owner and the system manager).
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
  { nameAr: 'مخازن', nameEn: 'Stores' },
  { nameAr: 'خدمات', nameEn: 'Services' },
  { nameAr: 'إدخال بيانات', nameEn: 'Data entry' },
  { nameAr: 'كول سنتر', nameEn: 'Call center' },
  { nameAr: 'إداريين', nameEn: 'Administration' },
  { nameAr: 'حسابات', nameEn: 'Accounts' },
];

/** How a department of a lab is usually managed, by its English name. */
const usual = (nameEn) => {
  const known = LAB_DEPARTMENTS.find(([name]) => name === String(nameEn || '').trim().toLowerCase());
  return { scope: known ? known[1] : 'department', chemists: known ? known[2] : 0 };
};

const mayChooseManagers = (user) => can(user, 'positions.manage');
function requireManagerChoice(user) {
  if (!mayChooseManagers(user)) throw forbidden('مين يبقى مدير بيحدده صاحب العمل أو مدير النظام');
}

const person = (row) => ({ id: row.id, nameAr: `${row.first_name_ar} ${row.last_name_ar}`, nameEn: `${row.first_name_en} ${row.last_name_en}` });

/**
 * Where people of a department have nobody to answer to: no manager named, or one
 * who cannot sign in. Their requests go to the system manager until it is fixed.
 */
function gapsOf(db, department, managers) {
  const people = all(
    db,
    `SELECT DISTINCT e.id, COALESCE(w.shift_id, e.shift_id) AS shift_id FROM employees e
     LEFT JOIN employee_shifts w ON w.employee_id = e.id
     WHERE e.department_id = ? AND e.archived_at IS NULL AND e.employment_status <> 'terminated'`,
    [department.id],
  ).filter((row) => !managers.has(Number(row.id)));
  const byShift = new Map();
  for (const row of people) {
    const key = department.manager_scope === 'department' ? null : row.shift_id == null ? 0 : Number(row.shift_id);
    byShift.set(key, (byShift.get(key) || 0) + 1);
  }
  const gaps = [];
  for (const [key, count] of byShift) {
    const named = managersFor(db, { departmentId: department.id, shiftId: key || null });
    if (named.some((id) => hasAccount(db, id))) continue;
    const shift = key ? get(db, 'SELECT name_ar, name_en FROM shifts WHERE id = ?', [key]) : null;
    gaps.push({
      why: named.length ? 'no_account' : key === 0 ? 'no_shift' : 'no_manager',
      people: count,
      shiftId: key || null,
      shiftAr: shift?.name_ar || null,
      shiftEn: shift?.name_en || null,
    });
  }
  return gaps;
}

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
      `SELECT d.*, b.name_ar AS branch_ar, b.name_en AS branch_en,
              (SELECT COUNT(*) FROM employees e
                WHERE e.department_id = d.id AND e.archived_at IS NULL
                  AND e.employment_status <> 'terminated') AS employee_count
       FROM departments d
       LEFT JOIN branches b ON b.id = d.branch_id
       ${includeArchived ? '' : 'WHERE d.is_active = 1'}
       ORDER BY d.is_active DESC, d.name_ar`,
    );
    const shifts = all(ctx.db, 'SELECT * FROM shifts WHERE is_active = 1 ORDER BY start_time, id');
    const people = new Map(
      all(ctx.db, 'SELECT id, first_name_ar, last_name_ar, first_name_en, last_name_en FROM employees').map((row) => [
        Number(row.id), { ...person(row), hasAccount: hasAccount(ctx.db, row.id) },
      ]),
    );
    // The offices and the managers answer upwards, never to a department's manager.
    const managers = new Set([
      ...allManagers(ctx.db),
      ...all(ctx.db, "SELECT u.employee_id AS id FROM users u JOIN roles r ON r.id = u.role_id WHERE u.is_active = 1 AND r.key <> 'employee'").map((row) => Number(row.id)),
    ]);
    const open = new Map(
      all(ctx.db, 'SELECT department_id, shift_id, is_open FROM department_shifts').map((row) => [`${row.department_id}:${row.shift_id}`, Number(row.is_open) === 1]),
    );
    const named = (departmentId, shiftId) => managersFor(ctx.db, { departmentId, shiftId }).map((id) => people.get(id)).filter(Boolean);

    return {
      canChooseManagers: mayChooseManagers(ctx.user),
      canEdit: can(ctx.user, 'org.manage'),
      items: rows.map((row) => ({
        id: row.id,
        code: row.code,
        nameAr: row.name_ar,
        nameEn: row.name_en,
        costCenter: row.cost_center,
        isActive: Boolean(row.is_active),
        isChemists: Number(row.is_chemists) === 1,
        employeeCount: Number(row.employee_count || 0),
        branchId: row.branch_id,
        branchAr: row.branch_ar,
        branchEn: row.branch_en,
        managerScope: row.manager_scope,
        // One manager for everybody in it; the other kinds are per shift, or a team.
        manager: row.manager_scope === 'department' ? named(row.id, null)[0] || null : null,
        team: row.manager_scope === 'team'
          ? all(ctx.db, 'SELECT employee_id, shift_id FROM department_managers WHERE department_id = ? ORDER BY id', [row.id])
              .map((seat) => ({ ...people.get(Number(seat.employee_id)), shiftId: seat.shift_id }))
          : [],
        shiftRows: shifts.map((shift) => ({
          shiftId: shift.id,
          code: shift.code,
          nameAr: shift.name_ar,
          nameEn: shift.name_en,
          startTime: shift.start_time,
          endTime: shift.end_time,
          // A shift with no row of its own here is open.
          isOpen: open.get(`${row.id}:${shift.id}`) ?? true,
          manager: ['shift', 'department_shift'].includes(row.manager_scope) ? named(row.id, shift.id)[0] || null : null,
        })),
        gaps: row.is_active ? gapsOf(ctx.db, row, managers) : [],
      })),
      branches: all(ctx.db, 'SELECT id, code, name_ar, name_en FROM branches WHERE is_active = 1 ORDER BY id'),
      shifts: shifts.map((shift) => ({
        id: shift.id, code: shift.code, name_ar: shift.name_ar, name_en: shift.name_en,
        start_time: shift.start_time, end_time: shift.end_time, manager_employee_id: shift.manager_employee_id,
      })),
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

    const branchId = body.branch_id ? Number(body.branch_id) : null;
    if (branchId && !get(ctx.db, 'SELECT id FROM branches WHERE id = ?', [branchId])) {
      throw badRequest('الفرع غير موجود', { field: 'branch_id' });
    }
    const scope = readScope(body.manager_scope) ?? usual(nameEn).scope;
    const chemists = body.is_chemists === undefined ? usual(nameEn).chemists : body.is_chemists ? 1 : 0;

    if (namesManagers(body)) requireManagerChoice(ctx.user);
    return transaction(ctx.db, () => {
    const inserted = run(
      ctx.db,
      `INSERT INTO departments (company_id, branch_id, code, name_ar, name_en, cost_center, is_active, manager_scope, is_chemists)
       VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)`,
      [
        ctx.user.companyId, branchId, code, nameAr, nameEn,
        body.cost_center ? String(body.cost_center).slice(0, 60) : null, scope, chemists,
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
    audit(ctx, 'department.create', inserted.lastInsertRowid, { code, nameAr, nameEn, branchId, manager_scope: scope, is_chemists: Boolean(chemists) });
    writeManagers(ctx, inserted.lastInsertRowid, scope, body);
    return { id: inserted.lastInsertRowid, code, nameAr, nameEn };
    });
  });

  router.patch('/api/departments/:id', async (ctx) => {
    if (!can(ctx.user, 'org.manage') && !mayChooseManagers(ctx.user)) throw forbidden();
    const id = Number(ctx.params.id);
    const department = get(ctx.db, 'SELECT * FROM departments WHERE id = ?', [id]);
    if (!department) throw notFound('القسم غير موجود');
    const body = await ctx.body();
    if (['name_ar', 'name_en', 'code', 'branch_id', 'cost_center', 'is_active', 'is_chemists'].some((key) => body[key] !== undefined)
      || (Array.isArray(body.shifts) && body.shifts.some((row) => row?.is_open !== undefined))) {
      requirePerm(ctx.user, 'org.manage');
    }
    // How it is managed decides who signs for its people, so it goes with the names.
    const scope = readScope(body.manager_scope) ?? department.manager_scope;
    if (scope !== department.manager_scope) requireManagerChoice(ctx.user);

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
    if (body.is_chemists !== undefined) changes.is_chemists = body.is_chemists ? 1 : 0;
    if (body.is_active !== undefined && Boolean(body.is_active) !== Boolean(department.is_active)) {
      if (!body.is_active) assertMayArchive(ctx, department);
      changes.is_active = body.is_active ? 1 : 0;
    }
    if (scope !== department.manager_scope) changes.manager_scope = scope;

    const columns = Object.keys(changes);
    transaction(ctx.db, () => {
      if (columns.length) {
        run(ctx.db, `UPDATE departments SET ${columns.map((column) => `${column} = ?`).join(', ')} WHERE id = ?`, [
          ...columns.map((column) => changes[column]), id,
        ]);
        audit(ctx, 'department.update', id, { name_ar: department.name_ar, ...changes });
      }
      // The names of the old way go with it, so none comes back by surprise later.
      if (changes.manager_scope || changes.is_active === 0) for (const employeeId of clearDepartmentSeats(ctx.db, id)) settleAccount(ctx.db, employeeId);

      // Each shift's own state in this department: open or closed.
      const states = (Array.isArray(body.shifts) ? body.shifts : []).filter((row) => row?.is_open !== undefined);
      for (const row of states) {
        const shiftId = Number(row.shift_id ?? row.shiftId);
        if (!get(ctx.db, 'SELECT id FROM shifts WHERE id = ?', [shiftId])) throw badRequest('الشيفت غير موجود', { field: 'shifts', shiftId });
        run(
          ctx.db,
          `INSERT INTO department_shifts (department_id, shift_id, is_open) VALUES (?, ?, ?)
           ON CONFLICT (department_id, shift_id) DO UPDATE SET is_open = excluded.is_open, updated_at = datetime('now')`,
          [id, shiftId, row.is_open ? 1 : 0],
        );
      }
      if (states.length) audit(ctx, 'department.shifts', id, { name_ar: department.name_ar, shifts: states });
      writeManagers(ctx, id, scope, body);
    });
    return { ok: true, id, changes, unchanged: !columns.length && !Array.isArray(body.shifts) && !Array.isArray(body.team) && body.manager_employee_id === undefined };
  });

  /** Archive: keeps the history, removes it from every picker. */
  router.post('/api/departments/:id/archive', (ctx) => {
    requirePerm(ctx.user, 'org.manage');
    const id = Number(ctx.params.id);
    const department = get(ctx.db, 'SELECT * FROM departments WHERE id = ?', [id]);
    if (!department) throw notFound('القسم غير موجود');
    if (!department.is_active) return { ok: true, id, isActive: false };

    assertMayArchive(ctx, department);
    // Nobody manages a department that is gone, and nobody keeps the role for it.
    transaction(ctx.db, () => {
      for (const employeeId of clearDepartmentSeats(ctx.db, id)) settleAccount(ctx.db, employeeId);
      run(ctx.db, 'UPDATE departments SET is_active = 0 WHERE id = ?', [id]);
      audit(ctx, 'department.archive', id, { nameAr: department.name_ar });
    });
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

function readScope(value) {
  if (value === undefined) return undefined;
  if (!MANAGER_SCOPES.includes(String(value))) throw badRequest('طريقة الإدارة غير معروفة', { field: 'manager_scope' });
  return String(value);
}

/** No working people in it, and nobody losing a manager's place by the back door. */
function assertMayArchive(ctx, department) {
  const active = Number(
    get(
      ctx.db,
      `SELECT COUNT(*) AS c FROM employees
       WHERE department_id = ? AND archived_at IS NULL AND employment_status <> 'terminated'`,
      [department.id],
    ).c,
  );
  if (active > 0) {
    throw conflict('لا يمكن أرشفة قسم به موظفون نشطون. انقل الموظفين إلى قسم آخر أولاً.', { activeEmployees: active });
  }
  const seated = department.manager_employee_id
    || get(ctx.db, 'SELECT id FROM department_shifts WHERE department_id = ? AND manager_employee_id IS NOT NULL LIMIT 1', [department.id])
    || get(ctx.db, 'SELECT id FROM department_managers WHERE department_id = ? LIMIT 1', [department.id]);
  if (seated) requireManagerChoice(ctx.user);
}

const namesManagers = (body) =>
  body.manager_employee_id !== undefined || Array.isArray(body.team) || (Array.isArray(body.shifts) && body.shifts.some((row) => row?.manager_employee_id !== undefined));

/**
 * The names a request carries, written where this kind of department keeps them: one
 * manager, one for each shift, or the whole team. A chemists' department has none of
 * its own: its manager is the shift's, named once for all of them on the shift.
 */
function writeManagers(ctx, departmentId, scope, body) {
  if (!namesManagers(body)) return;
  const perShift = (Array.isArray(body.shifts) ? body.shifts : []).filter((row) => row?.manager_employee_id !== undefined);
  requireManagerChoice(ctx.user);
  if (scope === 'department') {
    if (body.manager_employee_id === undefined) throw badRequest('القسم ده له مدير واحد، مش مدير لكل شفت', { field: 'manager_scope' });
    nameSeat(ctx, { scope, departmentId, shiftId: null }, body.manager_employee_id || null);
  }
  if (scope === 'department_shift') {
    if (!perShift.length) throw badRequest('القسم ده له مدير لكل شفت. حدد الشفت مع المدير.', { field: 'manager_scope' });
    for (const row of perShift) {
      const shiftId = Number(row.shift_id ?? row.shiftId);
      if (!get(ctx.db, 'SELECT id FROM shifts WHERE id = ?', [shiftId])) throw badRequest('الشيفت غير موجود', { field: 'shifts', shiftId });
      nameSeat(ctx, { scope, departmentId, shiftId }, row.manager_employee_id || null);
    }
  }
  if (scope === 'team') {
    if (!Array.isArray(body.team)) throw badRequest('القسم ده له أكتر من مدير. ابعت القايمة كلها.', { field: 'manager_scope' });
    nameTeam(ctx, departmentId, body.team);
  }
  if (scope === 'shift') {
    throw badRequest('مدير القسم ده هو مدير الشفت (الكيميائيين). بيتحدد مرة واحدة على الشفت.', { field: 'manager_employee_id' });
  }
}

function audit(ctx, action, departmentId, after) {
  run(
    ctx.db,
    `INSERT INTO audit_logs (company_id, actor_user_id, action, entity_type, entity_id, after_json, ip)
     VALUES (?, ?, ?, 'department', ?, ?, ?)`,
    [ctx.user.companyId, ctx.user.id, action, String(departmentId), JSON.stringify(after), ctx.ip || null],
  );
}
