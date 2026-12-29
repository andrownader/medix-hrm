import { all, companyTimezone, get, run } from '../db.js';
import { badRequest, conflict, forbidden, notFound } from '../http.js';
import { can } from '../auth.js';

/**
 * The lab's branches, and where each one stands on the map.
 *
 * Every employee belongs to one branch, and a punch is compared with that
 * branch's point. A branch without a point can accept nobody while the ring is
 * enforced, so a new one is not saved without it.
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
    staff: Number(branch.staff || 0),
  };
}

const WITH_STAFF = `SELECT b.*, (SELECT COUNT(*) FROM employees e
    WHERE e.branch_id = b.id AND e.employment_status IN ('active','probation')) AS staff FROM branches b`;

function checkPoint({ lat, lng, radius }) {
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
}

const numberOrNull = (value) => (value === null || value === '' || value === undefined ? null : Number(value));

/** The trimmed names, refused when empty or already another branch's. */
function checkNames(db, body, current) {
  const nameAr = body.name_ar === undefined && current ? current.name_ar : String(body.name_ar || '').trim().slice(0, 120);
  if (nameAr.length < 2) throw badRequest('اكتب اسم الفرع', { field: 'name_ar' });
  const nameEn = body.name_en === undefined && current ? current.name_en : String(body.name_en || '').trim().slice(0, 120) || nameAr;
  if (get(db, 'SELECT id FROM branches WHERE name_ar = ? AND id <> ?', [nameAr, current?.id || 0])) {
    throw conflict('فيه فرع بنفس الاسم', { field: 'name_ar' });
  }
  return { nameAr, nameEn };
}

/** BR-2, BR-3 ...: the code the Excel sheet asks for. */
function nextCode(db) {
  for (let n = Number(get(db, 'SELECT COUNT(*) AS c FROM branches').c) + 1; ; n += 1) {
    if (!get(db, 'SELECT id FROM branches WHERE code = ?', [`BR-${n}`])) return `BR-${n}`;
  }
}

function audit(ctx, action, id, before, after) {
  run(
    ctx.db,
    `INSERT INTO audit_logs (company_id, actor_user_id, action, entity_type, entity_id, before_json, after_json, ip)
     VALUES (?, ?, ?, 'branch', ?, ?, ?, ?)`,
    [ctx.user.companyId, ctx.user.id, action, String(id), before && JSON.stringify(before), JSON.stringify(after), ctx.ip || null],
  );
}

const forAudit = (row) => ({
  nameAr: row.name_ar,
  nameEn: row.name_en,
  latitude: row.latitude,
  longitude: row.longitude,
  radius: row.geofence_radius_m,
});

export function registerBranchRoutes(router) {
  router.get('/api/branches', (ctx) => ({ branches: all(ctx.db, `${WITH_STAFF} ORDER BY b.id`).map(shape) }));

  router.post('/api/branches', async (ctx) => {
    if (!can(ctx.user, 'org.manage')) throw forbidden('مالكش صلاحية إضافة فرع');
    const body = await ctx.body();
    const { nameAr, nameEn } = checkNames(ctx.db, body);
    const lat = numberOrNull(body.latitude);
    const lng = numberOrNull(body.longitude);
    const radius = numberOrNull(body.geofence_radius_m) ?? 50;
    checkPoint({ lat, lng, radius });
    if (lat == null) throw badRequest('حدد موقع الفرع على الخريطة، من غيره محدش هيعرف يسجل حضوره فيه', { field: 'latitude' });
    const { lastInsertRowid: id } = run(
      ctx.db,
      `INSERT INTO branches (company_id, code, name_ar, name_en, latitude, longitude, geofence_radius_m, timezone)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [ctx.user.companyId, nextCode(ctx.db), nameAr, nameEn, lat, lng, radius, companyTimezone(ctx.db)],
    );
    const branch = get(ctx.db, `${WITH_STAFF} WHERE b.id = ?`, [Number(id)]);
    audit(ctx, 'branch.create', branch.id, null, { code: branch.code, ...forAudit(branch) });
    return { branch: shape(branch) };
  });

  router.patch('/api/branches/:id', async (ctx) => {
    if (!can(ctx.user, 'org.manage')) throw forbidden('مالكش صلاحية تعديل الفرع');
    const id = Number(ctx.params.id);
    const branch = get(ctx.db, 'SELECT * FROM branches WHERE id = ?', [id]);
    if (!branch) throw notFound('الفرع غير موجود');
    const body = await ctx.body();
    const { nameAr, nameEn } = checkNames(ctx.db, body, branch);
    const lat = body.latitude === undefined ? branch.latitude : numberOrNull(body.latitude);
    const lng = body.longitude === undefined ? branch.longitude : numberOrNull(body.longitude);
    const radius = body.geofence_radius_m === undefined ? branch.geofence_radius_m : numberOrNull(body.geofence_radius_m);
    checkPoint({ lat, lng, radius });
    run(
      ctx.db,
      'UPDATE branches SET name_ar = ?, name_en = ?, latitude = ?, longitude = ?, geofence_radius_m = ? WHERE id = ?',
      [nameAr, nameEn, lat, lng, radius ?? 400, id],
    );
    const after = get(ctx.db, `${WITH_STAFF} WHERE b.id = ?`, [id]);
    audit(ctx, 'branch.location', id, forAudit(branch), forAudit(after));
    return { branch: shape(after) };
  });
}
