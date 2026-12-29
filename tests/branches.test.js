/**
 * Adding branches, and checking in at each: a person punches at their own
 * branch and nowhere else.
 *
 * Run with: node tests/branches.test.js
 */
import { check, finish, startApp } from './helpers/app.js';

const app = await startApp();
const { db, owner, client } = app;
const OTHMAN = { latitude: 30.0982732, longitude: 31.3398222 };
const KHALIFA = { latitude: 30.0877826, longitude: 31.3091217 };
// About 30 and 90 metres north of a point.
const near = (point) => ({ ...point, latitude: point.latitude + 0.00027 });
const beyond = (point) => ({ ...point, latitude: point.latitude + 0.00081 });

try {
  db.prepare("INSERT INTO settings (key, value_json) VALUES ('attendance.geofence_enforcement', '\"block\"') ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json").run();

  const add = (body) => owner.json('POST', '/api/branches', body);
  const first = await add({ name_ar: 'فرع عثمان بن عفان', name_en: 'Othman Ibn Affan', ...OTHMAN, geofence_radius_m: 50 });
  check('the owner adds a branch', first.status === 200 && first.body.branch.geofenceRadiusM === 50, first);
  const second = await add({ name_ar: 'فرع الخليفة المأمون', ...KHALIFA });
  check('a second one, with 50 metres and the Arabic name when nothing else is given', second.body.branch?.geofenceRadiusM === 50 && second.body.branch.nameEn === 'فرع الخليفة المأمون', second);
  check('each has its own code for the Excel sheet', first.body.branch.code !== second.body.branch.code, [first.body.branch.code, second.body.branch.code]);
  check('the same name twice is refused', (await add({ name_ar: 'فرع عثمان بن عفان', ...OTHMAN })).status === 409);
  check('a branch without a location is refused', (await add({ name_ar: 'من غير موقع' })).status === 400);
  check('a branch without a name is refused', (await add({ name_ar: ' ', ...OTHMAN })).status === 400);

  const meta = await owner.json('GET', '/api/meta');
  check('the forms offer the new branches', meta.body.branches.some((branch) => branch.id === second.body.branch.id));

  const staff = client();
  await staff.login('employee@smarthrm.local', 'Employee@12345');
  check('an employee cannot add one', (await staff.json('POST', '/api/branches', { name_ar: 'فرع', ...OTHMAN })).status === 403);

  const employeeId = db.prepare("SELECT employee_id AS id FROM users WHERE email = 'employee@smarthrm.local'").get().id;
  const punch = async (where) => {
    db.prepare('DELETE FROM attendance_events WHERE employee_id = ?').run(employeeId);
    db.prepare('DELETE FROM attendance_records WHERE employee_id = ?').run(employeeId);
    return staff.json('POST', '/api/attendance/check-in', { method: 'gps', ...where });
  };
  for (const [mine, point, other] of [[first, OTHMAN, KHALIFA], [second, KHALIFA, OTHMAN]]) {
    const branch = mine.body.branch;
    const moved = await owner.json('PATCH', `/api/employees/${employeeId}`, { branch_id: branch.id });
    check(`the employee moves to ${branch.nameEn}`, moved.status === 200, moved);
    const inside = await punch(near(point));
    check('and checks in 30 metres from it', inside.status === 200, inside);
    check('with the branch on the record', db.prepare('SELECT branch_id AS id FROM attendance_records WHERE employee_id = ?').get(employeeId)?.id === branch.id);
    check('90 metres away is refused', (await punch(beyond(point))).status === 409);
    const wrong = await punch(other);
    check('the other branch is refused, and the message names the right one', wrong.status === 409 && wrong.body.error.message.includes(branch.nameAr), wrong);
  }

  const renamed = await owner.json('PATCH', `/api/branches/${first.body.branch.id}`, { name_ar: 'فرع عثمان', geofence_radius_m: 80 });
  check('a branch is renamed and widened, its point kept', renamed.body.branch.nameAr === 'فرع عثمان' && renamed.body.branch.geofenceRadiusM === 80 && renamed.body.branch.latitude === OTHMAN.latitude, renamed);
  const list = await owner.json('GET', '/api/branches');
  check('the list counts who belongs to each', list.body.branches.find((branch) => branch.id === second.body.branch.id).staff === 1);
} finally {
  app.close();
}

finish();
