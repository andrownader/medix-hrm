import { all, get, run, transaction } from '../db.js';
import { badRequest, conflict, forbidden, notFound } from '../http.js';
import { can, hashPassword, revokeSessions, temporaryPassword } from '../auth.js';
import { PAGES, PAGE_KEYS, defaultPagesForRole } from '../pages.js';
import { employeeEmailProblem } from '../payslip-access.js';
import { leaveAllSeats, managesAnything } from '../services/managers.js';
import { REPRESENTATIVE, STAFF_ROLES } from '../services/representatives.js';
import { ROLES_WITHOUT_A_PERSON, ROLES_WITH_SEATS, afterRoleChange, assertMayLeaveRole, otherSystemManagers, setAccountRole, settleAccount } from '../services/positions.js';

/**
 * Accounts.
 *
 * An employee signs in with his code and a PIN; everybody else with a name and a
 * password. The owner and the system manager run this page.
 *
 * A manager's account is made from his employee file («المنصب» on his card), so
 * nobody manages people without being somebody. Only the owner's and the system
 * manager's accounts may stand alone, and those are created here.
 *
 * The role brings its pages. Ticks saved for one account are an exception to it,
 * marked as one, and taken back with one button.
 */
function requireAccounts(user) {
  if (!can(user, 'users.manage')) throw forbidden('الأكونتات لصاحب العمل ومدير النظام');
}

const NEEDS_SEAT = 'حدد الأول هو مدير إيه من «المنصب» في كارته، والحساب بياخد المنصب معاه.';
const HAS_SEAT = 'ده مدير دلوقتي. لو بقى مندوب، غيّر «المنصب» من كارته، وهو هيسيب مكانه.';
const OWN_ROLE = 'حساب المندوب هو اللي بيقول إنه مندوب. غيّر «المنصب» من كارته الأول.';
const USERNAME_RE = /^[a-zA-Z0-9._-]{3,32}$/;

function shapeUser(row) {
  return {
    id: row.id,
    username: row.username,
    email: row.email,
    role: row.role_key,
    roleAr: row.role_ar,
    roleEn: row.role_en,
    employeeId: row.employee_id,
    employeeCode: row.employee_code,
    employeeNameAr: row.first_name_ar ? `${row.first_name_ar} ${row.last_name_ar}` : null,
    employeeNameEn: row.first_name_en ? `${row.first_name_en} ${row.last_name_en}` : null,
    isActive: Boolean(row.is_active),
    hasPassword: Boolean(row.password_hash),
    hasPin: Boolean(row.pin_hash),
    lastLoginAt: row.last_login_at,
    createdAt: row.created_at,
  };
}

const USER_SELECT = `SELECT u.*, r.key AS role_key, r.name_ar AS role_ar, r.name_en AS role_en,
                            e.employee_code, e.first_name_ar, e.last_name_ar, e.first_name_en, e.last_name_en
                     FROM users u
                     JOIN roles r ON r.id = u.role_id
                     LEFT JOIN employees e ON e.id = u.employee_id`;

/** Ticks for one account. The empty key marks them as his own, so nothing ticked stays nothing. */
function savePages(db, userId, keys) {
  run(db, 'DELETE FROM user_pages WHERE user_id = ?', [userId]);
  for (const key of ['', ...new Set(keys.filter((item) => PAGE_KEYS.includes(item)))]) {
    run(db, 'INSERT OR IGNORE INTO user_pages (user_id, page_key) VALUES (?, ?)', [userId, key]);
  }
}

function mismatchOf(roleKey, manages) {
  if (roleKey === 'department_manager' && !manages) return 'manages_nothing';
  return STAFF_ROLES.includes(roleKey) && manages ? 'no_role' : null;
}

/** What a role opens by itself. */
function rolePagesFor(db, roleKey) {
  return defaultPagesForRole(
    roleKey,
    all(
      db,
      `SELECT p.key FROM role_permissions rp JOIN permissions p ON p.id = rp.permission_id
       WHERE rp.role_id = (SELECT id FROM roles WHERE key = ?)`,
      [roleKey],
    ).map((item) => item.key),
  );
}

