/** Photos that come with a request: opening one, and how long they are kept. */
import { run, setSetting } from '../db.js';
import { badRequest, notFound } from '../http.js';
import { KEEP_CHOICES, keepDays, maySeePhoto, photoById, photoStats } from '../services/photos.js';
import { requirePerm } from './core.js';

export function registerPhotoRoutes(router) {
  const settings = (db) => ({ keepDays: keepDays(db), choices: KEEP_CHOICES, ...photoStats(db) });

  /** For the settings: how many days, how many photos there are, and how big they are together. */
  router.get('/api/photos', (ctx) => {
    requirePerm(ctx.user, 'settings.manage');
    return settings(ctx.db);
  });

  router.patch('/api/photos', async (ctx) => {
    requirePerm(ctx.user, 'settings.manage');
    const days = Number((await ctx.body()).keep_days);
    if (!KEEP_CHOICES.includes(days)) throw badRequest(`الأيام لازم تكون واحدة من: ${KEEP_CHOICES.join('، ')}`, { field: 'keep_days' });
    const before = keepDays(ctx.db);
    setSetting(ctx.db, 'photos.keep_days', days, ctx.user.id);
    run(
      ctx.db,
      `INSERT INTO audit_logs (company_id, actor_user_id, action, entity_type, entity_id, before_json, after_json, ip)
       VALUES (?, ?, 'settings.update', 'setting', 'photos.keep_days', ?, ?, ?)`,
      [ctx.user.companyId, ctx.user.id, JSON.stringify(before), JSON.stringify(days), ctx.ip || null],
    );
    return settings(ctx.db);
  });

  /** One photo, for whoever may see it. To anybody else it does not exist. */
  router.get('/api/photos/:id', (ctx) => {
    const photo = photoById(ctx.db, ctx.params.id);
    if (!photo || !maySeePhoto(ctx.db, ctx.user, photo)) throw notFound('الصورة مش موجودة');
    if (!photo.content) throw notFound('الصورة اتمسحت بعد انتهاء مدتها');
    const bytes = Buffer.from(photo.content);
    ctx.res.writeHead(200, {
      'content-type': photo.mime_type,
      'content-length': bytes.length,
      'content-disposition': 'inline',
      'x-content-type-options': 'nosniff',
      'cache-control': 'private, no-store',
    });
    ctx.res.end(bytes);
    return undefined;
  });
}
