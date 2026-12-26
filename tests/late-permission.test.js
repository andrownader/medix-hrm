/**
 * Lateness never waits for approval, and an approved permission is not lateness.
 *
 * The owner's instruction: «لما يسجل حضور متأخر مايستناش موافقة المدير، يتحسب
 * تأخير لو هو مش عامل إذن». So a late punch is recorded as late with no approval
 * request, the lateness reaches the payslip, and an approved permission for that
 * day cancels the lateness it was asked for.
 *
 * Run with: node tests/late-permission.test.js
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDatabase, run, get, setSetting } from '../src/db.js';
import { approvalReasons, computeMetrics, applyPermissionCover, permissionCoverForLate } from '../src/services/attendance.js';
import * as payrollModule from '../src/payroll.js';
import { computePayFromDays, dayPricing } from '../src/payroll.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const DB_FILE = process.env.TEST_DB_LATE || path.join(ROOT, 'data', 'test-late-permission.sqlite');

let passed = 0;
let failed = 0;
function check(name, condition, detail) {
  if (condition) {
    passed += 1;
    console.log(`  \x1b[32m✓\x1b[0m ${name}`);
  } else {
    failed += 1;
    console.log(`  \x1b[31m✗\x1b[0m ${name}${detail ? ` — ${JSON.stringify(detail)}` : ''}`);
  }
}

if (fs.existsSync(DB_FILE)) fs.rmSync(DB_FILE, { force: true });
const db = openDatabase(DB_FILE);
run(db, "INSERT INTO companies (id, name_ar, name_en, timezone, currency) VALUES (1, 'شركة', 'Co', 'Africa/Cairo', 'EGP')");
run(db, "INSERT INTO branches (id, company_id, code, name_ar, name_en) VALUES (1, 1, 'MAIN', 'الرئيسي', 'Main')");
run(db, "INSERT INTO departments (id, company_id, code, name_ar, name_en) VALUES (1, 1, 'ADMIN', 'الإدارة', 'Admin')");
run(db, "INSERT INTO shifts (id, company_id, code, name_ar, name_en, start_time, end_time, break_minutes, grace_minutes) VALUES (1, 1, 'A', 'شفت A', 'Shift A', '09:00', '17:00', 60, 10)");
run(db, `INSERT INTO employees (id, company_id, employee_code, first_name_ar, last_name_ar, first_name_en, last_name_en, email, branch_id, department_id, shift_id, hire_date, shift_rate)
         VALUES (1, 1, 'EMP-0001', 'أندرو', 'نادر', 'Androw', 'Nader', 'a@example.test', 1, 1, 1, '2026-01-01', 1000)`);

const shift = get(db, 'SELECT * FROM shifts WHERE id = 1');
// The real punch: shift A starts 09:00 with a 10-minute grace, he arrived 14:38.
const late = computeMetrics({
  shift,
  workDate: '2026-12-22',
  checkInAt: '2026-12-22T12:38:03.000Z',
  checkOutAt: null,
  timeZone: 'Africa/Cairo',
});
check('a 14:38 arrival on a 09:00 shift records lateness', late.lateMinutes === 328, late.lateMinutes);
check('and the day is marked late', late.status === 'late', late.status);

/* ---- 1. lateness no longer creates an approval request ---- */
setSetting(db, 'attendance.approval_mode', 'exceptions');
setSetting(db, 'attendance.approval_flags', ['early_departure', 'out_of_geofence', 'overtime']);
check(
  'with lateness removed from the flags, a late punch raises no approval reason',
  approvalReasons(db, { ...late, late_minutes: late.lateMinutes }).length === 0,
  approvalReasons(db, { ...late, late_minutes: late.lateMinutes }),
);
setSetting(db, 'attendance.approval_flags', ['late', 'early_departure', 'out_of_geofence', 'overtime']);
check(
  'and with lateness still flagged it would have (the old behaviour)',
  approvalReasons(db, { ...late, late_minutes: late.lateMinutes }).includes('late'),
  approvalReasons(db, { ...late, late_minutes: late.lateMinutes }),
);
setSetting(db, 'attendance.approval_flags', ['early_departure', 'out_of_geofence', 'overtime']);

