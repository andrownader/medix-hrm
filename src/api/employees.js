import { IN_PEOPLE, allManagers, managedPeople, managersFor, scopeFor, shiftsToAnswerOn, sitsAnywhere } from '../services/managers.js';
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
import { requirePerm } from './core.js';
import { can, canAny, generatePin, hashPassword, hashPin, isValidPin, revokeSessions, temporaryPassword } from '../auth.js';
import { LEAVE_TYPES } from '../leave-types.js';
import { openBalances } from '../services/shift-balances.js';
import { REPRESENTATIVE, STAFF_ROLES, isRepresentative, representative } from '../services/representatives.js';
import { parseWeeklyOff, readWeeklyOff, weeklyOffNames } from '../services/weekly-off.js';
import { notifyEmployee } from '../services/notify.js';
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
import { freeLeaveDays, leaveRules } from '../services/leave-rules.js';
import { changeCard } from '../services/leave-rework.js';
import { repriceDrafts } from './holidays.js';
import {
  PAY_COLUMNS, PAY_FIELDS, PAY_MISSING, askForPay, payIsMissing, refusePayFields, seesPay, waitingForPay, withoutPay, writesPay,
} from '../services/employee-pay.js';
import { accountOf, freeUsername, givePosition, otherSystemManagers, positionOf, settleAccount } from '../services/positions.js';
import { accountsOf } from '../services/seats.js';
import { leaveAllSeats } from '../services/managers.js';

const roleId = (db, key = 'employee') => get(db, 'SELECT id FROM roles WHERE key = ?', [key])?.id;

/**
 * What somebody is when his file is made. HR adds employees and representatives; every
 * other position is chosen on the card, by whoever holds `positions.manage`.
 */
function readNewRole(value) {
  const role = value || 'employee';
  if (!STAFF_ROLES.includes(role)) throw badRequest('الإضافة لموظف أو مندوب. أي منصب تاني بيتحدد من «المنصب» في كارته بعد الحفظ.', { field: 'role' });
  return role;
}

/** The next free EMP number. */
function nextCode(db) {
  let number = Number(get(db, 'SELECT COUNT(*) AS c FROM employees').c) + 1;
  const code = () => `EMP-${String(number).padStart(4, '0')}`;
  while (get(db, 'SELECT id FROM employees WHERE employee_code = ?', [code()])) number += 1;
  return code();
}

function accountRoleKey(db, userRow) {
  return get(db, 'SELECT key FROM roles WHERE id = ?', [userRow.role_id])?.key || null;
}

/**
 * PIN, active and archive on a manager's account are for whoever manages accounts.
 * Somebody who sits in a manager's place counts as one whatever his account says,
 * and even before he has an account.
 */
function assertMayManageLinkedAccount(ctx, userRow, employeeId) {
  const roleKey = userRow ? accountRoleKey(ctx.db, userRow) : 'employee';
  if (STAFF_ROLES.includes(roleKey) && !sitsAnywhere(ctx.db, employeeId)) return;
  if (!can(ctx.user, 'users.manage')) throw forbidden();
  if (roleKey === 'super_admin' && otherSystemManagers(ctx.db, userRow.id) === 0) {
    throw forbidden();
  }
}

/** Who sees which employees, decided by permission rather than by role name. */
function employeeScope(db, user) {
  if (can(user, 'employees.view_all')) return { all: true };
  if (can(user, 'employees.view_department')) {
    return scopeFor(db, user);
  }
  return { selfOnly: true, employeeId: user.employeeId };
}

/** What a viewer gets of a file beyond the name, the work and the contact details. */
function viewOf(user, employeeId = null) {
  return {
    personal: can(user, 'employees.view_personal') || (employeeId != null && user.employeeId === employeeId),
    pay: seesPay(user),
    // Waiting for pay is not an amount: whoever adds people sees it too.
    payState: seesPay(user) || can(user, 'employees.manage'),
  };
}

function shapeEmployee(row, { personal, pay, payState }) {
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
    gender: row.gender,
    departmentId: row.department_id,
    departmentAr: row.department_ar,
    departmentEn: row.department_en,
    branchId: row.branch_id,
    branchAr: row.branch_ar,
    branchEn: row.branch_en,
    jobTitleAr: row.job_title_ar,
    jobTitleEn: row.job_title_en,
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
    // Cleared by the owner to punch in and out from anywhere, not just the branch.
    allowAnyLocation: Number(row.allow_any_location) === 1,
    // His fixed days off in the week; null follows his shift and the company.
    weeklyOffDays: parseWeeklyOff(row.weekly_off_days),
    isRepresentative: Boolean(row.is_representative),
    // Personal data: HR, the owner, the system manager and the person himself.
    ...(personal
      ? { nationalId: row.national_id, birthDate: row.birth_date, address: row.address, religion: row.religion || null }
      : {}),
    // Money, and how it is paid: the owner, the system manager and finance. The
    // keys are left out for everybody else, so nothing hints at a number.
    ...(pay
      ? {
          payBasis: row.pay_basis || 'per_shift',
          basicSalary: row.basic_salary,
          shiftRate: row.shift_rate,
          monthlySalary: row.monthly_salary,
          hourlyRate: row.hourly_rate,
          // A share of his own work, beside a monthly part that may be empty.
          payByPercent: Number(row.pay_by_percent) === 1,
          workPercent: row.work_percent,
          // Bank transfer or cash: the bank file only carries the bank ones.
          payMethod: row.pay_method === 'manual' ? 'manual' : 'bank',
          bankName: row.bank_name,
          bankAccount: row.bank_account,
        }
      : {}),
    ...(payState ? { payPending: Boolean(row.pay_missing) } : {}),
  };
}

