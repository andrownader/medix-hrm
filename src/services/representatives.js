/**
 * The representative (مندوب): somebody who works outside the lab. He signs in, asks
 * for a loan and for the fund, and sees his payslip. He has no attendance, no leave
 * and no permits, so he is never absent, and nothing of the kind is opened for him.
 *
 * What makes somebody one is the role of his account, and nothing else.
 */
import { get } from '../db.js';
import { conflict } from '../http.js';

export const REPRESENTATIVE = 'representative';

/** Ordinary staff: they hold no office and manage nobody, and they sign in with their code. */
export const STAFF_ROLES = ['employee', REPRESENTATIVE];

const IS_ONE = (id) => `EXISTS (SELECT 1 FROM users ru JOIN roles rr ON rr.id = ru.role_id WHERE ru.employee_id = ${id} AND rr.key = '${REPRESENTATIVE}')`;

/** SQL that is true for a representative. `id` is where the query keeps the employee's id. */
export const representative = (id = 'e.id') => `(${IS_ONE(id)})`;

/** SQL that leaves representatives out of a list: `WHERE ... AND ${notRepresentative('ar.employee_id')}`. */
export const notRepresentative = (id = 'e.id') => `(NOT ${IS_ONE(id)})`;

export const isRepresentative = (db, employeeId) =>
  Boolean(employeeId && get(db, `SELECT ${representative('?')} AS yes`, [Number(employeeId)])?.yes);

const REFUSALS = {
  attendance: 'المندوب مالوش حضور وانصراف، فمينفعش يتسجل له حضور',
  leave: 'المندوب مالوش إجازات ولا رصيد إجازات',
  permit: 'المندوب مالوش أذونات، لأنه مالوش مواعيد حضور',
};

/** A punch, a leave or a permit for a representative is refused, whoever sends it. */
export function refuseRepresentative(db, employeeId, what) {
  if (isRepresentative(db, employeeId)) throw conflict(REFUSALS[what], { representative: true });
}

const PAGES = { 'attendance-me': 'attendance', leaves: 'leave', permits: 'permit' };

/** Why a page is closed to a representative, in place of the general sentence. */
export const closedPageReason = (user, pageKey) => (user?.role === REPRESENTATIVE && REFUSALS[PAGES[pageKey]]) || null;
