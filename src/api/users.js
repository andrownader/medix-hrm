import crypto from 'node:crypto';
import { all, get, run } from '../db.js';
import { badRequest, conflict, forbidden, notFound } from '../http.js';
import { hashPassword, revokeSessions } from '../auth.js';
import { PAGES, PAGE_KEYS, defaultPagesForRole, pagesForPermissions } from '../pages.js';
import { employeeEmailProblem } from '../payslip-access.js';

/**
 * Accounts.
 *
 * Two kinds of login exist: an employee signs in with their code and a PIN, and a
 * manager signs in with a username (or an email) and a password. This surface
 * creates the second kind, which is how the lab owner, the finance manager and the
 * accounts manager get in without being payroll employees.
 *
 * Only the owner may create or change an account.
 */
function requireOwner(user) {
  if (user.role !== 'super_admin') throw forbidden('Only the owner can manage accounts');
}

const USERNAME_RE = /^[a-zA-Z0-9._-]{3,32}$/;

/**
 * A temporary password the owner reads out or prints once.
 *
 * Letters and digits only, no look-alikes (no O/0, l/1/I), so it survives being
 * read down a phone line. It is never stored in clear text and never shown again.
 */
function generateTemporaryPassword(length = 10) {
  const alphabet = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let value = '';
  for (let index = 0; index < length; index += 1) value += alphabet[crypto.randomInt(0, alphabet.length)];
  return value;
}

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