const BASE_SELECT = `
  SELECT e.*, d.name_ar AS department_ar, d.name_en AS department_en,
         b.name_ar AS branch_ar, b.name_en AS branch_en,
         s.name_ar AS shift_ar, s.name_en AS shift_en, ${PAY_MISSING} AS pay_missing, ${representative()} AS is_representative
  FROM employees e
  JOIN departments d ON d.id = e.department_id
  JOIN branches b ON b.id = e.branch_id
  LEFT JOIN shifts s ON s.id = e.shift_id
`;

/**
 * Who this person answers to, from the same place his requests are sent by: the
 * managers of his department on each shift he works. A manager answers to the
 * administrative manager, and an empty list means the system manager.
 */
function managersOf(db, employee) {
  const account = accountOf(db, employee.id);
  if (['owner', 'super_admin'].includes(account?.role)) return [];
  const above = account?.role === 'admin_manager' ? 'owner' : allManagers(db).has(Number(employee.id)) ? 'admin_manager' : null;
  const found = new Map();
  if (above) {
    for (const holder of accountsOf(db, above)) if (holder.employeeId) found.set(Number(holder.employeeId), []);
  } else {
    const shifts = shiftsToAnswerOn(db, employee.id);
    for (const shiftId of shifts.length ? shifts : [null]) {
      for (const id of managersFor(db, { departmentId: employee.department_id, shiftId })) {
        if (id === Number(employee.id)) continue;
        found.set(id, [...(found.get(id) || []), shiftId].filter(Boolean));
      }
    }
  }
  return [...found].map(([id, shiftIds]) => {
    const row = get(db, 'SELECT first_name_ar, last_name_ar, first_name_en, last_name_en FROM employees WHERE id = ?', [id]);
    return { id, nameAr: `${row.first_name_ar} ${row.last_name_ar}`, nameEn: `${row.first_name_en} ${row.last_name_en}`, shiftIds };
  });
}

