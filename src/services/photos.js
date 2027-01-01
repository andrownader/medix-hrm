/**
 * Small photos that come with a request: the medical report of a sick leave, or the
 * paper behind a request to the fellowship fund.
 *
 * The browser makes a photo small before it is sent (public/js/photo-field.js); what is
 * still too big is refused here. The bytes stay in the database for a number of days and
 * then delete themselves (`dropOldPhotos`, run by the timer), and the row says when.
 */
import { all, get, getSetting, run } from '../db.js';
import { badRequest, conflict } from '../http.js';
import { can } from '../auth.js';

export const MAX_PHOTO_BYTES = 600 * 1024;
export const MAX_PHOTOS = 3;
/**
 * All the photos together. The whole database may hold 1 GB on our Cloudflare plan, and
 * when it is full nothing can be written anywhere in the system
 * (developers.cloudflare.com/durable-objects/platform/limits), so photos keep to a part.
 */
export const MAX_TOTAL_BYTES = 300 * 1024 * 1024;
export const KEEP_DAYS = 90;
/** What the settings offer: how many days a photo is kept. */
export const KEEP_CHOICES = [30, 60, 90, 180];

/** What the first bytes say the file is, whatever its name claims. */
function typeOf(bytes) {
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a') return 'image/png';
  if (bytes.subarray(0, 4).toString('latin1') === 'RIFF' && bytes.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
  return null;
}

/** Reads what the form sent, before anything is written: a list of data URLs. */
export function readPhotos(list) {
  const photos = Array.isArray(list) ? list.filter(Boolean) : [];
  if (photos.length > MAX_PHOTOS) throw badRequest(`أقصى عدد للصور ${MAX_PHOTOS}`, { field: 'photos' });
  return photos.map((value) => {
    const text = String(value);
    const bytes = Buffer.from(text.slice(text.indexOf(',') + 1), 'base64');
    const mimeType = typeOf(bytes);
    if (!mimeType) throw badRequest('الملف ده مش صورة. ارفع صورة عادية من الموبايل.', { field: 'photos' });
    if (bytes.length > MAX_PHOTO_BYTES) throw badRequest('الصورة كبيرة. صوّرها تاني أو اختار صورة أصغر.', { field: 'photos' });
    return { bytes, mimeType };
  });
}

/** A request that still waits for a signature keeps its photos, whatever their age and the room left. */
const SETTLED = `NOT (request_kind = 'leave' AND EXISTS (SELECT 1 FROM leave_requests r WHERE r.id = request_id AND r.status = 'pending'))
       AND NOT (request_kind = 'fellowship' AND EXISTS (SELECT 1 FROM fellowship_requests r WHERE r.id = request_id AND r.status = 'pending'))`;

/**
 * Room for new photos under the ceiling: the oldest photos of settled requests go first.
 * When all of those would not be enough the new ones are refused, and nothing is deleted.
 */
function makeRoom(db, bytes, maxTotal) {
  let over = photoStats(db).bytes + bytes - maxTotal;
  if (over <= 0) return;
  const going = [];
  for (const row of all(db, `SELECT id, byte_size FROM request_photos WHERE deleted_at IS NULL AND ${SETTLED} ORDER BY uploaded_at, id`)) {
    going.push(row.id);
    over -= Number(row.byte_size);
    if (over <= 0) break;
  }
  if (over > 0) {
    throw conflict('مساحة الصور مليانة، فالصورة ما اتحفظتش. شيل الصورة وابعت الطلب من غيرها واكتب بياناتها، وبلّغ مدير النظام.', { field: 'photos', full: true });
  }
  const now = new Date().toISOString();
  for (const id of going) run(db, 'UPDATE request_photos SET content = NULL, deleted_at = ? WHERE id = ?', [now, id]);
}

/**
 * Keeps photos with a request. `photos` comes from `readPhotos`. It may refuse when there
 * is no room, so it is called in the transaction that writes the request.
 */
export function keepPhotos(db, { kind, requestId, employeeId, photos, userId, maxTotal = MAX_TOTAL_BYTES }) {
  if (photos.length) makeRoom(db, photos.reduce((sum, { bytes }) => sum + bytes.length, 0), maxTotal);
  for (const { bytes, mimeType } of photos) {
    run(
      db,
      `INSERT INTO request_photos (request_kind, request_id, employee_id, mime_type, byte_size, content, uploaded_by_user_id)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [kind, Number(requestId), Number(employeeId), mimeType, bytes.length, bytes, userId ?? null],
    );
  }
}

/** The photos of a request as the screens show them: an address for each, or the day it was deleted. */
export function photosOf(db, kind, requestId) {
  return all(
    db,
    'SELECT id, mime_type, byte_size, uploaded_at, deleted_at FROM request_photos WHERE request_kind = ? AND request_id = ? ORDER BY id',
    [kind, Number(requestId)],
  ).map((row) => ({
    id: row.id,
    url: row.deleted_at ? null : `/api/photos/${row.id}`,
    byteSize: row.byte_size,
    uploadedAt: row.uploaded_at,
    deletedAt: row.deleted_at,
  }));
}

/**
 * Who opens a photo. A medical paper: the person, HR, the owner, the system manager, and
 * the manager who signs that leave; never the colleague who stands in. A fund paper: the
 * person and whoever sees the fund.
 */
export function maySeePhoto(db, user, photo) {
  if (user.employeeId && Number(user.employeeId) === Number(photo.employee_id)) return true;
  if (photo.request_kind === 'fellowship') return can(user, 'fellowship.view_all');
  if (can(user, 'employees.view_personal')) return true;
  return signsLeave(db, user, photo.request_id);
}

/**
 * The medical report of a leave, as one reader may see it: the words written for it and
 * its photos. Whoever may not see it gets the same nothing as when there is none.
 */
export function reportFor(db, user, leave) {
  const photos = photosOf(db, 'leave', leave.id);
  if (!photos.length && !leave.attachment_path) return null;
  if (!maySeePhoto(db, user, { request_kind: 'leave', request_id: leave.id, employee_id: leave.employee_id })) return null;
  return { note: leave.attachment_path || null, photos };
}

/** Set by the approvals service, which this module must not import back. */
let signsLeave = () => false;
export const leaveSignedBy = (check) => { signsLeave = check; };

export const photoById = (db, id) => get(db, 'SELECT * FROM request_photos WHERE id = ?', [Number(id)]);

/** How many days a photo is kept. Anything but one of the choices is the starting number. */
export function keepDays(db) {
  const days = Number(getSetting(db, 'photos.keep_days', KEEP_DAYS));
  return KEEP_CHOICES.includes(days) ? days : KEEP_DAYS;
}

/** How many photos there are now, how big they are together, and how big they may be. */
export function photoStats(db) {
  const row = get(db, 'SELECT COUNT(*) AS count, COALESCE(SUM(byte_size), 0) AS bytes FROM request_photos WHERE deleted_at IS NULL');
  return { count: Number(row.count), bytes: Number(row.bytes), maxBytes: MAX_TOTAL_BYTES };
}

/** Deletes the bytes of photos past their days. A request still waiting keeps its own. */
export function dropOldPhotos(db, now = new Date()) {
  const before = new Date(now.getTime() - keepDays(db) * 86400000).toISOString().slice(0, 19).replace('T', ' ');
  return run(
    db,
    `UPDATE request_photos SET content = NULL, deleted_at = ?
     WHERE deleted_at IS NULL AND uploaded_at < ? AND ${SETTLED}`,
    [now.toISOString(), before],
  ).changes;
}
