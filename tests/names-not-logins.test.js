/**
 * Whoever did something is shown by name, and an account with no employee file by
 * its role. The name he signs in with is his own and is shown to nobody.
 *
 * Run with: node tests/names-not-logins.test.js
 */
import { check, finish } from './helpers/app.js';
import { startLab, TODAY } from './helpers/lab.js';
import { addDays } from '../src/time.js';

const lab = await startLab();
const { db, id, userId } = lab;
const LOGIN = 'secret.login';

try {
  // The owner and HR lose their files here, as the first accounts of a new lab have none.
  for (const key of ['owner', 'hr']) db.prepare('UPDATE users SET employee_id = NULL, username = ? WHERE id = ?').run(`${LOGIN}.${key}`, userId[key]);

  const leave = await lab.leave('c1', addDays(TODAY, 20), { sub: 'c2' });
  const steps = await lab.as('c1', 'GET', `/api/approvals/${leave.approvalRequestId}/steps`);
  check('the steps name the owner by his role', JSON.stringify(steps).includes('صاحب العمل') && !JSON.stringify(steps).includes(LOGIN), steps);

  const permit = await lab.as('hr', 'POST', '/api/permission-requests', { employee_id: id.c1, kind: 'late_arrival', request_date: addDays(TODAY, 3), minutes: 30, reason: 'متفق عليه' });
  check('HR adds a permit', permit.status === 200, permit);
  const permits = await lab.as('sys', 'GET', '/api/permission-requests');
  check('the permits name who raised it by role', Boolean(permits.items[0].raisedByAr) && !JSON.stringify(permits).includes(LOGIN), permits.items[0]);

  const rules = await lab.as('owner', 'GET', '/api/pay-rules');
  check('the pay numbers open for the owner', rules.status === 200 && !JSON.stringify(rules).includes(LOGIN), rules);

  const asked = await lab.as('ma', 'POST', '/api/deductions', { employee_id: id.c1, kind: 'fixed', amount: 100, reason_ar: 'سبب واضح', year: Number(TODAY.slice(0, 4)), month: Number(TODAY.slice(5, 7)) });
  const deductions = await lab.as('ma', 'GET', '/api/deductions');
  check('a deduction names nobody by a sign-in name', asked.status === 200 && !JSON.stringify(deductions).includes(LOGIN), deductions);
} finally {
  lab.close();
}
finish();