/** How many days he may take without a deduction, and where the number comes from. */
function freeLeaveOf(db, employee) {
  const rules = leaveRules(db);
  const own = employee.free_leave_days == null ? null : Number(employee.free_leave_days);
  const chemist = Number(get(db, 'SELECT is_chemists FROM departments WHERE id = ?', [employee.department_id])?.is_chemists) === 1;
  return {
    days: freeLeaveDays(db, employee.id, rules),
    own,
    general: chemist ? rules.chemistDays : rules.otherDays,
    source: own != null ? 'own' : chemist ? 'chemist' : 'everybody',
    period: rules.period,
  };
}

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
  if (incoming && typeof incoming === 'object') {
    for (const [shiftId, rate] of Object.entries(incoming)) {
      if (!Number(shiftId)) continue;
      setShiftRate(db, employeeId, Number(shiftId), rate === '' ? null : rate);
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

/** The person himself, whoever sees everybody, and a manager for the people he manages. */
function assertCanSeeEmployee(ctx, employeeId) {
  if (ctx.user.employeeId === employeeId || can(ctx.user, 'employees.view_all')) return;
  if (can(ctx.user, 'employees.view_department') && managedPeople(ctx.db, ctx.user).has(employeeId)) return;
  throw forbidden();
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
    if (scope.people) {
      requirePerm(ctx.user, 'employees.view_department');
      filters.push(`e.id ${IN_PEOPLE}`);
      params.push(scope.people);
    } else {
      requirePerm(ctx.user, 'employees.view_all');
    }

    const search = ctx.query.get('search');
    const departmentId = ctx.query.get('department_id');
    const branchId = ctx.query.get('branch_id');
    const status = ctx.query.get('status');
    const role = ctx.query.get('role');
    const includeArchived = ctx.query.get('include_archived') === '1';
    const page = Math.max(1, Math.trunc(Number(ctx.query.get('page'))) || 1);
    const pageSize = Math.min(200, Math.max(5, Math.trunc(Number(ctx.query.get('pageSize'))) || 20));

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
    if (role === 'none') {
      filters.push('NOT EXISTS (SELECT 1 FROM users u WHERE u.employee_id = e.id AND u.is_active = 1)');
    } else if (role) {
      filters.push(
        'EXISTS (SELECT 1 FROM users u JOIN roles r ON r.id = u.role_id WHERE u.employee_id = e.id AND u.is_active = 1 AND r.key = ?)',
      );
      params.push(role);
    }

    const where = filters.length ? `WHERE ${filters.join(' AND ')}` : '';
    const total = get(ctx.db, `SELECT COUNT(*) AS c FROM employees e ${where}`, params);
    const rows = all(
      ctx.db,
      `${BASE_SELECT} ${where} ORDER BY e.employee_code LIMIT ? OFFSET ?`,
      [...params, pageSize, (page - 1) * pageSize],
    );
    return {
      page,
      pageSize,
      total: Number(total?.c || 0),
      items: rows.map((row) => shapeEmployee(row, viewOf(ctx.user, row.id))),
    };
  });

  /** Everybody still without pay: the short list finance works through. */
  router.get('/api/employees/pay-waiting', (ctx) => {
    if (!writesPay(ctx.user)) throw forbidden();
    return { items: waitingForPay(ctx.db) };
  });

  router.get('/api/employees/:id', (ctx) => {
    const id = Number(ctx.params.id);
    const row = get(ctx.db, `${BASE_SELECT} WHERE e.id = ?`, [id]);
    if (!row) throw notFound('الموظف غير موجود');

    assertCanSeeEmployee(ctx, id);
    const isSelf = ctx.user.employeeId === id;
    const view = viewOf(ctx.user, id);
    // The money offices open the card for the pay. Days and leave are for the
    // person, his managers and HR.
    const seesWork = isSelf || canAny(ctx.user, ['attendance.view_all', 'attendance.view_department']);
    const records = !seesWork ? [] : all(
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
    const balances = seesWork && !row.is_representative ? leaveBalancesFor(ctx.db, id, row) : [];
    // The name this person signs in with, for the account line on their file.
    // It is not a secret the way a PIN or a password is, but it belongs to the
    // account rather than the employee record, so it is only handed to someone
    // who may edit accounts or to the person themselves.
    const accountRow = isSelf || canAny(ctx.user, ['employees.manage', 'users.manage'])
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

    const leaves = !seesWork ? [] : all(
      ctx.db,
      `SELECT lr.*, lt.name_ar AS type_ar, lt.name_en AS type_en FROM leave_requests lr
       JOIN leave_types lt ON lt.id = lr.leave_type_id WHERE lr.employee_id = ?
       ORDER BY lr.submitted_at DESC LIMIT 10`,
      [id],
    );

    const managers = managersOf(ctx.db, row);
    return {
      account,
      // Which parts of the card this viewer gets, so the screen shows no empty ones.
      parts: {
        work: seesWork,
        personal: view.personal,
        pay: view.pay,
        editFile: can(ctx.user, 'employees.manage'),
        editPay: writesPay(ctx.user),
        editPosition: can(ctx.user, 'positions.manage'),
        editLeaveDays: can(ctx.user, 'leave_days.manage'),
        account: canAny(ctx.user, ['employees.manage', 'users.manage']),
        documents: isSelf || canAny(ctx.user, ['employees.view_personal', 'employees.view_sensitive']),
      },
      employee: {
        ...shapeEmployee(row, view),
        managers,
        managerAr: managers.map((manager) => manager.nameAr).join('، ') || null,
        managerEn: managers.map((manager) => manager.nameEn).join(', ') || null,
        position: positionOf(ctx.db, id),
        freeLeave: freeLeaveOf(ctx.db, row),
        shifts,
        // One price per shift: what the pay part of the card edits.
        ...(view.pay ? { shiftRates: shiftRateRows(ctx.db, id) } : {}),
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
    const created = await createEmployeeRecord(ctx, body);
    const told = askForPay(ctx.db, [created.id]);
    return { ...created, payPending: payIsMissing(ctx.db, created.id), financeTold: told };
  });

  /** What this person is, and what the position part of his card can offer. */
  router.get('/api/employees/:id/position', (ctx) => {
    requirePerm(ctx.user, 'positions.manage');
    const id = Number(ctx.params.id);
    if (!get(ctx.db, 'SELECT id FROM employees WHERE id = ?', [id])) throw notFound('الموظف غير موجود');
    return {
      position: positionOf(ctx.db, id),
      roles: all(ctx.db, 'SELECT key, name_ar, name_en FROM roles').map((row) => ({ key: row.key, nameAr: row.name_ar, nameEn: row.name_en })),
      departments: all(
        ctx.db,
        "SELECT id, name_ar, name_en, manager_scope FROM departments WHERE is_active = 1 AND manager_scope <> 'shift' ORDER BY name_ar",
      ).map((row) => ({ id: row.id, nameAr: row.name_ar, nameEn: row.name_en, scope: row.manager_scope })),
      shifts: all(ctx.db, 'SELECT id, name_ar, name_en FROM shifts WHERE is_active = 1 ORDER BY start_time, id').map((row) => ({
        id: row.id, nameAr: row.name_ar, nameEn: row.name_en,
      })),
    };
  });

  /**
   * Choosing what a person is. Somebody already in the seat is named in a 409 with
   * `held`, and the screen asks before it sends the same thing with `replace`.
   */
  router.put('/api/employees/:id/position', async (ctx) => {
    requirePerm(ctx.user, 'positions.manage');
    const body = await ctx.body();
    return givePosition(ctx, Number(ctx.params.id), { role: body.role, seats: body.seats, replace: body.replace === true });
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
    const rows = Array.isArray(body.rows) ? body.rows.filter((row) => row && typeof row === 'object') : [];
    if (!rows.length) throw badRequest('مفيش أسماء في الطلب');
    if (rows.length > 300) throw badRequest('الحد الأقصى ٣٠٠ اسم في المرة');
    if (rows.some((row) => String(row.account || '').trim())) refusePayFields(ctx.user, { bank_account: '' });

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
        const username = freeUsername(ctx.db, row.username || nameEn);

        const parts = nameEn.split(' ');
        const firstEn = parts[0];
        const lastEn = parts.slice(1).join(' ') || parts[0];
        const arabic = nameAr.split(' ');
        const firstAr = arabic[0];
        const lastAr = arabic.slice(1).join(' ') || arabic[0];

        const code = nextCode(ctx.db);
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
          ...(writesPay(ctx.user) ? { account } : {}),
          username,
          password,
        });
      }
    });
    askForPay(ctx.db, created.map((row) => row.employee_id));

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
    if (!canAny(ctx.user, ['employees.manage', 'users.manage'])) throw forbidden();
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
   * HR, or whoever manages accounts, issues a PIN. Without a body it generates one and returns it a
   * single time; with { pin } it sets exactly that. Either way the employee has
   * to choose their own PIN at the next sign-in.
   */
  router.post('/api/employees/:id/account/pin', async (ctx) => {
    if (!canAny(ctx.user, ['employees.manage', 'users.manage'])) throw forbidden();
    const id = Number(ctx.params.id);
    const employee = get(ctx.db, 'SELECT * FROM employees WHERE id = ?', [id]);
    if (!employee) throw notFound('الموظف غير موجود');
    const body = await ctx.body();
    const pin = body.pin != null ? String(body.pin).trim() : generatePin();
    if (!isValidPin(pin)) {
      throw badRequest('الرقم السري من 4 لـ 6 أرقام، ومش متسلسل زي 1234', { field: 'pin' });
    }

    let user = get(ctx.db, 'SELECT * FROM users WHERE employee_id = ?', [id]);
    assertMayManageLinkedAccount(ctx, user, id);
    if (!user) {
      run(
        ctx.db,
        `INSERT INTO users (company_id, email, phone, pin_hash, must_change_pin, role_id, employee_id)
         VALUES (?, ?, ?, ?, 1, ?, ?)`,
        [ctx.user.companyId, employee.email || null, employee.phone || null, hashPin(pin), roleId(ctx.db), id],
      );
      user = get(ctx.db, 'SELECT * FROM users WHERE employee_id = ?', [id]);
      settleAccount(ctx.db, id);
    } else {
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
    if (!canAny(ctx.user, ['employees.manage', 'users.manage'])) throw forbidden();
    const id = Number(ctx.params.id);
    const body = await ctx.body();
    const user = get(ctx.db, 'SELECT * FROM users WHERE employee_id = ?', [id]);
    if (!user) throw notFound('الموظف ده مالوش حساب');
    if (user.id === ctx.user.id) throw badRequest('ما ينفعش توقف حسابك انت');
    assertMayManageLinkedAccount(ctx, user, id);
    run(ctx.db, 'UPDATE users SET is_active = ? WHERE id = ?', [body.is_active ? 1 : 0, user.id]);
    if (!body.is_active) revokeSessions(ctx.db, user.id);
    return { ok: true, isActive: Boolean(body.is_active) };
  });

  router.patch('/api/employees/:id', async (ctx) => {
    if (!canAny(ctx.user, ['employees.manage', 'employees.pay_manage', 'leave_days.manage', 'attendance.exempt_location'])) throw forbidden();
    const id = Number(ctx.params.id);
    const result = updateEmployeeRecord(ctx, id, await ctx.body());
    const view = viewOf(ctx.user, id);
    const row = get(ctx.db, `${BASE_SELECT} WHERE e.id = ?`, [id]);
    return {
      employee: { ...shapeEmployee(row, view), freeLeave: freeLeaveOf(ctx.db, row) },
      ...(view.pay ? { shiftRates: shiftRateRows(ctx.db, id), shiftRatesTouched: result.ratesTouched, ignoredFields: result.ignored } : {}),
      shiftIds: all(ctx.db, 'SELECT shift_id FROM employee_shifts WHERE employee_id = ?', [id]).map((line) => line.shift_id),
    };
  });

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
    assertCanSeeEmployee(ctx, id);
    const doc = get(ctx.db, 'SELECT * FROM employee_documents WHERE id = ? AND employee_id = ?', [docId, id]);
    if (!doc) throw notFound('المستند غير موجود');
    // Papers are personal, and a contract says the pay: see `documents.js`.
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
    if (reason.length < 5) throw badRequest('اكتب سبب الأرشفة');
    if (existing.id === ctx.user.employeeId) throw badRequest('ما ينفعش تأرشف ملفك انت');
    const linked = get(ctx.db, 'SELECT * FROM users WHERE employee_id = ?', [id]);
    assertMayManageLinkedAccount(ctx, linked, id);

    // Somebody who left manages nothing: his people go to the system manager until
    // another manager is chosen, and the departments page says so.
    leaveAllSeats(ctx.db, id);
    settleAccount(ctx.db, id);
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
      [ctx.user.companyId, ctx.user.id, String(id), JSON.stringify(withoutPay(existing)), JSON.stringify({ reason }), ctx.ip],
    );
    return { ok: true };
  });
}

