import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { config } from '../config.js';
import { run } from '../db.js';
import { badRequest, forbidden, sendJson } from '../http.js';
import { backupTo, stagedRestorePath, validateDatabaseFile } from '../backup.js';

const MAX_UPLOAD_BYTES = 200 * 1024 * 1024;

/**
 * Owner-only database operations that work from a browser, which is the only
 * shell a platform like Railway gives you. Both are audited.
 */
export function registerAdminRoutes(router) {
  /** Downloads a consistent copy of the live database. */
  router.get('/api/admin/backup', (ctx) => {
    if (ctx.user.role !== 'super_admin') throw forbidden('Only the super admin can download a backup');
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const tmp = path.join(os.tmpdir(), `hrm-backup-${stamp}.sqlite`);
    const result = backupTo(ctx.db, tmp);

    run(
      ctx.db,
      `INSERT INTO audit_logs (company_id, actor_user_id, action, entity_type, entity_id, after_json, ip)
       VALUES (?, ?, 'backup.download', 'database', ?, ?, ?)`,
      [ctx.user.companyId, ctx.user.id, stamp, JSON.stringify({ bytes: result.bytes, employees: result.employees }), ctx.ip],
    );

    const stream = fs.createReadStream(tmp);
    ctx.res.writeHead(200, {
      'content-type': 'application/octet-stream',
      'content-disposition': `attachment; filename="hrm-backup-${stamp}.sqlite"`,
      'content-length': result.bytes,
      'cache-control': 'no-store',
    });
    stream.pipe(ctx.res);
    stream.on('close', () => {
      try {
        fs.rmSync(tmp, { force: true });
      } catch {
        /* temp file cleanup is best-effort */
      }
    });
    return undefined;
  });

  /**
   * Stages an uploaded backup for the next restart. The live database is never
   * swapped under an open handle, so a restore cannot leave a half-written file.
   */
  router.post('/api/admin/restore', async (ctx) => {
    if (ctx.user.role !== 'super_admin') throw forbidden('Only the super admin can restore a backup');
    if (String(ctx.req.headers['x-confirm-restore'] || '') !== 'RESTORE') {
      throw badRequest('أضف الترويسة x-confirm-restore: RESTORE لتأكيد الاستعادة');
    }

    const staged = stagedRestorePath(config.dbPath);
    const tmp = `${staged}.upload`;
    fs.mkdirSync(path.dirname(tmp), { recursive: true });

    let size = 0;
    const out = fs.createWriteStream(tmp);
    try {
      for await (const chunk of ctx.req) {
        size += chunk.length;
        if (size > MAX_UPLOAD_BYTES) throw badRequest('الملف أكبر من الحد المسموح');
        if (!out.write(chunk)) {
          await new Promise((resolve) => out.once('drain', resolve));
        }
      }
    } finally {
      await new Promise((resolve) => out.end(resolve));
    }

    const check = validateDatabaseFile(tmp);
    if (!check.ok) {
      fs.rmSync(tmp, { force: true });
      throw badRequest(check.reason);
    }

    fs.rmSync(staged, { force: true });
    fs.renameSync(tmp, staged);

    run(
      ctx.db,
      `INSERT INTO audit_logs (company_id, actor_user_id, action, entity_type, entity_id, after_json, ip)
       VALUES (?, ?, 'restore.staged', 'database', ?, ?, ?)`,
      [ctx.user.companyId, ctx.user.id, path.basename(staged), JSON.stringify({ bytes: size, ...check }), ctx.ip],
    );

    return {
      staged: true,
      restartRequired: true,
      bytes: size,
      employees: check.employees,
      users: check.users,
      message: 'تم رفع النسخة والتحقق منها. أعد تشغيل الخدمة لتطبيقها.',
    };
  });

  /** Lets the owner confirm what is staged before restarting. */
  router.get('/api/admin/restore', (ctx) => {
    if (ctx.user.role !== 'super_admin') throw forbidden();
    const staged = stagedRestorePath(config.dbPath);
    if (!fs.existsSync(staged)) return { staged: false };
    return { staged: true, ...validateDatabaseFile(staged) };
  });
}

export { sendJson };
