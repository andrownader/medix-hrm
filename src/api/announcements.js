import { all, get, run } from '../db.js';
import { badRequest, forbidden } from '../http.js';
import { requirePerm } from './core.js';
import { can } from '../auth.js';
import { notifyUser } from '../services/notify.js';

/**
 * A message to a department, or to everybody.
 *
 * It lands in the notification bell of every person in the audience, through the
 * same notifications table everything else uses — there is no second channel and
 * no second inbox. What went out, to whom and how many it reached is written to
 * the audit log, which is the log this screen reads back.
 */
export function registerAnnouncementRoutes(router) {
  /** Who may send: whoever manages employees. HR and the owner hold it. */
  function requireAnnouncer(user) {
    requirePerm(user, 'employees.manage');
    if (!can(user, 'employees.view_all')) throw forbidden();
  }

  router.get('/api/announcements', (ctx) => {
    requireAnnouncer(ctx.user);
    const items = all(
      ctx.db,
      `SELECT a.id, a.created_at, a.after_json, a.actor_user_id,
              r.name_ar AS actor_role,
              e.first_name_ar || ' ' || e.last_name_ar AS actor_name
       FROM audit_logs a
       LEFT JOIN users u ON u.id = a.actor_user_id
       LEFT JOIN roles r ON r.id = u.role_id
       LEFT JOIN employees e ON e.id = u.employee_id
       WHERE a.action = 'announcement.send'
       ORDER BY a.id DESC LIMIT 50`,
    ).map((row) => {
      let payload = {};
      try {
        payload = JSON.parse(row.after_json || '{}');
      } catch {
        payload = {};
      }
      return {
        id: row.id,
        at: row.created_at,
        senderName: row.actor_name || row.actor_role || null,
        message: payload.message || '',
        audienceAr: payload.audienceAr || '',
        departmentId: payload.departmentId ?? null,
        recipients: Number(payload.recipients || 0),
        employees: Number(payload.employees || 0),
        withoutAccount: Number(payload.withoutAccount || 0),
      };
    });

    const departments = all(
      ctx.db,
      'SELECT id, code, name_ar, name_en FROM departments WHERE is_active = 1 ORDER BY name_ar',
    ).map((row) => ({ id: row.id, code: row.code, nameAr: row.name_ar, nameEn: row.name_en }));

    return { items, departments };
  });

  router.post('/api/announcements', async (ctx) => {
    requireAnnouncer(ctx.user);
    const body = await ctx.body();
    const message = String(body.message || '').trim();
    if (!message) throw badRequest('اكتب الرسالة الأول', { field: 'message' });
    if (message.length > 500) throw badRequest('الرسالة طويلة — الحد ٥٠٠ حرف', { field: 'message' });

    const departmentId = body.department_id ? Number(body.department_id) : null;
    let department = null;
    if (departmentId) {
      department = get(ctx.db, 'SELECT id, name_ar, name_en FROM departments WHERE id = ?', [departmentId]);
      if (!department) throw badRequest('القسم غير موجود', { field: 'department_id' });
    }

    // The audience is resolved here, from the live employee list, so the count in
    // the log is the number of people it actually reached.
    const employees = all(
      ctx.db,
      `SELECT e.id, e.employee_code,
              e.first_name_ar || ' ' || e.last_name_ar AS name_ar
       FROM employees e
       WHERE e.company_id = ? AND e.archived_at IS NULL
         AND e.employment_status <> 'terminated'
         ${departmentId ? 'AND e.department_id = ?' : ''}
       ORDER BY e.employee_code`,
      departmentId ? [ctx.user.companyId, departmentId] : [ctx.user.companyId],
    );

    const senderName = (() => {
      const me = get(
        ctx.db,
        'SELECT r.name_ar AS role_ar, e.first_name_ar, e.last_name_ar FROM users u JOIN roles r ON r.id = u.role_id LEFT JOIN employees e ON e.id = u.employee_id WHERE u.id = ?',
        [ctx.user.id],
      );
      if (!me) return null;
      return me.first_name_ar ? `${me.first_name_ar} ${me.last_name_ar}` : me.role_ar;
    })();

    const titleAr = department ? `إشعار من ${senderName || 'الإدارة'} — ${department.name_ar}` : `إشعار من ${senderName || 'الإدارة'}`;
    let reached = 0;
    const withoutAccount = [];
    for (const employee of employees) {
      const user = get(
        ctx.db,
        'SELECT id FROM users WHERE employee_id = ? AND is_active = 1',
        [employee.id],
      );
      if (!user) {
        withoutAccount.push({ code: employee.employee_code, name: employee.name_ar });
        continue;
      }
      notifyUser(ctx.db, user.id, {
        type: 'department_announcement',
        titleAr,
        titleEn: 'Announcement',
        bodyAr: message,
        bodyEn: message,
        link: '#/notifications',
      });
      reached += 1;
    }

    const audienceAr = department ? department.name_ar : 'كل الأقسام';
    run(
      ctx.db,
      `INSERT INTO audit_logs (company_id, actor_user_id, action, entity_type, entity_id, after_json, ip)
       VALUES (?, ?, 'announcement.send', 'department', ?, ?, ?)`,
      [
        ctx.user.companyId,
        ctx.user.id,
        department ? String(department.id) : null,
        JSON.stringify({
          message,
          audienceAr,
          departmentId,
          recipients: reached,
          employees: employees.length,
          withoutAccount: withoutAccount.length,
        }),
        ctx.ip || null,
      ],
    );

    return {
      ok: true,
      recipients: reached,
      employees: employees.length,
      audienceAr,
      withoutAccount,
      message,
    };
  });
}
