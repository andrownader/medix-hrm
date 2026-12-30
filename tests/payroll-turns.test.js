/**
 * Finance prepares a month and sends it, the owner approves it, the system manager
 * may do either and is recorded as himself. Printing is a permission of its own.
 *
 * Run with: node tests/payroll-turns.test.js
 */
import { check, finish, startApp } from './helpers/app.js';
import { signInRoles } from './helpers/roles.js';

const app = await startApp();
const { db } = app;

try {
  const { owner, super_admin: system, finance_manager: finance, employee } = await signInRoles(app);
  db.prepare("UPDATE employees SET bank_account = '152007' || printf('%06d', id)").run();
  const prepare = async (month) => (await finance.post('/api/payroll/runs', { year: 2026, month })).body.run;

  console.log('\nThe owner\'s month');
  const run = await prepare(10);
  check('a new month is with finance', run.turn === 'finance' && run.submittedAt === null, run);
  const list = (await owner.get('/api/payroll/runs')).body;
  check('each account is told what it can do', JSON.stringify(list.can) === JSON.stringify({ prepare: false, approve: true, print: true }), list.can);
  check('and so is finance', JSON.stringify((await finance.get('/api/payroll/runs')).body.can) === JSON.stringify({ prepare: true, approve: false, print: true }));
  check('the owner does not prepare', (await owner.post('/api/payroll/runs', { year: 2026, month: 9 })).status === 403);
  const early = await owner.post(`/api/payroll/runs/${run.id}/approve`);
  check('nor approves a month finance has not sent, and is told why', early.status === 409 && early.body.error.message.includes('المدير المالي'), early.body);
  const sent = await finance.post(`/api/payroll/runs/${run.id}/submit`);
  check('finance sends it', sent.status === 200 && sent.body.run.turn === 'owner' && Boolean(sent.body.run.submittedAt), sent.body);
  check('twice is refused', (await finance.post(`/api/payroll/runs/${run.id}/submit`)).status === 409);
  const note = owner.told().find((row) => row.type === 'payroll_submitted');
  check('the owner is notified, with the month and a link to it', note?.body_ar.includes('2026-10') && note.link === `#/payroll/${run.id}`, note);
  check('finance does not approve', (await finance.post(`/api/payroll/runs/${run.id}/approve`)).status === 403);

  await finance.post('/api/payroll/incentives', { employee_id: employee.employeeId, year: 2026, month: 10, amount: 250, reason_ar: 'حافز' });
  const back = (await finance.get(`/api/payroll/runs/${run.id}`)).body;
  check('a change after sending brings it back to finance', back.run.turn === 'finance');
  check('and the bonus is already in it', back.lines.find((row) => row.employeeId === employee.employeeId).incentiveAmount === 250);
  await finance.post(`/api/payroll/runs/${run.id}/submit`);
  const approved = await owner.post(`/api/payroll/runs/${run.id}/approve`);
  check('the owner approves', approved.status === 200, approved.body);
  const done = (await finance.get(`/api/payroll/runs/${run.id}`)).body.run;
  check('it says who, and that nobody stood in for him', done.turn === 'done' && Boolean(done.approvedByAr) && Boolean(done.approvedByEn) && done.standIn === false, done);
  const heard = finance.told().find((row) => row.type === 'payroll_approved');
  check('finance is notified', heard?.body_ar.includes('اعتمده صاحب العمل'), heard);
  const bonus = db.prepare("SELECT id FROM payroll_adjustments WHERE kind = 'incentive'").get().id;
  check('an approved month no longer loses a bonus', (await finance.del(`/api/payroll/incentives/${bonus}`)).status === 409);

  console.log('\nThe system manager in his place');
  const second = await prepare(11);
  await finance.post(`/api/payroll/runs/${second.id}/submit`);
  check('he approves', (await system.post(`/api/payroll/runs/${second.id}/approve`)).status === 200);
  const stood = (await owner.get(`/api/payroll/runs/${second.id}`)).body.run;
  check('and it is recorded as the system manager', stood.standIn === true, stood);
  const logged = db.prepare("SELECT actor_user_id, after_json FROM audit_logs WHERE action = 'payroll.run.approve' ORDER BY id DESC LIMIT 1").get();
  check('in the audit log too', logged.actor_user_id === system.userId && JSON.parse(logged.after_json).inPlaceOfOwner === true, logged);
  check('and finance reads it', finance.told().at(-1).body_ar.includes('مدير النظام بدل صاحب العمل'), finance.told().at(-1));

  console.log('\nPrinting');
  const line = db.prepare('SELECT id FROM payroll_lines WHERE run_id = ? AND employee_id = ?').get(run.id, employee.employeeId).id;
  const files = [`/api/payslips/${line}/pdf`, `/api/payslips/run/${run.id}/pdf`, `/api/payroll/runs/${run.id}/bank-file`, '/api/reports/payroll/export.pdf?year=2026&month=10'];
  const statuses = async (who) => Promise.all(files.map(async (url) => (await who.send('GET', url)).status));
  check('finance prints any payslip, the month, the bank file and the sheet', (await statuses(finance)).every((status) => status === 200), await statuses(finance));
  db.prepare("DELETE FROM role_permissions WHERE role_id = (SELECT id FROM roles WHERE key = 'finance_manager') AND permission_id = (SELECT id FROM permissions WHERE key = 'payroll.print')").run();
  check('and none of them once the permission is taken away', (await statuses(finance)).every((status) => status === 403), await statuses(finance));
  check('the employee still opens his own', (await employee.send('GET', files[0])).status === 200);

  console.log('\nWhile nobody holds the owner\'s seat');
  db.prepare('UPDATE users SET is_active = 0 WHERE id = ?').run(owner.userId);
  const third = await prepare(9);
  await finance.post(`/api/payroll/runs/${third.id}/submit`);
  check('the month goes to the system manager', system.told().some((row) => row.type === 'payroll_submitted' && row.body_ar.includes('2026-09')));
} finally {
  app.close();
}

finish();
