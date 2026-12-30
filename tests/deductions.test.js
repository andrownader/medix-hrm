/**
 * A deduction: asked for by whoever manages the person, decided by the owner or the
 * system manager in his place, taken in that month's payroll, and read by each person
 * with what he may see. Whoever asks for a shift never learns its price.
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
} finally {
  app.close();
}

finish();
