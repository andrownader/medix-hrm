import { all, get, run, getSetting, transaction } from '../db.js';
import fs from 'node:fs';
import { badRequest, conflict, forbidden, notFound, readJsonBody } from '../http.js';
import {
  DOCUMENT_TYPES,
  canDownloadDocument,
  MAX_DOCUMENT_BYTES,
  absoluteDocumentPath,
  displayName,
  removeDocumentFile,
  saveDocument,
  shapeDocument,
} from '../documents.js';
import { requirePerm, scopeFor } from './core.js';
import { can, generatePin, hashPassword, hashPin, isValidPin, revokeSessions, temporaryPassword } from '../auth.js';
import { LEAVE_TYPES } from '../leave-types.js';
import { config } from '../config.js';
import { currentEmployee } from './attendance.js';
import {
  assignedShiftId,
  setShiftDepartment,
  setShiftRate,
  shiftDepartmentsFor,
  shiftRatesFor,
} from '../payroll.js';
import { leaveBalancesFor } from '../leave-balances.js';
import { isShiftTime, setShiftTimes, shiftForEmployee, shiftTimesFor } from '../services/shift-times.js';
import { accountProblem, normalizeAccount } from '../bank.js';
import { employeeEmailProblem } from '../payslip-access.js';
import { isRealDate } from '../time.js';

function employeeRole(db) {
  return get(db, "SELECT id FROM roles WHERE key = 'employee'");
}

function accountRoleKey(db, userRow) {
  return get(db, 'SELECT key FROM roles WHERE id = ?', [userRow.role_id])?.key || null;
}

function activeSuperAdmins(db, exceptUserId = null) {
  return Number(
    get(
      db,
      `SELECT COUNT(*) AS n FROM users u JOIN roles r ON r.id = u.role_id
       WHERE r.key = 'super_admin' AND u.is_active = 1 AND (? IS NULL OR u.id <> ?)`,
      [exceptUserId, exceptUserId],
    )?.n || 0,
  );
}

/** PIN, active and archive on a non-employee account are owner-only. */
function assertMayManageLinkedAccount(ctx, userRow) {
  if (!userRow) return;
  const roleKey = accountRoleKey(ctx.db, userRow);
  if (roleKey === 'employee') return;
  if (ctx.user.role !== 'super_admin') throw forbidden();
  if (roleKey === 'super_admin' && activeSuperAdmins(ctx.db, userRow.id) === 0) {
    throw forbidden();
  }
}

/** Who sees which employees, decided by permission rather than by role name. */
function employeeScope(db, user) {
  if (can(user, 'employees.view_all')) return { all: true };
  if (can(user, 'employees.view_department')) {
    const employee = user.employeeId
      ? get(db, 'SELECT department_id FROM employees WHERE id = ?', [user.employeeId])
      : null;
    return { departmentIds: employee ? [employee.department_id] : [] };
  }
  return { selfOnly: true, employeeId: user.employeeId };
}

const SENSITIVE = ['national_id', 'basic_salary', 'shift_rate', 'monthly_salary'];

function stripSensitive(row, allowed) {
  if (allowed) return row;
  const copy = { ...row };
  for (const key of SENSITIVE) copy[key] = null;
  return copy;
}

function shapeEmployee(row, { sensitive }) {
  return {
    id: row.id,
    code: row.employee_code,
    firstNameAr: row.first_name_ar,
    lastNameAr: row.last_name_ar,
    firstNameEn: row.first_name_en,
    lastNameEn: row.last_name_en,
    nameAr: `${row.first_name_ar} ${row.last_name_ar}`,
    nameEn: `${row.first_name_en} ${row.last_name_en}`,
    email: row.email,
    phone: row.phone,
    address: row.address,
    birthDate: row.birth_date,
    gender: row.gender,
    departmentId: row.department_id,
    departmentAr: row.department_ar,
    departmentEn: row.department_en,
    branchId: row.branch_id,
    branchAr: row.branch_ar,
    branchEn: row.branch_en,
    jobTitleAr: row.job_title_ar,
    jobTitleEn: row.job_title_en,
    managerId: row.manager_id,
    managerAr: row.manager_ar || null,
    managerEn: row.manager_en || null,
    hireDate: row.hire_date,
    employmentStatus: row.employment_status,
    contractType: row.contract_type,
    shiftId: row.shift_id,
    shiftAr: row.shift_ar,
    shiftEn: row.shift_en,
    annualLeaveBalance: row.annual_leave_balance,
    sickLeaveBalance: row.sick_leave_balance,
    emergencyContactName: row.emergency_contact_name,
    emergencyContactPhone: row.emergency_contact_phone,
    archivedAt: row.archived_at,
    nationalId: sensitive ? row.national_id : undefined,
    basicSalary: sensitive ? row.basic_salary : undefined,
    // The price of one shift: owner and HR only, never the employee or a manager.
    shiftRate: sensitive ? row.shift_rate : undefined,
    monthlySalary: sensitive ? row.monthly_salary : undefined,
    payBasis: row.pay_basis || 'per_shift',
    // Cleared by the owner to punch in and out from anywhere, not just the branch.
    allowAnyLocation: Number(row.allow_any_location) === 1,
    // Bank transfer or cash: the bank file only carries the bank ones.
    payMethod: row.pay_method === 'manual' ? 'manual' : 'bank',
    // Which religious holidays are this person's. Personal data, so it travels
    // only where the pay fields travel: HR and the owner, never a manager or the
    // employee's own copy of the record.
    religion: sensitive ? row.religion || null : undefined,
    hourlyRate: sensitive ? row.hourly_rate : undefined,
    // Where the treasury pays this person. Restricted like the pay fields.
    bankName: sensitive ? row.bank_name : undefined,
    bankAccount: sensitive ? row.bank_account : undefined,
    // His place in the bank's sheet; none means after everybody who has one.
    bankOrder: sensitive ? row.bank_order ?? null : undefined,
  };
}

const BASE_SELECT = `
  SELECT e.*, d.name_ar AS department_ar, d.name_en AS department_en,
         b.name_ar AS branch_ar, b.name_en AS branch_en,
         s.name_ar AS shift_ar, s.name_en AS shift_en,
         m.first_name_ar || ' ' || m.last_name_ar AS manager_ar,
         m.first_name_en || ' ' || m.last_name_en AS manager_en
  FROM employees e
  JOIN departments d ON d.id = e.department_id
  JOIN branches b ON b.id = e.branch_id
  LEFT JOIN shifts s ON s.id = e.shift_id
  LEFT JOIN employees m ON m.id = e.manager_id
`;


/**
 * The price of each shift for one employee, ready for the employee file: every
 * active shift appears, with its price or null, so a missing price is visible
 * instead of invisible.
 */
