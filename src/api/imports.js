import { all, get, run, transaction } from '../db.js';
import { badRequest } from '../http.js';
import { requirePerm } from './core.js';
import { hashPassword, temporaryPassword } from '../auth.js';
import { config } from '../config.js';
import { columnHint, previewRows, rowsFromWorkbook, sheetColumns } from '../imports.js';
import { buildXlsx } from '../xlsx.js';
import { PAY_FIELDS, askForPay, refusePayFields, writesPay } from '../services/employee-pay.js';
import { shiftsOf, sitsAnywhere } from '../services/managers.js';
import { freeUsername } from '../services/positions.js';
import { REPRESENTATIVE } from '../services/representatives.js';
import { createEmployeeRecord, updateEmployeeRecord } from './employees.js';

/** What a sheet may change on a file that is already there. */
const UPDATABLE = new Set([
  'first_name_ar', 'last_name_ar', 'first_name_en', 'last_name_en', 'phone', 'address', 'national_id', 'birth_date', 'gender',
  'department_id', 'branch_id', 'job_title_ar', 'job_title_en', 'hire_date', 'employment_status', 'contract_type',
  'emergency_contact_name', 'emergency_contact_phone', 'weekly_off_days', ...PAY_FIELDS,
]);

/**
 * Bulk employee import in three separate steps: preview what the sheet would do,
 * commit the records, and only then, if asked, create the logins. Records and
 * accounts never happen in the same commit.
 */
export function registerImportRoutes(router) {
  /**
   * The blank sheet, made for whoever asks: HR's has no pay columns at all, and
   * whoever writes pay gets them with a price column for each shift.
   *
   * It is sent with the spreadsheet type and a filename, because a phone opens an
   * unknown file in a blank tab instead of saving it.
   */
  router.get('/api/imports/employees/template', (ctx) => {
    requirePerm(ctx.user, 'employees.manage');
    const columns = sheetColumns(ctx.db, ctx.user.companyId, { pay: writesPay(ctx.user) });
    const bytes = buildXlsx({
      sheetName: 'الموظفون',
      columns: columns.map(([label, key]) => ({ key, labelAr: label, width: Math.max(16, label.length + 4) })),
      rows: [Object.fromEntries(columns.map(([, key]) => [key, columnHint(key)]))],
    });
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
      rows = rowsFromWorkbook(Buffer.from(base64, 'base64'), { pay: writesPay(ctx.user) });
    } catch (error) {
      throw badRequest(error.message || 'الملف مش مقروء');
    }
    if (!rows.length) throw badRequest('الملف مفيش فيه صفوف بيانات');
    if (rows.length > 500) throw badRequest('الحد الأقصى ٥٠٠ صف في المرة');
    const preview = previewRows(ctx.db, ctx.user.companyId, rows, { pay: writesPay(ctx.user) });
    return { ...preview, filename: body.filename || null };
  });

  router.post('/api/imports/employees/commit', async (ctx) => {
    requirePerm(ctx.user, 'employees.manage');
    const body = await ctx.body();
    const rows = Array.isArray(body.rows) ? body.rows.filter((row) => row && typeof row === 'object') : [];
    if (!rows.length) throw badRequest('مفيش صفوف للتنفيذ');
    const decisions = body.decisions || {};
    // The rows come back from the screen, so they are judged again here.
    for (const row of rows) refusePayFields(ctx.user, row.record);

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
        // Only what the sheet carries: an empty cell leaves the file as it was.
        const { shift_id: shiftId, ...cells } = record;
        const change = Object.fromEntries(
          Object.entries(cells).filter(([key, value]) => UPDATABLE.has(key) && value != null && value !== '' && !(key === 'shift_rates' && !Object.keys(value).length)),
        );
        // One shift in his file is replaced by the sheet's; several only gain it.
        const works = shiftsOf(ctx.db, row.employee_id);
        if (shiftId && !works.includes(Number(shiftId))) change.shift_ids = [Number(shiftId), ...(works.length > 1 ? works : [])];
        try {
          updateEmployeeRecord(ctx, Number(row.employee_id), change);
          created.push({ code, employee_id: row.employee_id, updated: true });
        } catch (error) {
          failed.push({ code, errors: [error.message || 'تعذر تحديث الموظف'] });
        }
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

    // Finance hears about them all at once, with the list to work through.
    askForPay(ctx.db, created.filter((row) => !row.updated).map((row) => row.employee_id));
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
        const employee = get(ctx.db, 'SELECT * FROM employees WHERE id = ?', [id]);
        if (!employee) {
          skipped.push({ employee_id: id, reason: 'الموظف مش موجود' });
          continue;
        }
        // A manager's account comes with his position, from whoever chooses managers.
        if (sitsAnywhere(ctx.db, id)) {
          skipped.push({ employee_id: id, code: employee.employee_code, reason: 'مدير: حسابه بيتعمل من «المنصب» في كارته' });
          continue;
        }
        // A representative came in with an account that says what he is and opens nothing yet.
        const existing = get(ctx.db, 'SELECT u.*, r.key AS role_key FROM users u JOIN roles r ON r.id = u.role_id WHERE u.employee_id = ?', [id]);
        const unopened = existing?.role_key === REPRESENTATIVE && !existing.password_hash && !existing.pin_hash;
        if (existing && !unopened) {
          skipped.push({ employee_id: id, code: employee.employee_code, reason: 'عنده حساب بالفعل' });
          continue;
        }
        const email = String(employee.email || '').toLowerCase();
        if (email && !unopened && get(ctx.db, 'SELECT id FROM users WHERE lower(email) = ?', [email])) {
          skipped.push({ employee_id: id, code: employee.employee_code, reason: 'الإيميل مستخدم في حساب تاني' });
          continue;
        }
        // The login is the username. With an address it comes from its local
        // part; without one it comes from the name, which is what the person
        // will be handed on the slip. Nothing is invented in the email column.
        const finalName = freeUsername(ctx.db, email ? email.split('@')[0] : `${employee.first_name_en}.${employee.last_name_en}`);
        const temporary = sharedTemporary ?? temporaryPassword();
        if (unopened) {
          run(ctx.db, 'UPDATE users SET username = ?, password_hash = ?, must_change_password = 1 WHERE id = ?', [finalName, hashPassword(temporary), existing.id]);
        } else run(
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
