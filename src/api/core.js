import { shiftTimesFor } from '../services/shift-times.js';
import { all, get, run, getSetting, setSetting, getCompany } from '../db.js';
import { defaultPagesForRole } from '../pages.js';
import { secureCookieFor } from '../config.js';
import {
  can,
  createSession,
  hashPassword,
  hashPin,
  isValidPin,
  recordFailedAttempt,
  revokeSession,
  revokeSessions,
  DUMMY_PASSWORD_HASH,
  verifyPassword,
  verifyPin,
  SESSION_COOKIE,
} from '../auth.js';
import {
  ApiError,
  badRequest,
  forbidden,
  notFound,
  sendJson,
  sessionCookie,
  clearSessionCookie,
  unauthorized,
} from '../http.js';
import { STEP_IS_MINE, canDecide, getApproval, stepIsMineParams } from '../services/approvals.js';
import { unreadCount } from '../services/notify.js';
import { addDays, minutesOfDay, toDateString } from '../time.js';
import { companyTimezone } from '../db.js';
import { leaveBalancesFor } from '../leave-balances.js';
import { canDecideDeduction } from './deductions.js';

/** The company record as the UI reads it: Arabic and English names side by side. */
function shapeCompany(row) {
  if (!row) return null;
  return {
    id: row.id,
    nameAr: row.name_ar,
    nameEn: row.name_en,
    timezone: row.timezone,
    currency: row.currency,
    logoUrl: row.logo_url || null,
  };
}

export function requirePerm(user, permission) {
  if (!can(user, permission)) throw forbidden();
}

/** A locked account cannot go on guessing its current password or PIN from inside. */
function refuseWhileLocked(user) {
  if (user?.locked_until && new Date(user.locked_until).getTime() > Date.now()) {
    throw new ApiError(429, 'too_many_attempts', 'Too many failed attempts. Try again later.');
  }
}

