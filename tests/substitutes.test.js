/**
 * Who may be named the substitute, and what happens when there is nobody. Points
 * 15, 16 and 18. The list on the screen and the check on sending are one answer.
 *
 * Run with: node tests/substitutes.test.js
 */
import { check, finish } from './helpers/app.js';
import { startLab, TODAY } from './helpers/lab.js';
import { addDays } from '../src/time.js';

const lab = await startLab();
const { db, id, shift } = lab;
const key = (employeeId) => Object.keys(id).find((name) => id[name] === employeeId);
const list = async (who, shifts = '') => {
  const answer = await lab.as(who, 'GET', `/api/leaves/substitutes?shift_ids=${[...shifts].map((code) => shift[code]).join()}`);
  return { ...answer, names: answer.items.map((person) => key(person.id)).sort().join() };
};
let day = addDays(TODAY, 20);
const next = () => (day = addDays(day, 3));

try {
  check('15: the same department, branch and shift, himself and his manager left out', (await list('c1')).names === 'both,c2,mute', (await list('c1')).names);
  check('somebody on two shifts counts in each', (await list('c3')).names === 'both', (await list('c3')).names);
  for (const [who, name] of [['far', 'another branch'], ['c3', 'another shift'], ['k1', 'another department'], ['c1', 'himself'], ['ma', 'his own manager']]) {
    const sent = await lab.leave('c1', next(), { sub: who });
    check(`${name} is refused`, sent.status === 400 && sent.error.details.field === 'substitute_employee_id', sent);
  }
  check('leaving it empty is refused while there is somebody', (await lab.leave('c1', next())).status === 400);
  const both = await list('both', 'AB');
  check('a leave of two shifts: who works either of them', both.names === 'c1,c2,c3,mute', both.names);
  check('and whoever covers only part of it is marked', both.items.every((person) => person.partly), both.items);
  check('a leave of one of his shifts: that shift only', (await list('both', 'B')).names === 'c3', (await list('both', 'B')).names);

  db.prepare("UPDATE employees SET employment_status = 'terminated' WHERE id = ?").run(id.c2);
  check('somebody who left is not offered', !(await list('c1')).names.includes('c2'));

  const alone = await list('far');
  check('16: nobody there: an empty list', alone.items.length === 0 && alone.kind === 'employee', alone);
  const sent = await lab.leave('far', next());
  check('16: and the request goes straight to the manager', (await lab.road(sent.approvalRequestId)) === 'department_manager>owner' && (await lab.whoHas(sent.approvalRequestId)) === 'ma', sent);
  check('naming somebody who is not on the list is still refused', (await lab.leave('far', next(), { sub: 'c1' })).status === 400);

  check('18: a PCR manager is offered the other PCR managers', (await list('p1')).names === 'p2,p3' && (await list('p1')).kind === 'team_manager', await list('p1'));
  check('17: another manager names nobody', (await list('ma')).items.length === 0 && (await list('ma')).kind === 'manager');

  // The manager signs the next step: named as the substitute he would agree with himself.
  const pcr = await list('q1');
  check('a PCR employee is not offered his manager either', pcr.names === 'q2', pcr.names);
  check('and naming him is refused', (await lab.leave('q1', next(), { sub: 'p1' })).status === 400);
} finally {
  lab.close();
}
finish();