export { currentEmployee };

/** A price or a salary: a number from zero up, or empty. */
function readAmount(value, label, field) {
  if (value === undefined) return undefined;
  if (value === null || value === '') return null;
  const amount = Number(value);
  if (!Number.isFinite(amount) || amount < 0) throw badRequest(`${label} لازم يكون رقم`, { field });
  return amount;
}

/** The pay part of a request, cleaned and checked. The caller already knows it may write pay. */
function readPay(body) {
  if (body.pay_basis !== undefined && !['per_shift', 'monthly', 'hourly'].includes(body.pay_basis)) {
    throw badRequest('أساس الأجر: بالشفت أو بالشهر أو بالساعة', { field: 'pay_basis' });
  }
  // How he is paid: bank to the account on the record, or cash by hand.
  if (body.pay_method !== undefined && !['bank', 'manual'].includes(body.pay_method)) {
    throw badRequest('طريقة القبض لازم تكون بنك أو مانيوال', { field: 'pay_method' });
  }
  body.basic_salary = readAmount(body.basic_salary, 'المرتب', 'basic_salary');
  body.shift_rate = readAmount(body.shift_rate, 'سعر الشفت', 'shift_rate');
  body.monthly_salary = readAmount(body.monthly_salary, 'الراتب الشهري', 'monthly_salary');
  body.hourly_rate = readAmount(body.hourly_rate, 'سعر الساعة', 'hourly_rate');
  // A share of his work is paid by the month: its fixed part is the monthly salary.
  // Any other way of paying him ends the share, and the percentage stays on file.
  body.work_percent = readAmount(body.work_percent, 'النسبة', 'work_percent');
  if (body.work_percent != null && !(body.work_percent > 0 && body.work_percent <= 100)) {
    throw badRequest('النسبة لازم تكون أكبر من صفر ولحد 100', { field: 'work_percent' });
  }
  if (body.pay_by_percent !== undefined) {
    body.pay_by_percent = [true, 1, '1'].includes(body.pay_by_percent) ? 1 : 0;
    if (body.pay_by_percent) {
      if (body.pay_basis !== undefined && body.pay_basis !== 'monthly') {
        throw badRequest('النسبة من الشغل بتتحسب بالشهر، مش بالشفت ولا بالساعة', { field: 'pay_basis' });
      }
      body.pay_basis = 'monthly';
    }
  } else if (body.pay_basis !== undefined && body.pay_basis !== 'monthly') {
    body.pay_by_percent = 0;
  }
  // A price for each shift, as { shiftId: price } or as a list; one shape from here on.
  if (body.shift_rates !== undefined) {
    const rows = Array.isArray(body.shift_rates)
      ? body.shift_rates.map((item) => [item?.shift_id ?? item?.shiftId, item?.rate])
      : Object.entries(body.shift_rates || {});
    body.shift_rates = Object.fromEntries(rows.map(([shiftId, rate]) => [Number(shiftId), readAmount(rate ?? null, 'سعر الشفت', 'shift_rates')]));
  }
  // The bank file carries the account as a plain number, so it is cleaned and
  // checked here rather than at the moment a payment file is made.
  if (body.bank_account !== undefined) {
    const problem = accountProblem(body.bank_account);
    if (problem) throw badRequest(problem, { field: 'bank_account' });
    body.bank_account = normalizeAccount(body.bank_account) || null;
  }
  if (body.bank_name !== undefined) body.bank_name = String(body.bank_name || '').trim().slice(0, 120) || null;
}

