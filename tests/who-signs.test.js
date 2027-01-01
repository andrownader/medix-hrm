/**
 * Who signs a request, and that it is asked when somebody signs, not when the
 * request is made. Points 5, 14, 17, 18, 19, 22, 23 and 27.
 *
 * Run with: node tests/who-signs.test.js
 */
import { check, finish } from './helpers/app.js';
import { startLab, TODAY } from './helpers/lab.js';
import { addDays } from '../src/time.js';
import { runNotificationRules } from '../src/api/notifications.js';

const lab = await startLab();
const { db, id, userId } = lab;
let day = addDays(TODAY, 20);
/** A day nobody has asked about yet. */
const next = () => (day = addDays(day, 8));

try {
  console.log('\nThe chains, by who asks');
  const road = async (key, options) => {
    const sent = await lab.leave(key, next(), options);
    return sent.approvalRequestId ? { id: sent.approvalRequestId, road: await lab.road(sent.approvalRequestId) } : sent;
  };
  const same = async (name, key, options, want) => {
    const got = await road(key, options);
    check(name, got.road === want, got);
    return got.id;
  };
  await same("14: an employee's leave: substitute, manager, owner", 'c1', { sub: 'c2' }, 'substitute>department_manager>owner');
  await same('17: a shift manager: administrative manager, owner', 'ma', {}, 'admin_manager>owner');
  for (const key of ['mcall', 'mcol', 'hr', 'fin', 'acc']) await same(`17: ${key} too`, key, {}, 'admin_manager>owner');
  await same('18: a PCR manager names another PCR manager first', 'p1', { sub: 'p2' }, 'substitute>admin_manager>owner');
  await same('19: the administrative manager: the owner', 'admin', {}, 'owner');
  await same("the owner's own leave: the system manager", 'owner', {}, 'super_admin');
  const permitRoad = async (key) => lab.road((await lab.permit(key, next())).approvalRequestId);
  check('27: a permit is one signature, the direct manager', (await permitRoad('c1')) === 'department_manager');
  check("27: a manager's permit: the administrative manager", (await permitRoad('mb')) === 'admin_manager' && (await permitRoad('p1')) === 'admin_manager');
  check("27: the administrative manager's permit: the owner", (await permitRoad('admin')) === 'owner');
  check("and the owner's: the system manager", (await permitRoad('owner')) === 'super_admin');

  console.log('\nOne step for each shift, and one when the manager is the same');
  const twoShifts = await lab.leave('both', next(), { sub: 'c1', shifts: 'AB' });
  const steps = await lab.steps('sys', twoShifts.approvalRequestId);
  check('two shifts, two managers, two steps', steps.map((s) => s.approverRole).join('>') === 'substitute>department_manager>department_manager>owner', steps);
  check('each names its shift and its manager', steps[1].shift.id === lab.shift.A && steps[1].people[0].id === id.ma && steps[2].shift.id === lab.shift.B && steps[2].people[0].id === id.mb, steps);
  db.prepare('UPDATE shifts SET manager_employee_id = ? WHERE id = ?').run(id.ma, lab.shift.B);
  const oneManager = await lab.leave('both', next(), { sub: 'c1', shifts: 'AB' });
  check('one manager over both shifts signs once', (await lab.road(oneManager.approvalRequestId)) === 'substitute>department_manager>owner');
  db.prepare('UPDATE shifts SET manager_employee_id = ? WHERE id = ?').run(id.mb, lab.shift.B);

  console.log('\n22: a manager who is away');
  const permit = (await lab.permit('c1', next())).approvalRequestId;
  check('the shift manager has it', (await lab.whoHas(permit)) === 'ma', await lab.whoHas(permit));
  const maAway = lab.away('ma');
  check('he goes on leave: the same request waits on the system manager', (await lab.whoHas(permit)) === 'sys', await lab.whoHas(permit));
  check('the manager on leave may not sign it', (await lab.decide('ma', permit)).status === 403);
  const waiting = (await lab.steps('c1', permit))[0];
  check('the employee reads that it waits on the system manager, and why', waiting.waitsOnSystem && waiting.why === 'away', waiting);
  lab.back(maAway);
  check('he is back: so is the request', (await lab.whoHas(permit)) === 'ma');

  console.log('\n5: the system manager signs for anybody, never for himself');
  const signed = await lab.decide('sys', permit);
  check('he signs while the manager is at work', signed.status === 200 && signed.state === 'approved', signed);
  const step = lab.row('SELECT * FROM approval_steps WHERE approval_request_id = ?', [permit]);
  check('the step keeps his account, and that he stood in for the manager', step.stand_in === 1 && step.approver_user_id === userId.sys && step.approver_employee_id === id.ma, step);
  const shown = (await lab.steps('c1', permit))[0];
  check('the employee reads it: the system manager, in place of the manager', shown.standIn && shown.decidedBy.id === id.sys && shown.inPlaceOf.id === id.ma, shown);
  const mine = (await lab.permit('ma', next())).approvalRequestId;
  await lab.decide('admin', mine);
  check('a signature in his own seat is not a stand-in', lab.row('SELECT stand_in FROM approval_steps WHERE approval_request_id = ?', [mine]).stand_in === 0);
  const own = (await lab.leave('sys', next(), { sub: 'owner' })).approvalRequestId ?? (await lab.leave('sys', next())).approvalRequestId;
  check('his own request is never his to sign', Boolean(own) && (await lab.decide('sys', own)).status === 403, own);
  check('and it does not wait on him either', !(await lab.waits('sys', own)));

  console.log('\n23: an employee with no manager');
  const lone = await lab.leave('lone', next());
  check('16: nobody to name, so it starts at the manager step', (await lab.road(lone.approvalRequestId)) === 'department_manager>owner', lone);
  check('and that step waits on the system manager', (await lab.whoHas(lone.approvalRequestId)) === 'sys');
  check('who was told', lab.bell('sys').some((n) => n.type === 'approval_pending' && n.body_ar.includes('lone')));

  console.log('\n18: PCR, three managers');
  const pcr = (await lab.permit('q1', next())).approvalRequestId;
  check('any of the three may sign', (await lab.whoHas(pcr)) === 'p1,p2,p3', await lab.whoHas(pcr));
  const p1Away = lab.away('p1', 'p3');
  check('one on leave: the other two', (await lab.whoHas(pcr)) === 'p2,p3');
  const p2Away = lab.away('p2', 'p3');
  check('two on leave: the third gets everything', (await lab.whoHas(pcr)) === 'p3');
  const p3Away = lab.away('p3');
  check('all on leave: the system manager', (await lab.whoHas(pcr)) === 'sys');
  for (const leave of [p1Away, p2Away, p3Away]) lab.back(leave);
  // One manager for each shift: the one he named takes his shift while he is away.
  db.prepare('UPDATE department_managers SET shift_id = ? WHERE employee_id = ?').run(lab.shift.A, id.p1);
  db.prepare('UPDATE department_managers SET shift_id = ? WHERE employee_id = ?').run(lab.shift.B, id.p2);
  db.prepare('UPDATE department_managers SET shift_id = ? WHERE employee_id = ?').run(lab.shift.C, id.p3);
  check('a manager for each shift: only his', (await lab.whoHas(pcr)) === 'p1');
  const onlyP1 = (await lab.permit('q2', next())).approvalRequestId;
  const toldP2 = () => lab.bell('p2').filter((n) => n.type === 'approval_pending' && n.body_ar.includes('q2')).length;
  const named = lab.away('p1', 'p2');
  check('on leave: the colleague he named, and nobody else', (await lab.whoHas(onlyP1)) === 'p2', await lab.whoHas(onlyP1));
  check('who was not told of it when it was sent', toldP2() === 0);
  await runNotificationRules(db);
  await runNotificationRules(db);
  check('and is told once now that it is his', toldP2() === 1, lab.bell('p2'));
  lab.back(named);
  check('back: his again', (await lab.whoHas(pcr)) === 'p1');
  const pcrLeave = await lab.leave('p1', next(), { sub: 'p2' });
  check('the PCR manager he names must agree first', (await lab.whoHas(pcrLeave.approvalRequestId)) === 'p2');
  check('a PCR manager cannot name an employee', (await lab.leave('p1', next(), { sub: 'q1' })).status === 400);
  check('and cannot leave it empty', (await lab.leave('p1', next())).status === 400);

  console.log('\nThe owner is away');
  const forOwner = (await lab.permit('admin', next())).approvalRequestId;
  check("the owner's step waits on the owner", (await lab.whoHas(forOwner)) === 'owner');
  const ownerAway = lab.away('owner');
  check('away: it waits on the system manager', (await lab.whoHas(forOwner)) === 'sys');
  await lab.decide('sys', forOwner);
  const ownerStep = (await lab.steps('admin', forOwner))[0];
  check('and it is recorded as the system manager, in the owner\'s place', ownerStep.standIn && ownerStep.approverRole === 'owner' && ownerStep.decidedBy.id === id.sys, ownerStep);
  lab.back(ownerAway);
  db.prepare("UPDATE users SET is_active = 0 WHERE id = ?").run(userId.owner);
  const noOwner = (await lab.permit('admin', next())).approvalRequestId;
  check('no owner account at all: the system manager, still in his place', (await lab.whoHas(noOwner)) === 'sys' && (await lab.as('sys', 'GET', `/api/approvals/${noOwner}`)).signsForOther === true);
  // The manager is away too when the request is sent: the system manager would sign
  // both steps today, and still they stay two, so the manager has his when he is back.
  const bothAway = lab.away('ma');
  const twoGone = await lab.leave('c1', next(), { sub: 'c2' });
  await lab.decide('c2', twoGone.approvalRequestId);
  check('two empty seats stay two steps', (await lab.road(twoGone.approvalRequestId)) === 'substitute>department_manager>owner' && (await lab.whoHas(twoGone.approvalRequestId)) === 'sys');
  lab.back(bothAway);
  check('and the manager who is back has his', (await lab.whoHas(twoGone.approvalRequestId)) === 'ma');
  db.prepare("UPDATE users SET is_active = 1 WHERE id = ?").run(userId.owner);

  console.log('\nOne answer for the list, the home page, the number and the bulk action');
  for (const key of ['sys', 'owner', 'admin', 'ma', 'p1', 'hr']) {
    const inbox = await lab.as(key, 'GET', '/api/approvals/inbox');
    const home = await lab.as(key, 'GET', '/api/dashboard');
    const ids = inbox.items.map((item) => item.id);
    check(`${key}: the home page counts what the list holds`, home.kpis.pendingApprovals === inbox.count && home.pendingApprovals.every((row) => ids.includes(row.id)), [home.kpis, inbox.count]);
    const others = (await lab.as(key, 'GET', '/api/approvals')).items.filter((item) => !ids.includes(item.id));
    check(`${key}: and what moves elsewhere is in progress`, home.kpis.inProgressApprovals === others.length, [home.kpis.inProgressApprovals, others.length]);
  }
  const sysIds = (await lab.as('sys', 'GET', '/api/approvals/inbox')).items.map((item) => item.id);
  const elsewhere = (await lab.as('sys', 'GET', '/api/approvals')).items.find((item) => !sysIds.includes(item.id) && item.canDecide);
  check('a request at somebody else is not in the system manager\'s list, though he may sign it', Boolean(elsewhere), elsewhere);
  const bulk = await lab.as('sys', 'POST', '/api/approvals/bulk', { ids: [elsewhere.id], decision: 'approve' });
  check('and a bulk action leaves it alone', bulk.approved === 0 && bulk.results[0].reason === 'not_your_level', bulk);

  console.log('\nA loan stays with the money seats');
  const loan = (await lab.as('c1', 'POST', '/api/loans', { amount: 3000, months: 3, reason: 'سبب' })).approvalId;
  check('its chain is its own', (await lab.road(loan)) === 'owner>finance_manager>accountant', loan);
  for (const key of ['hr', 'ma', 'admin', 'c2']) {
    const listed = (await lab.as(key, 'GET', '/api/approvals')).items.some((item) => item.id === loan);
    // It answers like a number that was never used, so nobody learns that there is a loan.
    check(`${key} does not see it in the list nor by its number`, !listed && (await lab.as(key, 'GET', `/api/approvals/${loan}`)).status === 404 && (await lab.as(key, 'GET', `/api/approvals/${loan}/steps`)).status === 404);
  }
  for (const key of ['owner', 'fin', 'acc', 'sys', 'c1']) check(`${key} does`, (await lab.as(key, 'GET', `/api/approvals/${loan}`)).status === 200);
} finally {
  lab.close();
}
finish();