export function registerCoreRoutes(router) {
  /* ------------------------------ auth ------------------------------ */

  router.get('/api/health', () => ({ ok: true, time: new Date().toISOString() }));

  /**
   * Two ways in: an employee code with a PIN, or an email with a password.
   * Both share the same failed-attempt counter and lockout window.
   */
  router.post('/api/auth/login', async (ctx) => {
    const body = await ctx.body();
    const employeeCode = String(body.employee_code || body.employeeCode || '').trim();
    const secret = body.pin != null ? String(body.pin) : '';
    const pin = secret.trim();
    const email = String(body.email || '').trim();
    const password = body.password != null ? String(body.password) : '';
    const maxAttempts = Number(getSetting(ctx.db, 'security.max_failed_logins', 5));

    let user;
    let accepts = (stored) => verifyPassword(password, stored.password_hash);
    if (employeeCode) {
      if (!pin) throw badRequest('Employee code and PIN are required');
      user = get(
        ctx.db,
        `SELECT u.* FROM users u JOIN employees e ON e.id = u.employee_id
         WHERE upper(e.employee_code) = upper(?)`,
        [employeeCode],
      );
      const byCode = Boolean(user);
      // The staff side takes what the person was handed: a code or a sign-in
      // name, with a PIN or a password. The sheet HR prints has names and
      // passwords, and most accounts never had a PIN.
      if (!user) {
        user = get(ctx.db, 'SELECT * FROM users WHERE lower(username) = lower(?) OR lower(email) = lower(?)', [employeeCode, employeeCode]);
      }
      if (!user) {
        verifyPin(pin, DUMMY_PASSWORD_HASH);
        throw unauthorized('Invalid email or password');
      }
      // Codes are easy to guess, so a code opens only a staff account with a
      // password. Whoever manages others signs in with a name, as before.
      const role = get(ctx.db, 'SELECT key FROM roles WHERE id = ?', [user.role_id])?.key;
      const mayUsePassword = user.password_hash && (!byCode || role === 'employee');
      if (!user.pin_hash && !mayUsePassword) throw unauthorized('This employee has no PIN yet. Ask HR to issue one.');
      accepts = (stored) => (stored.pin_hash && verifyPin(pin, stored.pin_hash)) || (mayUsePassword && verifyPassword(secret, stored.password_hash));
    } else {
      if (!email || !password) throw badRequest('Email and password are required');
      // A manager may sign in with a username such as "mr.taha", or with an email.
      user = get(
        ctx.db,
        'SELECT * FROM users WHERE lower(email) = lower(?) OR lower(username) = lower(?)',
        [email, email],
      );
      if (!user) {
        verifyPassword(password, DUMMY_PASSWORD_HASH);
        throw unauthorized('Invalid email or password');
      }
    }

    if (user.locked_until && new Date(user.locked_until).getTime() > Date.now()) {
      throw unauthorized('Too many failed attempts. Try again later.');
    }
    if (!user.is_active) throw unauthorized('This account is disabled');

    const valid = accepts(user);
    if (!valid) {
      const attempts = Number(user.failed_attempts || 0) + 1;
      const lockedUntil =
        attempts >= maxAttempts ? new Date(Date.now() + 15 * 60 * 1000).toISOString() : null;
      run(ctx.db, 'UPDATE users SET failed_attempts = ?, locked_until = ? WHERE id = ?', [
        lockedUntil ? 0 : attempts,
        lockedUntil,
        user.id,
      ]);
      throw unauthorized('Invalid email or password');
    }

    run(
      ctx.db,
      'UPDATE users SET failed_attempts = 0, locked_until = NULL, last_login_at = datetime(\'now\') WHERE id = ?',
      [user.id],
    );
    const session = createSession(ctx.db, user.id, { ip: ctx.ip, userAgent: ctx.userAgent });
    ctx.res.setHeader('set-cookie', sessionCookie(session.token, session.expiresAt, secureCookieFor(ctx.req)));

    const fresh = get(
      ctx.db,
      `SELECT u.*, r.key AS role_key, r.name_ar AS role_name_ar, r.name_en AS role_name_en, r.rank AS role_rank
       FROM users u JOIN roles r ON r.id = u.role_id WHERE u.id = ?`,
      [user.id],
    );
    return { user: publicUser(ctx.db, fresh), expiresAt: session.expiresAt };
  });

  /** Changing your own PIN. A forced change still needs the PIN you just used. */
  router.post('/api/auth/pin', async (ctx) => {
    const body = await ctx.body();
    const currentPin = body.current_pin != null ? String(body.current_pin).trim() : '';
    const newPin = body.new_pin != null ? String(body.new_pin).trim() : '';
    if (!isValidPin(newPin)) {
      throw badRequest('The PIN must be 4 to 6 digits and not a simple sequence', { field: 'new_pin' });
    }
    const row = get(ctx.db, 'SELECT * FROM users WHERE id = ?', [ctx.user.id]);
    if (!row?.pin_hash) throw badRequest('This account has no PIN');
    refuseWhileLocked(row);
    if (!verifyPin(currentPin, row.pin_hash)) {
      recordFailedAttempt(ctx.db, row.id);
      throw unauthorized('The current PIN is wrong');
    }
    if (currentPin === newPin) throw badRequest('Choose a PIN different from the current one');
    run(
      ctx.db,
      `UPDATE users SET pin_hash = ?, must_change_pin = 0, pin_updated_at = datetime('now'),
              failed_attempts = 0, locked_until = NULL WHERE id = ?`,
      [hashPin(newPin), row.id],
    );
    revokeSessions(ctx.db, row.id, ctx.token);
    return { ok: true };
  });

  router.post('/api/auth/logout', (ctx) => {
    revokeSession(ctx.db, ctx.token);
    ctx.res.setHeader('set-cookie', clearSessionCookie());
    return { ok: true };
  });

  router.get('/api/auth/me', (ctx) => {
    const user = get(
      ctx.db,
      `SELECT u.*, r.key AS role_key, r.name_ar AS role_name_ar, r.name_en AS role_name_en, r.rank AS role_rank
       FROM users u JOIN roles r ON r.id = u.role_id WHERE u.id = ?`,
      [ctx.user.id],
    );
    return {
      user: publicUser(ctx.db, user),
      unread: unreadCount(ctx.db, ctx.user.id),
      company: shapeCompany(getCompany(ctx.db)),
    };
  });

  router.patch('/api/auth/preferences', async (ctx) => {
    const { locale, theme } = await ctx.body();
    const nextLocale = locale === 'en' || locale === 'ar' ? locale : null;
    const nextTheme = theme === 'light' || theme === 'dark' ? theme : null;
    if (!nextLocale && !nextTheme) throw badRequest('Nothing to update');
    if (nextLocale) run(ctx.db, 'UPDATE users SET locale = ? WHERE id = ?', [nextLocale, ctx.user.id]);
    if (nextTheme) run(ctx.db, 'UPDATE users SET theme = ? WHERE id = ?', [nextTheme, ctx.user.id]);
    return { ok: true, locale: nextLocale, theme: nextTheme };
  });

  router.post('/api/auth/change-password', async (ctx) => {
    const { currentPassword, newPassword } = await ctx.body();
    const minLength = Number(getSetting(ctx.db, 'security.password_min_length', 8));
    if (!currentPassword || !newPassword) throw badRequest('Current and new password are required');
    if (String(newPassword).length < minLength) {
      throw badRequest(`Password must be at least ${minLength} characters`);
    }
    const row = get(ctx.db, 'SELECT password_hash, must_change_password, locked_until FROM users WHERE id = ?', [ctx.user.id]);
    refuseWhileLocked(row);
    if (!verifyPassword(currentPassword, row.password_hash)) {
      recordFailedAttempt(ctx.db, ctx.user.id);
      throw badRequest('Current password is incorrect');
    }
    if (String(newPassword) === String(currentPassword)) {
      throw badRequest('Choose a password different from the current one');
    }
    run(
      ctx.db,
      'UPDATE users SET password_hash = ?, must_change_password = 0, failed_attempts = 0, locked_until = NULL WHERE id = ?',
      [hashPassword(newPassword), ctx.user.id],
    );
    // The other devices are signed out; the person who just chose the password stays in.
    revokeSessions(ctx.db, ctx.user.id, ctx.token);
    return { ok: true };
  });

  /* ------------------------------ meta ------------------------------ */

  router.get('/api/meta', (ctx) => ({
    company: shapeCompany(getCompany(ctx.db)),
    branches: all(ctx.db, 'SELECT id, code, name_ar, name_en, latitude, longitude, geofence_radius_m FROM branches WHERE is_active = 1 ORDER BY id').map(
      (branch) => ({
        id: branch.id,
        code: branch.code,
        nameAr: branch.name_ar,
        nameEn: branch.name_en,
        latitude: branch.latitude,
        longitude: branch.longitude,
        geofenceRadiusM: branch.geofence_radius_m,
      }),
    ),
    departments: all(
      ctx.db,
      `SELECT d.id, d.code, d.name_ar, d.name_en, d.manager_employee_id,
              e.first_name_ar || ' ' || e.last_name_ar AS manager_ar,
              e.first_name_en || ' ' || e.last_name_en AS manager_en
       FROM departments d LEFT JOIN employees e ON e.id = d.manager_employee_id
       WHERE d.is_active = 1 ORDER BY d.id`,
    ).map((unit) => ({
      id: unit.id,
      code: unit.code,
      nameAr: unit.name_ar,
      nameEn: unit.name_en,
      managerEmployeeId: unit.manager_employee_id,
      managerAr: unit.manager_ar,
      managerEn: unit.manager_en,
    })),
    shifts: all(ctx.db, 'SELECT * FROM shifts WHERE is_active = 1 ORDER BY id').map((shift) => ({
      id: shift.id,
      code: shift.code,
      nameAr: shift.name_ar,
      nameEn: shift.name_en,
      startTime: shift.start_time,
      endTime: shift.end_time,
      breakMinutes: shift.break_minutes,
      managerEmployeeId: shift.manager_employee_id,
    })),
    leaveTypes: all(ctx.db, 'SELECT * FROM leave_types WHERE is_active = 1 ORDER BY id').map((type) => ({
      id: type.id,
      key: type.key,
      nameAr: type.name_ar,
      nameEn: type.name_en,
      color: type.color,
      isPaid: Boolean(type.is_paid),
      deductsBalance: Boolean(type.deducts_balance),
      requiresAttachment: Boolean(type.requires_attachment),
      maxDaysPerRequest: type.max_days_per_request,
    })),
    roles: all(ctx.db, 'SELECT * FROM roles ORDER BY rank DESC'),
    holidays: all(ctx.db, 'SELECT * FROM holidays ORDER BY holiday_date'),
    policies: {
      attendanceApprovalMode: getSetting(ctx.db, 'attendance.approval_mode', 'exceptions'),
      geofenceEnforcement: getSetting(ctx.db, 'attendance.geofence_enforcement', 'flag'),
      gpsRequired: getSetting(ctx.db, 'attendance.gps_required', false),
      methods: getSetting(ctx.db, 'attendance.methods', ['gps']),
      weekendDays: getSetting(ctx.db, 'work.weekend_days', [5, 6]),
    },
  }));

  /* --------------------------- dashboard ---------------------------- */

  router.get('/api/dashboard', (ctx) => {
    const tz = companyTimezone(ctx.db);
    const today = toDateString(new Date(), tz);
    const scope = scopeFor(ctx.db, ctx.user);

    if (ctx.user.role === 'employee') return employeeDashboard(ctx, today);

    const params = [];
    let where = 'ar.work_date = ?';
    params.push(today);
    if (scope.departmentIds) {
      where += ` AND e.department_id IN (${scope.departmentIds.map(() => '?').join(',')})`;
      params.push(...scope.departmentIds);
    }

    const totals = get(
      ctx.db,
      `SELECT
         COUNT(*) AS records,
         SUM(CASE WHEN ar.status IN ('present','late','remote') THEN 1 ELSE 0 END) AS present,
         SUM(CASE WHEN ar.status = 'absent' THEN 1 ELSE 0 END) AS absent,
         SUM(CASE WHEN ar.late_minutes > 0 THEN 1 ELSE 0 END) AS late,
         SUM(CASE WHEN ar.status = 'on_leave' THEN 1 ELSE 0 END) AS on_leave,
         SUM(CASE WHEN ar.is_remote = 1 THEN 1 ELSE 0 END) AS remote,
         SUM(CASE WHEN ar.check_in_at IS NOT NULL AND ar.check_out_at IS NULL THEN 1 ELSE 0 END) AS working_now
       FROM attendance_records ar JOIN employees e ON e.id = ar.employee_id
       WHERE ${where}`,
      params,
    );

    const employeeCount = get(
      ctx.db,
      scope.departmentIds
        ? `SELECT COUNT(*) AS c FROM employees WHERE employment_status IN ('active','probation') AND department_id IN (${scope.departmentIds.map(() => '?').join(',')})`
        : "SELECT COUNT(*) AS c FROM employees WHERE employment_status IN ('active','probation')",
      scope.departmentIds || [],
    );

    // "Waiting for you" means the current step is actually yours: the same
    // predicate the approvals inbox uses. Counting every pending request here
    // made the dashboard say two were waiting while the inbox said none.
    const mineParams = stepIsMineParams(ctx.user);

    const pendingApprovals = get(
      ctx.db,
      `SELECT COUNT(*) AS c FROM approval_requests ar
       JOIN approval_steps s ON s.approval_request_id = ar.id AND s.level = ar.current_level
       WHERE ar.status = 'pending' AND s.status = 'pending' AND ${STEP_IS_MINE}`,
      mineParams,
    );

    // Everything still moving at somebody else's step. The owner is shown it as
    // in progress, never as work waiting for him.
    const inProgressApprovals = get(
      ctx.db,
      `SELECT COUNT(*) AS c FROM approval_requests ar
       JOIN approval_steps s ON s.approval_request_id = ar.id AND s.level = ar.current_level
       WHERE ar.status = 'pending' AND s.status = 'pending' AND NOT ${STEP_IS_MINE}`,
      mineParams,
    );

    const trend = [];
    for (let i = 13; i >= 0; i -= 1) {
      const date = addDays(today, -i);
      const row = get(
        ctx.db,
        `SELECT
           SUM(CASE WHEN ar.status IN ('present','late','remote') THEN 1 ELSE 0 END) AS present,
           SUM(CASE WHEN ar.late_minutes > 0 THEN 1 ELSE 0 END) AS late,
           SUM(CASE WHEN ar.status = 'absent' THEN 1 ELSE 0 END) AS absent
         FROM attendance_records ar JOIN employees e ON e.id = ar.employee_id
         WHERE ar.work_date = ? ${scope.departmentIds ? `AND e.department_id IN (${scope.departmentIds.map(() => '?').join(',')})` : ''}`,
        scope.departmentIds ? [date, ...scope.departmentIds] : [date],
      );
      trend.push({
        date,
        present: Number(row?.present || 0),
        late: Number(row?.late || 0),
        absent: Number(row?.absent || 0),
      });
    }

    const byDepartment = all(
      ctx.db,
      `SELECT d.id, d.name_ar, d.name_en,
              SUM(CASE WHEN ar.status IN ('present','late','remote') THEN 1 ELSE 0 END) AS present,
              SUM(CASE WHEN ar.status = 'absent' THEN 1 ELSE 0 END) AS absent,
              SUM(CASE WHEN ar.late_minutes > 0 THEN 1 ELSE 0 END) AS late,
              COUNT(ar.id) AS total
       FROM departments d
       LEFT JOIN employees e ON e.department_id = d.id AND e.employment_status IN ('active','probation')
       LEFT JOIN attendance_records ar ON ar.employee_id = e.id AND ar.work_date = ?
       ${scope.departmentIds ? `WHERE d.id IN (${scope.departmentIds.map(() => '?').join(',')})` : ''}
       GROUP BY d.id ORDER BY d.id`,
      scope.departmentIds ? [today, ...scope.departmentIds] : [today],
    ).map((unit) => ({ ...unit, nameAr: unit.name_ar, nameEn: unit.name_en }));

    const departmentFilter = scope.departmentIds
      ? `AND e.department_id IN (${scope.departmentIds.map(() => '?').join(',') || 'NULL'})`
      : '';

    const byBranch = all(
      ctx.db,
      `SELECT b.id, b.name_ar, b.name_en,
              SUM(CASE WHEN ar.status IN ('present','late','remote') THEN 1 ELSE 0 END) AS present,
              SUM(CASE WHEN ar.status = 'absent' THEN 1 ELSE 0 END) AS absent,
              COUNT(ar.id) AS total
       FROM branches b
       LEFT JOIN employees e ON e.branch_id = b.id AND e.employment_status IN ('active','probation')
         ${departmentFilter}
       LEFT JOIN attendance_records ar ON ar.employee_id = e.id AND ar.work_date = ?
       GROUP BY b.id ORDER BY b.id`,
      [...(scope.departmentIds || []), today],
    ).map((branch) => ({ ...branch, nameAr: branch.name_ar, nameEn: branch.name_en }));

    const recentActivity = all(
      ctx.db,
      `SELECT ar.work_date, ar.status, ar.check_in_at, ar.check_out_at, ar.late_minutes,
              e.first_name_ar, e.last_name_ar, e.first_name_en, e.last_name_en, e.employee_code
       FROM attendance_records ar JOIN employees e ON e.id = ar.employee_id
       WHERE ar.work_date = ? AND ar.check_in_at IS NOT NULL
         ${scope.selfOnly ? 'AND e.id = ?' : departmentFilter}
       ORDER BY ar.check_in_at DESC LIMIT 8`,
      // Names of who came in: a manager's own people, and only himself for finance and accounts.
      [today, ...(scope.selfOnly ? [scope.employeeId ?? -1] : scope.departmentIds || [])],
    ).map((row) => ({
      ...row,
      firstNameAr: row.first_name_ar,
      lastNameAr: row.last_name_ar,
      firstNameEn: row.first_name_en,
      lastNameEn: row.last_name_en,
    }));

    // Who has no record at all today and no approved leave covering it. They are
    // "not recorded yet", which is not the same as absent.
    const notRecorded = get(
      ctx.db,
      `SELECT COUNT(*) AS c FROM employees e
       WHERE e.employment_status IN ('active','probation') ${departmentFilter}
         AND NOT EXISTS (SELECT 1 FROM attendance_records ar WHERE ar.employee_id = e.id AND ar.work_date = ?)
         AND NOT EXISTS (SELECT 1 FROM leave_requests lr WHERE lr.employee_id = e.id AND lr.status = 'approved'
                           AND ? BETWEEN lr.start_date AND lr.end_date)`,
      [...(scope.departmentIds || []), today, today],
    );

    // Today by shift: when it runs, how many belong to it, and the minute each
    // person came in. Times only, never whose.
    const punches = all(
      ctx.db,
      `SELECT COALESCE(ar.shift_id, e.shift_id) AS shift_id, ar.check_in_at, ar.late_minutes
       FROM attendance_records ar JOIN employees e ON e.id = ar.employee_id
       WHERE ar.work_date = ? AND ar.check_in_at IS NOT NULL ${departmentFilter}
       ORDER BY ar.check_in_at`,
      [today, ...(scope.departmentIds || [])],
    );
    const shiftBoard = all(
      ctx.db,
      `SELECT s.id, s.name_ar, s.name_en, s.start_time, s.end_time,
              (SELECT COUNT(*) FROM employees e
                WHERE e.shift_id = s.id AND e.employment_status IN ('active','probation') ${departmentFilter}) AS staff
       FROM shifts s WHERE s.is_active = 1 ORDER BY s.start_time, s.id`,
      scope.departmentIds || [],
    )
      .map((shift) => ({
        id: shift.id,
        nameAr: shift.name_ar,
        nameEn: shift.name_en,
        start: shift.start_time,
        end: shift.end_time,
        staff: Number(shift.staff || 0),
        arrivals: punches
          .filter((row) => Number(row.shift_id) === Number(shift.id))
          .map((row) => ({ minute: minutesOfDay(new Date(row.check_in_at), tz), late: Number(row.late_minutes || 0) > 0 })),
      }))
      .filter((shift) => shift.staff || shift.arrivals.length);

    const pendingList = all(
      ctx.db,
      `SELECT ar.id, ar.request_type, ar.title_ar, ar.title_en, ar.created_at, ar.current_level, ar.total_levels,
              e.first_name_ar, e.last_name_ar, e.first_name_en, e.last_name_en
       FROM approval_requests ar
       JOIN approval_steps s ON s.approval_request_id = ar.id AND s.level = ar.current_level
       JOIN employees e ON e.id = ar.requester_employee_id
       WHERE ar.status = 'pending' AND s.status = 'pending'
         AND ${STEP_IS_MINE}
       ORDER BY ar.created_at DESC LIMIT 5`,
      mineParams,
    ).map((row) => ({
      // The list also carries steps the owner only watches over. Whether he may
      // sign this one is asked of the rule that will judge the signature.
      canDecide: canDecide(ctx.db, ctx.user, getApproval(ctx.db, row.id)),
      ...row,
      titleAr: row.title_ar,
      titleEn: row.title_en,
      requester: {
        nameAr: `${row.first_name_ar} ${row.last_name_ar}`,
        nameEn: `${row.first_name_en} ${row.last_name_en}`,
      },
    }));

    return {
      date: today,
      scope: scope.departmentIds ? 'department' : 'company',
      kpis: {
        totalEmployees: Number(employeeCount?.c || 0),
        presentToday: Number(totals?.present || 0),
        absentToday: Number(totals?.absent || 0),
        lateToday: Number(totals?.late || 0),
        onLeaveToday: Number(totals?.on_leave || 0),
        notRecordedToday: Number(notRecorded?.c || 0),
        remoteToday: Number(totals?.remote || 0),
        workingNow: Number(totals?.working_now || 0),
        pendingApprovals: Number(pendingApprovals?.c || 0),
        inProgressApprovals: Number(inProgressApprovals?.c || 0),
      },
      trend,
      byDepartment,
      byBranch,
      shiftBoard,
      nowMinute: minutesOfDay(new Date(), tz),
      recentActivity,
      pendingApprovals: pendingList,
    };
  });

  /* -------------------------- notifications ------------------------- */

  router.get('/api/notifications', (ctx) => {
    const limit = Math.min(Number(ctx.query.get('limit') || 30), 100);
    return {
      items: all(
        ctx.db,
        'SELECT * FROM notifications WHERE user_id = ? ORDER BY created_at DESC, id DESC LIMIT ?',
        [ctx.user.id, limit],
      ),
      unread: unreadCount(ctx.db, ctx.user.id),
    };
  });

  router.post('/api/notifications/read-all', (ctx) => {
    run(ctx.db, "UPDATE notifications SET read_at = datetime('now') WHERE user_id = ? AND read_at IS NULL", [
      ctx.user.id,
    ]);
    return { ok: true, unread: 0 };
  });

  router.post('/api/notifications/:id/read', (ctx) => {
    run(ctx.db, "UPDATE notifications SET read_at = datetime('now') WHERE id = ? AND user_id = ?", [
      Number(ctx.params.id),
      ctx.user.id,
    ]);
    return { ok: true, unread: unreadCount(ctx.db, ctx.user.id) };
  });

  /* ---------------------------- settings ---------------------------- */

  router.get('/api/settings', (ctx) => {
    requirePerm(ctx.user, 'settings.manage');
    const rows = all(ctx.db, 'SELECT key, value_json, updated_at FROM settings ORDER BY key');
    return {
      settings: rows.map((r) => ({ key: r.key, value: JSON.parse(r.value_json), updated_at: r.updated_at })),
      policies: all(ctx.db, 'SELECT * FROM approval_policies ORDER BY request_type'),
      roles: all(
        ctx.db,
        `SELECT r.key, r.name_ar, r.name_en,
                (SELECT COUNT(*) FROM users u WHERE u.role_id = r.id) AS users
         FROM roles r ORDER BY r.rank DESC`,
      ),
    };
  });

  router.patch('/api/settings', async (ctx) => {
    requirePerm(ctx.user, 'settings.manage');
    const body = await ctx.body();
    const updates = body?.settings || body;
    if (!updates || typeof updates !== 'object') throw badRequest('Expected an object of settings');
    const applied = [];
    for (const [key, value] of Object.entries(updates)) {
      if (!key.includes('.')) throw badRequest(`Invalid setting key: ${key}`);
      const before = getSetting(ctx.db, key, null);
      setSetting(ctx.db, key, value, ctx.user.id);
      run(
        ctx.db,
        `INSERT INTO audit_logs (company_id, actor_user_id, action, entity_type, entity_id, before_json, after_json, ip)
         VALUES (?, ?, 'settings.update', 'setting', ?, ?, ?, ?)`,
        [ctx.user.companyId, ctx.user.id, key, JSON.stringify(before), JSON.stringify(value), ctx.ip],
      );
      applied.push(key);
    }
    return { ok: true, applied };
  });

  router.get('/api/audit', (ctx) => {
    requirePerm(ctx.user, 'audit.view');
    const limit = Math.min(Number(ctx.query.get('limit') || 50), 200);
    return {
      items: all(
        ctx.db,
        `SELECT a.*, u.email AS actor_email, u.username AS actor_username,
                TRIM(COALESCE(e.first_name_ar, '') || ' ' || COALESCE(e.last_name_ar, '')) AS actor_name_ar,
                TRIM(COALESCE(e.first_name_en, '') || ' ' || COALESCE(e.last_name_en, '')) AS actor_name_en
         FROM audit_logs a
         LEFT JOIN users u ON u.id = a.actor_user_id
         LEFT JOIN employees e ON e.id = u.employee_id
         ORDER BY a.id DESC LIMIT ?`,
        [limit],
      ),
    };
  });
}