const CHOICES = {
  gender: ['male', 'female'],
  employment_status: ['active', 'probation', 'on_leave', 'suspended', 'terminated'],
  contract_type: ['full_time', 'part_time', 'contract', 'intern'],
};
const PLACES = {
  department_id: ['departments', 'القسم مش موجود'],
  branch_id: ['branches', 'الفرع مش موجود'],
};

/** The file part of a request: names filled in, real dates, known departments and shifts. */
function readFile(db, body, { isNew = false } = {}) {
  for (const key of ['first_name_ar', 'last_name_ar', 'first_name_en', 'last_name_en']) {
    if (body[key] === undefined) continue;
    body[key] = String(body[key] ?? '').trim();
    if (!body[key]) throw badRequest('الاسم مطلوب بالعربي والإنجليزي', { field: key });
  }
  for (const [key, allowed] of Object.entries(CHOICES)) {
    if (body[key] === undefined) continue;
    if (key === 'gender' && !body[key]) body[key] = null;
    // An empty cell of a sheet: a new file takes the usual one.
    else if (isNew && !body[key]) delete body[key];
    else if (!allowed.includes(body[key])) throw badRequest('القيمة دي مش من الاختيارات', { field: key });
  }
  for (const [key, [table, message]] of Object.entries(PLACES)) {
    if (body[key] !== undefined && !get(db, `SELECT id FROM ${table} WHERE id = ?`, [Number(body[key]) || 0])) throw badRequest(message, { field: key });
  }
  if (body.hire_date !== undefined && !isRealDate(String(body.hire_date))) throw badRequest('اكتب تاريخ التعيين', { field: 'hire_date' });
  if (body.birth_date && !isRealDate(String(body.birth_date))) throw badRequest('تاريخ الميلاد مش صحيح', { field: 'birth_date' });
  const shifts = body.shift_ids !== undefined ? body.shift_ids : body.shift_id ? [body.shift_id] : isNew ? [] : undefined;
  if (shifts === undefined) return null;
  if (!Array.isArray(shifts)) throw badRequest('الشفتات لازم تكون قايمة', { field: 'shift_ids' });
  const ids = [...new Set(shifts.map(Number))];
  for (const id of ids) if (!get(db, 'SELECT id FROM shifts WHERE id = ?', [id || 0])) throw badRequest('الشفت مش موجود', { field: 'shift_ids' });
  return ids;
}

/** The person's own number of leave days without a deduction. Empty: he follows the general one. */
function readFreeDays(db, value) {
  if (value === null || value === '') return null;
  const days = Number(value);
  const most = leaveRules(db).period === 'month' ? 31 : 7;
  if (!(Number.isInteger(days) && days >= 0 && days <= most)) {
    throw badRequest(`اكتب عدد أيام من 0 لـ ${most}، أو سيبها فاضية عشان يمشي على القاعدة العامة`, { field: 'free_leave_days' });
  }
  return days;
}

const FILE_COLUMNS = [
  'weekly_off_days',
  'first_name_ar', 'last_name_ar', 'first_name_en', 'last_name_en', 'email', 'phone', 'address', 'national_id', 'birth_date',
  'gender', 'religion', 'branch_id', 'department_id', 'job_title_ar', 'job_title_en', 'hire_date', 'employment_status',
  'contract_type', 'shift_id', 'annual_leave_balance', 'sick_leave_balance', 'emergency_contact_name', 'emergency_contact_phone',
];
const shiftNames = (db, id) =>
  all(db, 'SELECT s.name_ar FROM employee_shifts w JOIN shifts s ON s.id = w.shift_id WHERE w.employee_id = ? ORDER BY s.id', [id])
    .map((row) => row.name_ar).join('، ') || null;
const shiftPrices = (db, id) =>
  all(db, 'SELECT s.name_ar, r.rate FROM employee_shift_rates r JOIN shifts s ON s.id = r.shift_id WHERE r.employee_id = ? ORDER BY s.id', [id])
    .map((row) => `${row.name_ar}: ${row.rate}`).join('، ') || null;

/**
 * Every change to an employee's file, whoever sends it: the card, the form, the
 * list and an Excel file. Each part asks for its own permission, so HR writes the
 * file and never the pay, and finance writes the pay and never the file.
 */