function shiftRateRows(db, employeeId) {
  const rates = shiftRatesFor(db, employeeId);
  const departments = shiftDepartmentsFor(db, employeeId);
  return db
    .prepare('SELECT id, code, name_ar, name_en, start_time, end_time FROM shifts WHERE is_active = 1 ORDER BY start_time, id')
    .all()
    .map((shift) => ({
      shiftId: shift.id,
      code: shift.code,
      nameAr: shift.name_ar,
      nameEn: shift.name_en,
      startTime: shiftForEmployee(db, { ...shift }, employeeId).start_time,
      endTime: shiftForEmployee(db, { ...shift }, employeeId).end_time,
      rate: rates.has(Number(shift.id)) ? rates.get(Number(shift.id)) : null,
      // The department this shift is worked in, when it differs from his own.
      departmentId: departments.has(Number(shift.id)) ? departments.get(Number(shift.id)) : null,
    }));
}

/**
 * Writes the per-shift prices a form sent, and keeps the legacy single price in
 * step: shift_rate is the price of the assigned shift, nothing else.
 */
function applyShiftRates(db, employeeId, body) {
  const incoming = body.shift_rates;
  let touched = 0;
  if (incoming && typeof incoming === 'object' && !Array.isArray(incoming)) {
    for (const [shiftId, rate] of Object.entries(incoming)) {
      if (!Number(shiftId)) continue;
      setShiftRate(db, employeeId, Number(shiftId), rate === '' ? null : rate);
      touched += 1;
    }
  } else if (Array.isArray(incoming)) {
    for (const row of incoming) {
      const shiftId = Number(row.shift_id ?? row.shiftId);
      if (!shiftId) continue;
      setShiftRate(db, employeeId, shiftId, row.rate === '' ? null : row.rate);
      touched += 1;
    }
  }
  // The department of each shift, written after the prices so the row exists.
  const departments = body.shift_departments;
  if (departments && typeof departments === 'object' && !Array.isArray(departments)) {
    for (const [shiftId, departmentId] of Object.entries(departments)) {
      if (!Number(shiftId)) continue;
      setShiftDepartment(db, employeeId, Number(shiftId), departmentId);
    }
  }
  // The legacy field only writes a real number: an absent or empty value means
  // "not provided", never "delete the assigned shift's price".
  if (body.shift_rate != null && body.shift_rate !== '' && Number.isFinite(Number(body.shift_rate))) {
    const employee = get(db, 'SELECT * FROM employees WHERE id = ?', [employeeId]);
    const assigned = employee ? assignedShiftId(db, employee) : null;
    if (assigned) setShiftRate(db, employeeId, assigned, Number(body.shift_rate));
  }
  // The legacy single price mirrors the assigned shift's price, so an old screen
  // or an old import that reads it never shows a number the payroll ignores.
  const employee = get(db, 'SELECT * FROM employees WHERE id = ?', [employeeId]);
  const assigned = employee ? assignedShiftId(db, employee) : null;
  const rates = shiftRatesFor(db, employeeId);
  if (assigned && rates.has(Number(assigned))) {
    run(db, 'UPDATE employees SET shift_rate = ? WHERE id = ?', [rates.get(Number(assigned)), employeeId]);
  }
  return touched;
}

