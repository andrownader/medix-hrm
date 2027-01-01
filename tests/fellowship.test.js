/**
 * صندوق الزمالة: who may ask, who signs, what the person is told, how the cash is handed
 * over, and who never learns that a request exists. It is a gift: payroll never sees it.
 *
 * Run with: node tests/fellowship.test.js
 */
import { check, finish, startApp } from './helpers/app.js';
import { signInRoles } from './helpers/roles.js';
import { toDateString } from '../src/time.js';

const app = await startApp();
const { db } = app;
const one = (sql, ...params) => db.prepare(sql).get(...params);
// The smallest picture there is: one white pixel.
const PHOTO = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==';

try {
  const roles = await signInRoles(app);
  const { owner, super_admin: system, finance_manager: finance, accountant, hr_manager: hr, admin_manager: admin, department_manager: manager, employee, representative } = roles;
  const today = toDateString(new Date(), 'Africa/Cairo');
  const ask = (who, extra = {}) => who.post('/api/fellowship', { reason: 'marriage', amount: 5000, note: 'الفرح الشهر الجاي', ...extra });
  const read = async (id, who = accountant) => (await who.get(`/api/fellowship/${id}`)).body.request;
  const payTables = () => ['payroll_adjustments', 'loan_deductions', 'loans', 'deduction_requests', 'payroll_lines'].map((table) => one(`SELECT COUNT(*) AS n FROM ${table}`).n).join();
  const payBefore = payTables();
  const decide = (row, who, body = { decision: 'approve' }) => who.post(`/api/approvals/${row.approvalRequestId}/decide`, body);

  console.log('\nAsking');
  check('a reason from the four, and an amount, are needed', (await ask(employee, { reason: 'holiday' })).status === 400 && (await ask(employee, { amount: 0 })).status === 400 && (await ask(employee, { amount: '' })).status === 400);
  check('at most three photos, and real ones', (await ask(employee, { photos: [PHOTO, PHOTO, PHOTO, PHOTO] })).status === 400 && (await ask(employee, { photos: ['data:image/png;base64,aGVsbG8='] })).status === 400);
  check('and nothing was written by any of them', one('SELECT COUNT(*) AS n FROM fellowship_requests').n === 0);
  const sent = await ask(employee, { photos: [PHOTO, PHOTO] });
  const row = sent.body.request;
  check('the employee asks, with a reason, an amount, a note and photos', sent.status === 200 && row.status === 'pending' && row.photos.length === 2 && row.note === 'الفرح الشهر الجاي', sent.body);
  check('everybody may, a representative included', (await ask(representative, { reason: 'death', amount: 900 })).status === 200);
  const road = db.prepare('SELECT approver_role FROM approval_steps WHERE approval_request_id = ?').all(row.approvalRequestId);
  check('one signature: the accounts manager', road.length === 1 && road[0].approver_role === 'accountant', road);
  check('he is told, and it waits in his list', accountant.told().some((item) => item.type === 'approval_pending' && item.body_ar.includes('صندوق الزمالة')) && (await accountant.get('/api/approvals/inbox')).body.items.some((item) => item.id === row.approvalRequestId));
  check('the person is told it was sent, with a way to his page', employee.told().some((item) => item.type === 'request_sent' && item.link === '#/fellowship'));

  console.log('\nWho knows of it');
  const page = (await accountant.get(`/api/approvals/${row.approvalRequestId}`)).body;
  check('the accounts manager reads it whole and may change the amount', page.canDecide && page.detail.canAdjust && page.detail.amount === 5000 && page.detail.reason === 'marriage' && page.detail.photos.length === 2, page.detail);
  for (const [name, who] of Object.entries({ owner, finance, system })) {
    check(`${name} reads it`, (await who.get(`/api/fellowship/${row.id}`)).status === 200 && (await who.get(`/api/approvals/${row.approvalRequestId}`)).status === 200 && (await who.send('GET', page.detail.photos[0].url)).status === 200);
  }
  check('finance reads it and does not change it', (await finance.get(`/api/approvals/${row.approvalRequestId}`)).body.detail.canAdjust === false && (await finance.post(`/api/fellowship/${row.id}/amount`, { amount: 1 })).status === 403 && (await decide(row, finance)).status === 403);
  for (const [name, who] of Object.entries({ hr, admin, manager, representative })) {
    const never = async (url, method = 'get', body) => {
      const [real, invented] = [await who[method](url(row), body), await who[method](url({ id: 999999, approvalRequestId: 999999 }), body)];
      return real.status === 404 && JSON.stringify(real.body) === JSON.stringify(invented.body);
    };
    const hidden = [
      await never((item) => `/api/fellowship/${item.id}`),
      await never((item) => `/api/approvals/${item.approvalRequestId}`),
      await never((item) => `/api/approvals/${item.approvalRequestId}/steps`),
      await never((item) => `/api/approvals/${item.approvalRequestId}/decide`, 'post', { decision: 'approve' }),
      await never((item) => `/api/fellowship/${item.id}/pay`, 'post', {}),
      (await who.post('/api/approvals/bulk', { ids: [row.approvalRequestId], decision: 'approve' })).body.results[0].reason === 'not_found',
      (await who.send('GET', page.detail.photos[0].url)).status === 404,
      (await who.get('/api/fellowship')).status === 403,
      !(await who.get('/api/approvals')).body.items.some((item) => item.id === row.approvalRequestId),
      !(await who.get('/api/fellowship/mine')).body.items.some((item) => item.id === row.id),
    ];
    check(`${name}: it does not exist, by any address`, hidden.every(Boolean), hidden);
  }
  const gossip = [hr, admin, manager].flatMap((who) => who.told()).filter((item) => /صندوق|fund/i.test(`${item.title_ar} ${item.body_ar} ${item.body_en}`));
  check('and no notification of theirs mentions it', gossip.length === 0, gossip);

  console.log('\nSigning');
  check('the person does not change his own, nor sign it', (await employee.post(`/api/fellowship/${row.id}/amount`, { amount: 9000 })).status === 403 && (await decide(row, employee)).status === 403);
  const changed = await accountant.post(`/api/fellowship/${row.id}/amount`, { amount: 3000 });
  check('he changes the amount before he approves', changed.status === 200 && changed.body.request.approvedAmount === 3000 && changed.body.request.amount === 5000, changed.body);
  check('nothing is paid before the signature', (await accountant.post(`/api/fellowship/${row.id}/pay`, { paid_on: today })).status === 409);
  check('he approves', (await decide(row, accountant)).body.status === 'approved' && (await read(row.id)).approvedAmount === 3000);
  const answer = employee.told().at(-1);
  check('and the person is told both figures', answer.type === 'approval_approved' && answer.body_ar.includes('3000') && answer.body_ar.includes('5000') && answer.body_en.includes('5000'), answer);
  check('the amount is fixed afterwards', (await accountant.post(`/api/fellowship/${row.id}/amount`, { amount: 1 })).status === 409);

  const refusedRow = (await ask(employee, { reason: 'engagement', amount: 400 })).body.request;
  check('a refusal needs a reason', (await decide(refusedRow, accountant, { decision: 'reject' })).status === 400);
  await decide(refusedRow, accountant, { decision: 'reject', comment: 'الصندوق مفيهوش' });
  check('and the person reads it', (await read(refusedRow.id, employee)).decisionNote === 'الصندوق مفيهوش' && (await read(refusedRow.id, employee)).status === 'rejected');
  const cancelled = (await ask(employee, { amount: 50 })).body.request;
  check('he takes back one that was not answered', (await manager.post(`/api/fellowship/${cancelled.id}/cancel`)).status === 404 && (await employee.post(`/api/fellowship/${cancelled.id}/cancel`)).body.request.status === 'cancelled' && !(await accountant.get('/api/approvals/inbox')).body.items.some((item) => item.id === cancelled.approvalRequestId));
  check('and not one that was', (await employee.post(`/api/fellowship/${row.id}/cancel`)).status === 409);

  console.log('\nThe accounts manager asks for himself');
  const his = (await ask(accountant, { reason: 'newborn', amount: 1000 })).body.request;
  check('it goes to the system manager', one('SELECT approver_role FROM approval_steps WHERE approval_request_id = ?', his.approvalRequestId).approver_role === 'super_admin' && (await system.get('/api/approvals/inbox')).body.items.some((item) => item.id === his.approvalRequestId));
  check('he neither signs it nor changes it', (await decide(his, accountant)).status === 403 && (await accountant.post(`/api/fellowship/${his.id}/amount`, { amount: 2000 })).status === 403);
  await decide(his, system);
  check('nor pays himself', (await accountant.post(`/api/fellowship/${his.id}/pay`, { paid_on: today })).status === 403 && (await system.post(`/api/fellowship/${his.id}/pay`, { paid_on: today })).status === 200);
  const ofSystem = (await ask(system, { amount: 70 })).body.request;
  check('the system manager\'s own goes to accounts, and he does not sign it', one('SELECT approver_role FROM approval_steps WHERE approval_request_id = ?', ofSystem.approvalRequestId).approver_role === 'accountant' && (await decide(ofSystem, system)).status === 403);

  console.log('\nThe cash');
  check('the receipt comes after the money', (await accountant.send('GET', `/api/fellowship/${row.id}/receipt.pdf`)).status === 409);
  check('a day that has come, and not before the answer', (await accountant.post(`/api/fellowship/${row.id}/pay`, { paid_on: '2999-01-01' })).status === 400 && (await accountant.post(`/api/fellowship/${row.id}/pay`, { paid_on: '2020-01-01' })).status === 400 && (await accountant.post(`/api/fellowship/${row.id}/pay`, {})).status === 400);
  for (const [name, who] of Object.entries({ owner, finance })) check(`${name} does not pay it`, (await who.post(`/api/fellowship/${row.id}/pay`, { paid_on: today })).status === 403);
  check('the accounts manager does', (await accountant.post(`/api/fellowship/${row.id}/pay`, { paid_on: today })).status === 200);
  const done = await read(row.id);
  check('with the day and his name', done.paidOn === today && Boolean(done.paidByAr) && done.canPay === false, done);
  check('once only', (await accountant.post(`/api/fellowship/${row.id}/pay`, { paid_on: today })).status === 409);
  check('the person is told', employee.told().at(-1).type === 'fellowship_paid' && employee.told().at(-1).body_ar.includes('3000'));
  const receipt = await accountant.send('GET', `/api/fellowship/${row.id}/receipt.pdf`);
  const bytes = Buffer.from(await receipt.arrayBuffer());
  check('and the receipt is a PDF of one page', receipt.status === 200 && bytes.subarray(0, 5).toString() === '%PDF-' && /\/Count 1\b/.test(bytes.toString('latin1')));
  check('every step is in the log', ['fellowship.request', 'fellowship.adjust', 'fellowship.pay', 'fellowship.cancel'].every((action) => one('SELECT COUNT(*) AS n FROM audit_logs WHERE action = ?', action).n > 0));

  console.log('\nTogether with the rest');
  const two = [(await ask(employee, { amount: 10 })).body.request, (await ask(manager, { amount: 20 })).body.request];
  const bulk = await accountant.post('/api/approvals/bulk', { type: 'fellowship', decision: 'approve' });
  check('the bulk action signs them, each for the amount asked', bulk.status === 200 && two.every((item) => bulk.body.results.some((result) => result.id === item.approvalRequestId && result.ok)) && (await read(two[1].id)).approvedAmount === 20, bulk.body);
  db.prepare('UPDATE users SET is_active = 0 WHERE id = ?').run(accountant.userId);
  db.prepare('UPDATE users SET is_active = 0 WHERE id = ?').run(finance.userId);
  const alone = (await ask(employee, { amount: 30 })).body.request;
  const standIn = (await system.get(`/api/approvals/${alone.approvalRequestId}`)).body;
  check('with nobody in the seat it waits on the system manager, in that place', standIn.canDecide && standIn.signsForOther && (await system.get('/api/approvals/inbox')).body.items.some((item) => item.id === alone.approvalRequestId), standIn);
  check('who may change it and pay it too', (await system.post(`/api/fellowship/${alone.id}/amount`, { amount: 25 })).status === 200 && (await decide(alone, system)).status === 200 && (await system.post(`/api/fellowship/${alone.id}/pay`, { paid_on: today })).status === 200);
  check('and nothing of it all reached payroll', payTables() === payBefore, [payBefore, payTables()]);
} finally {
  app.close();
}

finish();
