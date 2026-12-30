/**
 * The person who asks follows his request, and everybody concerned is told once.
 * Points 24, 25 and 26.
 *
 * Run with: node tests/request-steps.test.js
 */
import { check, finish } from './helpers/app.js';
import { startLab, TODAY } from './helpers/lab.js';
import { addDays } from '../src/time.js';
import { runNotificationRules } from '../src/api/notifications.js';

const lab = await startLab();
const { id } = lab;
const states = (steps) => steps.map((step) => step.state).join();
const marks = Object.fromEntries(Object.keys(lab.userId).map((key) => [key, 0]));
/** What each account was told since the last time this was asked: «key:type». */
const news = () =>
  Object.keys(lab.userId)
    .flatMap((key) => {
      const all = lab.bell(key);
      const fresh = all.slice(marks[key]);
      marks[key] = all.length;
      return fresh.map((n) => `${key}:${n.type}`);
    })
    .sort()
    .join(' ');
const last = (key) => lab.bell(key).at(-1);

try {
  console.log('\nA leave, from sending to the last signature');
  const leave = await lab.leave('c1', addDays(TODAY, 20), { sub: 'c2' });
  const request = leave.approvalRequestId;
  check('25, 26: sent: the substitute must sign, the employee and HR are told', news() === 'c1:request_sent c2:approval_pending hr2:request_info hr:request_info');
  check('the employee reads whose turn it is, by name', last('c1').body_ar.includes('البديل') && last('c1').body_ar.includes('c2'), last('c1').body_ar);
  let steps = await lab.steps('c1', request);
  check('24: his steps: the first now, the others not started', states(steps) === 'now,later,later', steps);
  check('with who each of them is', steps.map((step) => step.people.map((person) => person.id).join()).join('|') === [id.c2, id.ma, id.owner].join('|'), steps.map((s) => s.people));

  await lab.decide('c2', request, 'approve', 'تمام');
  check('25: a step signed: the employee and the next one', news() === 'c1:approval_progress ma:approval_pending');
  check('he reads who approved and who is next', last('c1').title_ar.includes('c2') && last('c1').body_ar.includes('ma'), last('c1'));
  steps = await lab.steps('c1', request);
  check('24: the signed step says who, when and what he wrote', steps[0].state === 'approved' && steps[0].decidedBy.id === id.c2 && Boolean(steps[0].decidedAt) && steps[0].comment === 'تمام', steps[0]);

  await lab.decide('sys', request);
  check('25: signed in somebody\'s place: the employee and the owner', news() === 'c1:approval_progress owner:approval_pending');
  check('he reads that it was the system manager, in the manager\'s place', last('c1').title_ar.includes('مدير النظام') && last('c1').title_ar.includes('مكان ma'), last('c1').title_ar);

  await lab.decide('owner', request);
  check('25, 26: the last signature: the employee, and HR for information', news() === 'c1:approval_approved hr2:request_info hr:request_info');
  check('24: every step is done', states(await lab.steps('c1', request)) === 'approved,approved,approved');

  console.log('\nRefused, and why');
  const refused = await lab.leave('c1', addDays(TODAY, 30), { sub: 'c2' });
  await lab.decide('c2', refused.approvalRequestId);
  news();
  check('a refusal must say why', (await lab.as('ma', 'POST', `/api/approvals/${refused.approvalRequestId}/decide`, { decision: 'reject' })).status === 400);
  await lab.decide('ma', refused.approvalRequestId, 'reject', 'العدد قليل');
  check('25, 26: the employee and HR are told', news() === 'c1:approval_rejected hr2:request_info hr:request_info');
  check('with the name and the reason', last('c1').body_ar.includes('ma') && last('c1').body_ar.includes('العدد قليل'), last('c1').body_ar);
  steps = await lab.steps('c1', refused.approvalRequestId);
  check('24: the step after it was never needed', states(steps) === 'approved,rejected,dropped' && steps[1].comment === 'العدد قليل', steps);

  console.log('\nA permit');
  const permit = await lab.permit('c1', addDays(TODAY, 3));
  check('26: sent: the manager, the employee and HR', news() === 'c1:request_sent hr2:request_info hr:request_info ma:approval_pending');
  await lab.decide('ma', permit.approvalRequestId);
  check('26: ended: the employee and HR', news() === 'c1:approval_approved hr2:request_info hr:request_info');

  console.log('\nNobody is told twice');
  await lab.permit('hr', addDays(TODAY, 4));
  check('HR asking is told as the one who asked, the other HR for information', news() === 'admin:approval_pending hr2:request_info hr:request_sent');
  await lab.as('sys', 'PUT', '/api/approval-policies/permission', { levels: [{ role: 'department_manager' }, { role: 'hr_manager' }] });
  const withHr = await lab.permit('c2', addDays(TODAY, 5));
  news();
  await lab.decide('ma', withHr.approvalRequestId);
  check('HR signing is told that he must sign, not that it is for information', news() === 'c2:approval_progress hr2:approval_pending hr:approval_pending');
  await lab.decide('hr', withHr.approvalRequestId);
  check('and whoever signed last is not told what he did', news() === 'c2:approval_approved hr2:request_info');
  await lab.as('sys', 'PUT', '/api/approval-policies/permission', { levels: [{ role: 'department_manager' }] });
  await runNotificationRules(lab.db);
  check('the timer says nothing again', !news().includes('approval_pending'));

  console.log('\nCancelled');
  const gone = await lab.leave('c2', addDays(TODAY, 40), { sub: 'c1' });
  news();
  await lab.as('c2', 'POST', `/api/leaves/${gone.id}/cancel`, {});
  check('26: HR is told it ended', news() === 'hr2:request_info hr:request_info');
  check('24: the step it stood on says why, and nobody has it in his list', (await lab.steps('c2', gone.approvalRequestId))[0].comment.includes('لغاه') && (await lab.whoHas(gone.approvalRequestId)) === '');

  console.log('\nMoney');
  await lab.as('c1', 'POST', '/api/loans', { amount: 7777, months: 7, reason: 'سبب' });
  check('a loan is nobody else\'s news', news() === 'c1:request_sent owner:approval_pending');
  check('and HR never reads an amount', !lab.bell('hr').concat(lab.bell('hr2')).some((n) => /جنيه|EGP|7777/.test(`${n.title_ar}${n.body_ar}${n.title_en}${n.body_en}`)));

  console.log('\nWho may follow it');
  check('24: the employee himself', (await lab.as('c1', 'GET', `/api/approvals/${request}/steps`)).status === 200);
  check('not a colleague', (await lab.as('k1', 'GET', `/api/approvals/${request}/steps`)).status === 403);
  check('his list says whose turn it is', (await lab.as('c1', 'GET', '/api/leaves')).items.every((row) => (row.status === 'pending') === Boolean(row.turn)));
  const waiting = await lab.permit('c2', addDays(TODAY, 6));
  const mine = (await lab.as('c2', 'GET', '/api/permission-requests')).items.find((row) => row.id === waiting.id);
  check('and so does the list of permits', mine.turn.people[0].id === id.ma, mine);
  const home = await lab.as('c2', 'GET', '/api/dashboard');
  check('and his home page', home.myRequests.find((row) => row.id === waiting.approvalRequestId)?.turn.approverRole === 'department_manager', home.myRequests);
} finally {
  lab.close();
}
finish();
