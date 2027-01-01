/**
 * Who may stand in for somebody on leave.
 *
 * For an employee: an active person of his department and branch who works a shift
 * the leave is for; somebody on several shifts counts in each, and whoever works
 * all the shifts of the leave comes first. Not his own manager, who signs the next
 * step and would be agreeing with himself. For a manager of a team (PCR): another
 * manager of the same team. No other manager names a substitute, and a
 * representative, who works outside, is never one.
 */
import { all } from '../db.js';
import { IN_PEOPLE, managersFor, peopleParam, positionsOf, shiftsOf } from './managers.js';
import { requesterKind } from './approval-policy.js';
import { notRepresentative } from './representatives.js';

const PERSON = `SELECT e.id, e.employee_code, e.first_name_ar, e.last_name_ar, e.first_name_en, e.last_name_en,
         e.job_title_ar, e.job_title_en,
         EXISTS (SELECT 1 FROM users u WHERE u.employee_id = e.id AND u.is_active = 1) AS has_account
  FROM employees e WHERE e.archived_at IS NULL AND e.employment_status IN ('active', 'probation')
    AND ${notRepresentative()}`;

export function substitutesFor(db, employee, shiftIds) {
  const kind = requesterKind(db, employee.id);
  const by = ' ORDER BY has_account DESC, e.first_name_ar, e.id';
  if (kind === 'team_manager') {
    const mates = positionsOf(db, employee.id)
      .filter((seat) => seat.scope === 'team')
      .flatMap((seat) => managersFor(db, { departmentId: seat.departmentId }))
      .filter((id) => id !== Number(employee.id));
    return { kind, people: all(db, `${PERSON} AND e.id ${IN_PEOPLE}${by}`, [peopleParam(mates)]) };
  }
  if (kind !== 'employee') return { kind, people: [] };
  const asked = (shiftIds?.length ? shiftIds : shiftsOf(db, employee.id)).map(Number);
  const bosses = new Set(asked.flatMap((shiftId) => managersFor(db, { departmentId: employee.department_id, shiftId })));
  const covering = all(db, `${PERSON} AND e.department_id = ? AND e.branch_id = ? AND e.id <> ?${by}`, [
    employee.department_id,
    employee.branch_id,
    employee.id,
  ])
    .filter((person) => !bosses.has(Number(person.id)))
    .map((person) => {
      const works = shiftsOf(db, person.id);
      return { ...person, covers: asked.filter((id) => works.includes(id)).length };
    })
    .filter((person) => person.covers > 0)
    .sort((a, b) => b.has_account - a.has_account || b.covers - a.covers);
  return { kind, people: covering.map((person) => ({ ...person, partly: person.covers < asked.length })) };
}
