/**
 * Photos of the medical report of a sick leave: who sees them, who never learns there is
 * one, adding them later, and how long they are kept.
 *
 * Run with: node tests/leave-photos.test.js
 */
import { run, setSetting } from '../src/db.js';
import { KEEP_DAYS, MAX_PHOTO_BYTES, MAX_TOTAL_BYTES, dropOldPhotos, keepDays, keepPhotos } from '../src/services/photos.js';
import { addDays } from '../src/time.js';
import { check, finish } from './helpers/app.js';
import { TODAY, startLab } from './helpers/lab.js';

const lab = await startLab();
const { db, id, as } = lab;
run(db, 'DELETE FROM holidays');

const photo = (size = 2000) => `data:image/jpeg;base64,${Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(size - 4, 7)]).toString('base64')}`;
let day = 30;
/** A sick leave of one day, each on a day of its own. */
const sick = (key, more = {}) => {
  day += 1;
  return as(key, 'POST', '/api/leaves', { leave_type_id: lab.type.sick, start_date: addDays(TODAY, day), reason: 'تعبان', ...more });
};
const count = (sql) => lab.row(`SELECT COUNT(*) AS n FROM ${sql}`).n;

/* ------------------------------- sending it ------------------------------ */
console.log('\nSending the report');
const bare = await sick('c1', { substitute_employee_id: id.c2 });
check('a sick leave with neither a photo nor a word is refused', bare.status === 400 && bare.error.message.includes('التقرير'), bare);
check('the words alone are still enough', (await sick('c1', { substitute_employee_id: id.c2, attachment_note: 'تقرير رقم 5' })).status === 200);
const leave = await sick('c1', { substitute_employee_id: id.c2, photos: [photo(), photo()] });
check('and so is a photo alone', leave.status === 200 && count(`request_photos WHERE request_id = ${leave.id}`) === 2, leave);
const before = count('leave_requests');
const four = await sick('c1', { substitute_employee_id: id.c2, photos: [photo(), photo(), photo(), photo()] });
const notPhoto = await sick('c1', { substitute_employee_id: id.c2, photos: [`data:image/jpeg;base64,${Buffer.from('<script>alert(1)</script>').toString('base64')}`] });
const big = await sick('c1', { substitute_employee_id: id.c2, photos: [photo(MAX_PHOTO_BYTES + 1)] });
check('four photos, a file that is no photo and one over 600 KB are refused', [four, notPhoto, big].every((answer) => answer.status === 400), [four, notPhoto, big]);
const regular = await as('c1', 'POST', '/api/leaves', { leave_type_id: lab.type.regular, start_date: addDays(TODAY, 90), substitute_employee_id: id.c2, photos: [photo()] });
check('a leave that is not sick takes no photos', regular.status === 400, regular);
check('and none of them left a request behind', count('leave_requests') === before);
const three = await sick('c2', { substitute_employee_id: id.c1, photos: [photo(MAX_PHOTO_BYTES), photo(MAX_PHOTO_BYTES), photo(MAX_PHOTO_BYTES)] });
check('three of the largest size go through in one request', three.status === 200, three);