/**
 * The pages in force for an account, and whether they are its own exception. The
 * empty key says somebody saved ticks for it, even when nothing was left ticked.
 */
function pagesOf(db, userId, roleKey) {
  const stored = all(db, 'SELECT page_key FROM user_pages WHERE user_id = ?', [userId]).map((item) => item.page_key);
  const role = rolePagesFor(db, roleKey);
  const pages = stored.length ? stored.filter(Boolean) : role;
  const custom = stored.length > 0 && (pages.length !== role.length || pages.some((key) => !role.includes(key)));
  return { pages, custom };
}

export function registerUserRoutes(router) {
  router.get('/api/users', (ctx) => {
    requireAccounts(ctx.user);
    const rows = all(ctx.db, `${USER_SELECT} ORDER BY r.rank DESC, u.id`);
    const roles = all(ctx.db, 'SELECT key, name_ar, name_en FROM roles ORDER BY rank DESC');
    return {
      items: rows.map((row) => ({
        ...shapeUser(row),
        ...pagesOf(ctx.db, row.id, row.role_key),
        // His seat and his role disagree, which only old records can do: the screen
        // says so, and saving his position puts it right.
        mismatch: mismatchOf(row.role_key, managesAnything(ctx.db, row.employee_id)),
      })),
      roles: roles.map((row) => ({
        key: row.key,
        nameAr: row.name_ar,
        nameEn: row.name_en,
        pages: rolePagesFor(ctx.db, row.key),
        // Whether this page may create one with no employee behind it.
        standsAlone: ROLES_WITHOUT_A_PERSON.includes(row.key),
      })),
      // The catalogue travels with the list so the page ticks what the server
      // enforces, and the two can never drift apart.
      catalogue: PAGES.map((page) => ({
        key: page.key,
        group: page.group,
        labelAr: page.labelAr,
        labelEn: page.labelEn,
      })),
    };
  });

  router.post('/api/users', async (ctx) => {
    requireAccounts(ctx.user);
    const body = await ctx.body();
    const username = String(body.username || '').trim();
    const email = String(body.email || '').trim().toLowerCase();
    // An account created from the accounts page carries no password: the server
    // makes a temporary one, returns it once, and forces a change at first entry.
    const given = String(body.password || '');
    const temporary = !given;
    const password = given || temporaryPassword();
    const forceChange = Boolean(body.force_change) || temporary;
    const roleKey = String(body.role || '').trim();
    const employeeId = body.employee_id ? Number(body.employee_id) : null;
    const role = get(ctx.db, 'SELECT * FROM roles WHERE key = ?', [roleKey]);
    if (!role) throw badRequest('الدور غير معروف', { field: 'role' });

    if (!ROLES_WITHOUT_A_PERSON.includes(roleKey) && !employeeId) {
      throw badRequest('الحساب ده لازم يكون لموظف: افتح كارته، ومن «المنصب» اختار هو إيه، والحساب بيتعمل معاه.', { field: 'employee_id' });
    }
    if (roleKey === 'department_manager' && !managesAnything(ctx.db, employeeId)) throw badRequest(NEEDS_SEAT, { field: 'role' });
    if (roleKey === REPRESENTATIVE && managesAnything(ctx.db, employeeId)) throw badRequest(HAS_SEAT, { field: 'role' });
    if (!username && !email) throw badRequest('اسم الدخول أو الإيميل مطلوب', { field: 'username' });
    if (username && !USERNAME_RE.test(username)) {
      throw badRequest('اسم الدخول حروف إنجليزي وأرقام ونقطة وشرطة، من ٣ لـ ٣٢ حرف', { field: 'username' });
    }
    const minLength = forceChange ? 5 : 8;
    if (password.length < minLength) {
      throw badRequest(
        forceChange ? 'كلمة السر لازم ٥ حروف على الأقل' : 'كلمة السر لازم ٨ حروف على الأقل',
        { field: 'password' },
      );
    }
    if (username) {
      const taken = get(ctx.db, 'SELECT id FROM users WHERE username = ? COLLATE NOCASE', [username]);
      if (taken) throw conflict('اسم الدخول مستخدم بالفعل', { field: 'username' });
      // The sign-in page looks for an employee code first.
      if (get(ctx.db, 'SELECT id FROM employees WHERE employee_code = ? COLLATE NOCASE', [username])) {
        throw conflict('اسم الدخول ده كود موظف. اختار اسم تاني.', { field: 'username' });
      }
    }
    if (email) {
      const taken = get(ctx.db, 'SELECT id FROM users WHERE lower(email) = ?', [email]);
      if (taken) throw conflict('الإيميل مستخدم بالفعل', { field: 'email' });
      if (STAFF_ROLES.includes(roleKey)) {
        const problem = employeeEmailProblem(ctx.db, email);
        if (problem) throw badRequest(problem, { field: 'email' });
      }
    }
    if (employeeId) {
      const employee = get(ctx.db, 'SELECT id FROM employees WHERE id = ?', [employeeId]);
      if (!employee) throw notFound('الموظف غير موجود');
      const linked = get(ctx.db, 'SELECT id FROM users WHERE employee_id = ?', [employeeId]);
      if (linked) throw conflict('الموظف ده عنده حساب بالفعل', { field: 'employee_id' });
    }

    const id = run(
      ctx.db,
      `INSERT INTO users (company_id, email, username, password_hash, role_id, employee_id, is_active, locale, theme, must_change_password)
       VALUES (?, ?, ?, ?, ?, ?, 1, 'ar', 'light', ?)`,
      [
        ctx.user.companyId,
        email || null,
        username || null,
        hashPassword(password),
        role.id,
        employeeId,
        forceChange ? 1 : 0,
      ],
    ).lastInsertRowid;

    run(
      ctx.db,
      `INSERT INTO audit_logs (company_id, actor_user_id, action, entity_type, entity_id, after_json, ip)
       VALUES (?, ?, 'user.create', 'user', ?, ?, ?)`,
      [ctx.user.companyId, ctx.user.id, String(id), JSON.stringify({ username, email, role: roleKey }), ctx.ip || null],
    );

    if (employeeId && roleKey === 'employee') settleAccount(ctx.db, employeeId);
    if (employeeId) afterRoleChange(ctx, employeeId, 'employee', roleKey);
    // The role brings the pages. Only pages chosen by hand are written down.
    if (Array.isArray(body.pages)) savePages(ctx.db, id, body.pages);

    return {
      user: { ...shapeUser(get(ctx.db, `${USER_SELECT} WHERE u.id = ?`, [id])), ...pagesOf(ctx.db, id, roleKey) },
      // Shown once, on the slip, only when the server made the password itself.
      ...(temporary ? { password } : {}),
    };
  });

  /**
   * Which pages one account may open.
   *
   * The owner decides; the server refuses the two ways an account could be shut
   * out of this page for good: taking it from yourself, taking it from an account
   * that owns the system, or leaving nobody at all holding it.
   */
  router.patch('/api/users/:id/pages', async (ctx) => {
    requireAccounts(ctx.user);
    const id = Number(ctx.params.id);
    const row = get(ctx.db, `${USER_SELECT} WHERE u.id = ?`, [id]);
    if (!row) throw notFound('الحساب ده مش موجود');
    const body = await ctx.body();
    // `role: true` takes the exception back: the account follows its role again.
    const followRole = body.role === true;
    if (!followRole && !Array.isArray(body.pages)) throw badRequest('pages must be a list');
    const wanted = followRole ? rolePagesFor(ctx.db, row.role_key) : [...new Set(body.pages.filter((key) => PAGE_KEYS.includes(key)))];
    const current = pagesOf(ctx.db, id, row.role_key).pages;
    if (current.includes('accounts') && !wanted.includes('accounts')) {
      if (row.id === ctx.user.id) throw badRequest('لا يمكنك إغلاق صفحة الأكونتات عن حسابك أنت');
      if (row.role_key === 'super_admin') throw badRequest('حساب مدير النظام لازم يفضل فاتح صفحة الأكونتات');
      const others = all(ctx.db, `${USER_SELECT} WHERE u.is_active = 1 AND u.id <> ?`, [id]).some((other) =>
        pagesOf(ctx.db, other.id, other.role_key).pages.includes('accounts'),
      );
      if (!others) throw badRequest('لازم يفضل حساب واحد على الأقل فاتح صفحة الأكونتات');
    }

    if (followRole) run(ctx.db, 'DELETE FROM user_pages WHERE user_id = ?', [id]);
    else savePages(ctx.db, id, wanted);
    run(
      ctx.db,
      `INSERT INTO audit_logs (company_id, actor_user_id, action, entity_type, entity_id, before_json, after_json, ip)
       VALUES (?, ?, 'user.pages.update', 'user', ?, ?, ?, ?)`,
      [
        ctx.user.companyId,
        ctx.user.id,
        String(id),
        JSON.stringify({ pages: current }),
        JSON.stringify({ pages: wanted }),
        ctx.ip || null,
      ],
    );

    return { user: { ...shapeUser(get(ctx.db, `${USER_SELECT} WHERE u.id = ?`, [id])), ...pagesOf(ctx.db, id, row.role_key) } };
  });

  /**
   * A fresh temporary password for an account that lost its own.
   *
   * The password is returned once, in this response, and stored only as a hash.
   * must_change_password makes the person choose their own at the next sign-in, so
   * the temporary one cannot become the permanent one by neglect.
   */
  router.post('/api/users/:id/reset-password', async (ctx) => {
    requireAccounts(ctx.user);
    const row = get(ctx.db, `${USER_SELECT} WHERE u.id = ?`, [Number(ctx.params.id)]);
    if (!row) throw notFound('الحساب ده مش موجود');
    const password = temporaryPassword();
    run(
      ctx.db,
      `UPDATE users SET password_hash = ?, must_change_password = 1, failed_attempts = 0,
              locked_until = NULL WHERE id = ?`,
      [hashPassword(password), row.id],
    );
    revokeSessions(ctx.db, row.id);
    run(
      ctx.db,
      `INSERT INTO audit_logs (company_id, actor_user_id, action, entity_type, entity_id, after_json, ip)
       VALUES (?, ?, 'account.password.reset', 'user', ?, ?, ?)`,
      [
        ctx.user.companyId,
        ctx.user.id,
        String(row.id),
        JSON.stringify({ username: row.username, email: row.email, mustChangePassword: true }),
        ctx.ip || null,
      ],
    );
    return {
      id: row.id,
      username: row.username,
      email: row.email,
      roleAr: row.role_ar,
      roleEn: row.role_en,
      password,
      mustChangePassword: true,
    };
  });

  /**
   * The printable sheet: one temporary password per employee, made together.
   *
   * HR hands every employee their own slip on the first day, so the whole roster
   * has to come out in one pass. Every password is generated here, different for
   * each person, stored only as a hash, and forced to change at first sign-in.
   * Pressing it again makes a fresh set, which is what keeps a sheet that was
   * left on a desk from working after it has been replaced.
   *
   * For whoever runs the accounts, like every other account surface.
   */
  router.post('/api/users/credential-sheet', async (ctx) => {
    requireAccounts(ctx.user);
    const rows = all(
      ctx.db,
      `${USER_SELECT}
       WHERE u.is_active = 1 AND e.id IS NOT NULL AND e.archived_at IS NULL
         AND e.employment_status <> 'terminated'
         -- Staff only: the owner's, the finance and the system accounts keep the
         -- password they have. Rotating one of those from a sheet would lock the
         -- person running the lab out of his own account.
         AND r.key IN ('employee', 'representative', 'department_manager')
       ORDER BY e.employee_code`,
    );
    if (!rows.length) return { items: [], generatedAt: new Date().toISOString() };
    const out = [];
    for (const row of rows) {
      const password = temporaryPassword();
      run(
        ctx.db,
        `UPDATE users SET password_hash = ?, must_change_password = 1, failed_attempts = 0,
                locked_until = NULL WHERE id = ?`,
        [hashPassword(password), row.id],
      );
      // Whoever signed in with the old one is signed out, as after any reset.
      revokeSessions(ctx.db, row.id);
      out.push({
        code: row.employee_code || '',
        nameAr: `${row.first_name_ar || ''} ${row.last_name_ar || ''}`.trim(),
        nameEn: `${row.first_name_en || ''} ${row.last_name_en || ''}`.trim(),
        username: row.username || row.email || '',
        password,
      });
    }
    run(
      ctx.db,
      `INSERT INTO audit_logs (company_id, actor_user_id, action, entity_type, entity_id, after_json, ip)
       VALUES (?, ?, 'account.credential_sheet', 'user', ?, ?, ?)`,
      [
        ctx.user.companyId,
        ctx.user.id,
        'batch',
        JSON.stringify({ accounts: out.length, mustChangePassword: true }),
        ctx.ip || null,
      ],
    );
    return { items: out, generatedAt: new Date().toISOString() };
  });

  /**
   * Deleting an account is for a mistake: one created and never used. An
   * account that did anything keeps its history, so it is deactivated instead —
   * the audit log has to keep naming who did what.
   */
  router.delete('/api/users/:id', (ctx) => {
    requireAccounts(ctx.user);
    const id = Number(ctx.params.id);
    const row = get(ctx.db, `${USER_SELECT} WHERE u.id = ?`, [id]);
    if (!row) throw notFound('الحساب غير موجود');
    if (id === Number(ctx.user.id)) throw conflict('ما ينفعش تحذف حسابك أنت');
    if (row.is_active) throw conflict('الحساب شغّال. عطّله الأول وبعدين امسحه.');
    if (row.role_key === REPRESENTATIVE && row.employee_id) throw conflict(OWN_ROLE);
    const acted = get(ctx.db, 'SELECT COUNT(*) AS c FROM audit_logs WHERE actor_user_id = ?', [id]);
    if (Number(acted?.c || 0) > 0) {
      throw conflict('الحساب ده عمل عمليات مسجلة في السجل، فبيتعطّل ومش بيتمسح');
    }
    try {
      run(ctx.db, 'DELETE FROM sessions WHERE user_id = ?', [id]);
      run(ctx.db, 'DELETE FROM user_pages WHERE user_id = ?', [id]);
      run(ctx.db, 'DELETE FROM users WHERE id = ?', [id]);
    } catch (error) {
      throw conflict('الحساب مرتبط بسجلات تانية، فبيتعطّل ومش بيتمسح');
    }
    run(
      ctx.db,
      `INSERT INTO audit_logs (company_id, actor_user_id, action, entity_type, entity_id, before_json, ip)
       VALUES (?, ?, 'user.delete', 'user', ?, ?, ?)`,
      [
        ctx.user.companyId,
        ctx.user.id,
        String(id),
        JSON.stringify({ username: row.username, email: row.email, role: row.role_key }),
        ctx.ip || null,
      ],
    );
    return { ok: true, deleted: id };
  });

  router.patch('/api/users/:id', async (ctx) => {
    requireAccounts(ctx.user);
    const row = get(ctx.db, `${USER_SELECT} WHERE u.id = ?`, [Number(ctx.params.id)]);
    if (!row) throw notFound('الحساب ده مش موجود');
    const body = await ctx.body();
    const changes = {};

    /* ---------- everything is checked before anything is written ---------- */
    const active = body.is_active == null ? null : body.is_active ? 1 : 0;
    if (active === 0 && row.role_key === 'super_admin' && otherSystemManagers(ctx.db, row.id) === 0) {
      throw conflict('ما ينفعش تقفل آخر حساب مدير نظام');
    }
    if (active === 0 && Number(ctx.user.id) === Number(row.id)) throw conflict('ما ينفعش تقفل حسابك أنت');

    const role = body.role ? get(ctx.db, 'SELECT * FROM roles WHERE key = ?', [String(body.role)]) : null;
    if (body.role && !role) throw badRequest('الدور غير معروف', { field: 'role' });
    const nextRole = role?.key || row.role_key;
    // Linking an account to an employee record is what gives it a payslip, an
    // attendance record and a place in payroll. The employee must exist and must
    // not already belong to another account.
    const linkedTo = body.employee_id === undefined ? Number(row.employee_id) || null : Number(body.employee_id) || null;
    if (body.employee_id !== undefined && linkedTo) {
      if (!get(ctx.db, 'SELECT id FROM employees WHERE id = ?', [linkedTo])) throw notFound('الموظف غير موجود');
      if (get(ctx.db, 'SELECT id FROM users WHERE employee_id = ? AND id <> ?', [linkedTo, row.id])) {
        throw conflict('الموظف ده مربوط بحساب تاني', { field: 'employee_id' });
      }
    }
    if (nextRole === REPRESENTATIVE && row.employee_id && linkedTo !== Number(row.employee_id)) throw conflict(OWN_ROLE, { field: 'employee_id' });
    if ((role || body.employee_id !== undefined) && !linkedTo && !ROLES_WITHOUT_A_PERSON.includes(nextRole)) {
      throw badRequest('الحساب ده لازم يفضل مربوط بموظف. صاحب العمل ومدير النظام بس اللي ينفع يكونوا من غير موظف.', { field: 'employee_id' });
    }
    if (role) {
      assertMayLeaveRole(ctx, { id: row.id, role: row.role_key, is_active: row.is_active }, role.key);
      if (role.key === 'department_manager' && !managesAnything(ctx.db, linkedTo)) throw badRequest(NEEDS_SEAT, { field: 'role' });
      if (STAFF_ROLES.includes(role.key) && row.email) {
        const problem = employeeEmailProblem(ctx.db, row.email);
        if (problem) throw badRequest(problem, { field: 'email' });
      }
    }
    const password = body.password ? String(body.password) : null;
    if (password && password.length < 8) throw badRequest('كلمة السر لازم ٨ حروف على الأقل', { field: 'password' });

    /* ------------------------------- writing ------------------------------- */
    transaction(ctx.db, () => {
      if (active !== null) {
        run(ctx.db, 'UPDATE users SET is_active = ? WHERE id = ?', [active, row.id]);
        if (!active) revokeSessions(ctx.db, row.id);
        changes.is_active = Boolean(active);
      }
      if (role) {
        if (role.key !== row.role_key) {
          // Whoever stops being a manager leaves his seats with the role, so no
          // request keeps going to somebody who can no longer open it.
          if (row.employee_id && !ROLES_WITH_SEATS.includes(role.key)) leaveAllSeats(ctx.db, row.employee_id);
          setAccountRole(ctx.db, row.id, role.key);
          revokeSessions(ctx.db, row.id);
        }
        changes.role = role.key;
      }
      if (body.employee_id !== undefined) {
        run(ctx.db, 'UPDATE users SET employee_id = ? WHERE id = ?', [linkedTo, row.id]);
        // The role follows the person the account now belongs to.
        if (linkedTo && linkedTo !== Number(row.employee_id)) settleAccount(ctx.db, linkedTo);
        changes.employee_id = linkedTo;
      }
      if (password) {
        run(ctx.db, 'UPDATE users SET password_hash = ?, failed_attempts = 0, locked_until = NULL WHERE id = ?', [hashPassword(password), row.id]);
        revokeSessions(ctx.db, row.id);
        changes.password = 'changed';
      }
    });

    if (role) afterRoleChange(ctx, linkedTo, row.role_key, role.key);

    if (!Object.keys(changes).length) throw badRequest('لا يوجد تغيير');
    run(
      ctx.db,
      `INSERT INTO audit_logs (company_id, actor_user_id, action, entity_type, entity_id, after_json, ip)
       VALUES (?, ?, 'user.update', 'user', ?, ?, ?)`,
      [ctx.user.companyId, ctx.user.id, String(row.id), JSON.stringify(changes), ctx.ip || null],
    );
    return { user: shapeUser(get(ctx.db, `${USER_SELECT} WHERE u.id = ?`, [row.id])) };
  });
}