export function updateEmployeeRecord(ctx, id, input) {
  const { db, user } = ctx;
  const body = { ...input };
  const existing = get(db, 'SELECT * FROM employees WHERE id = ?', [id]);
  if (!existing) throw notFound('الموظف غير موجود');

  refusePayFields(user, body);
  if (body.free_leave_days !== undefined && !can(user, 'leave_days.manage')) {
    throw forbidden('أيام الإجازة من غير خصم بتغيّرها الموارد البشرية أو صاحب العمل');
  }
  // Punching from anywhere is the owner's call, not the clerk's.
  if (body.allow_any_location !== undefined && !can(user, 'attendance.exempt_location')) {
    throw forbidden('إذن التسجيل من أي مكان بيعدّله صاحب العمل أو الأدمن بس');
  }
  const apart = [...PAY_FIELDS, 'free_leave_days', 'allow_any_location'];
  if (Object.keys(body).some((key) => body[key] !== undefined && !apart.includes(key))) requirePerm(user, 'employees.manage');

  /* ---------- everything is checked before anything is written ---------- */

  // The email is the employee's unique key and how a login is matched to the
  // record, so a blank or duplicated one is refused here with a readable
  // message instead of letting the unique index throw a 500.
  if (body.email !== undefined) {
    // An empty value clears the address; the record keeps no placeholder.
    const email = String(body.email || '').trim();
    if (email) {
      const problem = employeeEmailProblem(db, email, id);
      if (problem) throw badRequest(problem, { field: 'email' });
      const taken = get(db, 'SELECT id FROM employees WHERE lower(email) = lower(?) AND id <> ?', [email, id]);
      if (taken) throw conflict(`البريد ${email} مستخدم لموظف تاني`, { field: 'email' });
    }
    body.email = email || null;
  }
  // None ticked is null: his shift and the company decide.
  if (body.weekly_off_days !== undefined) body.weekly_off_days = readWeeklyOff(body.weekly_off_days);
  if ((body.weekly_off_days || body.shift_ids?.length || body.shift_times) && isRepresentative(db, id)) {
    throw badRequest('المندوب مالوش شفت ولا إجازة أسبوعية، لأنه مالوش حضور', { field: body.weekly_off_days ? 'weekly_off_days' : 'shift_ids' });
  }
  // Religion is a choice between two, or empty - never free text.
  if (body.religion !== undefined) {
    const raw = String(body.religion || '').trim();
    if (raw && !['muslim', 'christian'].includes(raw)) {
      throw badRequest('الديانة لازم تكون مسلم أو مسيحي، أو تسيبها فاضية', { field: 'religion' });
    }
    body.religion = raw || null;
  }
  readPay(body);
  // He works outside and has no attendance, so a shift or an hour can never price him.
  if (body.pay_basis !== undefined && body.pay_basis !== 'monthly' && isRepresentative(db, id)) {
    throw badRequest('المندوب بيقبض مرتب شهري، أو نسبة من شغله، أو الاتنين. مالوش حضور يتحسب بالشفت أو الساعة.', { field: 'pay_basis' });
  }
  // Shift membership is many-to-many: shift_ids replaces it when present.
  const listed = readFile(db, body);
  const shiftIds = body.shift_ids === undefined ? null : listed;

  const freeDays = body.free_leave_days === undefined ? undefined : readFreeDays(db, body.free_leave_days);
  if (freeDays != null && isRepresentative(db, id)) {
    throw badRequest('المندوب مالوش إجازات، فمالوش أيام من غير خصم', { field: 'free_leave_days' });
  }

  // His own hours on a shift: a pair keeps them, null goes back to the shift's.
  const timesUpdated = [];
  if (body.shift_times !== undefined) {
    if (!body.shift_times || typeof body.shift_times !== 'object' || Array.isArray(body.shift_times)) {
      throw badRequest('مواعيد الشفتات مش مكتوبة صح', { field: 'shift_times' });
    }
    const current = shiftTimesFor(db, id);
    for (const [key, value] of Object.entries(body.shift_times)) {
      const shift = get(db, 'SELECT id, name_ar FROM shifts WHERE id = ?', [Number(key)]);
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
      shiftIds || all(db, 'SELECT shift_id FROM employee_shifts WHERE employee_id = ?', [id]).map((row) => Number(row.shift_id)),
    );
    const outside = members.size
      ? Object.keys(body.shift_rates).map(Number).filter((shiftId) => shiftId && !members.has(shiftId))
      : [];
    if (outside.length) {
      const codes = all(db, `SELECT code FROM shifts WHERE id ${IN_PEOPLE}`, [JSON.stringify(outside)]).map((row) => row.code);
      throw badRequest(`الشفت مش متعلّم على الموظف، فمينفعش يتحدد له سعر: ${codes.join(', ')}`, { field: 'shift_rates', shifts: codes });
    }
  }

  const columns = [...FILE_COLUMNS, ...PAY_COLUMNS].filter((key) => body[key] !== undefined);
  const hasRates = ['shift_rates', 'shift_departments'].some((key) => body[key] !== undefined);
  if (!columns.length && !hasRates && !shiftIds && !['shift_times', 'free_leave_days', 'allow_any_location'].some((key) => body[key] !== undefined)) {
    throw badRequest('مفيش حاجة اتغيرت');
  }

  /* ------------------------------- writing ------------------------------- */

  const waited = payIsMissing(db, id);
  const log = (action, before, after) =>
    run(
      db,
      `INSERT INTO audit_logs (company_id, actor_user_id, action, entity_type, entity_id, before_json, after_json, ip)
       VALUES (?, ?, ?, 'employee', ?, ?, ?, ?)`,
      [user.companyId, user.id, action, String(id), JSON.stringify(before), JSON.stringify(after), ctx.ip || null],
    );
  let ratesTouched = 0;
  transaction(db, () => {
    const pricesBefore = shiftPrices(db, id);
    const shiftsBefore = shiftNames(db, id);
    if (shiftIds) {
      run(db, 'DELETE FROM employee_shifts WHERE employee_id = ?', [id]);
      shiftIds.forEach((shiftId, index) => {
        run(db, 'INSERT OR IGNORE INTO employee_shifts (employee_id, shift_id, is_primary) VALUES (?, ?, ?)', [id, shiftId, index === 0 ? 1 : 0]);
      });
      body.shift_id = shiftIds[0] ?? null;
      if (!columns.includes('shift_id')) columns.push('shift_id');
    }
    for (const row of timesUpdated) setShiftTimes(db, id, row.shiftId, row.after);
    if (columns.length) {
      run(
        db,
        `UPDATE employees SET ${columns.map((key) => `${key} = ?`).join(', ')}, updated_at = datetime('now') WHERE id = ?`,
        [...columns.map((key) => (body[key] === '' ? null : body[key])), id],
      );
    }
    ratesTouched = applyShiftRates(db, id, body);
    if (freeDays !== undefined) run(db, "UPDATE employees SET free_leave_days = ?, updated_at = datetime('now') WHERE id = ?", [freeDays, id]);
    if (body.allow_any_location !== undefined) {
      run(db, "UPDATE employees SET allow_any_location = ?, updated_at = datetime('now') WHERE id = ?", [body.allow_any_location ? 1 : 0, id]);
    }

    // The log keeps what changed, and money under a name of its own: whoever may
    // read the log and not the pay is shown the first and not the second.
    const after = get(db, 'SELECT * FROM employees WHERE id = ?', [id]);
    const changed = (keys) => keys.filter((key) => (existing[key] ?? null) !== (after[key] ?? null));
    const only = (row, keys) => ({ employee_code: existing.employee_code, ...Object.fromEntries(keys.map((key) => [key, row[key]])) });
    const file = changed(FILE_COLUMNS);
    const shiftsAfter = shiftNames(db, id);
    if (file.length || shiftsBefore !== shiftsAfter) {
      const shifts = (names) => (shiftsBefore === shiftsAfter ? {} : { shifts: names });
      log('employee.update', { ...only(existing, file), ...shifts(shiftsBefore) }, { ...only(after, file), ...shifts(shiftsAfter) });
    }
    // Which days are his leave days follows both, so leave already approved does too.
    const { effect, payDates } = changeCard(ctx, id, existing, after);
    if (payDates.length) repriceDrafts(ctx, payDates);
    if (file.includes('weekly_off_days')) {
      const days = weeklyOffNames(parseWeeklyOff(after.weekly_off_days));
      const also = (text, more) => (more ? `${text}. ${more}.` : text);
      notifyEmployee(db, id, {
        type: 'weekly_off', titleAr: 'إجازتك الأسبوعية اتغيّرت', titleEn: 'Your weekly day off changed',
        bodyAr: also(days.ar || 'بقت حسب الشفت والشركة', effect && `وإجازتك اتحسبت من جديد، ف${effect.ar}`),
        bodyEn: also(days.en || 'It follows your shift and the company now', effect && `Your leave was worked out again, so ${effect.en}`),
        link: '#/profile',
      });
    }
    const pay = changed(PAY_COLUMNS);
    const pricesAfter = shiftPrices(db, id);
    if (pay.length || pricesBefore !== pricesAfter) {
      log('employee.pay', { ...only(existing, pay), shift_prices: pricesBefore }, { ...only(after, pay), shift_prices: pricesAfter });
    }
    if (timesUpdated.length) {
      log(
        'employee.shift_times',
        timesUpdated.map((row) => ({ shiftId: row.shiftId, ...(row.before || {}) })),
        timesUpdated.map((row) => ({ shiftId: row.shiftId, ...(row.after || {}) })),
      );
    }
    if (freeDays !== undefined && changed(['free_leave_days']).length) {
      log('employee.leave_days', only(existing, ['free_leave_days']), only(after, ['free_leave_days']));
    }
    if (body.allow_any_location !== undefined) {
      log(
        'employee.location_exemption',
        { allowAnyLocation: Number(existing.allow_any_location) === 1 },
        { allowAnyLocation: Number(after.allow_any_location) === 1 },
      );
    }
  });
  // A shift added to his file has no price yet, so finance hears about it again.
  if (!waited) askForPay(db, [id]);
  return { ratesTouched, ignored };
}

