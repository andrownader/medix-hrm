/**
 * A deduction: asked for by whoever manages the person, decided by the owner or the
 * system manager in his place, taken in that month's payroll, and read by each person
 * with what he may see. Whoever asks for a shift never learns its price. Finance makes
 * its own on anybody, and that one counts at once.
 *
 * Run with: node tests/deductions.test.js
 */
import { check, finish, startApp } from './helpers/app.js';
import { signInRoles } from './helpers/roles.js';
import { setShiftRate } from '../src/payroll.js';

const app = await startApp();
const { db } = app;
const YEAR = 2027;
const MONTH = 3;

try {
  const roles = await signInRoles(app);
  const { owner, super_admin: system, admin_manager: admin, hr_manager: hr, finance_manager: finance, accountant, department_manager: manager, employee } = roles;
  const target = employee.employeeId;
  const shift = db.prepare('SELECT shift_id FROM employee_shifts WHERE employee_id = ? ORDER BY is_primary DESC LIMIT 1').get(target).shift_id;
  setShiftRate(db, target, shift, 700);
  db.prepare("UPDATE employees SET pay_basis = 'per_shift' WHERE id = ?").run(target);
  db.prepare('UPDATE employees SET bank_account = 152007000001 WHERE id = ?').run(target);
  const ask = (who, extra) => who.post('/api/deductions', { employee_id: target, kind: 'shift', reason_ar: 'غياب من غير إذن', year: YEAR, month: MONTH, ...extra });
  const list = async (who, query = `?year=${YEAR}&month=${MONTH}`) => (await who.get(`/api/deductions${query}`)).body;
  const stored = (id) => db.prepare('SELECT * FROM deduction_requests WHERE id = ?').get(id);

  console.log('\nAsking');
  const page = await list(manager);
  check('a manager picks from his own people', page.canRequest && page.people.some((person) => person.id === target) && page.people.every((person) => person.id !== manager.employeeId));
  const full = await ask(manager);
  check('he asks for a shift', full.status === 200, full.body);
  check('and is not told what it is worth', full.body.deduction.amount === null && !JSON.stringify(full.body).includes('700'), full.body);
  const half = await ask(manager, { kind: 'half_shift' });
  check('the system keeps the price: the employee\'s own', stored(full.body.deduction.id).amount === 700 && stored(half.body.deduction.id).amount === 350);
  const fixed = await ask(manager, { kind: 'fixed', amount: 120, reason_ar: 'تلف عهدة' });
  check('a fixed amount he typed is his to read', fixed.body.deduction.amount === 120, fixed.body);
  check('somebody he does not manage is refused', (await ask(manager, { employee_id: finance.employeeId })).status === 403);
  check('and so is he himself', (await ask(manager, { employee_id: manager.employeeId })).status === 403);
  for (const [name, who] of Object.entries({ owner, hr, finance, accountant, employee })) check(`${name} does not ask for one`, (await ask(who)).status === 403);
  check('the administrative manager asks for a manager', (await ask(admin, { employee_id: manager.employeeId })).status === 200);
  check('and not for the manager\'s team', (await ask(admin)).status === 403);
  check('a reason is needed', (await ask(manager, { reason_ar: 'لا' })).status === 400);

  console.log('\nWho reads what');
  const his = await list(manager);
  check('the manager reads what he asked for, without the money of a shift', his.items.length === 3 && his.items.map((row) => row.amount).join() === '120,,', his.items.map((row) => row.amount));
  check('and decides nothing', his.canApprove === false && his.items.every((row) => !row.canDecide));
  const hrList = await list(hr);
  check('HR reads every one, with the reason and the kind', hrList.items.length === 4 && hrList.items.every((row) => row.reasonAr && row.kind));
  check('and no money at all, a fixed amount included', hrList.items.every((row) => row.amount === null) && hrList.showsMoney === false, hrList.items);
  check('the owner reads the amounts', (await list(owner)).items.filter((row) => row.amount > 0).length === 4);
  check('finance reads them and decides nothing', (await list(finance)).items.some((row) => row.amount === 700) && (await list(finance)).canApprove === false);
  check('an employee has no list', (await employee.get('/api/deductions')).status === 403);
  check('nor the accountant', (await accountant.get('/api/deductions')).status === 403);
  const words = [...hr.told(), ...owner.told()].filter((row) => row.type === 'deduction');
  check('HR and the owner are told of each', hr.told().filter((row) => row.type === 'deduction').length === 4 && owner.told().filter((row) => row.type === 'deduction').length === 4);
  check('with the kind and the reason, never the amount', words.every((row) => row.body_ar.includes('السبب')) && !JSON.stringify(words).match(/700|350|120/), words[0]);

  console.log('\nDeciding');
  for (const [name, who] of Object.entries({ manager, admin, hr, finance, accountant, employee })) {
    check(`${name} cannot approve`, (await who.post(`/api/deductions/${full.body.deduction.id}/approve`)).status === 403);
  }
  setShiftRate(db, target, shift, 800);
  check('the owner approves', (await owner.post(`/api/deductions/${full.body.deduction.id}/approve`)).status === 200);
  check('at the price of that day', stored(full.body.deduction.id).amount === 800);
  check('the system manager approves in his place', (await system.post(`/api/deductions/${half.body.deduction.id}/approve`)).status === 200);
  const seen = await list(owner);
  const rowOf = (id) => seen.items.find((row) => row.id === id);
  check('and each says who decided', rowOf(full.body.deduction.id).standIn === false && rowOf(half.body.deduction.id).standIn === true && Boolean(rowOf(half.body.deduction.id).decidedByAr));
  check('a decided one is not decided again', (await owner.post(`/api/deductions/${full.body.deduction.id}/reject`)).status === 409);
  check('refusing needs a reason', (await owner.post(`/api/deductions/${fixed.body.deduction.id}/reject`)).status === 400 && stored(fixed.body.deduction.id).status === 'pending');
  await owner.post(`/api/deductions/${fixed.body.deduction.id}/reject`, { note: 'العهدة اتصلحت' });
  check('a refusal keeps its reason', stored(fixed.body.deduction.id).decision_note === 'العهدة اتصلحت');
  const answers = manager.told().filter((row) => row.type === 'deduction');
  check('the manager is told each decision, still without the price', answers.length === 3 && answers[2].body_ar.includes('العهدة اتصلحت') && !JSON.stringify(answers).match(/800|400/), answers);
  check('and that the system manager stood in', answers[1].body_ar.includes('مدير النظام بدل صاحب العمل'), answers[1]);
  check('the employee is told of what was approved only', employee.told().filter((row) => row.type === 'deduction').length === 2);
  const own = await system.post('/api/deductions', { employee_id: system.employeeId, kind: 'fixed', amount: 5, reason_ar: 'تجربة على نفسه', year: YEAR, month: MONTH });
  check('nobody asks for one on himself', own.status === 403);
  const heardBefore = hr.told().length;
  const onHr = await ask(admin, { employee_id: hr.employeeId, kind: 'fixed', amount: 60 });
  check('one asked for on the HR manager himself is not announced to him before it is decided', onHr.status === 200 && hr.told().length === heardBefore);

  console.log('\nIn the month');
  const run = (await finance.post('/api/payroll/runs', { year: YEAR, month: MONTH })).body.run;
  const lineOf = async (id) => (await finance.get(`/api/payroll/runs/${id}`)).body.lines.find((row) => row.employeeId === target);
  check('the two approved ones are on the line', (await lineOf(run.id)).deductionAmount === 1200, (await lineOf(run.id)).deductionAmount);
  const late = await ask(manager, { kind: 'fixed', amount: 90, reason_ar: 'بعد تجهيز الكشف' });
  await finance.post(`/api/payroll/runs/${run.id}/submit`);
  const refreshed = await owner.post(`/api/deductions/${late.body.deduction.id}/approve`);
  check('one approved while the month is a draft lands on it at once', refreshed.body.refreshedDraftRun === true && (await lineOf(run.id)).deductionAmount === 1290);
  check('and the month the owner is reading stays with him', (await owner.get(`/api/payroll/runs/${run.id}`)).body.run.turn === 'owner');
  await owner.post(`/api/payroll/runs/${run.id}/approve`);
  check('an approved month takes no more', (await ask(manager)).status === 409);
  const slip = (await employee.get('/api/payroll/my-payslips')).body.items.find((row) => row.periodYear === YEAR);
  const lines = slip.deductions.filter((row) => row.key.startsWith('deduction-'));
  check('the employee reads every amount and reason on his own payslip', lines.map((row) => row.amount).sort((a, b) => a - b).join() === '90,400,800' && lines.every((row) => row.reasonAr), lines);

  console.log('\nThe price of a shift');
  const april = { month: 4 };
  const price = async (extra = {}) => stored((await ask(manager, { ...april, ...extra })).body.deduction.id).amount;
  const second = db.prepare('SELECT id FROM shifts WHERE id NOT IN (SELECT shift_id FROM employee_shifts WHERE employee_id = ?) LIMIT 1').get(target).id;
  check('a shift he does not work is refused', (await ask(manager, { ...april, shift_id: second })).status === 400);
  db.prepare('INSERT INTO employee_shifts (employee_id, shift_id, is_primary) VALUES (?, ?, 0)').run(target, second);
  setShiftRate(db, target, second, 950);
  check('with several shifts, the one chosen is the one priced', (await price({ shift_id: second })) === 950 && (await price({ shift_id: shift })) === 800);
  check('and the list offers his shifts by name, without prices', (await list(manager)).people.find((person) => person.id === target).shifts.length === 2 && !JSON.stringify((await list(manager)).people).includes('950'));
  db.prepare('DELETE FROM employee_shift_rates WHERE employee_id = ?').run(target);
  db.prepare("UPDATE employees SET shift_rate = NULL, pay_basis = 'monthly', monthly_salary = 9000 WHERE id = ?").run(target);
  check('somebody on a salary loses a day of it', (await price()) === 300);
  db.prepare("UPDATE employees SET pay_basis = 'hourly', hourly_rate = 50, shift_id = ? WHERE id = ?").run(shift, target);
  db.prepare("UPDATE shifts SET start_time = '09:00', end_time = '16:00' WHERE id = ?").run(shift);
  check('somebody paid by the hour loses the hours of his shift', (await price()) === 350);
  db.prepare("UPDATE employees SET pay_basis = 'per_shift' WHERE id = ?").run(target);
  const unpriced = await ask(manager, april);
  check('nobody with no price at all is deducted by the shift', unpriced.status === 400 && !/\d{3}/.test(unpriced.body.error.message), unpriced.body);

  console.log('\nNote 6: finance makes its own, on anybody');
  const may = { month: 5 };
  const make = (who, extra) => who.post('/api/deductions/direct', { employee_id: target, kind: 'fixed', amount: 250, reason_ar: 'تلف جهاز', year: YEAR, month: may.month, ...extra });
  const offer = await list(finance);
  const offered = (person) => offer.people.some((row) => row.id === person.employeeId);
  check('finance picks from everybody, managers included, but himself and the owner', offer.direct === true && offer.canRequest && [employee, manager, admin, hr, accountant, system].every(offered) && !offered(finance) && !offered(owner));
  for (const [name, who] of Object.entries({ owner, hr, manager, admin })) {
    const no = await make(who);
    check(`${name} does not, and the answer says who does`, no.status === 403 && no.body.error.message.includes('المدير المالي'), no.body);
  }
  // The page itself is closed to these two.
  check('nor accounts, nor an employee', (await make(accountant)).status === 403 && (await make(employee)).status === 403);
  check('not on himself', (await make(finance, { employee_id: finance.employeeId })).status === 403);
  check('not on the owner', (await make(finance, { employee_id: owner.employeeId })).status === 403);
  const gone = db.prepare('SELECT id FROM employees WHERE id NOT IN (SELECT employee_id FROM users WHERE employee_id IS NOT NULL) ORDER BY id LIMIT 1').get().id;
  db.prepare("UPDATE employees SET archived_at = '2026-01-01' WHERE id = ?").run(gone);
  check('not on somebody who left', (await make(finance, { employee_id: gone })).status === 403);
  check('a reason is needed', (await make(finance, { reason_ar: '' })).status === 400);

  db.prepare("UPDATE employees SET pay_basis = 'monthly', monthly_salary = 9000 WHERE id IN (?, ?)").run(target, manager.employeeId);
  const mayRun = (await finance.post('/api/payroll/runs', { year: YEAR, month: may.month })).body.run;
  const mayLine = async (id = target) => (await finance.get(`/api/payroll/runs/${mayRun.id}`)).body.lines.find((row) => row.employeeId === id);
  const withOwner = () => db.prepare("UPDATE payroll_runs SET submitted_at = '2027-05-30T00:00:00.000Z' WHERE id = ?").run(mayRun.id);
  const turn = async () => (await finance.get(`/api/payroll/runs/${mayRun.id}`)).body.run.turn;
  withOwner();
  const counts = Object.fromEntries(Object.entries({ owner, hr, employee, manager }).map(([name, who]) => [name, who.told().length]));
  const own1 = await make(finance);
  const id1 = own1.body.deduction.id;
  check('it counts at once: approved, with its line in the pay', own1.status === 200 && stored(id1).status === 'approved' && stored(id1).direct === 1 && db.prepare('SELECT amount FROM payroll_adjustments WHERE id = ?').get(stored(id1).adjustment_id).amount === 250, own1.body);
  check('the month being prepared has it, and comes back from the owner', (await mayLine()).deductionAmount === 250 && (await turn()) === 'finance');
  const fresh = (name, who) => who.told().slice(counts[name]).filter((row) => row.type === 'deduction');
  check('the owner is told, with the amount', fresh('owner', owner).length === 1 && fresh('owner', owner)[0].body_ar.includes('250 جنيه'), fresh('owner', owner));
  check('HR is told, without it', fresh('hr', hr).length === 1 && fresh('hr', hr)[0].body_ar.includes('تلف جهاز') && !JSON.stringify(fresh('hr', hr)).includes('250'), fresh('hr', hr));
  check('and so is the person, with the reason', fresh('employee', employee).length === 1 && fresh('employee', employee)[0].body_ar.includes('تلف جهاز') && fresh('employee', employee)[0].body_ar.includes('250 جنيه'), fresh('employee', employee));
  const onPage = (await list(owner, `?year=${YEAR}&month=${may.month}`)).items.find((row) => row.id === id1);
  check('the page marks it as made by finance, and nobody has to decide it', onPage.direct === true && onPage.directBy === 'finance_manager' && onPage.canDecide === false && onPage.canTakeBack === false, onPage);
  check('HR reads it without the money', (await list(hr, `?year=${YEAR}&month=${may.month}`)).items.find((row) => row.id === id1).amount === null);
  const onManager = await make(finance, { employee_id: manager.employeeId, kind: 'shift' });
  check('on a manager too, by the shift at his own price', onManager.status === 200 && onManager.body.deduction.amount > 0 && (await mayLine(manager.employeeId)).deductionAmount === onManager.body.deduction.amount, onManager.body);
  await finance.post('/api/penalties', { name_ar: 'جزاء له حد', kind: 'shift', max_amount: 120 });
  const ceiling = db.prepare('SELECT MAX(id) AS id FROM penalty_catalogue').get().id;
  const capped = await make(finance, { penalty_id: ceiling });
  check('a penalty from the list is held to its ceiling', capped.body.deduction.amount === 120, capped.body);
  const bySystem = await make(system, { amount: 10 });
  check('the system manager does it in their place, under his own name', bySystem.status === 200 && bySystem.body.deduction.directBy === 'super_admin' && owner.told().at(-1).title_ar.startsWith('مدير النظام'), owner.told().at(-1));

  const back = (id, body = { reason: 'اتصلح' }, who = finance) => who.post(`/api/deductions/${id}/take-back`, body);
  withOwner();
  check('taking it back needs a reason', (await back(id1, {})).status === 400);
  for (const [name, who] of Object.entries({ owner, hr, manager, employee })) check(`${name} does not take it back`, (await back(id1, undefined, who)).status === 403);
  const waitingOne = (await ask(manager, { month: 6, kind: 'fixed', amount: 5 })).body.deduction.id;
  check("nor does finance a manager's request", (await back(waitingOne)).status === 409 && stored(waitingOne).status === 'pending');
  await owner.post(`/api/deductions/${waitingOne}/approve`);
  check('nor one the owner approved', (await back(waitingOne)).status === 409 && stored(waitingOne).status === 'approved' && stored(waitingOne).adjustment_id > 0);
  const returned = await back(id1);
  check('finance does, while the month is open: its line goes and the row says why', returned.status === 200 && returned.body.deduction.takenBack === true && stored(id1).decision_note === 'اتصلح' && stored(id1).adjustment_id === null && (await mayLine()).deductionAmount === 130, (await mayLine()).deductionAmount);
  check('the month is priced again and back with finance', (await turn()) === 'finance');
  check('the person, the owner and HR are told', employee.told().at(-1).body_ar.includes('اتصلح') && owner.told().at(-1).body_ar.includes('اتصلح') && hr.told().at(-1).body_ar.includes('اتصلح') && !/\d+ جنيه/.test(hr.told().at(-1).body_ar));
  check('once only', (await back(id1)).status === 409);
  check('both are in the log', ['deduction.direct', 'deduction.take_back'].every((action) => db.prepare('SELECT COUNT(*) AS n FROM audit_logs WHERE action = ?').get(action).n > 0));
  db.prepare("UPDATE payroll_runs SET status = 'approved' WHERE id = ?").run(mayRun.id);
  check('after the month is approved it stays, and no new one is made', (await back(capped.body.deduction.id)).status === 409 && (await make(finance)).status === 409 && (await list(finance, `?year=${YEAR}&month=${may.month}`)).items.every((row) => !row.canTakeBack));
  check('a manager still goes through the owner', (await ask(manager, { month: 7, kind: 'fixed', amount: 9 })).body.deduction.status === 'pending');
} finally {
  app.close();
}

finish();
