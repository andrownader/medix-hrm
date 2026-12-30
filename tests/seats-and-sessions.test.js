/**
 * Who may sign a step, staying signed in after a password change, and the
 * recovery command.
 *
 * Run with: node tests/seats-and-sessions.test.js
 */
import { get, openDatabase, run } from '../src/db.js';
import { seedDatabase } from '../src/seed.js';
import { createApi } from '../src/app.js';
import { canDecide, getApproval, inboxFor } from '../src/services/approvals.js';
import { loadUser } from '../src/auth.js';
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

/** A pending request whose only step belongs to this seat. */
function requestFor(seat) {
  const id = run(
    db,
    `INSERT INTO approval_requests (company_id, request_type, request_id, requester_employee_id, status, current_level, total_levels)
     VALUES (1, 'leave', 1, ?, 'pending', 1, 1)`,
    [people[5]],
  ).lastInsertRowid;
  run(db, "INSERT INTO approval_steps (approval_request_id, level, approver_role, status) VALUES (?, 1, ?, 'pending')", [id, seat]);
  return id;
}
const free = db.prepare('SELECT e.id FROM employees e LEFT JOIN users u ON u.employee_id = e.id WHERE u.id IS NULL ORDER BY e.id').all().map((row) => row.id);
const account = (name, role, employeeId = null) =>
  loadUser(db, run(db, "INSERT INTO users (company_id, email, username, password_hash, role_id, employee_id) VALUES (1, ?, ?, 'x', (SELECT id FROM roles WHERE key = ?), ?)", [
    `${name}@example.test`, name, role, employeeId,
  ]).lastInsertRowid);
const sees = (user, id) => inboxFor(db, user).some((item) => Number(item.id) === Number(id));
const signs = (user, id) => canDecide(db, user, getApproval(db, id));

for (const role of ['owner', 'finance_manager', 'accountant', 'hr_manager', 'admin_manager']) {
  const request = requestFor(role);
  const linked = account(`${role}-1`, role, free.shift());
  const unlinked = account(`${role}-2`, role);
  check(`every ${role} account may sign the seat's step, with a file or without`, signs(linked, request) && signs(unlinked, request));
  check(`and finds it in the list (${role})`, sees(linked, request) && sees(unlinked, request));
  const other = account(`${role}-3`, role === 'accountant' ? 'finance_manager' : 'accountant');
  check(`another role does neither (${role})`, !signs(other, request) && !sees(other, request));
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