/* ------------------------------- who sees it ------------------------------ */
console.log('\nWho sees it');
const photoId = lab.row('SELECT id FROM request_photos WHERE request_id = ? ORDER BY id LIMIT 1', [leave.id]).id;
const opens = async (key, which = photoId) => {
  const answer = await fetchPhoto(key, which);
  return answer.status === 200;
};
/** A photo is bytes, so it is read apart from the other requests. */
async function fetchPhoto(key, which) {
  try {
    return await as(key, 'GET', `/api/photos/${which}`);
  } catch {
    // The bytes of a photo are not JSON: it opened.
    return { status: 200 };
  }
}
const sees = async (key) => {
  const detail = await as(key, 'GET', `/api/approvals/${leave.approvalRequestId}`);
  const row = (await as(key, 'GET', '/api/leaves')).items?.find((item) => item.id === leave.id);
  return [await opens(key), Boolean(detail.detail?.report), Boolean(row?.report)].map(Number).join('');
};
check('the person himself: the photo, the request and his list', (await sees('c1')) === '111');
check('HR', (await sees('hr')) === '111');
check('the owner and the system manager', (await sees('owner')) === '111' && (await sees('sys')) === '111');
check('the manager who signs this leave, before it reaches him', (await sees('ma')) === '111');
check('the substitute never', (await sees('c2')) === '000', await sees('c2'));
for (const [who, key] of [['another manager of the department', 'mb'], ['a manager of another one', 'mcall'], ['the administrative manager', 'admin'], ['the finance manager', 'fin'], ['the accounts manager', 'acc'], ['a colleague', 'c3']]) {
  check(`${who} does not`, (await sees(key)) === '000', await sees(key));
}
const hidden = await fetchPhoto('c2', photoId);
const nothing = await fetchPhoto('c2', 99999);
check('to the substitute the photo does not exist, in the same words', hidden.status === 404 && hidden.error.message === nothing.error.message, { hidden, nothing });
const worded = lab.row("SELECT approval_request_id AS id FROM leave_requests WHERE attachment_path = 'تقرير رقم 5'").id;
const shape = async (approvalId) => Object.keys((await as('c2', 'GET', `/api/approvals/${approvalId}`)).detail).sort().join();
check('and his page is the same for a leave with photos and one with words', (await shape(leave.approvalRequestId)) === (await shape(worded)) && (await as('c2', 'GET', `/api/approvals/${worded}`)).detail.report === null);
check('no notification tells him', !lab.bell('c2').some((row) => /تقرير|صور/.test(`${row.title_ar} ${row.body_ar}`)), lab.bell('c2'));
await lab.decide('c2', leave.approvalRequestId);
check('nor once he has signed', (await sees('c2')) === '000');
await lab.decide('ma', leave.approvalRequestId);
check('the manager still sees what he signed', (await opens('ma')) && (await sees('ma')) === '111');

const pcr = await sick('q1', { substitute_employee_id: id.q2, photos: [photo()] });
const pcrPhoto = lab.row('SELECT id FROM request_photos WHERE request_id = ?', [pcr.id]).id;
check('where several managers may sign, each sees it while it waits', (await opens('p1', pcrPhoto)) && (await opens('p2', pcrPhoto)) && (await opens('p3', pcrPhoto)));
await lab.decide('q2', pcr.approvalRequestId);
await lab.decide('p2', pcr.approvalRequestId);
check('and afterwards only the one who signed', (await opens('p2', pcrPhoto)) && !(await opens('p1', pcrPhoto)) && !(await opens('p3', pcrPhoto)));
const managers = await sick('ma', { photos: [photo()] });
const managersPhoto = lab.row('SELECT id FROM request_photos WHERE request_id = ?', [managers.id]).id;
check("a manager's report goes to whoever signs for managers", managers.status === 200 && (await opens('admin', managersPhoto)) && !(await opens('mb', managersPhoto)), managers);
const refused = await sick('k1', { photos: [photo()] });
const refusedPhoto = lab.row('SELECT id FROM request_photos WHERE request_id = ?', [refused.id]).id;
await as('k1', 'POST', `/api/leaves/${refused.id}/cancel`, {});
check('a request that was cancelled is nobody’s to sign, so the manager no longer sees it', !(await opens('mcall', refusedPhoto)) && (await opens('k1', refusedPhoto)) && (await opens('hr', refusedPhoto)));

