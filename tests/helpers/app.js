import http from 'node:http';
import { openDatabase } from '../../src/db.js';
import { seedDatabase } from '../../src/seed.js';
import { createApi } from '../../src/app.js';
import { DEMO_LOGINS, fillDemo } from '../../src/demo.js';

let passed = 0;
let failed = 0;

export function check(name, condition, detail) {
  if (condition) {
    passed += 1;
    console.log(`  \x1b[32m✓\x1b[0m ${name}`);
  } else {
    failed += 1;
    console.log(`  \x1b[31m✗\x1b[0m ${name}${detail === undefined ? '' : ` — ${JSON.stringify(detail).slice(0, 400)}`}`);
  }
}

export function finish() {
  console.log(`\nResult: ${passed} passed, ${failed} failed`);
  if (failed) process.exitCode = 1;
}

/** The month the demo attendance fills most, so a payroll test always has people to pay. */
export function busiestMonth(db) {
  const { month } = db
    .prepare("SELECT substr(work_date, 1, 7) AS month FROM attendance_records WHERE status <> 'absent' GROUP BY 1 ORDER BY COUNT(*) DESC, 1 LIMIT 1")
    .get();
  return { year: Number(month.slice(0, 4)), month: Number(month.slice(5)), text: month };
}

/**
 * The API over a demo database in memory, on a free port, with the database at hand.
 * `lab: true` fills it with the made-up lab, and `as(name)` signs in one of its people.
 */
export async function startApp({ lab = false } = {}) {
  const db = openDatabase(':memory:');
  if (lab) fillDemo(db);
  else seedDatabase(db);
  const server = http.createServer(createApi(db));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;

  function client() {
    let cookie = '';
    const send = async (method, url, body) => {
      const response = await fetch(base + url, {
        method,
        headers: { 'x-requested-with': 'fetch', cookie, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      for (const line of response.headers.getSetCookie()) if (line.startsWith('hrm_session=')) cookie = line.split(';')[0];
      return response;
    };
    const json = async (method, url, body) => {
      const response = await send(method, url, body);
      const text = await response.text();
      return { status: response.status, body: text ? JSON.parse(text) : null };
    };
    return { send, json, login: (email, password) => json('POST', '/api/auth/login', { email, password }) };
  }

  const owner = client();
  await owner.login('admin@smarthrm.local', 'Admin@12345');
  const as = async (name) => {
    const login = DEMO_LOGINS.find((row) => row.username === name);
    const person = client();
    const answer = await person.login(login.email, login.password);
    return { ...person, user: answer.body.user };
  };
  return { db, base, client, owner, as, close: () => server.close() };
}
