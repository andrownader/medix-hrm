import { get, run, transaction, companyTimezone } from '../db.js';
import { badRequest, notFound } from '../http.js';
import { eachDate, toDateString } from '../time.js';
import { closeApproval, tellWaitingSigners } from './approvals.js';
import { fillFreePlaces, returnLeaveDays } from './leave-days.js';
import { notifyEmployee } from './notify.js';

/**
 * Cancelling a leave request.
 *
 * Everything an approval did is undone here, in one transaction: the days it took
 * off the balance, what each day was charged to, and the leave days it wrote onto
 * the attendance calendar.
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
    const own = Number(leave.employee_id) === Number(user.employeeId);
    const now = new Date().toISOString();
    run(db, "UPDATE leave_requests SET status = 'cancelled', decided_at = ? WHERE id = ?", [now, leave.id]);
    closeApproval(db, leave.approval_request_id, {
      user,
      status: 'cancelled',
      comment: own ? 'لغاه صاحب الطلب' : 'الطلب اتلغى',
    });

    const returned = wasApproved ? returnLeaveDays(db, leave) : [];
    fillFreePlaces(db, leave);

    // Take back the leave days the approval wrote onto the calendar, from today
    // on. Past days stay: they are a record that the person was away.
    const today = toDateString(new Date(), companyTimezone(db));
    let cleared = 0;
    for (const date of wasApproved ? eachDate(leave.start_date, leave.end_date) : []) {
      if (date < today) continue;
      cleared += run(
        db,
        `DELETE FROM attendance_records
         WHERE employee_id = ? AND work_date = ? AND status = 'on_leave' AND notes = ?`,
        [leave.employee_id, date, `leave_request:${leave.id}`],
      ).changes;
    }
    // A manager who is back answers for his people again.
    if (wasApproved && leave.start_date <= today && today <= leave.end_date) tellWaitingSigners(db);
    if (!own) {
      notifyEmployee(db, leave.employee_id, {
        type: 'leave_cancelled',
        titleAr: 'إجازتك اتلغت',
        titleEn: 'Your leave was cancelled',
        bodyAr: `${leave.start_date} — ${leave.end_date}`,
        bodyEn: `${leave.start_date} — ${leave.end_date}`,
        link: '#/leaves',
      });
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
          calendarDaysCleared: cleared,
        }),
        ip || null,
      ],
    );

    return { ok: true, status: 'cancelled', daysReturned: returned, calendarDaysCleared: cleared };
  });
}
