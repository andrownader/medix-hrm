/**
 * Leaving early without a permit costs the time missed three times over, like coming
 * late. What a manager decides about the record does not change the money.
 *
 * Run with: node tests/early-departure.test.js
 */
import { check, finish, startApp } from './helpers/app.js';
import { dayPricing, setShiftRate, shiftLengthHours } from '../src/payroll.js';

const app = await startApp();
const { db } = app;

try {
  const employee = db.prepare("SELECT * FROM employees WHERE pay_basis = 'per_shift' ORDER BY id LIMIT 1").get();
  const shift = db.prepare('SELECT * FROM shifts WHERE id = (SELECT shift_id FROM employee_shifts WHERE employee_id = ? LIMIT 1)').get(employee.id);
  const hours = shiftLengthHours(shift);
  setShiftRate(db, employee.id, shift.id, hours * 100);
  db.prepare('DELETE FROM permission_requests WHERE employee_id = ?').run(employee.id);

  const month = (status, early, late) => {
    db.prepare('DELETE FROM attendance_records WHERE employee_id = ?').run(employee.id);
    db.prepare(
      `INSERT INTO attendance_records (employee_id, work_date, shift_id, status, check_in_at, check_out_at, early_departure_minutes, late_minutes, approval_status)
       VALUES (?, '2026-12-08', ?, 'early_departure', '2026-12-08T07:00:00.000Z', '2026-12-08T13:00:00.000Z', ?, ?, ?)`,
    ).run(employee.id, shift.id, early, late, status);
    return dayPricing(db, employee, '2026-12-01', '2026-12-31').shiftBreakdown[0];
  };

  check('113 minutes at 100 an hour, three times over, cost 565', month('pending', 113, 0).earlyDeduction === 565, month('pending', 113, 0));
  check('approved or refused, the same', ['approved', 'rejected'].every((status) => month(status, 113, 0).earlyDeduction === 565));
  db.prepare(
    `INSERT INTO permission_requests (employee_id, kind, request_date, minutes, status) VALUES (?, 'early_departure', '2026-12-08', 120, 'approved')`,
  ).run(employee.id);
  check('an approved permission to leave early costs nothing', month('approved', 113, 0).earlyDeduction === 0);
  db.prepare('DELETE FROM permission_requests WHERE employee_id = ?').run(employee.id);
  const both = month('approved', 60, 60);
  check('an hour late and an hour early cost three hours each', both.earlyDeduction === 300 && both.latenessDeduction === 300, both);
} finally {
  app.close();
}

finish();