/** What a file cannot be without, in the words of the form. */
const NEEDED = {
  first_name_ar: 'الاسم الأول بالعربي',
  last_name_ar: 'اسم العائلة بالعربي',
  first_name_en: 'الاسم الأول بالإنجليزي',
  last_name_en: 'اسم العائلة بالإنجليزي',
  department_id: 'القسم',
  branch_id: 'الفرع',
  hire_date: 'تاريخ التعيين',
};

/* The one place an employee record is created. The single-employee form and
   the bulk import both come through here, so balances, shifts, the audit
   entry and the code sequence cannot drift apart between the two. */
export async function createEmployeeRecord(ctx, body) {
  const missing = Object.keys(NEEDED).filter((name) => !body[name]);
  if (missing.length) throw badRequest(`ناقص: ${missing.map((name) => NEEDED[name]).join('، ')}`, { missing });
  // Whoever adds him may not be allowed to write his pay: then none is accepted.
  refusePayFields(ctx.user, body);
  body = { ...body };
  if (body.free_leave_days !== undefined && !can(ctx.user, 'leave_days.manage')) {
    throw forbidden('أيام الإجازة من غير خصم بتكتبها الموارد البشرية أو صاحب العمل');
  }
  const role = readNewRole(body.role);
  readPay(body);
  // Shifts are many-to-many: an employee can work more than one, and the first is
  // the one his file shows. A representative works none, and has no day off to fix.
  const shiftIds = role === REPRESENTATIVE ? [] : readFile(ctx.db, body, { isNew: true });
  if (role === REPRESENTATIVE) readFile(ctx.db, { ...body, shift_id: undefined, shift_ids: undefined }, { isNew: true });
  body.weekly_off_days = role === REPRESENTATIVE ? null : readWeeklyOff(body.weekly_off_days ?? null);
  body.free_leave_days = role === REPRESENTATIVE ? null : readFreeDays(ctx.db, body.free_leave_days ?? null);

  // An email is not required: people sign in with a username, and the owner does
  // not have an address for everyone. Nothing is stored in its place.
  const email = body.email ? String(body.email).trim() : null;
  if (email) {
    const problem = employeeEmailProblem(ctx.db, email);
    if (problem) throw badRequest(problem, { field: 'email' });
    const emailTaken = get(ctx.db, 'SELECT id FROM employees WHERE lower(email) = lower(?)', [email]);
    if (emailTaken) throw conflict('فيه موظف تاني بنفس الإيميل');
  }

  // A code signs somebody in, so it may be neither another person's nor somebody's name.
  const code = String(body.employee_code || '').trim() || nextCode(ctx.db);
  if (get(ctx.db, 'SELECT id FROM employees WHERE employee_code = ? COLLATE NOCASE', [code])
    || get(ctx.db, 'SELECT id FROM users WHERE username = ? COLLATE NOCASE OR email = ? COLLATE NOCASE', [code, code])) {
    throw conflict('الكود ده مستخدم بالفعل', { field: 'employee_code' });
  }
  const defaultShift = get(ctx.db, 'SELECT id FROM shifts WHERE is_active = 1 ORDER BY id LIMIT 1');

  const makesAccount = body.create_user !== false;
  const pin = !makesAccount ? null : body.pin ? String(body.pin).trim() : generatePin();
  if (makesAccount) {
    if (!isValidPin(pin)) throw badRequest('الرقم السري من 4 لـ 6 أرقام، ومش متسلسل زي 1234', { field: 'pin' });
  }
  if ((makesAccount || role === REPRESENTATIVE) && email && get(ctx.db, 'SELECT id FROM users WHERE lower(email) = lower(?)', [email])) {
    throw conflict('الإيميل مستخدم في حساب تاني', { field: 'email' });
  }

  // Everything is checked: from here it is all written, or none of it.
  return transaction(ctx.db, () => writeNewEmployee(ctx, body, { code, email, shiftIds, defaultShift, pin, role }));
}

