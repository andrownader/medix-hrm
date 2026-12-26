import { all, get, run, getSetting, setSetting, transaction } from './db.js';
import { hashPassword } from './auth.js';
import { PERMISSIONS, ROLES, ROLE_PERMISSIONS } from './permissions.js';
import { LEAVE_APPROVAL_CHAIN, LEAVE_TYPES } from './leave-types.js';

/**
 * Installation state and reference data.
 *
 * Two very different starts share one codebase:
 *   - a demo install (HRM_DEMO=1) that loads 50 employees and the four demo logins
 *   - a real install that begins empty and waits for the setup screen, where the
 *     owner creates the first admin account with their own email and password
 */

export function needsSetup(db) {
  const row = get(
    db,
    `SELECT COUNT(*) AS c FROM users u JOIN roles r ON r.id = u.role_id WHERE r.key = 'super_admin'`,
  );
  return Number(row?.c || 0) === 0;
}

export function isDemoInstall(db) {
  return Boolean(get(db, "SELECT id FROM users WHERE email = 'employee@smarthrm.local'"));
}

export function hasCompany(db) {
  return Boolean(get(db, 'SELECT id FROM companies ORDER BY id LIMIT 1'));
}

/** Roles, permissions and default settings: idempotent, safe on every start. */
export function ensureReferenceData(db) {
  // Idempotent statements, deliberately not wrapped in a transaction: this also
  // runs from inside the demo seed's own transaction.
  {
    for (const [key, ar, en, rank] of ROLES) {
      run(db, 'INSERT OR IGNORE INTO roles (key, name_ar, name_en, rank) VALUES (?, ?, ?, ?)', [key, ar, en, rank]);
    }
    for (const [key, ar, en] of PERMISSIONS) {
      run(db, 'INSERT OR IGNORE INTO permissions (key, name_ar, name_en) VALUES (?, ?, ?)', [key, ar, en]);
    }
    const roles = all(db, 'SELECT id, key FROM roles');
    const perms = all(db, 'SELECT id, key FROM permissions');
    const roleId = Object.fromEntries(roles.map((row) => [row.key, row.id]));
    const permId = Object.fromEntries(perms.map((row) => [row.key, row.id]));
    for (const [roleKey, list] of Object.entries(ROLE_PERMISSIONS)) {
      for (const permission of list) {
        run(db, 'INSERT OR IGNORE INTO role_permissions (role_id, permission_id) VALUES (?, ?)', [
          roleId[roleKey],
          permId[permission],
        ]);
      }
    }

    const defaults = {
      'attendance.approval_mode': 'exceptions',
      'attendance.approval_flags': ['late', 'early_departure', 'out_of_geofence', 'overtime'],
      'attendance.methods': ['gps', 'qr', 'wifi', 'web', 'fingerprint'],
      'attendance.gps_required': false,
      'attendance.geofence_enforcement': 'flag',
      'attendance.duplicate_window_minutes': 2,
      'attendance.allow_remote_checkin': true,
      'attendance.overtime_enabled': true,
      'work.working_days': [0, 1, 2, 3, 4],
      'work.weekend_days': [5, 6],
      'leave.annual_entitlement': 15,
      'leave.casual_entitlement': 6,
      'leave.sick_entitlement': 14,
      'leave.min_notice_days': 1,
      'leave.require_attachment_over_days': 3,
      'notifications.email_enabled': false,
      'notifications.whatsapp_enabled': false,
      'security.session_hours': 12,
      'security.password_min_length': 10,
      'security.max_failed_logins': 5,
      'install.demo': false,
    };
    for (const [key, value] of Object.entries(defaults)) {
      const existing = get(db, 'SELECT key FROM settings WHERE key = ?', [key]);
      if (!existing) setSetting(db, key, value);
    }
  }
}

const WEAK_PASSWORDS = ['Admin@12345', 'Hr@12345', 'Manager@12345', 'Employee@12345', 'ChangeMe@12345', 'password', 'Password123'];

