/**
 * A small made-up lab in memory: a department managed each of the four ways, one
 * account per person, and a client that is already signed in as any of them.
 */
import http from 'node:http';
import { all, get, openDatabase, run, setSetting } from '../../src/db.js';
import { ensureReferenceData } from '../../src/install.js';
import { createApi } from '../../src/app.js';
import { createSession } from '../../src/auth.js';
import { LEAVE_TYPES } from '../../src/leave-types.js';
import { addDays, toDateString } from '../../src/time.js';

export const TODAY = toDateString(new Date(), 'Africa/Cairo');

const SHIFTS = [['A', '08:00', '16:00'], ['B', '16:00', '23:00'], ['C', '23:00', '07:00']];
const UNITS = [['chem', 'shift', 1], ['call', 'department', 0], ['collect', 'department_shift', 0], ['pcr', 'team', 1], ['alone', 'department', 0], ['office', 'department', 0]];

/** key: [role or null for no account, department, shifts, branch] */
const PEOPLE = {
  owner: ['owner', 'office', 'A'],
  sys: ['super_admin', 'office', 'A'],
  admin: ['admin_manager', 'office', 'A'],
  hr: ['hr_manager', 'office', 'A'],
  hr2: ['hr_manager', 'office', 'A'],
  fin: ['finance_manager', 'office', 'A'],
  acc: ['accountant', 'office', 'A'],
  ma: ['department_manager', 'chem', 'A'],
  mb: ['department_manager', 'chem', 'B'],
  mcall: ['department_manager', 'call', 'A'],
  mcol: ['department_manager', 'collect', 'A'],
  p1: ['department_manager', 'pcr', 'A'],
  p2: ['department_manager', 'pcr', 'B'],
  p3: ['department_manager', 'pcr', 'C'],
  c1: ['employee', 'chem', 'A'],
  c2: ['employee', 'chem', 'A'],
  c3: ['employee', 'chem', 'B'],
  far: ['employee', 'chem', 'A', 2],
  both: ['employee', 'chem', 'AB'],
  mute: [null, 'chem', 'A'],
  k1: ['employee', 'call', 'A'],
  k2: ['employee', 'call', 'B'],
  s1: ['employee', 'collect', 'A'],
  s2: ['employee', 'collect', 'B'],
  q1: ['employee', 'pcr', 'A'],
  q2: ['employee', 'pcr', 'A'],
  lone: ['employee', 'alone', 'A'],
};