/* ------------------------------- added later ------------------------------ */
console.log('\nAdded later');
const later = await sick('c1', { substitute_employee_id: id.c2, attachment_note: 'التقرير بكرة' });
const addTo = (key, leaveId, photos) => as(key, 'POST', `/api/leaves/${leaveId}/photos`, { photos });
const mine = async (key, leaveId) => (await as(key, 'GET', '/api/leaves')).items.find((item) => item.id === leaveId);
check('his list says three may still be added', (await mine('c1', later.id)).photosLeft === 3);
const added = await addTo('c1', later.id, [photo(), photo()]);
check('he adds them while the request waits', added.status === 200 && added.photos.length === 2 && (await mine('c1', later.id)).photosLeft === 1, added);
check('the substitute, whose turn it is, is told nothing', !lab.bell('c2').some((row) => row.type === 'leave_report'));
check('never more than three', (await addTo('c1', later.id, [photo(), photo()])).status === 400 && count(`request_photos WHERE request_id = ${later.id}`) === 2);
check('nobody else adds to his request, HR included', (await addTo('c2', later.id, [photo()])).status === 404 && (await addTo('hr', later.id, [photo()])).status === 404);
await lab.decide('c2', later.approvalRequestId);
await addTo('c1', later.id, [photo()]);
check('the manager is told when his turn has come', lab.bell('ma').filter((row) => row.type === 'leave_report').length === 1);
await lab.decide('ma', later.approvalRequestId);
await lab.decide('owner', later.approvalRequestId);
check('a request that is settled takes no more', (await mine('c1', later.id)).photosLeft === 0 && (await addTo('c1', later.id, [photo()])).status === 409);
check('adding is in the log, with a number and nothing else', lab.row("SELECT after_json FROM audit_logs WHERE action = 'leave.photo.add' ORDER BY id LIMIT 1").after_json === '{"photos":2}');

/* -------------------------------- the days -------------------------------- */
console.log('\nHow long they are kept');
const settings = await as('sys', 'GET', '/api/photos');
check('ninety days to start with, one of four choices', settings.keepDays === 90 && KEEP_DAYS === 90 && settings.choices.join() === '30,60,90,180', settings);
check('how many there are and how big they are together', settings.count === count('request_photos') && settings.bytes === lab.row('SELECT SUM(byte_size) AS n FROM request_photos').n, settings);
check('only the system manager reads or changes it', (await as('hr', 'GET', '/api/photos')).status === 403 && (await as('owner', 'PATCH', '/api/photos', { keep_days: 30 })).status === 403);
check('a number that is not offered is refused', (await as('sys', 'PATCH', '/api/photos', { keep_days: 45 })).status === 400 && keepDays(db) === 90);

run(db, 'DELETE FROM request_photos WHERE request_id NOT IN (?, ?)', [leave.id, later.id]);
run(db, 'UPDATE request_photos SET uploaded_at = ?', [`${addDays(TODAY, -50)} 08:00:00`]);
run(db, "UPDATE leave_requests SET status = 'pending' WHERE id = ?", [later.id]);
run(db, "UPDATE leave_requests SET status = 'approved' WHERE id = ?", [leave.id]);
const now = new Date(`${TODAY}T12:00:00Z`);
check('fifty days old, they stay', dropOldPhotos(db, now) === 0);
const changed = await as('sys', 'PATCH', '/api/photos', { keep_days: 30 });
check('he makes it thirty, and the log says so', changed.keepDays === 30 && lab.row("SELECT before_json, after_json FROM audit_logs WHERE entity_id = 'photos.keep_days' ORDER BY id DESC LIMIT 1").after_json === '30');
check('the next round deletes them by itself', dropOldPhotos(db, now) === 2 && count(`request_photos WHERE content IS NOT NULL AND request_id = ${leave.id}`) === 0);
check('except for a request that still waits', count(`request_photos WHERE content IS NOT NULL AND request_id = ${later.id}`) === 3);
const gone = (await mine('c1', leave.id)).report.photos[0];
check('the request says the day each was deleted', gone.url === null && Boolean(gone.deletedAt) && (await fetchPhoto('c1', gone.id)).status === 404, gone);
check('and they no longer count', (await as('sys', 'GET', '/api/photos')).count === 3);
setSetting(db, 'photos.keep_days', 5);
check('a number written in some other way is not believed', keepDays(db) === 90);

