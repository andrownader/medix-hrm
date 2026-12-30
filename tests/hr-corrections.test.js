/**
 * What HR and the system manager put right: permits, punches and absence. The day's
 * lateness follows a permit both ways. Points 27, 28, 32, 34, 35 and 36.
 *
 * Run with: node tests/hr-corrections.test.js
 */
import { check, finish } from './helpers/app.js';
import { startLab } from './helpers/lab.js';
import { run } from '../src/db.js';
import { zonedToUtc } from '../src/time.js';
import { approvalReasons } from '../src/services/attendance.js';

const lab = await startLab();
const { db, id, shift } = lab;
const at = (date, hour) => zonedToUtc(date, hour * 60, 'Africa/Cairo');
/** A day of c1 on shift A (08:00 to 16:00), in at `hour`. */
const punched = (date, hour, { late = Math.max(0, (hour - 8) * 60), status = late ? 'late' : 'present' } = {}) =>
  run(db, `INSERT INTO attendance_records (employee_id, work_date, shift_id, department_id, branch_id, check_in_at, check_out_at, late_minutes, status)
           VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?)`, [id.c1, date, shift.A, lab.unit.chem, at(date, hour), at(date, 16), late, status]).lastInsertRowid;
const day = (recordId) => {
  const row = lab.row('SELECT late_minutes, status FROM attendance_records WHERE id = ?', [recordId]);
  return `${row.late_minutes} ${row.status}`;
};
const fix = (key, permitId, more) => lab.as(key, 'PATCH', `/api/permission-requests/${permitId}`, { reason: 'اتفقنا في المكتب', ...more });
const audit = (action) => lab.row('SELECT * FROM audit_logs WHERE action = ? ORDER BY id DESC LIMIT 1', [action]);

