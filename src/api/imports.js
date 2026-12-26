import { all, get, run, transaction } from '../db.js';
import { readBundled } from '../files.js';
import { badRequest, conflict, notFound } from '../http.js';
import { requirePerm } from './core.js';
import { hashPassword, temporaryPassword } from '../auth.js';
import { config } from '../config.js';
import { previewRows, rowsFromWorkbook } from '../imports.js';
import { buildXlsx } from '../xlsx.js';
import { createEmployeeRecord } from './employees.js';
import { assignedShiftId, setShiftRate, shiftRatesFor } from '../payroll.js';

/**
 * Bulk employee import in three separate steps: preview what the sheet would do,
 * commit the records, and only then, if asked, create the logins. Records and
 * accounts never happen in the same commit.
 */
export function registerImportRoutes(router) {
  /**
   * The blank template, served as a real download.
   *
   * It used to be a plain link to a static .xlsx, which the static handler sent
   * as application/octet-stream with no filename — on a phone that opens a blank
   * tab instead of saving the file, which is exactly how it failed for the owner.
   * The file is the same one, now with the spreadsheet type and a filename.
   */
  router.get('/api/imports/employees/template', (ctx) => {
    let bytes;
    try {
      bytes = readBundled('public/templates/employee-import.xlsx');
    } catch {
      throw notFound('القالب غير موجود على السيرفر');
    }
    const arabic = encodeURIComponent('MEDIX-موظفون-قالب-الاستيراد.xlsx');
    ctx.res.writeHead(200, {
      'content-type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'content-disposition': `attachment; filename="MEDIX-employee-import-template.xlsx"; filename*=UTF-8''${arabic}`,
      'content-length': bytes.length,
      'cache-control': 'no-store',
    });
    ctx.res.end(bytes);
    return undefined;
  });

  /**
   * The codes the import sheet asks for, as they exist right now.
   *
   * Filling a hundred rows means typing branch, department and shift codes, and
   * hunting them down screen by screen is where a sheet gets wrong. This is one
   * file he can copy from: every branch, department and shift with its code and
   * its name.
   */
  router.get('/api/imports/employees/codes.xlsx', (ctx) => {
    requirePerm(ctx.user, 'employees.manage');
    const rows = [];
    for (const branch of all(ctx.db, 'SELECT code, name_ar, name_en FROM branches WHERE company_id = ? ORDER BY id', [ctx.user.companyId])) {
      rows.push({ kind: 'فرع', code: branch.code, nameAr: branch.name_ar, nameEn: branch.name_en });
    }
    for (const department of all(ctx.db, 'SELECT code, name_ar, name_en FROM departments WHERE company_id = ? ORDER BY id', [ctx.user.companyId])) {
      rows.push({ kind: 'قسم', code: department.code, nameAr: department.name_ar, nameEn: department.name_en });
    }
    for (const shift of all(
      ctx.db,
      'SELECT code, name_ar, name_en, start_time, end_time FROM shifts WHERE company_id = ? ORDER BY start_time, id',
      [ctx.user.companyId],
    )) {
      rows.push({
        kind: 'شفت',
        code: shift.code,
        nameAr: shift.name_ar,
        nameEn: shift.name_en,
        hours: `${shift.start_time} — ${shift.end_time}`,
      });
    }
    const workbook = buildXlsx({
      sheetName: 'الأكواد',
      title: 'الأكواد اللي شيت الاستيراد بيطلبها',
      columns: [
        { key: 'kind', labelAr: 'النوع', labelEn: 'Type' },
        { key: 'code', labelAr: 'الكود', labelEn: 'Code' },
        { key: 'nameAr', labelAr: 'الاسم (عربي)', labelEn: 'Name (Arabic)' },
        { key: 'nameEn', labelAr: 'الاسم (إنجليزي)', labelEn: 'Name (English)' },
        { key: 'hours', labelAr: 'وقت الشفت', labelEn: 'Shift hours' },
      ],
      rows,
      fitToWidth: true,
    });
    const arabic = encodeURIComponent('MEDIX-أكواد-الاستيراد.xlsx');
    ctx.res.writeHead(200, {
      'content-type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'content-disposition': `attachment; filename="MEDIX-import-codes.xlsx"; filename*=UTF-8''${arabic}`,
      'content-length': workbook.length,
      'cache-control': 'no-store',
    });
    ctx.res.end(workbook);
    return undefined;
  });

  router.post('/api/imports/employees/preview', async (ctx) => {
    requirePerm(ctx.user, 'employees.manage');
    const body = await ctx.body();
    const base64 = String(body.file || '').replace(/^data:[^,]+,/, '');
    if (!base64) throw badRequest('ارفع ملف الإكسل أولاً');
    let rows;
    try {
      rows = rowsFromWorkbook(Buffer.from(base64, 'base64'));
    } catch (error) {
      throw badRequest(error.message || 'الملف مش مقروء');
    }
    if (!rows.length) throw badRequest('الملف مفيش فيه صفوف بيانات');
    if (rows.length > 500) throw badRequest('الحد الأقصى ٥٠٠ صف في المرة');
    const preview = previewRows(ctx.db, ctx.user.companyId, rows);
    return { ...preview, filename: body.filename || null };
  });

  router.post('/api/imports/employees/commit', async (ctx) => {
    requirePerm(ctx.user, 'employees.manage');
    const body = await ctx.body();
    const rows = Array.isArray(body.rows) ? body.rows : [];
    if (!rows.length) throw badRequest('مفيش صفوف للتنفيذ');
    const decisions = body.decisions || {};

    const created = [];
    const skipped = [];
    const failed = [];
    for (const row of rows) {
      const code = String(row.code || '').trim();
      const decision = decisions[code] || (row.status === 'existing' ? 'skip' : 'create');
      if (row.status === 'error') {
        failed.push({ code, errors: row.errors || [] });
        continue;
      }
      if (row.status === 'existing' && decision !== 'update') {
        skipped.push({ code, employee_id: row.employee_id });
        continue;
      }
      const record = row.record || {};
      if (decision === 'update' && row.employee_id) {
        run(
          ctx.db,
          `UPDATE employees SET first_name_ar = ?, last_name_ar = ?, first_name_en = ?, last_name_en = ?,
             phone = ?, address = ?, gender = ?, department_id = ?, branch_id = ?, job_title_ar = ?, job_title_en = ?,
             manager_id = ?, hire_date = ?, employment_status = ?, contract_type = ?, pay_basis = ?,
             shift_rate = ?, monthly_salary = ?, hourly_rate = ?, shift_id = ?,
             bank_name = COALESCE(?, bank_name), bank_account = COALESCE(?, bank_account),
             updated_at = datetime('now')
           WHERE id = ?`,
          [
            record.first_name_ar, record.last_name_ar, record.first_name_en, record.last_name_en,
            record.phone || null, record.address || null, record.gender || null,
            record.department_id, record.branch_id, record.job_title_ar || null, record.job_title_en || null,
            record.manager_id || null, record.hire_date, record.employment_status || 'active',
            record.contract_type || 'full_time', record.pay_basis, record.shift_rate, record.monthly_salary,
            record.hourly_rate ?? null,
            record.shift_id || null, record.bank_name || null, record.bank_account || null, row.employee_id,
          ],
        );
        // Per-shift prices from the sheet replace the ones for the shifts it names.
        const rates = record.shift_rates || {};
        for (const [shiftId, rate] of Object.entries(rates)) {
          setShiftRate(ctx.db, row.employee_id, Number(shiftId), Number(rate));
        }
        if (Object.keys(rates).length) {
          const updated = get(ctx.db, 'SELECT * FROM employees WHERE id = ?', [row.employee_id]);
          const assigned = updated ? assignedShiftId(ctx.db, updated) : null;
          const map = shiftRatesFor(ctx.db, row.employee_id);
          if (assigned && map.has(Number(assigned))) {
            run(ctx.db, 'UPDATE employees SET shift_rate = ? WHERE id = ?', [map.get(Number(assigned)), row.employee_id]);
          }
        }
        created.push({ code, employee_id: row.employee_id, updated: true });
        continue;
      }
      try {
        const result = await createEmployeeRecord(ctx, {
          ...record,
          employee_code: code,
          create_user: false,
        });
        created.push({ code: result.code, employee_id: result.id });
      } catch (error) {
        failed.push({ code, errors: [error.message || 'تعذر إنشاء الموظف'] });
      }
    }

    run(
      ctx.db,
      `INSERT INTO audit_logs (company_id, actor_user_id, action, entity_type, entity_id, after_json, ip)
       VALUES (?, ?, 'employee.import', 'employee', NULL, ?, ?)`,
      [ctx.user.companyId, ctx.user.id, JSON.stringify({ created: created.length, skipped: skipped.length, failed: failed.length }), ctx.ip || null],
    );

    return { created, skipped, failed, createdCount: created.length };
  });

  /**
   * The second commit: logins for the employees that were just created. Kept
   * apart from the record import so a 130-account creation is never a side
   * effect of a data load.
   */
  router.post('/api/imports/employees/accounts', async (ctx) => {
    requirePerm(ctx.user, 'employees.manage');
    const body = await ctx.body();
    const ids = Array.isArray(body.employee_ids) ? body.employee_ids.map(Number).filter(Boolean) : [];
    if (!ids.length) throw badRequest('اختار الموظفين اللي عايز لهم حسابات');
    const role = get(ctx.db, 'SELECT id FROM roles WHERE key = ?', ['employee']);
    if (!role) throw badRequest('دور الموظف مش موجود');
    const sharedTemporary = body.temporary_password
      ? String(body.temporary_password)
      : config.randomTempPasswords
        ? null
        : '12345';

    const created = [];
    const skipped = [];
    transaction(ctx.db, () => {
      for (const id of ids) {
        const employee = get(ctx.db, 'SELECT id, email, phone, employee_code FROM employees WHERE id = ?', [id]);
        if (!employee) {
          skipped.push({ employee_id: id, reason: 'الموظف مش موجود' });
          continue;
        }
        const existing = get(ctx.db, 'SELECT id FROM users WHERE employee_id = ?', [id]);
        if (existing) {
          skipped.push({ employee_id: id, code: employee.employee_code, reason: 'عنده حساب بالفعل' });
          continue;
        }
        const email = String(employee.email || '').toLowerCase();
        if (email && get(ctx.db, 'SELECT id FROM users WHERE lower(email) = ?', [email])) {
          skipped.push({ employee_id: id, code: employee.employee_code, reason: 'الإيميل مستخدم في حساب تاني' });
          continue;
        }
        // The login is the username. With an address it comes from its local
        // part; without one it comes from the name, which is what the person
        // will be handed on the slip. Nothing is invented in the email column.
        const fromEmail = email ? email.split('@')[0].replace(/[^a-z0-9._-]/g, '').slice(0, 32) : '';
        const fromName = String(`${employee.first_name_en || ''}.${employee.last_name_en || ''}`)
          .toLowerCase()
          .replace(/[^a-z0-9._-]+/g, '.')
          .replace(/^\.+|\.+$/g, '')
          .slice(0, 28);
        const base = fromEmail || fromName || `emp${id}`;
        let finalName = base;
        let attempt = 1;
        while (get(ctx.db, 'SELECT id FROM users WHERE username = ? COLLATE NOCASE', [finalName])) {
          attempt += 1;
          finalName = `${base}${attempt}`;
        }
        const temporary = sharedTemporary ?? temporaryPassword();
        run(
          ctx.db,
          `INSERT INTO users (company_id, email, username, phone, password_hash, role_id, employee_id, is_active, locale, theme, must_change_password)
           VALUES (?, ?, ?, ?, ?, ?, ?, 1, 'ar', 'light', 1)`,
          [ctx.user.companyId, email || null, finalName, employee.phone || null, hashPassword(temporary), role.id, id],
        );
        created.push({
          employee_id: id,
          code: employee.employee_code,
          username: finalName,
          ...(sharedTemporary === null ? { password: temporary } : {}),
        });
      }
    });
    run(
      ctx.db,
      `INSERT INTO audit_logs (company_id, actor_user_id, action, entity_type, entity_id, after_json, ip)
       VALUES (?, ?, 'account.import', 'user', NULL, ?, ?)`,
      [ctx.user.companyId, ctx.user.id, JSON.stringify({ created: created.length, skipped: skipped.length }), ctx.ip || null],
    );
    return { created, skipped, createdCount: created.length };
  });
}
