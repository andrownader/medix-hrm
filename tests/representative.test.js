/**
 * The representative (مندوب): he signs in, asks for a loan and for the fund and sees
 * his payslip. He has no attendance, no leave and no permits, so he is never absent,
 * and the server refuses a punch, a leave or a permit for him whoever sends it.
 *
 * Run with: node tests/representative.test.js
 */
import { check, finish, startApp } from './helpers/app.js';
import { DEMO_LOGINS } from '../src/demo.js';
import { backfillLeaveBalances } from '../src/migrations.js';
import { grantLeaveYear } from '../src/services/leave-grant.js';
import { runYearStart } from '../src/services/year-start.js';
import { isRepresentative, notRepresentative } from '../src/services/representatives.js';
import { ensureBalancesForEmployee } from '../src/services/shift-balances.js';
import { addDays, toDateString, weekdayOf } from '../src/time.js';
import { buildXlsx, readSheet } from '../src/xlsx.js';

const { db, base, client, as, close } = await startApp({ lab: true });
const one = (sql, ...values) => db.prepare(sql).get(...values);
const all = (sql, ...values) => db.prepare(sql).all(...values);
const id = (name) => Number(one('SELECT employee_id AS id FROM users WHERE username = ?', name).id);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const dept = (name) => Number(one('SELECT id FROM departments WHERE lower(name_en) = ?', name).id);
const balances = (employeeId) => Number(one('SELECT COUNT(*) AS n FROM leave_balances WHERE employee_id = ?', employeeId).n);
const today = toDateString(new Date(), 'Africa/Cairo');
const year = Number(today.slice(0, 4));
const range = `from=${addDays(today, -30)}&to=${today}&year=${year}`;
// Holidays move with the calendar; these checks are about people, not about dates.
db.prepare('DELETE FROM holidays').run();

/** Refused in words that say why, not with a general sentence. */
const refused = (answer) => answer.status >= 400 && answer.status < 500 && answer.body.error.message.includes('المندوب');