/* -------------------------------------------------------------------- */
/* helpers                                                              */
/* -------------------------------------------------------------------- */

export function publicUser(db, row) {
  const perms = all(
    db,
    `SELECT p.key FROM role_permissions rp JOIN permissions p ON p.id = rp.permission_id WHERE rp.role_id = ?`,
    [row.role_id],
  ).map((r) => r.key);
  const employee = row.employee_id
    ? get(
        db,
        `SELECT e.*, d.name_ar AS department_ar, d.name_en AS department_en,
                b.name_ar AS branch_ar, b.name_en AS branch_en,
                s.name_ar AS shift_ar, s.name_en AS shift_en
         FROM employees e
         JOIN departments d ON d.id = e.department_id
         JOIN branches b ON b.id = e.branch_id
         LEFT JOIN shifts s ON s.id = e.shift_id
         WHERE e.id = ?`,
        [row.employee_id],
      )
    : null;
  // The pages this account may open. Before the page table has been filled this
  // falls back to what the permissions reveal, so a fresh install still works.
  const pages = (() => {
    try {
      const rows = all(db, 'SELECT page_key FROM user_pages WHERE user_id = ?', [row.id]).map(
        (item) => item.page_key,
      );
      // '' is the sentinel that says "configured, possibly with nothing ticked".
      if (rows.includes('')) return rows.filter(Boolean);
      if (rows.length) return rows;
    } catch {
      /* table not created yet */
    }
    return defaultPagesForRole(row.role_key, perms);
  })();
  return {
    id: row.id,
    email: row.email,
    // The identifier this person signs in with: an email, or the phone for the
    // accounts that sign in by phone. Printed on documents as the login.
    login: row.username || row.email || row.phone || null,
    mustChangePin: Boolean(row.must_change_pin),
    mustChangePassword: Boolean(row.must_change_password),
    hasPin: Boolean(row.pin_hash),
    hasPassword: Boolean(row.password_hash),
    role: row.role_key,
    // Only for the menu: the deductions page is empty for anyone who can neither
    // raise one nor decide one. The server still checks every call itself.
    decidesDeductions: canDecideDeduction(db, { role: row.role_key, employeeId: row.employee_id }),
    roleNameAr: row.role_name_ar,
    roleNameEn: row.role_name_en,
    locale: row.locale,
    theme: row.theme,
    employeeId: row.employee_id,
    permissions: perms,
    pages,
    employee: employee
      ? {
          id: employee.id,
          code: employee.employee_code,
          firstNameAr: employee.first_name_ar,
          lastNameAr: employee.last_name_ar,
          firstNameEn: employee.first_name_en,
          lastNameEn: employee.last_name_en,
          jobTitleAr: employee.job_title_ar,
          jobTitleEn: employee.job_title_en,
          departmentAr: employee.department_ar,
          departmentEn: employee.department_en,
          branchAr: employee.branch_ar,
          branchEn: employee.branch_en,
          shiftAr: employee.shift_ar,
          shiftEn: employee.shift_en,
          hireDate: employee.hire_date,
          annualLeaveBalance: employee.annual_leave_balance,
          sickLeaveBalance: employee.sick_leave_balance,
        }
      : null,
  };
}