export function registerEmployeeRoutes(router) {
  router.get('/api/employees', (ctx) => {
    // The scope follows the permission, not the role name: the finance manager
    // and the accountant hold employees.view_all, so they see the directory like
    // HR does. Roles without it stay on their own file.
    const scope = employeeScope(ctx.db, ctx.user);
    if (scope.selfOnly) throw forbidden('Use /api/employees/:id for your own profile');

    const filters = [];
    const params = [];
    if (scope.departmentIds) {
      requirePerm(ctx.user, 'employees.view_department');
      if (!scope.departmentIds.length) throw forbidden();
      filters.push(`e.department_id IN (${scope.departmentIds.map(() => '?').join(',')})`);
      params.push(...scope.departmentIds);
    } else {
      requirePerm(ctx.user, 'employees.view_all');
    }

    const search = ctx.query.get('search');
    const departmentId = ctx.query.get('department_id');
    const branchId = ctx.query.get('branch_id');
    const status = ctx.query.get('status');
    const includeArchived = ctx.query.get('include_archived') === '1';
    const page = Math.max(1, Number(ctx.query.get('page') || 1));
    const pageSize = Math.min(200, Math.max(5, Number(ctx.query.get('pageSize') || 20)));

    if (!includeArchived) filters.push('e.archived_at IS NULL');
    if (search) {
      filters.push(
        `(instr(lower(e.first_name_ar), lower(?)) > 0 OR instr(lower(e.last_name_ar), lower(?)) > 0
          OR instr(lower(e.first_name_en), lower(?)) > 0 OR instr(lower(e.last_name_en), lower(?)) > 0
          OR instr(lower(e.employee_code), lower(?)) > 0 OR instr(lower(e.email), lower(?)) > 0
          OR instr(lower(e.job_title_ar), lower(?)) > 0 OR instr(lower(e.job_title_en), lower(?)) > 0)`,
      );
      params.push(search, search, search, search, search, search, search, search);
    }
    if (departmentId) {
      filters.push('e.department_id = ?');
      params.push(Number(departmentId));
    }
    if (branchId) {
      filters.push('e.branch_id = ?');
      params.push(Number(branchId));
    }
    if (status) {
      filters.push('e.employment_status = ?');
      params.push(status);
    }

    const where = filters.length ? `WHERE ${filters.join(' AND ')}` : '';
    const total = get(ctx.db, `SELECT COUNT(*) AS c FROM employees e ${where}`, params);
    const rows = all(
      ctx.db,
      `${BASE_SELECT} ${where} ORDER BY e.employee_code LIMIT ? OFFSET ?`,
      [...params, pageSize, (page - 1) * pageSize],
    );
    // Same rule as the employee file: HR always, and anyone the owner granted
    // the permission to on the access screen.
    const sensitive = ['super_admin', 'hr_manager'].includes(ctx.user.role) || can(ctx.user, 'employees.view_sensitive');

    return {
      page,
      pageSize,
      total: Number(total?.c || 0),
      items: rows.map((row) => shapeEmployee(row, { sensitive })),
    };
  });

  router.get('/api/employees/:id', (ctx) => {
    const id = Number(ctx.params.id);
    const row = get(ctx.db, `${BASE_SELECT} WHERE e.id = ?`, [id]);
    if (!row) throw notFound('الموظف غير موجود');

    const isSelf = ctx.user.employeeId === id;
    const isManager = ctx.user.employeeId === row.manager_id;
    const isHr = ['super_admin', 'hr_manager'].includes(ctx.user.role);
    const canViewAll = isHr || can(ctx.user, 'employees.view_all');
    if (!isSelf && !isManager && !canViewAll) throw forbidden();

    const sensitive = isHr || can(ctx.user, 'employees.view_sensitive');
    const records = all(
      ctx.db,
      `SELECT work_date, status, check_in_at, check_out_at, late_minutes, early_departure_minutes,
              overtime_minutes, worked_minutes
       FROM attendance_records WHERE employee_id = ? ORDER BY work_date DESC LIMIT 14`,
      [id],
    );
    const summary = get(
      ctx.db,
      `SELECT COUNT(*) AS days,
              SUM(CASE WHEN status IN ('present','late','remote') THEN 1 ELSE 0 END) AS present,
              SUM(CASE WHEN status = 'absent' THEN 1 ELSE 0 END) AS absent,
              SUM(late_minutes) AS late_minutes,
              SUM(worked_minutes) AS worked_minutes
       FROM attendance_records WHERE employee_id = ? AND work_date >= date('now','-30 day')`,
      [id],
    );
    const ownTimes = shiftTimesFor(ctx.db, id);
    // Every shift this employee works, with both names so the UI can stay Arabic.
    const shifts = all(
      ctx.db,
      `SELECT s.id, s.code, s.name_ar, s.name_en, s.start_time, s.end_time, es.is_primary
       FROM employee_shifts es JOIN shifts s ON s.id = es.shift_id
       WHERE es.employee_id = ? ORDER BY s.start_time`,
      [id],
    ).map((shift) => ({
      id: shift.id,
      code: shift.code,
      nameAr: shift.name_ar,
      nameEn: shift.name_en,
      startTime: shift.start_time,
      endTime: shift.end_time,
      // His own hours on this shift, when they differ from the shift's.
      ownTimes: ownTimes.get(Number(shift.id)) || null,
      isPrimary: Boolean(shift.is_primary),
    }));
    const balances = leaveBalancesFor(ctx.db, id, row);
    // The name this person signs in with, for the account line on their file.
    // It is not a secret the way a PIN or a password is, but it belongs to the
    // account rather than the employee record, so it is only handed to someone
    // who may edit accounts or to the person themselves.
    const accountRow = sensitive || isSelf
      ? get(
          ctx.db,
          `SELECT u.username, u.email, u.phone, u.is_active, r.key AS role_key
           FROM users u JOIN roles r ON r.id = u.role_id WHERE u.employee_id = ?`,
          [id],
        )
      : null;
    const account = accountRow
      ? {
          login: accountRow.username || accountRow.email || accountRow.phone || null,
          email: accountRow.email,
          role: accountRow.role_key,
          isActive: Boolean(accountRow.is_active),
        }
      : null;

    const leaves = all(
      ctx.db,
      `SELECT lr.*, lt.name_ar AS type_ar, lt.name_en AS type_en FROM leave_requests lr
       JOIN leave_types lt ON lt.id = lr.leave_type_id WHERE lr.employee_id = ?
       ORDER BY lr.submitted_at DESC LIMIT 10`,
      [id],
    );

    return {
      account,
      employee: {
        ...shapeEmployee(row, { sensitive }),
        shifts,
        // One price per shift: what the employee file edits.
        shiftRates: sensitive ? shiftRateRows(ctx.db, id) : undefined,
      },
      summary: {
        days: Number(summary?.days || 0),
        present: Number(summary?.present || 0),
        absent: Number(summary?.absent || 0),
        lateMinutes: Number(summary?.late_minutes || 0),
        workedHours: Math.round((Number(summary?.worked_minutes || 0) / 60) * 10) / 10,
      },
      attendance: records,
      balances,
      leaves,
      documents: all(
        ctx.db,
        `SELECT id, employee_id, doc_type, title, file_path, mime_type, byte_size, uploaded_by_user_id, uploaded_at
         FROM employee_documents WHERE employee_id = ? ORDER BY uploaded_at DESC, id DESC`,
        [id],
      )
        // A restricted document is not listed for someone who may not download
        // it, so a manager never sees a row that would refuse him.
        .filter((row) => canDownloadDocument(ctx.user, row, id))
        .map(shapeDocument),
    };
  });

  router.post('/api/employees', async (ctx) => {
    requirePerm(ctx.user, 'employees.manage');
    const body = await ctx.body();
    return createEmployeeRecord(ctx, body);
  });

  /**
   * A staff list registered as employees, with a login each.
   *
   * This is the path for a list that carries a name and a bank account and
   * nothing else: no salary, no hire date, no national ID. Those records are
   * deliberately incomplete — the hire date stays empty and the pay setup is
   * empty — so nothing false lands in a report later. The account number is
   * stored because the bank's transfer sheet needs it.
   */
  router.post('/api/employees/roster', async (ctx) => {
    requirePerm(ctx.user, 'employees.manage');
    const body = await ctx.body();
    const rows = Array.isArray(body.rows) ? body.rows : [];
    if (!rows.length) throw badRequest('مفيش أسماء في الطلب');
    if (rows.length > 300) throw badRequest('الحد الأقصى ٣٠٠ اسم في المرة');

    const department = get(ctx.db, 'SELECT id FROM departments WHERE id = ?', [Number(body.department_id)]);
    if (!department) throw badRequest('اختار القسم اللي هيتسجلوا فيه', { field: 'department_id' });
    const branch = body.branch_id
      ? get(ctx.db, 'SELECT id FROM branches WHERE id = ?', [Number(body.branch_id)])
      : get(ctx.db, 'SELECT id FROM branches ORDER BY id LIMIT 1');
    if (!branch) throw badRequest('مفيش فرع مسجل');

    const role = get(ctx.db, 'SELECT id FROM roles WHERE key = ?', ['employee']);
    if (!role) throw badRequest('دور الموظف مش موجود');
    const sharedPassword = body.password
      ? String(body.password)
      : config.randomTempPasswords
        ? null
        : '12345';

    const created = [];
    const skipped = [];
    transaction(ctx.db, () => {
      for (const row of rows) {
        const nameAr = String(row.name_ar || '').trim().replace(/\s+/g, ' ');
        const nameEn = String(row.name_en || '').trim().replace(/\s+/g, ' ');
        if (!nameAr || !nameEn) {
          skipped.push({ name_ar: nameAr, name_en: nameEn, reason: 'الاسم ناقص' });
          continue;
        }
        const account = normalizeAccount(row.account);
        const problem = accountProblem(account);
        if (problem) {
          skipped.push({ name_ar: nameAr, name_en: nameEn, reason: problem });
          continue;
        }
        const accountTaken = account
          ? get(ctx.db, 'SELECT e.id, e.employee_code FROM employees e WHERE e.bank_account = ?', [account])
          : null;
        if (accountTaken) {
          skipped.push({
            name_ar: nameAr,
            name_en: nameEn,
            reason: `رقم الحساب مسجل بالفعل للموظف ${accountTaken.employee_code}`,
            employee_code: accountTaken.employee_code,
          });
          continue;
        }

        // The username is what the owner hands out, so it is lowercase, readable
        // and made unique here rather than at the login screen.
        let username = String(row.username || nameEn).toLowerCase().replace(/[^a-z0-9._-]+/g, '.').replace(/^\.+|\.+$/g, '').slice(0, 28);
        if (!username) username = 'employee';
        let candidate = username;
        let attempt = 1;
        while (get(ctx.db, 'SELECT id FROM users WHERE lower(username) = lower(?)', [candidate])) {
          attempt += 1;
          candidate = `${username}${attempt}`;
        }
        username = candidate;

        const parts = nameEn.split(' ');
        const firstEn = parts[0];
        const lastEn = parts.slice(1).join(' ') || parts[0];
        const arabic = nameAr.split(' ');
        const firstAr = arabic[0];
        const lastAr = arabic.slice(1).join(' ') || arabic[0];

        const count = get(ctx.db, 'SELECT COUNT(*) AS c FROM employees');
        let code = `EMP-${String(Number(count.c) + 1).padStart(4, '0')}`;
        while (get(ctx.db, 'SELECT id FROM employees WHERE employee_code = ?', [code])) {
          code = `EMP-${String(Number(String(code).slice(4)) + 1).padStart(4, '0')}`;
        }
        // No address is invented for people who have none: the username is the
        // login, and the record keeps the address empty.
        const email = null;

        const employeeId = run(
          ctx.db,
          `INSERT INTO employees
             (company_id, employee_code, first_name_ar, last_name_ar, first_name_en, last_name_en, email,
              branch_id, department_id, hire_date, employment_status, contract_type, pay_basis,
              bank_account, annual_leave_balance, sick_leave_balance)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, '', 'active', 'full_time', 'per_shift', ?, 0, 0)`,
          [
            ctx.user.companyId, code, firstAr, lastAr, firstEn, lastEn, email,
            branch.id, department.id, account || null,
          ],
        ).lastInsertRowid;

        for (const leaveType of all(ctx.db, 'SELECT * FROM leave_types WHERE is_active = 1')) {
          const definition = LEAVE_TYPES.find((type) => type.key === leaveType.key);
          const entitled = definition
            ? Number(getSetting(ctx.db, definition.entitlementSetting, definition.defaultEntitlement))
            : 0;
          run(
            ctx.db,
            'INSERT INTO leave_balances (employee_id, leave_type_id, year, entitled_days) VALUES (?, ?, ?, ?)',
            [employeeId, leaveType.id, new Date().getFullYear(), entitled],
          );
        }

        const password = sharedPassword ?? temporaryPassword();
        run(
          ctx.db,
          `INSERT INTO users (company_id, email, username, password_hash, role_id, employee_id, is_active, must_change_password)
           VALUES (?, ?, ?, ?, ?, ?, 1, 1)`,
          [ctx.user.companyId, email, username, hashPassword(password), role.id, employeeId],
        );

        created.push({
          employee_id: employeeId,
          code,
          name_ar: nameAr,
          name_en: nameEn,
          account,
          username,
          password,
        });
      }
    });

    run(
      ctx.db,
      `INSERT INTO audit_logs (company_id, actor_user_id, action, entity_type, entity_id, after_json, ip)
       VALUES (?, ?, 'employee.roster', 'employee', NULL, ?, ?)`,
      [
        ctx.user.companyId,
        ctx.user.id,
        JSON.stringify({ created: created.length, skipped: skipped.length, codes: created.map((row) => row.code) }),
        ctx.ip || null,
      ],
    );

    return { created, skipped, createdCount: created.length, skippedCount: skipped.length };
  });

  /** The login state of one employee, for the account card on their record. */
  router.get('/api/employees/:id/account', (ctx) => {
    requirePerm(ctx.user, 'employees.manage');
    const id = Number(ctx.params.id);
    const employee = get(ctx.db, 'SELECT id, employee_code FROM employees WHERE id = ?', [id]);
    if (!employee) throw notFound('الموظف غير موجود');
    const user = get(
      ctx.db,
      `SELECT u.id, u.email, u.pin_hash, u.password_hash, u.must_change_pin, u.is_active,
              u.last_login_at, u.locked_until, r.key AS role_key
       FROM users u JOIN roles r ON r.id = u.role_id WHERE u.employee_id = ?`,
      [id],
    );
    return {
      employeeCode: employee.employee_code,
      account: user
        ? {
            userId: user.id,
            email: user.email,
            role: user.role_key,
            hasPin: Boolean(user.pin_hash),
            hasPassword: Boolean(user.password_hash),
            mustChangePin: Boolean(user.must_change_pin),
            isActive: Boolean(user.is_active),
            lastLoginAt: user.last_login_at,
            lockedUntil: user.locked_until,
          }
        : null,
    };
  });

  /**
   * Owner or HR issues a PIN. Without a body it generates one and returns it a
   * single time; with { pin } it sets exactly that. Either way the employee has
   * to choose their own PIN at the next sign-in.
   */
  router.post('/api/employees/:id/account/pin', async (ctx) => {
    requirePerm(ctx.user, 'employees.manage');
    const id = Number(ctx.params.id);
    const employee = get(ctx.db, 'SELECT * FROM employees WHERE id = ?', [id]);
    if (!employee) throw notFound('الموظف غير موجود');
    const body = await ctx.body();
    const pin = body.pin != null ? String(body.pin).trim() : generatePin();
    if (!isValidPin(pin)) {
      throw badRequest('The PIN must be 4 to 6 digits and not a simple sequence', { field: 'pin' });
    }

    let user = get(ctx.db, 'SELECT * FROM users WHERE employee_id = ?', [id]);
    if (!user) {
      const role = employeeRole(ctx.db);
      if (!role) throw badRequest('Unknown role');
      run(
        ctx.db,
        `INSERT INTO users (company_id, email, phone, pin_hash, must_change_pin, role_id, employee_id)
         VALUES (?, ?, ?, ?, 1, ?, ?)`,
        [ctx.user.companyId, employee.email || null, employee.phone || null, hashPin(pin), role.id, id],
      );
      user = get(ctx.db, 'SELECT * FROM users WHERE employee_id = ?', [id]);
    } else {
      assertMayManageLinkedAccount(ctx, user);
      run(
        ctx.db,
        `UPDATE users SET pin_hash = ?, must_change_pin = 1, failed_attempts = 0, locked_until = NULL,
                pin_updated_at = datetime('now') WHERE id = ?`,
        [hashPin(pin), user.id],
      );
      revokeSessions(ctx.db, user.id);
    }

    run(
      ctx.db,
      `INSERT INTO audit_logs (company_id, actor_user_id, action, entity_type, entity_id, after_json, ip)
       VALUES (?, ?, 'account.pin.issue', 'user', ?, ?, ?)`,
      [ctx.user.companyId, ctx.user.id, String(user.id), JSON.stringify({ employeeId: id, reset: true }), ctx.ip],
    );

    return {
      employeeCode: employee.employee_code,
      nameAr: `${employee.first_name_ar} ${employee.last_name_ar}`,
      nameEn: `${employee.first_name_en} ${employee.last_name_en}`,
      pin,
      mustChangePin: true,
    };
  });

  /** Switching an employee account off, or back on. */
  router.post('/api/employees/:id/account/active', async (ctx) => {
    requirePerm(ctx.user, 'employees.manage');
    const id = Number(ctx.params.id);
    const body = await ctx.body();
    const user = get(ctx.db, 'SELECT * FROM users WHERE employee_id = ?', [id]);
    if (!user) throw notFound('This employee has no account');
    if (user.id === ctx.user.id) throw badRequest('You cannot disable your own account');
    assertMayManageLinkedAccount(ctx, user);
    run(ctx.db, 'UPDATE users SET is_active = ? WHERE id = ?', [body.is_active ? 1 : 0, user.id]);
    if (!body.is_active) revokeSessions(ctx.db, user.id);
    return { ok: true, isActive: Boolean(body.is_active) };
  });

  router.patch('/api/employees/:id', async (ctx) => {
    // shift_ids replaces the employee's shift memberships when it is present.
    requirePerm(ctx.user, 'employees.manage');
    const id = Number(ctx.params.id);
    const existing = get(ctx.db, 'SELECT * FROM employees WHERE id = ?', [id]);
    if (!existing) throw notFound('الموظف غير موجود');
    const body = await ctx.body();

    // The email is the employee's unique key and how a login is matched to the
    // record, so a blank or duplicated one is refused here with a readable
    // message instead of letting the unique index throw a 500.
    if (body.email !== undefined) {
      // An empty value clears the address; the record keeps no placeholder.
      const email = String(body.email || '').trim();
      if (email) {
        const problem = employeeEmailProblem(ctx.db, email, id);
        if (problem) throw badRequest(problem, { field: 'email' });
        const taken = get(ctx.db, 'SELECT id FROM employees WHERE lower(email) = lower(?) AND id <> ?', [email, id]);
        if (taken) throw conflict(`البريد ${email} مستخدم لموظف تاني`, { field: 'email' });
      }
      body.email = email || null;
    }

    // The bank file carries the account as a plain number, so it is cleaned and
    // checked here rather than at the moment a payment file is made.
    if (body.bank_account !== undefined) {
      const problem = accountProblem(body.bank_account);
      if (problem) throw badRequest(problem, { field: 'bank_account' });
      body.bank_account = normalizeAccount(body.bank_account);
    }
    if (body.bank_name !== undefined) body.bank_name = String(body.bank_name || '').trim().slice(0, 120);
    if (body.pay_method !== undefined) {
      const method = String(body.pay_method || '').trim();
      if (!['bank', 'manual'].includes(method)) {
        throw badRequest('طريقة القبض لازم تكون بنك أو مانيوال', { field: 'pay_method' });
      }
      body.pay_method = method;
    }
    // Religion is a choice between two, or empty - never free text.
    if (body.religion !== undefined) {
      const raw = String(body.religion || '').trim();
      if (raw && !['muslim', 'christian'].includes(raw)) {
        throw badRequest('الديانة لازم تكون مسلم أو مسيحي، أو تسيبها فاضية', { field: 'religion' });
      }
      body.religion = raw || null;
    }

    // Shift membership is many-to-many: shift_ids replaces it when present.
    let shiftIdsUpdated = null;
    if (body.shift_ids !== undefined) {
      shiftIdsUpdated = [...new Set((body.shift_ids || []).map(Number).filter((id) => Number.isFinite(id)))];
      run(ctx.db, 'DELETE FROM employee_shifts WHERE employee_id = ?', [id]);
      shiftIdsUpdated.forEach((shiftId, index) => {
        run(
          ctx.db,
          'INSERT OR IGNORE INTO employee_shifts (employee_id, shift_id, is_primary) VALUES (?, ?, ?)',
          [id, shiftId, index === 0 ? 1 : 0],
        );
      });
      run(ctx.db, 'UPDATE employees SET shift_id = ? WHERE id = ?', [shiftIdsUpdated[0] ?? null, id]);
    }

    // His own hours on a shift: a pair keeps them, null goes back to the shift's.
    const timesUpdated = [];
    if (body.shift_times !== undefined) {
      if (!body.shift_times || typeof body.shift_times !== 'object' || Array.isArray(body.shift_times)) {
        throw badRequest('مواعيد الشفتات مش مكتوبة صح', { field: 'shift_times' });
      }
      const current = shiftTimesFor(ctx.db, id);
      for (const [key, value] of Object.entries(body.shift_times)) {
        const shift = get(ctx.db, 'SELECT id, name_ar FROM shifts WHERE id = ?', [Number(key)]);
        if (!shift) throw badRequest('الشفت مش موجود', { field: 'shift_times' });
        const times = value ? { startTime: String(value.start || ''), endTime: String(value.end || '') } : null;
        if (times && (!isShiftTime(times.startTime) || !isShiftTime(times.endTime))) {
          throw badRequest(`اكتب ميعاد البداية والنهاية لـ ${shift.name_ar}`, { field: 'shift_times' });
        }
        if (times && times.startTime === times.endTime) {
          throw badRequest(`ميعاد البداية والنهاية لـ ${shift.name_ar} لازم يكونوا مختلفين`, { field: 'shift_times' });
        }
        const before = current.get(Number(shift.id)) || null;
        if (before?.startTime === times?.startTime && before?.endTime === times?.endTime) continue;
        timesUpdated.push({ shiftId: Number(shift.id), before, after: times });
      }
      // Checked as a whole first, so one bad pair saves none of them.
      for (const row of timesUpdated) setShiftTimes(ctx.db, id, row.shiftId, row.after);
      if (timesUpdated.length) {
        run(
          ctx.db,
          `INSERT INTO audit_logs (company_id, actor_user_id, action, entity_type, entity_id, before_json, after_json, ip)
           VALUES (?, ?, 'employee.shift_times', 'employee', ?, ?, ?, ?)`,
          [
            ctx.user.companyId, ctx.user.id, String(id),
            JSON.stringify(timesUpdated.map((row) => ({ shiftId: row.shiftId, ...(row.before || {}) }))),
            JSON.stringify(timesUpdated.map((row) => ({ shiftId: row.shiftId, ...(row.after || {}) }))),
            ctx.ip,
          ],
        );
      }
    }
    if (body.bank_order !== undefined) {
      const place = body.bank_order === '' || body.bank_order === null ? null : Number(body.bank_order);
      if (place !== null && (!Number.isInteger(place) || place < 1 || place > 9999)) {
        throw badRequest('الترتيب في ملف البنك لازم يكون رقم صحيح من ١', { field: 'bank_order' });
      }
      body.bank_order = place;
    }

    // Punching from anywhere is the owner's call, not the clerk's: the flag is
    // handled apart from the rest of the record, refused without the permission,
    // and written to the audit log with the value it replaced.
    let locationFlag = null;
    if (body.allow_any_location !== undefined) {
      if (!can(ctx.user, 'attendance.exempt_location')) {
        throw forbidden('إذن التسجيل من أي مكان بيعدّله صاحب العمل أو الأدمن بس');
      }
      locationFlag = body.allow_any_location ? 1 : 0;
      delete body.allow_any_location;
    }

    // The basis locks one side of the pay: a monthly employee cannot be given
    // shift prices, and a per-shift employee cannot be given a monthly salary.
    // A locked value is ignored, never written and never cleared.
    const basis = (body.pay_basis ?? existing.pay_basis ?? 'per_shift') === 'monthly' ? 'monthly' : 'per_shift';
    const ignored = [];
    if (basis === 'monthly' && body.shift_rates !== undefined) {
      delete body.shift_rates;
      ignored.push('shift_rates');
    }
    if (basis === 'per_shift' && body.monthly_salary !== undefined) {
      delete body.monthly_salary;
      ignored.push('monthly_salary');
    }
    // A price is only accepted for a shift the employee is actually on. Unticking
    // a shift stops its price being used; the stored number is kept, not deleted.
    if (body.shift_rates && typeof body.shift_rates === 'object') {
      const members = new Set(
        all(ctx.db, 'SELECT shift_id FROM employee_shifts WHERE employee_id = ?', [id]).map((row) => Number(row.shift_id)),
      );
      if (members.size) {
        const outside = Object.keys(body.shift_rates).map(Number).filter((shiftId) => shiftId && !members.has(shiftId));
        if (outside.length) {
          const codes = all(
            ctx.db,
            `SELECT code FROM shifts WHERE id IN (${outside.map(() => '?').join(',')})`,
            outside,
          ).map((row) => row.code);
          throw badRequest(
            `الشفت مش متعلّم على الموظف، فمينفعش يتحدد له سعر: ${codes.join(', ')}`,
            { field: 'shift_rates', shifts: codes },
          );
        }
      }
    }
    const editable = {
      first_name_ar: 'first_name_ar', last_name_ar: 'last_name_ar', first_name_en: 'first_name_en',
      last_name_en: 'last_name_en', phone: 'phone', address: 'address', national_id: 'national_id',
      birth_date: 'birth_date', gender: 'gender', branch_id: 'branch_id', department_id: 'department_id',
      job_title_ar: 'job_title_ar', job_title_en: 'job_title_en', manager_id: 'manager_id',
      hire_date: 'hire_date', employment_status: 'employment_status', contract_type: 'contract_type',
      basic_salary: 'basic_salary', shift_rate: 'shift_rate', pay_basis: 'pay_basis',
      monthly_salary: 'monthly_salary', shift_id: 'shift_id', annual_leave_balance: 'annual_leave_balance',
      sick_leave_balance: 'sick_leave_balance', emergency_contact_name: 'emergency_contact_name',
      emergency_contact_phone: 'emergency_contact_phone', email: 'email',
      bank_name: 'bank_name', bank_account: 'bank_account', hourly_rate: 'hourly_rate',
      religion: 'religion', pay_method: 'pay_method', bank_order: 'bank_order',
    };
    const sets = [];
    const params = [];
    for (const [key, column] of Object.entries(editable)) {
      if (body[key] === undefined) continue;
      sets.push(`${column} = ?`);
      params.push(body[key] === '' ? null : body[key]);
    }
    const hasRates =
      body.shift_rates !== undefined ||
      body.shift_rate !== undefined ||
      body.shift_departments !== undefined;
    if (!sets.length && shiftIdsUpdated === null && !hasRates && locationFlag === null && body.shift_times === undefined) {
      throw badRequest('Nothing to update');
    }
    if (sets.length) {
      sets.push("updated_at = datetime('now')");
      run(ctx.db, `UPDATE employees SET ${sets.join(', ')} WHERE id = ?`, [...params, id]);
    }

    const ratesTouched = applyShiftRates(ctx.db, id, body);

    if (locationFlag !== null) {
      run(ctx.db, "UPDATE employees SET allow_any_location = ?, updated_at = datetime('now') WHERE id = ?", [
        locationFlag,
        id,
      ]);
      run(
        ctx.db,
        `INSERT INTO audit_logs (company_id, actor_user_id, action, entity_type, entity_id, before_json, after_json, ip)
         VALUES (?, ?, 'employee.location_exemption', 'employee', ?, ?, ?, ?)`,
        [
          ctx.user.companyId,
          ctx.user.id,
          String(id),
          JSON.stringify({ allowAnyLocation: Number(existing.allow_any_location) === 1 }),
          JSON.stringify({ allowAnyLocation: locationFlag === 1 }),
          ctx.ip,
        ],
      );
    }

    const after = get(ctx.db, 'SELECT * FROM employees WHERE id = ?', [id]);
    run(
      ctx.db,
      `INSERT INTO audit_logs (company_id, actor_user_id, action, entity_type, entity_id, before_json, after_json, ip)
       VALUES (?, ?, 'employee.update', 'employee', ?, ?, ?, ?)`,
      [ctx.user.companyId, ctx.user.id, String(id), JSON.stringify(existing), JSON.stringify(after), ctx.ip],
    );
    return {
      employee: shapeEmployee({ ...after, department_ar: '', department_en: '' }, { sensitive: true }),
      shiftRates: shiftRateRows(ctx.db, id),
      shiftRatesTouched: ratesTouched,
      ignoredFields: ignored,
      shiftIds:
        shiftIdsUpdated ??
        all(ctx.db, 'SELECT shift_id FROM employee_shifts WHERE employee_id = ?', [id]).map((row) => row.shift_id),
    };
  });

  /**
   * Who may touch one employee's documents: the same rule the employee record
   * itself uses, so a document is never reachable past the record's own guard.
   */
  function assertCanSeeEmployee(ctx, employee) {
    const isSelf = ctx.user.employeeId === employee.id;
    const isManager = ctx.user.employeeId === employee.manager_id;
    const isHr = ['super_admin', 'hr_manager'].includes(ctx.user.role);
    if (!isSelf && !isManager && !isHr && !can(ctx.user, 'employees.view_all')) throw forbidden();
  }

  /**
   * Upload one document. The file travels as base64 in the JSON body, which
   * keeps the server on the standard library alone; the size cap is enforced
   * here and again by the body reader.
   */
  router.post('/api/employees/:id/documents', async (ctx) => {
    requirePerm(ctx.user, 'employees.manage');
    const id = Number(ctx.params.id);
    const employee = get(ctx.db, 'SELECT * FROM employees WHERE id = ?', [id]);
    if (!employee) throw notFound('الموظف غير موجود');

    const body = await readJsonBody(ctx.req, Math.ceil(MAX_DOCUMENT_BYTES * 1.4) + 4096);
    const docType = String(body.docType || 'other').trim();
    if (!DOCUMENT_TYPES.includes(docType)) throw badRequest('نوع المستند غير معروف');
    const filename = displayName(body.filename);
    const title = String(body.title || '').trim().slice(0, 160) || filename;
    const mimeType = String(body.mimeType || '').trim().slice(0, 120) || null;

    const stored = saveDocument({ employeeId: id, filename, dataBase64: body.data });
    const result = run(
      ctx.db,
      `INSERT INTO employee_documents
         (employee_id, doc_type, title, file_path, mime_type, byte_size, content, uploaded_by_user_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [id, docType, title, stored.storedName, mimeType, stored.byteSize, stored.content, ctx.user.id],
    );
    const row = get(ctx.db, 'SELECT * FROM employee_documents WHERE id = ?', [Number(result.lastInsertRowid)]);
    run(
      ctx.db,
      `INSERT INTO audit_logs (company_id, actor_user_id, action, entity_type, entity_id, after_json, ip)
       VALUES (?, ?, 'employee.document.upload', 'employee', ?, ?, ?)`,
      [ctx.user.companyId, ctx.user.id, String(id), JSON.stringify({ documentId: row.id, title, docType }), ctx.ip],
    );
    return { document: shapeDocument(row) };
  });

  /** The stored file itself, streamed as a download under its own name. */
  router.get('/api/employees/:id/documents/:docId/file', (ctx) => {
    const id = Number(ctx.params.id);
    const docId = Number(ctx.params.docId);
    const employee = get(ctx.db, 'SELECT * FROM employees WHERE id = ?', [id]);
    if (!employee) throw notFound('الموظف غير موجود');
    assertCanSeeEmployee(ctx, employee);
    const doc = get(ctx.db, 'SELECT * FROM employee_documents WHERE id = ? AND employee_id = ?', [docId, id]);
    if (!doc) throw notFound('المستند غير موجود');
    // The national ID scan and the medical report are for HR, the owner and the
    // employee himself; anyone else who reaches the record is refused the file.
    if (!canDownloadDocument(ctx.user, doc, id)) {
      throw forbidden('المستند ده متاح للموارد البشرية وصاحب العمل والموظف نفسه فقط');
    }

    // The bytes come from the row; a document uploaded before the change still
    // reads from its old file on disk.
    let bytes = doc.content ? Buffer.from(doc.content) : null;
    if (!bytes && doc.file_path) {
      try {
        bytes = fs.readFileSync(absoluteDocumentPath(doc.file_path));
      } catch {
        bytes = null;
      }
    }
    if (!bytes || !bytes.length) throw notFound('ملف المستند غير موجود');

    // Downloads carry the document's own title, with the stored file's extension.
    const extension = (String(doc.file_path || '').match(/\.[a-z0-9]{1,8}$/i) || [''])[0];
    const shown = `${String(doc.title || 'document').replace(/[\\/:*?"<>|]/g, ' ').trim() || 'document'}${extension}`;
    const ascii = shown.replace(/[^\x20-\x7e]/g, '_').replace(/"/g, '');
    ctx.res.writeHead(200, {
      'content-type': doc.mime_type || 'application/octet-stream',
      'content-length': bytes.length,
      'content-disposition': `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(shown)}`,
      'cache-control': 'private, no-store',
    });
    ctx.res.end(bytes);
    return undefined;
  });

  /** Removing a document takes the row and the stored bytes together. */
  router.delete('/api/employees/:id/documents/:docId', (ctx) => {
    requirePerm(ctx.user, 'employees.manage');
    const id = Number(ctx.params.id);
    const docId = Number(ctx.params.docId);
    const doc = get(ctx.db, 'SELECT * FROM employee_documents WHERE id = ? AND employee_id = ?', [docId, id]);
    if (!doc) throw notFound('المستند غير موجود');
    run(ctx.db, 'DELETE FROM employee_documents WHERE id = ?', [docId]);
    removeDocumentFile(doc.file_path);
    run(
      ctx.db,
      `INSERT INTO audit_logs (company_id, actor_user_id, action, entity_type, entity_id, before_json, ip)
       VALUES (?, ?, 'employee.document.delete', 'employee', ?, ?, ?)`,
      [ctx.user.companyId, ctx.user.id, String(id), JSON.stringify({ documentId: docId, title: doc.title }), ctx.ip],
    );
    return { deleted: true };
  });

  router.post('/api/employees/:id/archive', async (ctx) => {
    requirePerm(ctx.user, 'employees.manage');
    const id = Number(ctx.params.id);
    const existing = get(ctx.db, 'SELECT * FROM employees WHERE id = ?', [id]);
    if (!existing) throw notFound('الموظف غير موجود');
    const body = await ctx.body();
    const reason = String(body.reason || '').trim();
    if (reason.length < 5) throw badRequest('An archive reason is required');
    if (existing.id === ctx.user.employeeId) throw badRequest('You cannot archive your own record');
    const linked = get(ctx.db, 'SELECT * FROM users WHERE employee_id = ?', [id]);
    assertMayManageLinkedAccount(ctx, linked);

    run(
      ctx.db,
      `UPDATE employees SET archived_at = datetime('now'), employment_status = 'terminated', updated_at = datetime('now')
       WHERE id = ?`,
      [id],
    );
    run(ctx.db, 'UPDATE users SET is_active = 0 WHERE employee_id = ?', [id]);
    if (linked) revokeSessions(ctx.db, linked.id);
    run(
      ctx.db,
      `INSERT INTO audit_logs (company_id, actor_user_id, action, entity_type, entity_id, before_json, after_json, ip)
       VALUES (?, ?, 'employee.archive', 'employee', ?, ?, ?, ?)`,
      [ctx.user.companyId, ctx.user.id, String(id), JSON.stringify(existing), JSON.stringify({ reason }), ctx.ip],
    );
    return { ok: true };
  });
}

export { currentEmployee };

/* The one place an employee record is created. The single-employee form and
   the bulk import both come through here, so balances, shifts, the audit
   entry and the code sequence cannot drift apart between the two. */
export async function createEmployeeRecord(ctx, body) {
  const required = ['first_name_ar', 'last_name_ar', 'first_name_en', 'last_name_en', 'department_id', 'branch_id', 'hire_date'];
  const missing = required.filter((f) => !body[f]);
  if (missing.length) throw badRequest(`Missing fields: ${missing.join(', ')}`);
  if (!isRealDate(String(body.hire_date))) throw badRequest('hire_date (YYYY-MM-DD) is required', { field: 'hire_date' });
  if (body.birth_date && !isRealDate(String(body.birth_date))) {
    throw badRequest('birth_date must be a real YYYY-MM-DD date', { field: 'birth_date' });
  }

  // An email is not required: people sign in with a username, and the owner does
  // not have an address for everyone. Nothing is stored in its place.
  // How he is paid: bank to the account on the record, or cash by hand.
  if (body.pay_method !== undefined && !['bank', 'manual'].includes(String(body.pay_method))) {
    throw badRequest('طريقة القبض لازم تكون بنك أو مانيوال', { field: 'pay_method' });
  }

  const email = body.email ? String(body.email).trim() : null;
  if (email) {
    const problem = employeeEmailProblem(ctx.db, email);
    if (problem) throw badRequest(problem, { field: 'email' });
    const emailTaken = get(ctx.db, 'SELECT id FROM employees WHERE lower(email) = lower(?)', [email]);
    if (emailTaken) throw conflict('An employee with this email already exists');
  }

  const count = get(ctx.db, 'SELECT COUNT(*) AS c FROM employees');
  const code = body.employee_code || `EMP-${String(Number(count.c) + 1).padStart(4, '0')}`;
  const defaultShift = get(ctx.db, 'SELECT id FROM shifts WHERE is_active = 1 ORDER BY id LIMIT 1');

  // The bank account travels with the record so the transfer sheet can be made
  // without a second pass over 130 employee files.
  if (body.bank_account !== undefined) {
    const problem = accountProblem(body.bank_account);
    if (problem) throw badRequest(problem, { field: 'bank_account' });
  }
  const bankAccount = normalizeAccount(body.bank_account) || null;
  const bankName = String(body.bank_name || '').trim().slice(0, 120) || null;

  const inserted = run(
    ctx.db,
    `INSERT INTO employees
       (company_id, employee_code, first_name_ar, last_name_ar, first_name_en, last_name_en, email, phone,
        address, national_id, birth_date, gender, religion, branch_id, department_id, job_title_ar, job_title_en,
        manager_id, hire_date, employment_status, contract_type, basic_salary, shift_rate, shift_id,
        pay_basis, monthly_salary, hourly_rate,
        annual_leave_balance, sick_leave_balance, emergency_contact_name, emergency_contact_phone,
        bank_name, bank_account, pay_method)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      ctx.user.companyId, code, body.first_name_ar, body.last_name_ar, body.first_name_en, body.last_name_en,
      email, body.phone || null, body.address || null, body.national_id || null, body.birth_date || null,
      body.gender || null,
      ['muslim', 'christian'].includes(body.religion) ? body.religion : null,
      Number(body.branch_id), Number(body.department_id), body.job_title_ar || null,
      body.job_title_en || null, body.manager_id ? Number(body.manager_id) : null, body.hire_date,
      body.employment_status || 'active', body.contract_type || 'full_time',
      body.basic_salary != null ? Number(body.basic_salary) : null,
      body.shift_rate != null ? Number(body.shift_rate) : null,
      body.shift_id ? Number(body.shift_id) : defaultShift?.id,
      ['monthly', 'hourly'].includes(body.pay_basis) ? body.pay_basis : 'per_shift',
      body.monthly_salary != null && body.monthly_salary !== '' ? Number(body.monthly_salary) : null,
      body.hourly_rate != null && body.hourly_rate !== '' ? Number(body.hourly_rate) : null,
      Number(getSetting(ctx.db, 'leave.annual_entitlement', 15)),
      Number(getSetting(ctx.db, 'leave.sick_entitlement', 14)),
      body.emergency_contact_name || null, body.emergency_contact_phone || null,
      bankName, bankAccount,
      body.pay_method === 'manual' ? 'manual' : 'bank',
    ],
  );
  const employeeId = inserted.lastInsertRowid;
  // Per-shift prices sent with the new employee land in the price table, and the
  // legacy shift_rate follows the assigned shift's price.
  applyShiftRates(ctx.db, employeeId, body);

  const year = new Date().getFullYear();
  for (const leaveType of all(ctx.db, 'SELECT * FROM leave_types WHERE is_active = 1')) {
    const definition = LEAVE_TYPES.find((type) => type.key === leaveType.key);
    const entitled = definition
      ? Number(getSetting(ctx.db, definition.entitlementSetting, definition.defaultEntitlement))
      : 0;
    run(
      ctx.db,
      'INSERT INTO leave_balances (employee_id, leave_type_id, year, entitled_days) VALUES (?, ?, ?, ?)',
      [employeeId, leaveType.id, year, entitled],
    );
  }

  // Shifts are many-to-many: an employee can work more than one.
  const shiftIds = Array.isArray(body.shift_ids)
    ? [...new Set(body.shift_ids.map(Number).filter((id) => Number.isFinite(id)))]
    : body.shift_id
      ? [Number(body.shift_id)]
      : [];
  for (const shiftId of shiftIds) {
    run(ctx.db, 'INSERT OR IGNORE INTO employee_shifts (employee_id, shift_id, is_primary) VALUES (?, ?, ?)', [
      employeeId,
      shiftId,
      shiftId === shiftIds[0] ? 1 : 0,
    ]);
  }

  // Every employee gets a code + PIN account; email and password are the
  // owner/HR way in, not the employee way in.
  let userId = null;
  let issuedPin = null;
  if (body.create_user !== false) {
    const role = employeeRole(ctx.db);
    if (!role) throw badRequest('Unknown role');
    const pin = body.pin ? String(body.pin).trim() : generatePin();
    if (!isValidPin(pin)) throw badRequest('The PIN must be 4 to 6 digits and not a simple sequence');
    issuedPin = pin;
    userId = run(
      ctx.db,
      `INSERT INTO users (company_id, email, phone, password_hash, pin_hash, must_change_pin, role_id, employee_id)
       VALUES (?, ?, ?, ?, ?, 1, ?, ?)`,
      [
        ctx.user.companyId,
        email,
        body.phone || null,
        body.temporary_password ? hashPassword(body.temporary_password) : null,
        hashPin(pin),
        role.id,
        employeeId,
      ],
    ).lastInsertRowid;
  }

  run(
    ctx.db,
    `INSERT INTO audit_logs (company_id, actor_user_id, action, entity_type, entity_id, after_json, ip)
     VALUES (?, ?, 'employee.create', 'employee', ?, ?, ?)`,
    [ctx.user.companyId, ctx.user.id, String(employeeId), JSON.stringify({ code, email: body.email }), ctx.ip],
  );

  // The PIN is shown once, to the admin who created the account, and is never
  // stored or returned in plain text again.
  return { id: employeeId, code, userId, shiftIds, account: userId ? { userId, pin: issuedPin } : null };
}