function writeNewEmployee(ctx, body, { code, email, shiftIds, defaultShift, pin, role }) {
  const outside = role === REPRESENTATIVE;
  // A fixed part, a percentage or both: never by the shift, which he does not work.
  if (outside && !body.pay_basis) body.pay_basis = 'monthly';
  const inserted = run(
    ctx.db,
    `INSERT INTO employees
       (company_id, employee_code, first_name_ar, last_name_ar, first_name_en, last_name_en, email, phone,
        address, national_id, birth_date, gender, religion, branch_id, department_id, job_title_ar, job_title_en,
        hire_date, employment_status, contract_type, basic_salary, shift_rate, shift_id,
        pay_basis, monthly_salary, hourly_rate, pay_by_percent, work_percent,
        annual_leave_balance, sick_leave_balance, emergency_contact_name, emergency_contact_phone,
        bank_name, bank_account, pay_method)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      ctx.user.companyId, code, body.first_name_ar, body.last_name_ar, body.first_name_en, body.last_name_en,
      email, body.phone || null, body.address || null, body.national_id || null, body.birth_date || null,
      body.gender || null,
      ['muslim', 'christian'].includes(body.religion) ? body.religion : null,
      Number(body.branch_id), Number(body.department_id), body.job_title_ar || null,
      body.job_title_en || null, body.hire_date,
      body.employment_status || 'active', body.contract_type || 'full_time',
      body.basic_salary ?? null,
      body.shift_rate != null ? Number(body.shift_rate) : null,
      shiftIds[0] ?? defaultShift?.id,
      ['monthly', 'hourly'].includes(body.pay_basis) ? body.pay_basis : 'per_shift',
      body.monthly_salary ?? null,
      body.hourly_rate ?? null,
      body.pay_by_percent ?? 0,
      body.work_percent ?? null,
      Number(getSetting(ctx.db, 'leave.annual_entitlement', 15)),
      Number(getSetting(ctx.db, 'leave.sick_entitlement', 14)),
      body.emergency_contact_name || null, body.emergency_contact_phone || null,
      body.bank_name || null, body.bank_account || null,
      body.pay_method === 'manual' ? 'manual' : 'bank',
    ],
  );
  const employeeId = inserted.lastInsertRowid;
  if (body.weekly_off_days) run(ctx.db, 'UPDATE employees SET weekly_off_days = ? WHERE id = ?', [body.weekly_off_days, employeeId]);
  if (body.free_leave_days != null) run(ctx.db, 'UPDATE employees SET free_leave_days = ? WHERE id = ?', [body.free_leave_days, employeeId]);
  if (outside) run(ctx.db, 'UPDATE employees SET shift_id = NULL, annual_leave_balance = 0, sick_leave_balance = 0 WHERE id = ?', [employeeId]);
  else openBalances(ctx.db, employeeId);

  for (const shiftId of shiftIds) {
    run(ctx.db, 'INSERT OR IGNORE INTO employee_shifts (employee_id, shift_id, is_primary) VALUES (?, ?, ?)', [
      employeeId,
      shiftId,
      shiftId === shiftIds[0] ? 1 : 0,
    ]);
  }
  // Per-shift prices sent with the new employee land in the price table, and the
  // legacy shift_rate follows the main shift's price.
  applyShiftRates(ctx.db, employeeId, body);

  // Every employee gets a code + PIN account; email and password are the
  // owner/HR way in, not the employee way in.
  let userId = null;
  // His account is what makes somebody a representative, so it is there from the start.
  // From a sheet it opens with nothing to sign in with until the accounts step.
  if (pin || outside) {
    userId = run(
      ctx.db,
      `INSERT INTO users (company_id, email, phone, password_hash, pin_hash, must_change_pin, role_id, employee_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        ctx.user.companyId,
        email,
        body.phone || null,
        body.temporary_password ? hashPassword(body.temporary_password) : null,
        pin ? hashPin(pin) : null,
        pin ? 1 : 0,
        roleId(ctx.db, role),
        employeeId,
      ],
    ).lastInsertRowid;
  }

  run(
    ctx.db,
    `INSERT INTO audit_logs (company_id, actor_user_id, action, entity_type, entity_id, after_json, ip)
     VALUES (?, ?, 'employee.create', 'employee', ?, ?, ?)`,
    [ctx.user.companyId, ctx.user.id, String(employeeId), JSON.stringify({ code, email: body.email, ...(outside ? { role } : {}), ...(body.free_leave_days != null ? { free_leave_days: body.free_leave_days } : {}) }), ctx.ip],
  );

  // The PIN is shown once, to the admin who created the account, and is never
  // stored or returned in plain text again.
  return { id: employeeId, code, userId, shiftIds, account: pin ? { userId, pin } : null };
}
