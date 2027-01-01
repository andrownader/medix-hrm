/**
 * A request never freezes on somebody who cannot answer: a substitute with no
 * account is passed over when the request is sent, and one who loses his account
 * later is signed for by the system manager.
 *
 * Run with: node tests/stuck-step.test.js
 */
import { check, finish } from './helpers/app.js';
import { startLab, TODAY } from './helpers/lab.js';
import { addDays } from '../src/time.js';

const lab = await startLab();
try {
  const { items } = await lab.as('c1', 'GET', '/api/leaves/substitutes');
  const mute = items.find((person) => person.id === lab.id.mute);
  check('the list marks a colleague who has no account', mute?.hasAccount === false, items);
  check('and puts him after the ones who can answer', items.at(-1).id === lab.id.mute, items.map((person) => person.nameEn));

  const passed = await lab.leave('c1', addDays(TODAY, 30), { sub: 'mute' });
  check('the request is sent all the same', passed.status === 200, passed);
  const steps = await lab.steps('c1', passed.approvalRequestId);
  check('his step is passed over, and says why', steps[0].state === 'skipped' && steps[0].comment.includes('حساب دخول'), steps[0]);
  check('it stands on the manager', steps[1].state === 'now' && (await lab.whoHas(passed.approvalRequestId)) === 'ma', steps);

  const stuck = await lab.leave('c1', addDays(TODAY, 40), { sub: 'c2' });
  check('a colleague with an account has his step', (await lab.whoHas(stuck.approvalRequestId)) === 'c2');
  lab.db.prepare('UPDATE users SET is_active = 0 WHERE id = ?').run(lab.userId.c2);
  check('his account is closed: the step waits on the system manager', (await lab.whoHas(stuck.approvalRequestId)) === 'sys');
  check('a manager still cannot take it', (await lab.decide('ma', stuck.approvalRequestId)).status === 403);
  await lab.decide('sys', stuck.approvalRequestId);
  const after = await lab.steps('c1', stuck.approvalRequestId);
  check('the system manager signs in his place, by name', after[0].standIn && after[0].inPlaceOf.id === lab.id.c2 && after[0].decidedBy.id === lab.id.sys, after[0]);
  check('and the request goes on to the manager', after[1].state === 'now');
} finally {
  lab.close();
}
finish();