export function scopeFor(db, user) {
  if (user.role === 'super_admin' || user.role === 'hr_manager') return { all: true };
  if (user.role === 'department_manager') {
    const emp = user.employeeId
      ? get(db, 'SELECT department_id FROM employees WHERE id = ?', [user.employeeId])
      : null;
    return { departmentIds: emp ? [emp.department_id] : [] };
  }
  return { selfOnly: true, employeeId: user.employeeId };
}

function employeeDashboard(ctx, today) {
  const employeeId = ctx.user.employeeId;
  // An account with no employee file behind it (an admin-only login, or a login
  // made before the record) has no figures to show. Say so instead of crashing.
  if (!employeeId) {
    return {
      date: today,
      scope: 'self',
      employee: null,
      todayRecord: null,
      payBasis: 'per_shift',
      month: {
        days: 0,
        present: 0,
        absent: 0,
        shifts: 0,
        workedHours: 0,
        presentDays: 0,
        absentDays: 0,
        lateMinutes: 0,
        workedMinutes: 0,
        overtimeMinutes: 0,
      },
      balances: [],
      deductions: { count: 0, total: 0, items: [] },
      pendingApprovals: 0,
      recent: [],
    };
  }
  const employee = get(
    ctx.db,
    `SELECT e.*, d.name_ar AS department_ar, d.name_en AS department_en,
            s.id AS shift_id, s.name_ar AS shift_name_ar, s.name_en AS shift_name_en,
            s.start_time, s.end_time, s.grace_minutes
     FROM employees e
     JOIN departments d ON d.id = e.department_id
     LEFT JOIN shifts s ON s.id = e.shift_id
     WHERE e.id = ?`,
    [employeeId],
  );
  const ownTimes = shiftTimesFor(ctx.db, employeeId).get(Number(employee.shift_id));
  if (ownTimes) Object.assign(employee, { start_time: ownTimes.startTime, end_time: ownTimes.endTime });
  const todayRecord = get(
    ctx.db,
    'SELECT * FROM attendance_records WHERE employee_id = ? AND work_date = ? ORDER BY id LIMIT 1',
    [employeeId, today],
  );
  const monthStart = `${today.slice(0, 7)}-01`;
  const month = get(
    ctx.db,
    `SELECT COUNT(*) AS days,
            SUM(CASE WHEN status IN ('present','late','remote') THEN 1 ELSE 0 END) AS present,
            SUM(CASE WHEN status = 'absent' THEN 1 ELSE 0 END) AS absent,
            COUNT(DISTINCT CASE WHEN status IN ('present','late','remote') THEN work_date END) AS present_days,
            COUNT(DISTINCT CASE WHEN status = 'absent' THEN work_date END) AS absent_days,
            SUM(late_minutes) AS late_minutes,
            SUM(worked_minutes) AS worked_minutes,
            SUM(overtime_minutes) AS overtime_minutes
     FROM attendance_records WHERE employee_id = ? AND work_date BETWEEN ? AND ?`,
    [employeeId, monthStart, today],
  );
  const pending = get(
    ctx.db,
    `SELECT COUNT(*) AS c FROM approval_requests WHERE requester_employee_id = ? AND status = 'pending'`,
    [employeeId],
  );
  // One line per leave type, on the shift he is on: the same list the profile
  // shows, so the two screens cannot disagree.
  const balances = leaveBalancesFor(
    ctx.db,
    employeeId,
    get(ctx.db, 'SELECT * FROM employees WHERE id = ?', [employeeId]),
  );
  const recent = all(
    ctx.db,
    `SELECT work_date, status, check_in_at, check_out_at, late_minutes, worked_minutes
     FROM attendance_records WHERE employee_id = ? ORDER BY work_date DESC LIMIT 7`,
    [employeeId],
  );
  // What was taken off him this month. His own rows only, keyed by the employee
  // on the session — there is no parameter here to ask for somebody else's.
  const year = Number(today.slice(0, 4));
  const monthNumber = Number(today.slice(5, 7));
  const deductionRows = all(
    ctx.db,
    `SELECT reason_ar, amount, status, created_at FROM deduction_requests
     WHERE employee_id = ? AND period_year = ? AND period_month = ? AND status <> 'rejected'
     ORDER BY id DESC LIMIT 8`,
    [employeeId, year, monthNumber],
  );
  const deductions = {
    count: deductionRows.length,
    total: deductionRows.reduce((sum, row) => sum + Number(row.amount || 0), 0),
    items: deductionRows.map((row) => ({
      reasonAr: row.reason_ar,
      amount: Number(row.amount || 0),
      status: row.status,
    })),
  };

  return {
    date: today,
    scope: 'self',
    employee: {
      id: employee.id,
      code: employee.employee_code,
      nameAr: `${employee.first_name_ar} ${employee.last_name_ar}`,
      nameEn: `${employee.first_name_en} ${employee.last_name_en}`,
      departmentAr: employee.department_ar,
      departmentEn: employee.department_en,
      shift: employee.start_time
        ? {
            nameAr: employee.shift_name_ar,
            nameEn: employee.shift_name_en,
            start: employee.start_time,
            end: employee.end_time,
            grace: employee.grace_minutes,
          }
        : null,
    },
    todayRecord,
    // How this person is paid, read from his own record: by the shift, by the
    // month, or by the hour.
    payBasis: ['monthly', 'hourly'].includes(employee.pay_basis) ? employee.pay_basis : 'per_shift',
    month: {
      days: Number(month?.days || 0),
      present: Number(month?.present || 0),
      absent: Number(month?.absent || 0),
      // A day can carry two shifts, so the count of rows and the count of days
      // are two different numbers: the shift-paid card wants the first, the
      // monthly card the second.
      shifts: Number(month?.present || 0),
      // Hours come from the punch pairs the attendance engine measured, so a
      // night shift that crosses midnight is counted by its own length.
      workedHours: Math.round((Number(month?.worked_minutes || 0) / 60) * 100) / 100,
      presentDays: Number(month?.present_days || 0),
      absentDays: Number(month?.absent_days || 0),
      lateMinutes: Number(month?.late_minutes || 0),
      workedMinutes: Number(month?.worked_minutes || 0),
      overtimeMinutes: Number(month?.overtime_minutes || 0),
    },
    balances,
    deductions,
    pendingApprovals: Number(pending?.c || 0),
    recent,
  };
}
