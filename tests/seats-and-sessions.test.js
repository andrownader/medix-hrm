/**
 * Who may sign a step, staying signed in after a password change, and the
 * recovery command.
 *
 * Run with: node tests/seats-and-sessions.test.js
 */
import { get, openDatabase, run } from '../src/db.js';
import { seedDatabase } from '../src/seed.js';
import { createApi } from '../src/app.js';
import { canDecide, inboxFor } from '../src/services/approvals.js';
import { employeeEmailProblem } from '../src/payslip-access.js';
import { runNodeHandler } from '../cloudflare/node-bridge.js';
import { handleCloudRoutes } from '../cloudflare/routes.js';

let passed = 0;
let failed = 0;
function check(name, condition, detail) {
  if (condition) {
    passed += 1;
    console.log(`  \x1b[32m✓\x1b[0m ${name}`);
  } else {
    failed += 1;
    console.log(`  \x1b[31m✗\x1b[0m ${name}${detail ? ` — ${JSON.stringify(detail).slice(0, 300)}` : ''}`);
  }
}

const db = openDatabase(':memory:');
seedDatabase(db);
const people = db.prepare('SELECT id FROM employees ORDER BY id LIMIT 6').all().map((row) => row.id);

/** One pending request whose only step has this role and this named person. */
function requestFor(role, namedEmployeeId) {
  const id = run(
    db,
    `INSERT INTO approval_requests (company_id, request_type, request_id, requester_employee_id, status, current_level, total_levels)
     VALUES (1, 'leave', 1, ?, 'pending', 1, 1)`,
    [people[5]],
  ).lastInsertRowid;
  run(
    db,
    "INSERT INTO approval_steps (approval_request_id, level, approver_role, approver_employee_id, status) VALUES (?, 1, ?, ?, 'pending')",
    [id, role, namedEmployeeId],
  );
  return {
    id,
    status: 'pending',
    current_level: 1,
    company_id: 1,
    requester_employee_id: people[5],
    steps: [{ level: 1, status: 'pending', approver_role: role, approver_employee_id: namedEmployeeId }],
  };
}
const sees = (user, request) => inboxFor(db, user).some((item) => Number(item.id) === Number(request.id));

for (const [seat, role] of [['owner', 'super_admin'], ['finance_manager', 'finance_manager'], ['accountant', 'accountant'], ['hr_manager', 'hr_manager']]) {
  const request = requestFor(seat, people[0]);
  const second = { id: 900, role, employeeId: people[1] };
  const unlinked = { id: 901, role, employeeId: null };
  check(`another ${role} may sign the ${seat} step`, canDecide(db, second, request) && canDecide(db, unlinked, request));
  check(`and finds it in the inbox (${seat})`, sees(second, request) && sees(unlinked, request));
}
for (const seat of ['department_manager', 'shift_manager']) {
  const request = requestFor(seat, people[0]);
  const other = { id: 902, role: 'department_manager', employeeId: people[1] };
  check(`a ${seat} step stays with the manager it names`, !canDecide(db, other, request) && !sees(other, request));
  check(`the named manager signs it (${seat})`, canDecide(db, { ...other, employeeId: people[0] }, request));
}

const api = createApi(db);
const call = async (method, path, body, cookie) => {
  const response = await runNodeHandler(
    api,
    new Request(`https://hrm.test${path}`, {
      method,
      headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
    { ip: '203.0.113.9' },
  );
  return { status: response.status, cookie: response.headers.get('set-cookie')?.split(';')[0] };
};
const signIn = (password) => call('POST', '/api/auth/login', { email: 'manager@smarthrm.local', password });
const first = await signIn('Manager@12345');
const second = await signIn('Manager@12345');
const changed = await call('POST', '/api/auth/change-password', { currentPassword: 'Manager@12345', newPassword: 'Changed@67890' }, first.cookie);
check('changing the password keeps this session', changed.status === 200 && (await call('GET', '/api/auth/me', undefined, first.cookie)).status === 200);
check('and ends the other one', (await call('GET', '/api/auth/me', undefined, second.cookie)).status === 401);

for (let i = 0; i < 5; i += 1) {
  await call('POST', '/api/auth/change-password', { currentPassword: `wrong-${i}`, newPassword: 'Another@67890' }, first.cookie);
}
const locked = await call('POST', '/api/auth/change-password', { currentPassword: 'Changed@67890', newPassword: 'Another@67890' }, first.cookie);
check('after five wrong current passwords even the right one waits', locked.status === 429, locked);

// The page ends an unfinished temporary sign-in when it is refreshed; the server has to allow that.
run(db, "UPDATE users SET must_change_password = 1, failed_attempts = 0, locked_until = NULL WHERE email = 'manager@smarthrm.local'");
const temporary = await signIn('Changed@67890');
check('a temporary password opens nothing but its own change', (await call('GET', '/api/dashboard', undefined, temporary.cookie)).status === 403);
const ended = await call('POST', '/api/auth/logout', {}, temporary.cookie);
check('an unfinished sign-in can be ended', ended.status === 200 && (await call('GET', '/api/auth/me', undefined, temporary.cookie)).status === 401);
check('and the temporary password still works afterwards', (await signIn('Changed@67890')).status === 200);

run(db, "UPDATE users SET username = 'own.name@example.com', employee_id = ? WHERE email = 'employee@smarthrm.local'", [people[2]]);
check('an employee may keep an email equal to his own username', employeeEmailProblem(db, 'own.name@example.com', people[2]) === null);
check('but not one equal to somebody else\'s', employeeEmailProblem(db, 'own.name@example.com', people[3]) !== null);

const seen = { aborted: false };
const ctx = {
  storage: {
    async getBookmarkForTime(at) {
      seen.at = at;
      return 'bookmark-then';
    },
    async onNextSessionRestoreBookmark(bookmark) {
      seen.bookmark = bookmark;
      return 'bookmark-undo';
    },
  },
  abort() {
    seen.aborted = true;
  },
};
const recover = (time) =>
  handleCloudRoutes(
    new Request('https://hrm.test/api/admin/recover', { method: 'POST', headers: { 'x-import-key': 'k'.repeat(40) }, body: JSON.stringify({ time }) }),
    { db, env: { IMPORT_KEY: 'k'.repeat(40) }, api, ctx },
  );
const answer = await recover('2026-12-26T09:00:00Z');
const answered = await answer.json();
check('recovery answers with the way back before it restarts', answer.status === 200 && answered.undo === 'bookmark-undo' && !seen.aborted, answered);
check('it asks for the moment as a date', seen.at instanceof Date && seen.bookmark === 'bookmark-then');
await new Promise((resolve) => setTimeout(resolve, 1200));
check('then it restarts', seen.aborted);
const wayBack = await handleCloudRoutes(
  new Request('https://hrm.test/api/admin/recover', { method: 'POST', headers: { 'x-import-key': 'k'.repeat(40) }, body: JSON.stringify({ bookmark: answered.undo }) }),
  { db, env: { IMPORT_KEY: 'k'.repeat(40) }, api, ctx },
);
check('the way back it gave can be used', wayBack.status === 200 && seen.bookmark === 'bookmark-undo', seen);
check('a time that is not a date is refused', (await recover('yesterday')).status === 400);

console.log('');
console.log(`Result: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