export function registerUserRoutes(router) {
  router.get('/api/users', (ctx) => {
    requireOwner(ctx.user);
    const rows = all(ctx.db, `${USER_SELECT} ORDER BY r.rank DESC, u.id`);
    const roles = all(ctx.db, 'SELECT key, name_ar, name_en FROM roles ORDER BY rank DESC');
    const pageRows = all(ctx.db, 'SELECT user_id, page_key FROM user_pages');
    const pagesByUser = new Map();
    for (const row of pageRows) {
      if (!pagesByUser.has(row.user_id)) pagesByUser.set(row.user_id, []);
      pagesByUser.get(row.user_id).push(row.page_key);
    }
    // What each role's permissions would tick. An account with no rows at all has
    // never been configured, so its role's pages are the ones in force; the empty
    // sentinel means the owner set it and may have ticked nothing.
    const rolePages = new Map();
    for (const role of roles) {
      rolePages.set(
        role.key,
        defaultPagesForRole(
          role.key,
          all(
            ctx.db,
            `SELECT p.key FROM role_permissions rp JOIN permissions p ON p.id = rp.permission_id
             WHERE rp.role_id = (SELECT id FROM roles WHERE key = ?)`,
            [role.key],
          ).map((item) => item.key),
        ),
      );
    }
    const effectivePages = (row) => {
      const stored = pagesByUser.get(row.id) || [];
      const keys = stored.filter(Boolean);
      if (stored.includes('')) return keys;
      if (keys.length) return keys;
      return rolePages.get(row.role_key) || [];
    };
    return {
      items: rows.map((row) => ({ ...shapeUser(row), pages: effectivePages(row) })),
      roles: roles.map((row) => ({
        key: row.key,
        nameAr: row.name_ar,
        nameEn: row.name_en,
        // The preset: what this role's permissions would tick, for the button
        // that fills the boxes in. The ticks themselves stay the record.
        pages: defaultPagesForRole(
          row.key,
          all(
            ctx.db,
            `SELECT p.key FROM role_permissions rp JOIN permissions p ON p.id = rp.permission_id
             WHERE rp.role_id = (SELECT id FROM roles WHERE key = ?)`,
            [row.key],
          ).map((item) => item.key),
        ),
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
    requireOwner(ctx.user);
    const body = await ctx.body();
    const username = String(body.username || '').trim();
    const email = String(body.email || '').trim().toLowerCase();
    // An account created from the accounts page carries no password: the server
    // makes a temporary one, returns it once, and forces a change at first entry.
    const given = String(body.password || '');
    const temporary = !given;
    const password = given || generateTemporaryPassword();
    const forceChange = Boolean(body.force_change) || temporary;
    const roleKey = String(body.role || '').trim();
    const employeeId = body.employee_id ? Number(body.employee_id) : null;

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
    const role = get(ctx.db, 'SELECT * FROM roles WHERE key = ?', [roleKey]);
    if (!role) throw badRequest('الدور غير معروف', { field: 'role' });
    if (username) {
      const taken = get(ctx.db, 'SELECT id FROM users WHERE username = ? COLLATE NOCASE', [username]);
      if (taken) throw conflict('اسم الدخول مستخدم بالفعل', { field: 'username' });
    }
    if (email) {
      const taken = get(ctx.db, 'SELECT id FROM users WHERE lower(email) = ?', [email]);
      if (taken) throw conflict('الإيميل مستخدم بالفعل', { field: 'email' });
      if (roleKey === 'employee') {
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

    // A new account starts from its role's preset ticks unless the owner chose
    // the pages himself, which is what the accounts page sends.
    const chosen = Array.isArray(body.pages) ? body.pages.filter((key) => PAGE_KEYS.includes(key)) : null;
    const preset = chosen
      ? chosen
      : defaultPagesForRole(
          roleKey,
          all(
            ctx.db,
            `SELECT p.key FROM role_permissions rp JOIN permissions p ON p.id = rp.permission_id
             WHERE rp.role_id = ?`,
            [role.id],
          ).map((row) => row.key),
        );
    for (const key of preset) {
      run(ctx.db, 'INSERT OR IGNORE INTO user_pages (user_id, page_key) VALUES (?, ?)', [id, key]);
    }

    return {
      user: { ...shapeUser(get(ctx.db, `${USER_SELECT} WHERE u.id = ?`, [id])), pages: preset },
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
    requireOwner(ctx.user);
    const id = Number(ctx.params.id);
    const row = get(ctx.db, `${USER_SELECT} WHERE u.id = ?`, [id]);
    if (!row) throw notFound('Account not found');
    const body = await ctx.body();
    if (!Array.isArray(body.pages)) throw badRequest('pages must be a list');
    const wanted = [...new Set(body.pages.filter((key) => PAGE_KEYS.includes(key)))];

    const stored = all(ctx.db, 'SELECT page_key FROM user_pages WHERE user_id = ?', [id]).map(
      (item) => item.page_key,
    );
    // The pages actually in force: the stored ones, or the role's pages for an
    // account that has never been configured. The guard has to see the same set
    // the server enforces, or it would let an account shut itself out.
    const configured = stored.includes('');
    const storedKeys = stored.filter(Boolean);
    const current = configured
      ? storedKeys
      : storedKeys.length
        ? storedKeys
        : defaultPagesForRole(
            row.role_key,
            all(
              ctx.db,
              `SELECT p.key FROM role_permissions rp JOIN permissions p ON p.id = rp.permission_id
               WHERE rp.role_id = ?`,
              [row.role_id],
            ).map((item) => item.key),
          );
    const losingAccountsPage = current.includes('accounts') && !wanted.includes('accounts');
    if (losingAccountsPage) {
      if (row.id === ctx.user.id) throw badRequest('لا يمكنك إغلاق صفحة الأكونتات عن حسابك أنت');
      if (row.role_key === 'super_admin') throw badRequest('حساب مدير النظام لازم يفضل فاتح صفحة الأكونتات');
      const holders = get(
        ctx.db,
        "SELECT COUNT(*) AS c FROM user_pages WHERE page_key = 'accounts' AND user_id <> ?",
        [id],
      );
      if (Number(holders?.c || 0) === 0) {
        throw badRequest('لازم يفضل حساب واحد على الأقل فاتح صفحة الأكونتات');
      }
    }

    run(ctx.db, 'DELETE FROM user_pages WHERE user_id = ?', [id]);
    // The empty key marks the account as configured, so an account the owner
    // leaves with nothing ticked stays that way instead of falling back to its
    // role's pages at the next sign-in.
    run(ctx.db, 'INSERT OR IGNORE INTO user_pages (user_id, page_key) VALUES (?, ?)', [id, '']);
    for (const key of wanted) {
      run(ctx.db, 'INSERT OR IGNORE INTO user_pages (user_id, page_key) VALUES (?, ?)', [id, key]);
    }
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

    return { user: { ...shapeUser(get(ctx.db, `${USER_SELECT} WHERE u.id = ?`, [id])), pages: wanted } };
  });

  /**
   * A fresh temporary password for an account that lost its own.
   *
   * The password is returned once, in this response, and stored only as a hash.
   * must_change_password makes the person choose their own at the next sign-in, so
   * the temporary one cannot become the permanent one by neglect.
   */
  router.post('/api/users/:id/reset-password', async (ctx) => {
    requireOwner(ctx.user);
    const row = get(ctx.db, `${USER_SELECT} WHERE u.id = ?`, [Number(ctx.params.id)]);
    if (!row) throw notFound('Account not found');
    const password = generateTemporaryPassword();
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
   * Owner only, like every other account surface.
   */
  router.post('/api/users/credential-sheet', async (ctx) => {
    requireOwner(ctx.user);
    const rows = all(
      ctx.db,
      `${USER_SELECT}
       WHERE u.is_active = 1 AND e.id IS NOT NULL AND e.archived_at IS NULL
         AND e.employment_status <> 'terminated'
         -- Staff only: the owner's, the finance and the system accounts keep the
         -- password they have. Rotating one of those from a sheet would lock the
         -- person running the lab out of his own account.
         AND r.key IN ('employee', 'department_manager')
       ORDER BY e.employee_code`,
    );
    if (!rows.length) return { items: [], generatedAt: new Date().toISOString() };
    const out = [];
    for (const row of rows) {
      const password = generateTemporaryPassword();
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
    requireOwner(ctx.user);
    const id = Number(ctx.params.id);
    const row = get(ctx.db, `${USER_SELECT} WHERE u.id = ?`, [id]);
    if (!row) throw notFound('الحساب غير موجود');
    if (id === Number(ctx.user.id)) throw conflict('ما ينفعش تحذف حسابك أنت');
    if (row.is_active) throw conflict('الحساب شغّال. عطّله الأول وبعدين امسحه.');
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
    requireOwner(ctx.user);
    const row = get(ctx.db, `${USER_SELECT} WHERE u.id = ?`, [Number(ctx.params.id)]);
    if (!row) throw notFound('Account not found');
    const body = await ctx.body();
    const changes = {};

    if (body.is_active != null) {
      const active = body.is_active ? 1 : 0;
      if (!active && row.role_key === 'super_admin') {
        const others = get(
          ctx.db,
          `SELECT COUNT(*) AS c FROM users u JOIN roles r ON r.id = u.role_id
           WHERE r.key = 'super_admin' AND u.is_active = 1 AND u.id <> ?`,
          [row.id],
        );
        if (Number(others?.c || 0) === 0) throw conflict('ما ينفعش تقفل آخر حساب أدمن');
      }
      if (!active && Number(ctx.user.id) === Number(row.id)) throw conflict('ما ينفعش تقفل حسابك أنت');
      run(ctx.db, 'UPDATE users SET is_active = ? WHERE id = ?', [active, row.id]);
      if (!active) revokeSessions(ctx.db, row.id);
      changes.is_active = Boolean(active);
    }

    if (body.role) {
      const role = get(ctx.db, 'SELECT * FROM roles WHERE key = ?', [String(body.role)]);
      if (!role) throw badRequest('الدور غير معروف', { field: 'role' });
      if (role.key === 'employee' && row.email) {
        const problem = employeeEmailProblem(ctx.db, row.email);
        if (problem) throw badRequest(problem, { field: 'email' });
      }
      run(ctx.db, 'UPDATE users SET role_id = ? WHERE id = ?', [role.id, row.id]);
      changes.role = role.key;
    }

    if (body.employee_id !== undefined) {
      // Linking an account to an employee record is what gives it a payslip, an
      // attendance record and a place in payroll. The employee must exist and must
      // not already belong to another account.
      const employeeId = body.employee_id === null ? null : Number(body.employee_id);
      if (employeeId) {
        const employee = get(ctx.db, 'SELECT id FROM employees WHERE id = ?', [employeeId]);
        if (!employee) throw notFound('الموظف غير موجود');
        const taken = get(ctx.db, 'SELECT id FROM users WHERE employee_id = ? AND id <> ?', [employeeId, row.id]);
        if (taken) throw conflict('الموظف ده مربوط بحساب تاني', { field: 'employee_id' });
      }
      run(ctx.db, 'UPDATE users SET employee_id = ? WHERE id = ?', [employeeId, row.id]);
      changes.employee_id = employeeId;
    }

    if (body.password) {
      const password = String(body.password);
      if (password.length < 8) throw badRequest('كلمة السر لازم ٨ حروف على الأقل', { field: 'password' });
      run(
        ctx.db,
        'UPDATE users SET password_hash = ?, failed_attempts = 0, locked_until = NULL WHERE id = ?',
        [hashPassword(password), row.id],
      );
      revokeSessions(ctx.db, row.id);
      changes.password = 'changed';
    }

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
