import { all, get, run } from '../db.js';
import { badRequest, forbidden, notFound } from '../http.js';
import { can } from '../auth.js';

/**
 * The lab's own point on the map.
 *
 * Attendance records where the punch happened and compares it with the branch's
 * coordinates. Those coordinates had no way in from the UI at all, so a fresh
 * install always reported «الموقع غير متاح» no matter where the person stood.
 * This is the one place that sets them, plus the radius the app measures against.
 */
function shape(branch) {
  return {
    id: branch.id,
    code: branch.code,
    nameAr: branch.name_ar,
    nameEn: branch.name_en,
    address: branch.address,
    latitude: branch.latitude,
    longitude: branch.longitude,
    geofenceRadiusM: branch.geofence_radius_m,
  };
}

export function registerBranchRoutes(router) {
  router.get('/api/branches', (ctx) => {
    const rows = all(ctx.db, 'SELECT * FROM branches ORDER BY id');
    return { branches: rows.map(shape) };
  });

  router.patch('/api/branches/:id', async (ctx) => {
    if (!can(ctx.user, 'org.manage')) throw forbidden('مالكش صلاحية تعديل الفرع');
    const id = Number(ctx.params.id);
    const branch = get(ctx.db, 'SELECT * FROM branches WHERE id = ?', [id]);
    if (!branch) throw notFound('الفرع غير موجود');
    const body = await ctx.body();

    const lat = body.latitude === undefined ? branch.latitude : body.latitude === null ? null : Number(body.latitude);
    const lng =
      body.longitude === undefined ? branch.longitude : body.longitude === null ? null : Number(body.longitude);
    const radius =
      body.geofence_radius_m === undefined
        ? branch.geofence_radius_m
        : body.geofence_radius_m === null
          ? null
          : Number(body.geofence_radius_m);

    if (lat != null && (!Number.isFinite(lat) || lat < -90 || lat > 90)) {
      throw badRequest('خط العرض لازم يكون بين ٩٠- و ٩٠', { field: 'latitude' });
    }
    if (lng != null && (!Number.isFinite(lng) || lng < -180 || lng > 180)) {
      throw badRequest('خط الطول لازم يكون بين ١٨٠- و ١٨٠', { field: 'longitude' });
    }
    if (radius != null && (!Number.isFinite(radius) || radius < 20 || radius > 50000)) {
      throw badRequest('نصف القطر لازم يكون بين ٢٠ و ٥٠٠٠٠ متر', { field: 'geofence_radius_m' });
    }
    if ((lat == null) !== (lng == null)) {
      throw badRequest('حدد خط العرض وخط الطول مع بعض', { field: 'latitude' });
    }

    run(
      ctx.db,
      'UPDATE branches SET latitude = ?, longitude = ?, geofence_radius_m = ? WHERE id = ?',
      [lat, lng, radius ?? 400, id],
    );
    run(
      ctx.db,
      `INSERT INTO audit_logs (company_id, actor_user_id, action, entity_type, entity_id, before_json, after_json, ip)
       VALUES (?, ?, 'branch.location', 'branch', ?, ?, ?, ?)`,
      [
        ctx.user.companyId,
        ctx.user.id,
        String(id),
        JSON.stringify({ latitude: branch.latitude, longitude: branch.longitude, radius: branch.geofence_radius_m }),
        JSON.stringify({ latitude: lat, longitude: lng, radius: radius ?? 400 }),
        ctx.ip || null,
      ],
    );
    return { branch: shape(get(ctx.db, 'SELECT * FROM branches WHERE id = ?', [id])) };
  });
}