/* ------------------------------- the ceiling ------------------------------ */
console.log('\nAll the photos together');
run(db, 'DELETE FROM request_photos');
/** A request of each kind and state, with one photo of 1,000 bytes taken on a day of its own. */
const withPhoto = (status, daysAgo, kind = 'leave') => {
  const requestId = kind === 'leave'
    ? run(db, 'INSERT INTO leave_requests (employee_id, leave_type_id, start_date, end_date, days, status) VALUES (?, ?, ?, ?, 1, ?)', [id.k2, lab.type.sick, TODAY, TODAY, status]).lastInsertRowid
    : run(db, "INSERT INTO fellowship_requests (company_id, employee_id, reason, amount, status) VALUES (1, ?, 'newborn', 100, ?)", [id.k2, status]).lastInsertRowid;
  return run(db, 'INSERT INTO request_photos (request_kind, request_id, employee_id, mime_type, byte_size, content, uploaded_at) VALUES (?, ?, ?, ?, 1000, ?, ?)', [
    kind, requestId, id.k2, 'image/jpeg', Buffer.alloc(1000, 7), `${addDays(TODAY, -daysAgo)} 08:00:00`,
  ]).lastInsertRowid;
};
const waitingLeave = withPhoto('pending', 40);
const waitingFund = withPhoto('pending', 39, 'fellowship');
const middle = withPhoto('rejected', 20, 'fellowship');
const oldest = withPhoto('approved', 30);
const newest = withPhoto('approved', 10);
const fresh = { kind: 'leave', requestId: later.id, employeeId: id.c1, userId: null };
const put = (sizes, maxTotal) => {
  try {
    keepPhotos(db, { ...fresh, photos: sizes.map((size) => ({ bytes: Buffer.alloc(size, 7), mimeType: 'image/jpeg' })), maxTotal });
    return null;
  } catch (error) {
    return error;
  }
};
const alive = () => lab.rows('SELECT id FROM request_photos WHERE content IS NOT NULL AND deleted_at IS NULL ORDER BY id').map((row) => row.id);
const has = (...ids) => ids.every((one) => alive().includes(one));
check('the ceiling is 300 MB', MAX_TOTAL_BYTES === 300 * 1024 * 1024);
check('up to the ceiling itself nothing is deleted', put([1000], 6000) === null && alive().length === 6);
check('past it the oldest photo of a settled request goes', put([1000], 6000) === null && !has(oldest) && has(middle, newest));
check('its row stays and says when', Boolean(lab.row('SELECT deleted_at FROM request_photos WHERE id = ? AND content IS NULL', [oldest]).deleted_at));
check('no more go than are needed, the fund’s with the rest', put([500, 500], 6000) === null && !has(middle) && has(newest));
check('those of requests that wait are never touched, though they are the oldest', has(waitingLeave, waitingFund));
const held = alive();
const refusal = put([1500], 6000);
check('when that is not enough the new one is refused, in a clear sentence', refusal?.status === 409 && refusal.message.includes('مساحة الصور مليانة') && refusal.message.includes('من غيرها'), refusal?.message);
check('and nothing was deleted for it', alive().join() === held.join());

// The whole way, at the real ceiling: a photo that waits is written down as that big.
run(db, 'DELETE FROM request_photos WHERE id <> ?', [waitingLeave]);
run(db, 'UPDATE request_photos SET byte_size = ? WHERE id = ?', [MAX_TOTAL_BYTES, waitingLeave]);
const requests = count('leave_requests');
const full = await sick('c1', { substitute_employee_id: id.c2, photos: [photo()] });
check('the request is not sent by half', full.status === 409 && full.error.message.includes('مساحة الصور مليانة') && count('leave_requests') === requests, full);
check('and goes through without the photo', (await sick('c1', { substitute_employee_id: id.c2, attachment_note: 'تقرير رقم 9' })).status === 200);
check('adding one later is refused the same way', (await addTo('c1', later.id, [photo()])).status === 409);
const used = await as('sys', 'GET', '/api/photos');
check('the settings say how much is used and out of how much', used.bytes === MAX_TOTAL_BYTES && used.maxBytes === MAX_TOTAL_BYTES, used);

lab.close();
finish();