/* ---- 2. the lateness reaches the payslip as a deduction ----
 *
 * Priced through the same two functions the payroll run calls: dayPricing reads
 * the day from the attendance record, computePayFromDays turns it into money.
 * There is no other pay formula left to test against.
 */
check(
  'only one pay formula is exported (no second copy to drift)',
  typeof payrollModule.computePayFromDays === 'function' && payrollModule.computePay === undefined,
  Object.keys(payrollModule).filter((key) => /^compute/i.test(key)),
);

const employee = get(db, 'SELECT * FROM employees WHERE id = 1');
run(
  db,
  `INSERT INTO attendance_records (id, employee_id, work_date, shift_id, status, late_minutes, check_in_at, check_out_at)
   VALUES (1, 1, '2026-12-22', 1, 'late', ?, '2026-12-22T12:38:03.000Z', '2026-12-22T17:05:00.000Z')`,
  [late.lateMinutes],
);
const priceDay = () =>
  computePayFromDays({
    payBasis: 'per_shift',
    pricing: dayPricing(db, employee, '2026-12-22', '2026-12-22'),
    monthlySalary: null,
  });
const noPermissionPay = priceDay();
run(db, "UPDATE attendance_records SET late_minutes = 0, status = 'present' WHERE id = 1");
const punctualPay = priceDay();
run(db, "UPDATE attendance_records SET late_minutes = ?, status = 'late' WHERE id = 1", [late.lateMinutes]);
check(
  'uncovered lateness is deducted from the pay',
  noPermissionPay.breakdown.latenessDeduction > 0 && noPermissionPay.net < punctualPay.net,
  { late: noPermissionPay.breakdown.latenessDeduction, net: noPermissionPay.net, punctual: punctualPay.net },
);

/* ---- 3. an approved permission cancels the lateness it covers ---- */
run(db, `INSERT INTO permission_requests (id, employee_id, kind, request_date, start_time, end_time, minutes, status)
         VALUES (1, 1, 'late_arrival', '2026-12-22', '09:00', '13:00', 240, 'approved')`);
const covered = applyPermissionCover(db, 1, '2026-12-22', late);
check('an approved 240-minute permission covers that much lateness', covered.covered === 240, covered.covered);
check('so 88 minutes of lateness remain', covered.metrics.lateMinutes === 88, covered.metrics.lateMinutes);
check('and the day is still late, just less', covered.metrics.status === 'late', covered.metrics.status);

run(db, `INSERT INTO permission_requests (id, employee_id, kind, request_date, start_time, end_time, minutes, status)
         VALUES (2, 1, 'late_arrival', '2026-12-22', '13:00', '15:00', 120, 'approved')`);
const fullyCovered = applyPermissionCover(db, 1, '2026-12-22', late);
check('a permission covering the whole lateness clears it', fullyCovered.metrics.lateMinutes === 0, fullyCovered.metrics);
check('and the day reads present, not late', fullyCovered.metrics.status === 'present', fullyCovered.metrics.status);
const coveredPay = priceDay();
check('so nothing is deducted for it', coveredPay.breakdown.latenessDeduction === 0 && coveredPay.net === punctualPay.net, {
  late: coveredPay.breakdown.latenessDeduction,
  net: coveredPay.net,
  punctual: punctualPay.net,
});

/* ---- 4. only approved permissions count, and only the covering kinds ---- */
run(db, "UPDATE permission_requests SET status = 'pending' WHERE id = 1");
run(db, "UPDATE permission_requests SET status = 'pending' WHERE id = 2");
check(
  'a pending permission covers nothing',
  permissionCoverForLate(db, 1, '2026-12-22', late.lateMinutes) === 0,
  permissionCoverForLate(db, 1, '2026-12-22', late.lateMinutes),
);
run(db, `INSERT INTO permission_requests (id, employee_id, kind, request_date, minutes, status)
         VALUES (3, 1, 'early_departure', '2026-12-22', 120, 'approved')`);
check(
  'an early-departure permission does not cancel morning lateness',
  permissionCoverForLate(db, 1, '2026-12-22', late.lateMinutes) === 0,
  permissionCoverForLate(db, 1, '2026-12-22', late.lateMinutes),
);

console.log('');
console.log(`Result: ${passed} passed, ${failed} failed`);
if (failed) process.exitCode = 1;