try {
  console.log('\n28: late with a permit');
  const d1 = '2026-11-02';
  const late = punched(d1, 10);
  const asked = await lab.permit('c1', d1, { minutes: 120 });
  check('nothing changes while it waits', day(late) === '120 late');
  await lab.decide('ma', asked.approvalRequestId);
  check('27, 28: one signature, and the lateness is gone', day(late) === '0 present', day(late));
  check('a late permit with no time at all is refused: it would cover nothing', (await lab.permit('c1', '2026-11-03', { minutes: null })).status === 400);
  const d2 = '2026-11-04';
  const mission = punched(d2, 11);
  await lab.decide('ma', (await lab.permit('c1', d2, { kind: 'business_mission', minutes: null })).approvalRequestId);
  check('a mission with no times covers the whole day', day(mission) === '0 present', day(mission));

  console.log('\n36: HR adds a permit');
  const d3 = '2026-11-05';
  const third = punched(d3, 9);
  const add = (key, more = {}) =>
    lab.as(key, 'POST', '/api/permission-requests', { employee_id: id.c1, kind: 'late_arrival', request_date: d3, minutes: 60, status: 'approved', reason: 'كلمنا امبارح', ...more });
  for (const key of ['ma', 'owner', 'fin', 'c2']) check(`${key} may not`, (await add(key)).status === 403);
  check('it needs a reason', (await add('hr', { reason: '' })).status === 400);
  const added = await add('hr');
  check('HR may, already agreed', added.status === 200 && added.state === 'approved' && added.approvalRequestId === null, added);
  check('the lateness of the day follows', day(third) === '0 present', day(third));
  check('and the reason is in the audit log', JSON.parse(audit('permission.add').after_json).reason === 'كلمنا امبارح');
  check('the employee is told', lab.bell('c1').at(-1).type === 'permit_corrected' && lab.bell('c1').at(-1).body_ar.includes('كلمنا امبارح'));
  check('nobody agrees to his own', (await lab.as('hr', 'POST', '/api/permission-requests', { kind: 'late_arrival', request_date: d3, minutes: 60, status: 'approved', reason: 'كلمنا امبارح' })).status === 403);
  const sent = await add('hr', { status: undefined, request_date: '2026-11-08' });
  check('without «agreed» it goes to the manager as before', sent.state === 'pending' && (await lab.whoHas(sent.approvalRequestId)) === 'ma');

  console.log('\n36: and corrects one');
  for (const key of ['ma', 'owner', 'fin', 'c1']) check(`${key} may not`, (await fix(key, added.id, { status: 'cancelled' })).status === 403);
  check('it needs a reason', (await fix('hr', added.id, { status: 'cancelled', reason: 'x' })).status === 400);
  await fix('hr', added.id, { minutes: 30 });
  check('half the minutes: half the lateness is back', day(third) === '30 late', day(third));
  await fix('sys', added.id, { status: 'rejected' });
  check('the system manager may too: refused, so all of it is back', day(third) === '60 late', day(third));
  const entry = audit('permission.correct');
  check('the audit log keeps before, after and why', JSON.parse(entry.before_json).status === 'approved' && JSON.parse(entry.after_json).status === 'rejected' && JSON.parse(entry.after_json).reason === 'اتفقنا في المكتب', entry);
  await fix('hr', added.id, { status: 'approved', request_date: d1, minutes: 60 });
  check('moved to another day: this one is late again', day(third) === '60 late' && lab.row('SELECT request_date FROM permission_requests WHERE id = ?', [added.id]).request_date === d1);
  const typed = await fix('hr', added.id, { request_date: d3, start_time: '08:00', end_time: '09:00', minutes: null });
  check('back, by its times: covered', typed.status === 200 && day(third) === '0 present', day(third));
  for (const wrong of [{ kind: 'nap' }, { request_date: '2026-13-40' }, { start_time: '9am' }, { status: 'pending' }, { shift_id: shift.C }]) {
    check(`refused: ${JSON.stringify(wrong)}`, (await fix('hr', added.id, wrong)).status === 400);
  }

  const open = await lab.permit('c1', '2026-12-09', { minutes: 60 });
  const openDay = punched('2026-12-09', 9);
  await fix('hr', open.id, { status: 'approved' });
  check('a waiting permit HR settles leaves the manager\'s list', (await lab.whoHas(open.approvalRequestId)) === '' && day(openDay) === '0 present', day(openDay));
  const road = await lab.as('c1', 'GET', `/api/approvals/${open.approvalRequestId}/steps`);
  check('and the employee reads that HR did it, and why', road.state === 'approved' && road.steps[0].state === 'skipped' && road.steps[0].decidedBy.id === id.hr && road.corrections[0].reason === 'اتفقنا في المكتب', road);
  // On sample collection each shift has its own manager: the step follows the shift.
  db.prepare('INSERT INTO department_shifts (department_id, shift_id, manager_employee_id) VALUES (?, ?, ?)').run(lab.unit.collect, shift.B, id.mb);
  db.prepare('INSERT INTO employee_shifts (employee_id, shift_id, is_primary) VALUES (?, ?, 0)').run(id.s1, shift.B);
  const moved = await lab.permit('s1', '2026-11-10', { shift_id: shift.A });
  check('a permit waits on the manager of its shift', (await lab.whoHas(moved.approvalRequestId)) === 'mcol');
  await fix('hr', moved.id, { shift_id: shift.B });
  check('HR moves it to the other shift: the other manager has it, and is told', (await lab.whoHas(moved.approvalRequestId)) === 'mb' && lab.bell('mb').at(-1).body_ar.includes('s1'), await lab.whoHas(moved.approvalRequestId));

  console.log('\nThe four hours of the month');
  const month = async (key, mode) => {
    run(db, "INSERT INTO settings (key, value_json) VALUES ('permissions.over_allowance', ?) ON CONFLICT (key) DO UPDATE SET value_json = excluded.value_json", [JSON.stringify(mode)]);
    db.prepare('DELETE FROM permission_requests WHERE employee_id = ?').run(id[key]);
  };
  const cover = (permitId) => lab.row('SELECT covered_minutes AS c FROM permission_requests WHERE id = ?', [permitId]).c;
  await month('c2', 'deduct');
  const first = await lab.permit('c2', '2026-10-05', { minutes: 180 });
  const second = await lab.permit('c2', '2026-10-06', { minutes: 180 });
  check('the second takes only what is left', cover(first.id) === 180 && cover(second.id) === 60, [cover(first.id), cover(second.id)]);
  await fix('hr', first.id, {});
  check('a correction that changes nothing takes nothing from the first', cover(first.id) === 180, cover(first.id));
  await fix('hr', first.id, { minutes: 150 });
  check('and a shorter one keeps all of what it asks', cover(first.id) === 150, cover(first.id));
  await month('c2', 'block');
  const full = await lab.permit('c2', '2026-10-05', { minutes: 240 });
  check('the allowance is finished: another is refused', (await lab.permit('c2', '2026-10-06', { minutes: 30 })).status === 409);
  run(db, "INSERT INTO settings (key, value_json) VALUES ('permissions.monthly_minutes', '120') ON CONFLICT (key) DO UPDATE SET value_json = excluded.value_json");
  check('HR may still correct one that stands', (await fix('hr', full.id, { request_date: '2026-10-07' })).status === 200);
  check('but not make it longer', (await fix('hr', full.id, { minutes: 300 })).status === 409);
  check('and may refuse it', (await fix('hr', full.id, { status: 'rejected' })).status === 200);
  run(db, "UPDATE settings SET value_json = '240' WHERE key = 'permissions.monthly_minutes'");

  const signed = await lab.permit('hr', '2026-11-10');
  check('nobody corrects his own', (await fix('hr', signed.id, { status: 'approved' })).status === 403);
  check('another HR may', (await fix('hr2', signed.id, { status: 'approved' })).status === 200);

  console.log('\n35, 36: punches and absence');
  const correct = (key, recordId, more) => lab.as(key, 'POST', `/api/attendance/${recordId}/correct`, { reason: 'كان موجود', ...more });
  const absent = run(db, "INSERT INTO attendance_records (employee_id, work_date, shift_id, branch_id, status) VALUES (?, '2026-11-11', ?, 1, 'absent')", [id.c1, shift.A]).lastInsertRowid;
  check('a manager corrects nothing', (await correct('ma', absent, { status: 'present' })).status === 403);
  // The form sends the old status back beside the new time.
  await correct('hr', absent, { check_in_time: '08:00', check_out_time: '16:00', status: 'absent' });
  check('36: an absence given its times is a day of work', day(absent) === '0 present', day(absent));
  await correct('sys', absent, { check_in_time: null, check_out_time: null, status: 'absent' });
  check('and back again', day(absent) === '0 absent', day(absent));
  await correct('hr', absent, { check_in_time: null, check_out_time: null, status: 'present' });
  check('or present with no punch, on HR\'s word', day(absent) === '0 present', day(absent));
  await correct('hr', absent, { check_in_time: '09:00', check_out_time: '16:00', status: 'present' });
  check('late is what the clock says', day(absent) === '60 late', day(absent));

  const hrDay = run(db, "INSERT INTO attendance_records (employee_id, work_date, shift_id, branch_id, status) VALUES (?, '2026-11-11', ?, 1, 'absent')", [id.hr, shift.A]).lastInsertRowid;
  check('nobody corrects his own day, nor cancels it', (await correct('hr', hrDay, { check_in_time: '08:00' })).status === 403 && (await lab.as('hr', 'POST', `/api/attendance/${hrDay}/cancel`, { reason: 'كان موجود' })).status === 403);
  check('another HR does', (await correct('hr2', hrDay, { check_in_time: '08:00', check_out_time: '16:00' })).status === 200);

  const forgot = (key, more = {}) =>
    lab.as(key, 'POST', '/api/attendance/records', { employee_id: id.c1, work_date: '2026-11-12', shift_id: shift.A, check_in_time: '08:00', check_out_time: '16:00', reason: 'نسي البصمة', ...more });
  check('35: a day with nothing on it: a manager may not write it', (await forgot('ma')).status === 403);
  check('nor may HR write his own', (await forgot('hr', { employee_id: id.hr })).status === 403);
  check('it says why', (await forgot('hr', { reason: '' })).status === 400);
  check('times that make no sense leave nothing behind', (await forgot('hr', { check_out_time: '07:00' })).status === 400 && !lab.row("SELECT id FROM attendance_records WHERE work_date = '2026-11-12'"));
  const written = await forgot('hr');
  check('35: HR writes it, with its hours', written.record?.status === 'present' && written.record.workedMinutes === 480, written);
  check('and it is in the audit log', JSON.parse(audit('attendance.add').after_json).reason === 'نسي البصمة');
  check('a second time is refused', (await forgot('sys')).status === 409);

  console.log('\n32, 34: which days wait for a manager');
  const reasons = (more) => approvalReasons(db, { late_minutes: 0, early_departure_minutes: 0, overtime_minutes: 0, ...more }).join();
  check('32: overtime, lateness and leaving early do not', reasons({ overtime_minutes: 90, late_minutes: 20, early_departure_minutes: 15 }) === '');
  check('a punch from outside the branch does', reasons({ out_of_geofence: true }) === 'out_of_geofence');
  const outside = { method: 'gps', latitude: 30.5, longitude: 31.5, accuracy: 10, shift_id: shift.A };
  const flagged = await lab.as('k1', 'POST', '/api/attendance/check-in', outside);
  check('and its one signature is the direct manager', flagged.approval?.status === 'pending' && (await lab.road(flagged.approval.id)) === 'department_manager' && (await lab.whoHas(flagged.approval.id)) === 'mcall', flagged);
  check('the employee is told once', lab.bell('k1').length === 1 && lab.bell('k1')[0].body_ar.includes('موافقة مديرك'), lab.bell('k1'));
  db.prepare('UPDATE employees SET allow_any_location = 1 WHERE id = ?').run(id.s1);
  const allowed = await lab.as('s1', 'POST', '/api/attendance/check-in', outside);
  check('34: whoever has the box on his card needs none', allowed.status === 200 && allowed.approval.status === 'auto_approved', allowed.approval);
  await lab.as('hr', 'POST', `/api/attendance/${flagged.record.id}/correct`, { reason: 'كان في الفرع' });
  check('a day HR corrects leaves the manager\'s list', (await lab.whoHas(flagged.approval.id)) === '');
} finally {
  lab.close();
}
finish();