export function validatePassword(password) {
  const value = String(password || '');
  if (value.length < 10) return 'كلمة المرور يجب أن تكون ١٠ أحرف على الأقل';
  if (!/[A-Za-z]/.test(value) || !/[0-9]/.test(value)) return 'كلمة المرور يجب أن تحتوي حروفاً وأرقاماً';
  if (WEAK_PASSWORDS.includes(value)) return 'كلمة المرور هذه معروفة من بيانات العرض، اختر غيرها';
  return null;
}

export function validateEmail(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(String(email || '').trim());
}

/**
 * Creates the first real install: company, one branch, one department, the
 * admin's own employee record and their account. Returns the new user id.
 */
export function createInitialInstall(db, input) {
  if (!needsSetup(db)) throw new Error('already_installed');
  const passwordError = validatePassword(input.password);
  if (passwordError) throw new Error(passwordError);
  if (!validateEmail(input.email)) throw new Error('البريد الإلكتروني غير صحيح');
  if (!input.nameAr) throw new Error('اسم الشركة مطلوب');

  return transaction(db, () => {
    const companyId = run(
      db,
      'INSERT INTO companies (name_ar, name_en, timezone, currency) VALUES (?, ?, ?, ?)',
      [input.nameAr, input.nameEn || input.nameAr, input.timezone || 'Africa/Cairo', input.currency || 'EGP'],
    ).lastInsertRowid;

    const branchId = run(
      db,
      `INSERT INTO branches (company_id, code, name_ar, name_en, geofence_radius_m, timezone)
       VALUES (?, 'MAIN', ?, ?, 250, ?)`,
      [companyId, input.branchAr || 'المقر الرئيسي', input.branchEn || 'Head office', input.timezone || 'Africa/Cairo'],
    ).lastInsertRowid;

    // The lab runs three shifts. Each shift gets a general manager: until the
    // owner assigns one, the owner's own account holds it, so approvals never
    // stall on an empty step.
    const shiftRows = [
      ['SH-MORN', 'الوردية الصباحية', 'Morning shift', '07:00', '15:00'],
      ['SH-EVE', 'الوردية المسائية', 'Evening shift', '15:00', '23:00'],
      ['SH-NIGHT', 'الوردية الليلية', 'Night shift', '23:00', '07:00'],
    ];
    let shiftId = null;
    for (const [code, ar, en, start, end] of shiftRows) {
      const inserted = run(
        db,
        `INSERT INTO shifts (company_id, code, name_ar, name_en, start_time, end_time, break_minutes,
                             grace_minutes, working_days, overtime_after_minutes)
         VALUES (?, ?, ?, ?, ?, ?, 60, 10, '[0,1,2,3,4]', 30)`,
        [companyId, code, ar, en, start, end],
      ).lastInsertRowid;
      if (!shiftId) shiftId = inserted;
    }

    const departmentId = run(
      db,
      `INSERT INTO departments (company_id, branch_id, code, name_ar, name_en) VALUES (?, ?, 'ADMIN', 'الإدارة', 'Administration')`,
      [companyId, branchId],
    ).lastInsertRowid;

    // Exactly three leave types, from the single shared list.
    for (const type of LEAVE_TYPES) {
      run(
        db,
        `INSERT INTO leave_types (company_id, key, name_ar, name_en, is_paid, deducts_balance,
                                  requires_attachment, max_days_per_request, color)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          companyId, type.key, type.nameAr, type.nameEn, type.isPaid, type.deductsBalance,
          type.requiresAttachment, type.maxDaysPerRequest, type.color,
        ],
      );
    }

    for (const [type, levels] of [
      ['attendance', [{ level: 1, role: 'department_manager' }]],
      ['leave', LEAVE_APPROVAL_CHAIN],
      ['permission', [{ level: 1, role: 'department_manager' }, { level: 2, role: 'hr_manager' }]],
    ]) {
      run(db, 'INSERT INTO approval_policies (company_id, request_type, levels_json) VALUES (?, ?, ?)', [
        companyId,
        type,
        JSON.stringify(levels),
      ]);
    }

    const [firstName, ...rest] = String(input.fullName || input.nameAr).trim().split(/\s+/);
    const lastName = rest.join(' ') || firstName;
    const employeeId = run(
      db,
      `INSERT INTO employees
         (company_id, employee_code, first_name_ar, last_name_ar, first_name_en, last_name_en, email, phone,
          branch_id, department_id, job_title_ar, job_title_en, hire_date, employment_status, contract_type,
          shift_id, annual_leave_balance, sick_leave_balance)
       VALUES (?, 'EMP-0001', ?, ?, ?, ?, ?, ?, ?, ?, 'مدير النظام', 'System administrator', ?, 'active',
               'full_time', ?, ?, ?)`,
      [
        companyId, firstName, lastName, input.firstNameEn || firstName, input.lastNameEn || lastName,
        String(input.email).trim().toLowerCase(), input.phone || null, branchId, departmentId,
        new Date().toISOString().slice(0, 10), shiftId,
        Number(get(db, "SELECT value_json FROM settings WHERE key = 'leave.annual_entitlement'")?.value_json?.replace(/"/g, '') || 15),
        Number(get(db, "SELECT value_json FROM settings WHERE key = 'leave.sick_entitlement'")?.value_json?.replace(/"/g, '') || 14),
      ],
    ).lastInsertRowid;

    run(db, 'UPDATE departments SET manager_employee_id = ? WHERE id = ?', [employeeId, departmentId]);
    // The owner holds the shift manager seat until they hand it to someone else.
    run(db, 'UPDATE shifts SET manager_employee_id = ? WHERE company_id = ?', [employeeId, companyId]);
    run(db, 'UPDATE employees SET manager_id = NULL WHERE id = ?', [employeeId]);

    run(db, 'INSERT OR IGNORE INTO employee_shifts (employee_id, shift_id, is_primary) VALUES (?, ?, 1)', [
      employeeId,
      shiftId,
    ]);

    for (const leaveType of all(db, 'SELECT * FROM leave_types WHERE company_id = ?', [companyId])) {
      const definition = LEAVE_TYPES.find((type) => type.key === leaveType.key);
      const entitled = definition
        ? Number(getSetting(db, definition.entitlementSetting, definition.defaultEntitlement))
        : 0;
      run(
        db,
        'INSERT INTO leave_balances (employee_id, leave_type_id, shift_id, year, entitled_days) VALUES (?, ?, ?, ?, ?)',
        [employeeId, leaveType.id, shiftId, new Date().getFullYear(), entitled],
      );
    }

    const roleRow = get(db, "SELECT id FROM roles WHERE key = 'super_admin'");
    const userId = run(
      db,
      `INSERT INTO users (company_id, email, phone, password_hash, role_id, employee_id, locale, theme)
       VALUES (?, ?, ?, ?, ?, ?, 'ar', 'light')`,
      [companyId, String(input.email).trim().toLowerCase(), input.phone || null, hashPassword(input.password), roleRow.id, employeeId],
    ).lastInsertRowid;

    run(
      db,
      `INSERT INTO audit_logs (company_id, actor_user_id, action, entity_type, entity_id, after_json)
       VALUES (?, ?, 'install.create', 'company', ?, ?)`,
      [companyId, userId, String(companyId), JSON.stringify({ email: input.email, companyAr: input.nameAr })],
    );

    setSetting(db, 'install.demo', false);
    setSetting(db, 'install.created_at', new Date().toISOString());

    return { userId, companyId, employeeId, branchId, departmentId };
  });
}

export function installSummary(db) {
  return {
    employees: Number(get(db, 'SELECT COUNT(*) AS c FROM employees')?.c || 0),
    users: Number(get(db, 'SELECT COUNT(*) AS c FROM users')?.c || 0),
    demo: isDemoInstall(db),
  };
}
