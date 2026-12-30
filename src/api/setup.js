import { config, secureCookieFor } from '../config.js';
import { get, getSetting } from '../db.js';
import { badRequest, conflict, sendJson, sessionCookie } from '../http.js';
import { createSession } from '../auth.js';
import { createInitialInstall, isDemoInstall, needsSetup, validateEmail, validatePassword } from '../install.js';
import { demoLogins } from '../demo.js';
import { publicUser } from './core.js';

/**
 * First-run setup. A fresh install has no admin, so the app opens here and the
 * owner creates their own account. No production password is ever shipped.
 */
export function registerSetupRoutes(router) {
  router.get('/api/setup/status', (ctx) => ({
    required: needsSetup(ctx.db),
    demoInstall: isDemoInstall(ctx.db),
    demoEnabled: config.demo,
    ...(config.demo || isDemoInstall(ctx.db) ? { demoAccounts: demoLogins(ctx.db) } : {}),
    env: config.env,
    company: get(ctx.db, 'SELECT name_ar, name_en FROM companies ORDER BY id LIMIT 1'),
  }));

  router.post('/api/setup', async (ctx) => {
    if (!needsSetup(ctx.db)) throw conflict('This installation is already set up');
    const body = await ctx.body();
    const passwordError = validatePassword(body.password);
    if (passwordError) throw badRequest(passwordError);
    if (!validateEmail(body.email)) throw badRequest('البريد الإلكتروني غير صحيح');
    if (!body.companyNameAr || String(body.companyNameAr).trim().length < 2) {
      throw badRequest('اسم الشركة مطلوب');
    }
    if (!body.fullName || String(body.fullName).trim().length < 2) {
      throw badRequest('اسمك مطلوب');
    }

    let created;
    try {
      created = createInitialInstall(ctx.db, {
        nameAr: String(body.companyNameAr).trim(),
        nameEn: String(body.companyNameEn || body.companyNameAr).trim(),
        fullName: String(body.fullName).trim(),
        email: String(body.email).trim(),
        password: String(body.password),
        phone: body.phone ? String(body.phone).trim() : null,
        timezone: body.timezone || 'Africa/Cairo',
      });
    } catch (error) {
      if (error.message === 'already_installed') throw conflict('This installation is already set up');
      throw badRequest(error.message);
    }

    const session = createSession(ctx.db, created.userId, { ip: ctx.ip, userAgent: ctx.userAgent });
    ctx.res.setHeader('set-cookie', sessionCookie(session.token, session.expiresAt, secureCookieFor(ctx.req)));

    const user = get(
      ctx.db,
      `SELECT u.*, r.key AS role_key, r.name_ar AS role_name_ar, r.name_en AS role_name_en, r.rank AS role_rank
       FROM users u JOIN roles r ON r.id = u.role_id WHERE u.id = ?`,
      [created.userId],
    );

    return {
      user: publicUser(ctx.db, user),
      install: {
        companyId: created.companyId,
        employeeCode: get(ctx.db, 'SELECT employee_code FROM employees WHERE id = ?', [created.employeeId])?.employee_code,
        passwordMinLength: Number(getSetting(ctx.db, 'security.password_min_length', 10)),
      },
    };
  });

  router.get('/api/setup/requirements', (ctx) => ({
    passwordMinLength: Number(getSetting(ctx.db, 'security.password_min_length', 10)),
    timezones: ['Africa/Cairo', 'Asia/Riyadh', 'Asia/Dubai', 'Europe/London', 'UTC'],
  }));
}

export { sendJson };