export async function startLab() {
  const db = openDatabase(':memory:');
  run(db, "INSERT INTO companies (id, name_ar, name_en, timezone, currency) VALUES (1, 'معمل', 'Lab', 'Africa/Cairo', 'EGP')");
  ensureReferenceData(db);
  setSetting(db, 'work.working_days', [0, 1, 2, 3, 4, 5, 6]);
  for (const id of [1, 2]) run(db, 'INSERT INTO branches (id, company_id, code, name_ar, name_en, latitude, longitude, geofence_radius_m) VALUES (?, 1, ?, ?, ?, 30, 31, 200)', [id, `B${id}`, `فرع ${id}`, `Branch ${id}`]);
  for (const type of LEAVE_TYPES) {
    run(db, 'INSERT INTO leave_types (company_id, key, name_ar, name_en, is_paid, deducts_balance, requires_attachment, max_days_per_request) VALUES (1, ?, ?, ?, ?, ?, ?, ?)', [
      type.key, type.nameAr, type.nameEn, type.isPaid, type.deductsBalance, type.requiresAttachment, type.maxDaysPerRequest,
    ]);
  }
  const shift = {};
  for (const [code, start, end] of SHIFTS) {
    shift[code] = run(db, "INSERT INTO shifts (company_id, code, name_ar, name_en, start_time, end_time, break_minutes, grace_minutes, working_days) VALUES (1, ?, ?, ?, ?, ?, 0, 0, '[0,1,2,3,4,5,6]')", [
      code, `شفت ${code}`, `Shift ${code}`, start, end,
    ]).lastInsertRowid;
  }
  const unit = {};
  for (const [code, scope, chemists] of UNITS) {
    unit[code] = run(db, 'INSERT INTO departments (company_id, branch_id, code, name_ar, name_en, manager_scope, is_chemists) VALUES (1, 1, ?, ?, ?, ?, ?)', [
      code, `قسم ${code}`, code, scope, chemists,
    ]).lastInsertRowid;
  }
  const id = {};
  const userId = {};
  for (const [key, [role, department, shifts, branch = 1]] of Object.entries(PEOPLE)) {
    id[key] = run(
      db,
      `INSERT INTO employees (company_id, employee_code, first_name_ar, last_name_ar, first_name_en, last_name_en, branch_id, department_id, shift_id, hire_date, employment_status)
       VALUES (1, ?, ?, 'تجربة', ?, 'Test', ?, ?, ?, '2026-01-01', 'active')`,
      [`T-${key}`, key, key, branch, unit[department], shift[shifts[0]]],
    ).lastInsertRowid;
    [...shifts].forEach((code, i) => run(db, 'INSERT INTO employee_shifts (employee_id, shift_id, is_primary) VALUES (?, ?, ?)', [id[key], shift[code], i ? 0 : 1]));
    if (role) {
      userId[key] = run(db, "INSERT INTO users (company_id, email, username, password_hash, role_id, employee_id) VALUES (1, ?, ?, 'x', (SELECT id FROM roles WHERE key = ?), ?)", [
        `${key}@example.test`, key, role, id[key],
      ]).lastInsertRowid;
    }
  }
  run(db, 'UPDATE shifts SET manager_employee_id = ? WHERE id = ?', [id.ma, shift.A]);
  run(db, 'UPDATE shifts SET manager_employee_id = ? WHERE id = ?', [id.mb, shift.B]);
  run(db, 'UPDATE departments SET manager_employee_id = ? WHERE id = ?', [id.mcall, unit.call]);
  run(db, 'INSERT INTO department_shifts (department_id, shift_id, manager_employee_id) VALUES (?, ?, ?)', [unit.collect, shift.A, id.mcol]);
  for (const key of ['p1', 'p2', 'p3']) run(db, 'INSERT INTO department_managers (department_id, shift_id, employee_id) VALUES (?, NULL, ?)', [unit.pcr, id[key]]);

  const server = http.createServer(createApi(db));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const cookies = {};
  /** One request as somebody: the answer's fields, `status` the HTTP one and `state` the answer's own. */
  async function as(key, method, url, body) {
    cookies[key] ||= `hrm_session=${createSession(db, userId[key]).token}`;
    const response = await fetch(base + url, {
      method,
      headers: { cookie: cookies[key], 'x-requested-with': 'fetch', ...(body ? { 'content-type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await response.text();
    const answer = text ? JSON.parse(text) : {};
    return { ...answer, state: answer.status, status: response.status };
  }

  const type = Object.fromEntries(all(db, 'SELECT id, key FROM leave_types').map((row) => [row.key, row.id]));
  const lab = {
    db, id, userId, shift, unit, type, as,
    close: () => server.close(),
    /** Asks for leave; `sub` names the substitute by key. */
    leave: (key, start, { end = start, sub, shifts, kind = 'regular' } = {}) =>
      as(key, 'POST', '/api/leaves', {
        leave_type_id: type[kind], start_date: start, end_date: end, reason: 'سبب',
        ...(kind === 'sick' ? { attachment_note: 'تقرير' } : {}),
        ...(sub ? { substitute_employee_id: id[sub] } : {}),
        ...(shifts ? { shift_ids: [...shifts].map((code) => shift[code]) } : {}),
      }),
    permit: (key, date, more = {}) => as(key, 'POST', '/api/permission-requests', { kind: 'late_arrival', request_date: date, minutes: 60, reason: 'سبب', ...more }),
    decide: (key, approvalId, decision = 'approve', comment = decision === 'reject' ? 'السبب كذا' : null) =>
      as(key, 'POST', `/api/approvals/${approvalId}/decide`, { decision, comment }),
    /** The road of a request as somebody reads it: seats, or the whole steps. */
    steps: async (key, approvalId) => (await as(key, 'GET', `/api/approvals/${approvalId}/steps`)).steps,
    road: async (approvalId) => (await lab.steps('sys', approvalId)).map((step) => step.approverRole).join('>'),
    waits: async (key, approvalId) => (await as(key, 'GET', '/api/approvals/inbox')).items?.some((item) => item.id === approvalId),
    /** Everybody whose list holds a request now. */
    async whoHas(approvalId, keys = Object.keys(userId)) {
      const having = [];
      for (const key of keys) if (await lab.waits(key, approvalId)) having.push(key);
      return having.join(',');
    },
    /** Puts somebody on approved leave around today. */
    away(key, substitute = null, days = 3) {
      return run(db, "INSERT INTO leave_requests (employee_id, leave_type_id, start_date, end_date, days, status, substitute_employee_id) VALUES (?, ?, ?, ?, 1, 'approved', ?)", [
        id[key], type.regular, addDays(TODAY, -1), addDays(TODAY, days), substitute ? id[substitute] : null,
      ]).lastInsertRowid;
    },
    back: (leaveId) => run(db, 'DELETE FROM leave_requests WHERE id = ?', [leaveId]),
    bell: (key) => all(db, 'SELECT * FROM notifications WHERE user_id = ? ORDER BY id', [userId[key]]),
    row: (sql, params = []) => get(db, sql, params),
    rows: (sql, params = []) => all(db, sql, params),
  };
  return lab;
}