try {
  const [hr, owner, admin, finance] = [await as('hr'), await as('owner'), await as('admin'), await as('fin')];
  const report = async (type, extra = '') => (await hr.json('GET', `/api/reports/${type}?${range}${extra}`)).body.rows.map((row) => row.employeeCode);
  const codeOf = (employeeId) => one('SELECT employee_code AS code FROM employees WHERE id = ?', employeeId).code;
  const board = async () => (await admin.json('GET', '/api/dashboard')).body.kpis;
  const payNotices = async () => (await finance.json('GET', '/api/notifications')).body.items.filter((row) => row.type === 'employee_pay');

  /* ------------------------------ added by HR ---------------------------- */
  const file = { first_name_ar: 'هاني', last_name_ar: 'الجديد', first_name_en: 'Hany', last_name_en: 'Newrep', department_id: dept('sample collection'), branch_id: 1, hire_date: '2026-12-20' };
  const boardBefore = await board();
  const toldBefore = (await payNotices()).length;
  const added = await hr.json('POST', '/api/employees', { ...file, role: 'representative' });
  const rep = Number(added.body.id);
  check('HR adds a representative, and no shift is asked for', added.status === 200 && Boolean(added.body.account?.pin), added.body);
  check('his account is a representative\'s from the first moment', isRepresentative(db, rep) && !isRepresentative(db, id('employee')));
  const row = one('SELECT * FROM employees WHERE id = ?', rep);
  check('no shift and no leave balance are opened for him', row.shift_id === null && balances(rep) === 0 && row.annual_leave_balance === 0 && !one('SELECT 1 AS n FROM employee_shifts WHERE employee_id = ?', rep), row);
  check('he is paid by the month, never by the shift, and finance is asked for the amount', row.pay_basis === 'monthly' && added.body.payPending === true && (await payNotices()).length === toldBefore + 1);
  const card = (await hr.json('GET', `/api/employees/${rep}`)).body;
  check('his card says what he is', card.employee.position.role === 'representative' && card.employee.position.roleAr === 'مندوب' && card.employee.isRepresentative === true);
  check('with a department, a branch and a manager like anybody', card.employee.departmentEn === 'Sample collection' && same(card.employee.managers.map((manager) => manager.id), [id('samples')]), card.employee.managers);
  const team = (await (await as('samples')).json('GET', '/api/employees?pageSize=100')).body.items.map((item) => item.id);
  check('and his manager finds him in the team', team.includes(rep) && team.includes(id('rep.1')), team);
  check('HR gives no other position on the way in', (await hr.json('POST', '/api/employees', { ...file, role: 'finance_manager' })).status === 400);
  check('HR can give him a new PIN, as for any employee', (await hr.json('POST', `/api/employees/${rep}/account/pin`, { pin: '739158' })).status === 200);

  /* -------------------------------- signing in --------------------------- */
  const visitor = client();
  const first = await visitor.json('POST', '/api/auth/login', { employee_code: added.body.code, pin: '739158' });
  check('he signs in with his code and PIN', first.status === 200 && first.body.user.role === 'representative', first.body);
  const withPassword = await client().json('POST', '/api/auth/login', { employee_code: codeOf(id('rep.1')), pin: DEMO_LOGINS.find((row) => row.username === 'rep.1').password });
  check('or with his code and a password, as an employee does', withPassword.status === 200, withPassword.body);
  const him = await as('rep.1');
  check('he opens his loans, the fund and his payslip, and nothing else', same(him.user.pages, ['loans', 'fellowship', 'my-payslips']), him.user.pages);
  const opens = async (path) => (await him.json('GET', path)).status;
  check('and the server answers them', same([await opens('/api/loans/mine'), await opens('/api/payroll/my-payslips'), await opens('/api/notifications')], [200, 200, 200]));
  const home = (await him.json('GET', '/api/dashboard')).body;
  check('his home is his own, with no balance and no days in it', home.representative === true && home.balances.length === 0 && home.recent.length === 0 && home.todayRecord === null && 'fund' in home, home);
  db.prepare("INSERT INTO fellowship_requests (company_id, employee_id, reason, amount, status) VALUES (1, ?, 'marriage', 900, 'pending')").run(id('rep.1'));
  check('and shows what he asked the fund for', (await him.json('GET', '/api/dashboard')).body.fund?.amount === 900);

  /* ------------------------ no punch, no leave, no permit ------------------- */
  const type = Number(one("SELECT id FROM leave_types WHERE key = 'regular'").id);
  const day = addDays(today, 20 + ((7 - weekdayOf(addDays(today, 20))) % 7)); // a Sunday, which the lab works
  const leave = { leave_type_id: type, start_date: day, end_date: day };
  const permit = { kind: 'hourly', request_date: day, minutes: 30 };
  const tries = (person) => Promise.all([
    person.json('GET', '/api/attendance/today'),
    person.json('POST', '/api/attendance/check-in', { method: 'web' }),
    person.json('POST', '/api/attendance/check-out', { method: 'web' }),
    person.json('POST', '/api/leaves', leave),
    person.json('POST', '/api/permission-requests', permit),
  ]);
  check('he is refused a punch, a leave and a permit, and told why', (await tries(him)).every(refused), (await tries(him)).map((answer) => answer.body));
  // Pages ticked for him, and the permissions given to the role: it is still no.
  for (const page of ['', 'attendance-me', 'leaves', 'permits', 'loans']) db.prepare('INSERT INTO user_pages (user_id, page_key) VALUES (?, ?)').run(him.user.id, page);
  db.prepare("INSERT OR IGNORE INTO role_permissions (role_id, permission_id) SELECT (SELECT id FROM roles WHERE key = 'representative'), id FROM permissions WHERE key IN ('attendance.check_self', 'attendance.view_self', 'leaves.request', 'leaves.view_self', 'permissions.request')").run();
  check('even with the pages ticked and the permissions given', (await tries(him)).every(refused), (await tries(him)).map((answer) => answer.body));
  const forHim = (person) => Promise.all([
    person.json('POST', '/api/attendance/records', { employee_id: id('rep.1'), work_date: addDays(today, -1), status: 'present' }),
    person.json('POST', '/api/attendance/records', { employee_id: id('rep.1'), work_date: addDays(today, -1), status: 'absent' }),
    person.json('POST', '/api/permission-requests', { ...permit, employee_id: id('rep.1') }),
    person.json('POST', '/api/permission-requests', { ...permit, employee_id: id('rep.1'), status: 'approved', reason: 'اتفاق قديم' }),
    person.json('POST', `/api/employees/${id('rep.1')}/leave-adjustments`, { leaveTypeId: type, days: 2, reason: 'زيادة' }),
  ]);
  for (const [who, person] of [['HR', hr], ['the system manager', admin]]) check(`${who} is refused too`, (await forHim(person)).every(refused), (await forHim(person)).map((answer) => answer.body));
  check('and nothing was written', ['attendance_records', 'leave_requests', 'permission_requests', 'leave_adjustments'].every((table) => !one(`SELECT 1 AS n FROM ${table} WHERE employee_id = ?`, id('rep.1'))));
  check('he is given no shift and no fixed day off', refused(await hr.json('PATCH', `/api/employees/${rep}`, { shift_ids: [1] })) && refused(await hr.json('PATCH', `/api/employees/${rep}`, { weekly_off_days: [5] })));

  /* --------------------------- no balances, ever --------------------------- */
  db.prepare('INSERT INTO employee_shifts (employee_id, shift_id, is_primary) VALUES (?, 1, 1)').run(rep); // one left over from another time
  grantLeaveYear(db, year + 1);
  runYearStart(db, new Date(`${year + 2}-01-01T08:00:00Z`));
  backfillLeaveBalances(db, year);
  ensureBalancesForEmployee(db, rep, year);
  await hr.json('GET', `/api/leaves/balances?employee_id=${rep}`);
  check('no balance is granted to him: not by the new year, not by a restart, not by opening a screen', balances(rep) === 0 && balances(id('rep.2')) === 0, { rep: balances(rep) });
  check('while everybody else got the new year', Number(one('SELECT COUNT(*) AS n FROM leave_balances WHERE employee_id = ? AND year = ?', id('employee'), year + 2).n) > 0);
  db.prepare('DELETE FROM employee_shifts WHERE employee_id = ?').run(rep);

  /* ------------------------ never missing, never absent --------------------- */
  const boardAfter = await board();
  check('the dashboard waits for nobody new after he is added', boardAfter.notRecordedToday === boardBefore.notRecordedToday && boardAfter.totalEmployees === boardBefore.totalEmployees, { boardBefore, boardAfter });
  const samplesBoard = (await (await as('samples')).json('GET', '/api/dashboard')).body.kpis;
  const samplesPeople = all(`SELECT e.id FROM employees e WHERE e.department_id = ? AND ${notRepresentative()}`, dept('sample collection')).length;
  check('nor does his manager\'s', samplesBoard.totalEmployees === samplesPeople, { samplesBoard, samplesPeople });
  const codes = [rep, id('rep.1'), id('rep.2')].map(codeOf);
  for (const kind of ['absence', 'daily', 'late', 'leave-balance']) {
    const listed = await report(kind);
    check(`he is not in the ${kind} report`, listed.length > 0 && !codes.some((code) => listed.includes(code)), codes.filter((code) => listed.includes(code)));
  }

  /* ------------------ a chemist who becomes one, and comes back ------------------ */
  const changing = id('colleague');
  const chemist = await as('employee');
  const shiftA = Number(one('SELECT shift_id AS id FROM employees WHERE id = ?', changing).id);
  const offered = async () => (await chemist.json('GET', `/api/leaves/substitutes?shift_ids=${shiftA}`)).body.items.map((person) => person.id);
  check('she can stand in for her colleague now', (await offered()).includes(changing));
  const colleague = await as('colleague');
  const asked = await colleague.json('POST', '/api/leaves', { ...leave, substitute_employee_id: id('employee') });
  const slip = await colleague.json('POST', '/api/permission-requests', permit);
  check('and has a leave and a permit waiting', asked.status === 200 && slip.status === 200, [asked.body, slip.body]);
  db.prepare('UPDATE attendance_records SET late_minutes = 25 WHERE id = (SELECT MAX(id) FROM attendance_records WHERE employee_id = ?)').run(changing);
  db.prepare("INSERT INTO attendance_records (employee_id, work_date, shift_id, branch_id, status) VALUES (?, ?, ?, 1, 'absent')").run(changing, addDays(today, -60), shiftA);
  const past = all('SELECT * FROM attendance_records WHERE employee_id = ? ORDER BY id', changing);
  const had = all('SELECT id, entitled_days, used_days FROM leave_balances WHERE employee_id = ? ORDER BY id', changing);
  const missing = async () => (await hr.json('GET', `/api/attendance-missing?from=${addDays(today, -61)}&to=${addDays(today, -59)}`)).body.items.map((item) => item.employeeId);
  const before = { board: await board(), daily: await report('daily'), late: await report('late'), missing: await missing(), told: (await payNotices()).length };
  check('before the change she is in the reports and on the missing list', before.daily.includes(codeOf(changing)) && before.late.includes(codeOf(changing)) && before.missing.includes(changing));

  const turned = await owner.json('PUT', `/api/employees/${changing}/position`, { role: 'representative' });
  check('the owner makes her a representative on her card', turned.status === 200 && turned.body.position.role === 'representative', turned.body);
  check('her past days and balances stay as they were', same(all('SELECT * FROM attendance_records WHERE employee_id = ? ORDER BY id', changing), past)
    && same(all('SELECT id, entitled_days, used_days FROM leave_balances WHERE employee_id = ? ORDER BY id', changing), had));
  check('HR still finds those days, on her card and in the records', (await hr.json('GET', `/api/employees/${changing}`)).body.attendance.length > 0 && (await hr.json('GET', `/api/attendance?employee_id=${changing}&${range}`)).body.total > 0);
  check('what was waiting ends, with its approval', one('SELECT status FROM leave_requests WHERE id = ?', asked.body.id).status === 'cancelled' && one('SELECT status FROM permission_requests WHERE id = ?', slip.body.id).status === 'cancelled'
    && !one("SELECT 1 AS n FROM approval_requests WHERE requester_employee_id = ? AND status = 'pending'", changing));
  check('finance is told to look at her pay', (await payNotices()).length === before.told + 1 && (await payNotices())[0].link === `#/employees/${changing}/pay`);
  check('she is offered to nobody as a substitute', !(await offered()).includes(changing));
  check('and naming her is refused', (await chemist.json('POST', '/api/leaves', { ...leave, substitute_employee_id: changing })).status === 400);
  check('she leaves the missing-punches page', !(await missing()).includes(changing));
  for (const kind of ['absence', 'daily', 'late', 'leave-balance']) check(`and the ${kind} report`, !(await report(kind)).includes(codeOf(changing)));
  check('asked for by name, the daily report still has the days she worked', (await report('daily', `&employee_id=${changing}`)).length > 0);
  const now = await board();
  check('the dashboard no longer expects her', now.totalEmployees === before.board.totalEmployees - 1, { before: before.board.totalEmployees, now: now.totalEmployees });
  db.prepare("INSERT OR REPLACE INTO attendance_records (employee_id, work_date, shift_id, branch_id, status) VALUES (?, ?, ?, 1, 'absent')").run(changing, today, shiftA);
  check('nor calls her absent, whatever was written before', (await board()).absentToday === now.absentToday);
  db.prepare("DELETE FROM attendance_records WHERE employee_id = ? AND work_date = ? AND status = 'absent'").run(changing, today);
  check('she is told what she is now', one("SELECT COUNT(*) AS n FROM notifications n JOIN users u ON u.id = n.user_id WHERE u.employee_id = ? AND n.type = 'position' AND n.title_ar LIKE '%مندوب%'", changing).n === 1);
  check('she has to sign in again, and then has his pages', (await colleague.json('GET', '/api/dashboard')).status === 401 && same((await as('colleague')).user.pages, ['loans', 'fellowship', 'my-payslips']));

  db.prepare('DELETE FROM leave_balances WHERE employee_id = ? AND year = ?').run(changing, year);
  const back = await owner.json('PUT', `/api/employees/${changing}/position`, { role: 'employee' });
  const again = await as('colleague');
  check('back as an employee she gets this year\'s balances', back.status === 200 && Number(one('SELECT COUNT(*) AS n FROM leave_balances WHERE employee_id = ? AND year = ? AND shift_id = ?', changing, year, shiftA).n) > 0);
  check('and her attendance, leave and permit pages', ['attendance-me', 'leaves', 'permits'].every((page) => again.user.pages.includes(page)) && (await again.json('GET', '/api/attendance/today')).status === 200);
  check('finance hears about that too', (await payNotices()).length === before.told + 2);
  await owner.json('PUT', `/api/employees/${rep}/position`, { role: 'employee' });
  check('somebody hired as one gets his first balances when he stops', balances(rep) > 0 && one('SELECT annual_leave_balance AS n FROM employees WHERE id = ?', rep).n > 0);

  /* --------------------------- the accounts page --------------------------- */
  const toldSoFar = (await payNotices()).length;
  const patched = await admin.json('PATCH', `/api/users/${one('SELECT id FROM users WHERE employee_id = ?', rep).id}`, { role: 'representative' });
  check('the accounts page makes him one as well, and finance hears of it', patched.status === 200 && isRepresentative(db, rep) && (await payNotices()).length === toldSoFar + 1);
  const accounts = (await admin.json('GET', '/api/users')).body;
  check('the accounts page has the role, with its pages', same(accounts.roles.find((role) => role.key === 'representative').pages, ['loans', 'fellowship', 'my-payslips']) && accounts.items.filter((item) => item.role === 'representative').length === 3);
  const repAccount = one('SELECT id FROM users WHERE employee_id = ?', rep).id;
  await admin.json('PATCH', `/api/users/${repAccount}`, { is_active: false });
  check('an account switched off leaves him a representative', isRepresentative(db, rep));
  check('and is not deleted or moved to somebody else while he is one', (await admin.json('DELETE', `/api/users/${repAccount}`)).status === 409 && (await admin.json('PATCH', `/api/users/${repAccount}`, { employee_id: id('employee') })).status === 409);
  check('the directory finds them by the role', same((await hr.json('GET', '/api/employees?role=representative')).body.items.map((item) => item.id).sort(), [id('rep.1'), id('rep.2')].sort()), 'active accounts only, as for every role');
  check('a representative is not put in a manager\'s place', (await owner.json('PATCH', `/api/departments/${dept('call center')}`, { manager_employee_id: id('rep.1') })).status === 400);
  const managerTurned = await owner.json('PUT', `/api/employees/${id('calls')}/position`, { role: 'representative' });
  check('a manager who becomes one leaves the place he managed', managerTurned.status === 200 && one('SELECT manager_employee_id AS id FROM departments WHERE id = ?', dept('call center')).id === null);
  const sheet = (await admin.json('POST', '/api/users/credential-sheet')).body.items.map((item) => item.code);
  check('he is on the sign-in sheet with the others', sheet.includes(codeOf(id('rep.1'))));

  /* --------------------------------- Excel --------------------------------- */
  const template = await fetch(`${base}/api/imports/employees/template`, { headers: { cookie: await cookieOf('hr') } });
  const headings = readSheet(Buffer.from(await template.arrayBuffer())).flat();
  check('the sheet asks for the position and the weekly day off', headings.includes('المنصب') && headings.includes('الإجازة الأسبوعية الثابتة') && headings.includes('اختياري: موظف / مندوب'));
  const labels = ['كود الموظف', 'الاسم الأول (عربي)', 'اسم العائلة (عربي)', 'الاسم الأول (إنجليزي)', 'اسم العائلة (إنجليزي)', 'كود الفرع', 'كود القسم', 'تاريخ التعيين', 'كود الشفت', 'المنصب', 'الإجازة الأسبوعية الثابتة'];
  const line = (n, shift, position, off) => Object.fromEntries(labels.map((label, i) => [label, ['', `اسم${n}`, 'ملف', `Import${n}`, 'Sheet', 'MAIN', 'SMP', '2026-12-29', shift, position, off][i]]));
  const workbook = (rows) => buildXlsx({ sheetName: 'x', columns: labels.map((label) => ({ key: label, labelAr: label })), rows }).toString('base64');
  const preview = (await hr.json('POST', '/api/imports/employees/preview', { file: workbook([line(1, '', 'مندوب', ''), line(2, 'SH-A', 'موظف', 'الجمعة، السبت'), line(3, 'SH-A', '', ''), line(4, 'SH-A', 'مدير', ''), line(5, 'SH-A', '', 'بكره')]) })).body;
  check('a word that is no position or no day is an error, with its row', same(preview.rows.map((item) => item.status), ['new', 'new', 'new', 'error', 'error']), preview.rows.map((item) => item.errors));
  const commit = (await hr.json('POST', '/api/imports/employees/commit', { rows: preview.rows.filter((item) => item.status === 'new') })).body;
  const [one1, two, three] = commit.created.map((item) => item.employee_id);
  check('the file makes a representative of whoever it says', commit.createdCount === 3 && isRepresentative(db, one1) && balances(one1) === 0 && !isRepresentative(db, two) && !isRepresentative(db, three), commit);
  check('and the days off it gives are on the file', same(JSON.parse(one('SELECT weekly_off_days AS d FROM employees WHERE id = ?', two).d), [5, 6]) && one('SELECT weekly_off_days AS d FROM employees WHERE id = ?', three).d === null);
  check('with no way in until the accounts step', one('SELECT password_hash AS p, pin_hash AS n FROM users WHERE employee_id = ?', one1).p === null);
  const made = (await hr.json('POST', '/api/imports/employees/accounts', { employee_ids: [one1, two, three], temporary_password: 'Start@2468' })).body;
  const entered = await client().json('POST', '/api/auth/login', { employee_code: codeOf(one1), pin: 'Start@2468' });
  check('then he signs in like the rest of the file, still a representative', made.createdCount === 3 && entered.status === 200 && entered.body.user.role === 'representative', [made, entered.body]);
  const over = (await hr.json('POST', '/api/imports/employees/preview', { file: workbook([{ ...line(1, 'SH-A', 'موظف', 'الجمعة'), 'كود الموظف': codeOf(one1) }]) })).body.rows[0];
  const update = (await hr.json('POST', '/api/imports/employees/commit', { rows: [over], decisions: { [over.code]: 'update' } })).body;
  check('a later file does not change what he is, and says so', over.warnings.some((text) => text.includes('كارته')) && update.failed.length === 0 && isRepresentative(db, one1) && one('SELECT weekly_off_days AS d, shift_id AS s FROM employees WHERE id = ?', one1).d === null, [over, update]);
} finally {
  close();
}
finish();

async function cookieOf(name) {
  const login = DEMO_LOGINS.find((item) => item.username === name);
  const response = await fetch(`${base}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-requested-with': 'fetch' }, body: JSON.stringify({ email: login.email, password: login.password }) });
  return response.headers.getSetCookie().map((line) => line.split(';')[0]).join('; ');
}
