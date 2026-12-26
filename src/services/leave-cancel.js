import { all, get, run, transaction, companyTimezone } from '../db.js';
import { badRequest, notFound } from '../http.js';
import { eachDate, toDateString } from '../time.js';

/**
 * Cancelling a leave request.
 *
 * The defect this guards: an approved leave has already taken its days off the
 * balance. Cancelling it used to only change the status, so the days stayed
 * spent and the employee silently lost them. Everything an approval did is
 * undone here, in one transaction: the per-shift balance, the older
 * employee-level balance, and the leave days the approval wrote onto the
 * attendance calendar.
 *
 * Days that are already behind us are left on the calendar: the person was
 * recorded as absent from work on those dates, and quietly deleting that history
 * would be worse than a stale row HR can see and correct.
 */
export function cancelLeave(db, { leaveId, user, ip }) {
  const leave = get(db, 'SELECT * FROM leave_requests WHERE id = ?', [Number(leaveId)]);
  if (!leave) throw notFound('Leave request not found');
  if (!['pending', 'approved'].includes(leave.status)) {
    throw badRequest('This request cannot be cancelled');
  }

  return transaction(db, () => {
    const wasApproved = leave.status === 'approved';
    const now = new Date().toISOString();
    run(db, "UPDATE leave_requests SET status = 'cancelled', decided_at = ? WHERE id = ?", [now, leave.id]);
    if (leave.approval_request_id) {
      run(db, "UPDATE approval_requests SET status = 'cancelled', decided_at = ? WHERE id = ?", [
        now,
        leave.approval_request_id,
      ]);
    }

    let returned = [];
    let clearedDays = [];
    if (wasApproved) {
      const leaveType = get(db, 'SELECT * FROM leave_types WHERE id = ?', [leave.leave_type_id]);
      const year = Number(String(leave.start_date).slice(0, 4));
      if (leaveType?.deducts_balance) {
        // The same shares the approval deducted, shift by shift.
        const covered = all(
          db,
          'SELECT shift_id, days FROM leave_request_shifts WHERE leave_request_id = ?',
          [leave.id],
        );
        const rows = covered.length ? covered : [{ shift_id: null, days: leave.days }];
        for (const row of rows) {
          const balance = get(
            db,
            `SELECT * FROM leave_balances
             WHERE employee_id = ? AND leave_type_id = ? AND year = ? AND shift_id IS ?`,
            [leave.employee_id, leave.leave_type_id, year, row.shift_id],
          );
          if (!balance) continue;
          // Never let a refund push the used days below zero.
          const next = Math.max(0, Number(balance.used_days) - Number(row.days));
          run(db, 'UPDATE leave_balances SET used_days = ? WHERE id = ?', [next, balance.id]);
          returned.push({ shiftId: row.shift_id, days: Number(row.days) });
        }
        if (leaveType.key === 'regular') {
          run(db, 'UPDATE employees SET annual_leave_balance = annual_leave_balance + ? WHERE id = ?', [
            leave.days,
            leave.employee_id,
          ]);
        }
        if (leaveType.key === 'sick') {
          run(db, 'UPDATE employees SET sick_leave_balance = sick_leave_balance + ? WHERE id = ?', [
            leave.days,
            leave.employee_id,
          ]);
        }
      }

      // Take back the leave days the approval wrote onto the calendar, from today
      // on. Past days stay: they are a record that the person was away.
      const tz = companyTimezone(db);
      const today = toDateString(new Date(), tz);
      for (const date of eachDate(leave.start_date, leave.end_date)) {
        if (date < today) continue;
        const removed = run(
          db,
          `DELETE FROM attendance_records
           WHERE employee_id = ? AND work_date = ? AND status = 'on_leave' AND notes = ?`,
          [leave.employee_id, date, `leave_request:${leave.id}`],
        );
        if (removed.changes > 0) clearedDays.push(date);
      }
    }

    run(
      db,
      `INSERT INTO audit_logs (company_id, actor_user_id, action, entity_type, entity_id, after_json, ip)
       VALUES (?, ?, 'leave.cancel', 'leave_request', ?, ?, ?)`,
      [
        user.companyId,
        user.id,
        String(leave.id),
        JSON.stringify({
          employeeId: leave.employee_id,
          days: leave.days,
          wasApproved,
          daysReturned: returned,
          calendarDaysCleared: clearedDays.length,
        }),
        ip || null,
      ],
    );

    return { ok: true, status: 'cancelled', daysReturned: returned, calendarDaysCleared: clearedDays.length };
  });
}
