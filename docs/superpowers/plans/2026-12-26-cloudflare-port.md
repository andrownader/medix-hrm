# MEDIX HRM on Cloudflare: Build Plan

> **For the builder (Grok Build):** the work is urgent, so it runs in two batches, not task by task.
> The standing rules are in `AGENTS.md`. Steps marked **ASK FIRST** need the owner's yes.

**Goal:** run today's MEDIX HRM on Cloudflare's free plan with its current data.

**Architecture:** the existing `src/` code runs inside one SQLite Durable Object. A database adapter
and a request adapter stand in for Node; a front Worker only forwards `/api/*`, and `public/` is
served as static assets. `server.js` (Node) keeps working and keeps its tests.

**Tech Stack:** JavaScript ES modules, Node 22.5+, `node:sqlite`, Cloudflare Workers Free,
SQLite Durable Objects, Wrangler (dev dependency). No runtime dependencies.

**Spec:** `docs/superpowers/specs/2026-12-26-cloudflare-port-design.md`. Read it first.

## Global Constraints

- **Never open, copy, print or upload the delivered `data/hrm.sqlite`, the delivered ZIP, any export
  of it or any password list.** All building and testing uses demo data.
- Workers Free only. No paid plan, no `limits.cpu_ms`.
- All system logic runs in the Durable Object. The front Worker does no database or hashing work.
- The Durable Object never calls `applyMigrations` or `ensureReferenceData`.
- No business rule changes. Arabic strings stay as they are unless this plan changes one.
- No new runtime dependencies. New tests follow the existing style (`check()` / `section()`, plain
  `node tests/<name>.test.js`, exit code 1 on failure).
- Every task ends with the full existing suite still passing. After Task 1 that is 51 of 54;
  `import-hourly`, `shift-rates` and `migration` fail today and stay as they are.

## Review Focus

1. The alarm throws once: it must still be scheduled again (Task 11 test).
2. A caller sends a forged `X-Forwarded-For` to dodge the sign-in limit: still limited (Task 10).
3. An import fails halfway: the database is exactly as before (Task 3).
4. A backup with several large documents: completes, and imports back byte-for-byte (Task 12).
5. A browser still holding an old session cookie after the move: a clean 401, not a 500 (Task 10).

Known today and left alone, for the later audit: a shift's custom leave allowance does not carry
into a new year (`entitlementForShift` falls back to the company default).

## Batches

**Batch 1: everything up to a finished, locally tested Cloudflare build.** Do these tasks in this
order in one run, without stopping between them:

`2b → 3 → 4 → 5 → 7 → 9 → 10 → 8 → 11 → 6 → 12 → 13`

The real Cloudflare runtime comes early (Task 9) so surprises show up early. For each task: write
the test, see it fail, build, see it pass, run `node scripts/test-all.mjs`, commit, add its section
to `docs/reports/batch-1.md`, go on. Push after Tasks 7, 10 and 13.

Stop early only when:
- a test cannot pass without changing a business rule or a name or signature in this plan;
- the Durable Object refuses something this plan relies on and the plan gives no alternative;
- a step says **ASK FIRST**.

A problem in one task that does not block the others is written in the report, and the run goes on.

**Batch 2: go live.** Task 14, with the owner.

Tests: `node scripts/test-all.mjs` runs every file side by side in about a minute;
`node scripts/test-all.mjs cloud` runs only the cloud ones. It must end with `No new failures.`
Give each new test that starts a server its own `const PORT = <number>`. If two `wrangler dev` runs
disturb each other, give those tests the same number: the runner never runs equal ports together.

---

### Task 0: Clean working folder (Claude + owner, before Grok Build starts)

- [x] Done 2026-12-26. `Desktop/hrm/medix-build` is the project without `data/` and `grok-tasks/`,
  with no database file. Real names and bank account numbers found in
  `tests/employee-roster.test.js`, `public/templates/employee-import.xlsx` and
  `scripts/add-bank-columns-to-template.mjs` were replaced with made-up ones. Its tests give the
  same result as the original: 49 pass, 5 fail.

### Task 1: Repository, baseline and the Windows path fix

**Files:** modify `.gitignore`, `src/pdf/font.js`.

- [x] Add to `.gitignore`: `.wrangler/`, `.dev.vars`, `export*.json`, `medix-backup-*.json`,
  `passwords*.csv`, `*.zip`.
- [x] `git init`, first commit.
- [x] **ASK FIRST:** create a **private** GitHub repository `medix-hrm` on the customer's account
  and push. Say which account before creating it. (Made public by the owner on 2026-12-26.)
- [x] Run every `tests/*.test.js`. Expected: 49 pass, 5 fail (`payslip-pdf`,
  `approved-month-frozen`, `import-hourly`, `shift-rates`, `migration`).
- [x] In `payslipFont()` build the folder with `fileURLToPath(import.meta.url)` instead of
  `new URL(import.meta.url).pathname`.
- [x] Run again. Expected: 51 pass, 3 fail. Commit.
- [x] Reviewed 2026-12-26: accepted. A clean checkout of `b8267b7` gives 51 pass, 3 fail.

### Task 2: Database adapter

**Files:** create `cloudflare/sqlite-adapter.js`, `tests/helpers/fake-storage.js`,
`tests/cloud-adapter.test.js`; modify `src/db.js`.

**Produces:**
- `createSqliteAdapter(storage)` where `storage = { sql: { exec(query, ...params) }, transactionSync(fn) }`.
  Returns `{ prepare(sql) -> { all(...p), get(...p), run(...p) }, exec(sql), close(), transaction(fn) }`.
  `run` returns `{ changes, lastInsertRowid }`; `get` returns the first row or `undefined`.
- `fakeStorage()`: the same `storage` shape over in-memory `node:sqlite`, returning cursors with
  `toArray()`, BLOBs as `ArrayBuffer`, and **throwing** on `BEGIN`, `COMMIT`, `ROLLBACK` or
  `SAVEPOINT`, as Cloudflare does.
- `transaction(db, fn)` in `src/db.js` calls `db.transaction(fn)` when `db.transaction` is a function.

- [x] Write the failing test, using `transaction`, `run`, `get`, `all` from `src/db.js`:

```js
check('run reports the new id', first.lastInsertRowid === 1 && first.changes === 1, first);
check('get of nothing is null', get(db, 'SELECT * FROM t WHERE id = ?', [99]) === null);
check('a throw inside transaction rolls back', count() === before);
check('a blob comes back as a Buffer', Buffer.isBuffer(row.bytes) && row.bytes.equals(sent));
check('undefined parameter throws like node:sqlite', threw(() => run(db, 'INSERT INTO t (v) VALUES (?)', [undefined])));
```

- [x] Run it (FAIL), implement, run it (PASS), run the suite, commit.
  Read BLOBs as `Buffer.from(arrayBuffer)`; pass `Uint8Array` parameters as an exact `ArrayBuffer` slice.
- [x] Reviewed 2026-12-26: accepted, with two gaps to close in Task 2b.

### Task 2b: Close two gaps in the adapter

**Files:** modify `cloudflare/sqlite-adapter.js`, `tests/helpers/fake-storage.js`,
`tests/cloud-adapter.test.js`.

- [x] The adapter lets `undefined` through; today only the fake refuses it, so the test proves
  nothing about Cloudflare. Failing test with a storage that accepts anything:

```js
check('the adapter itself refuses undefined', threw(() => overAcceptingStorage.prepare(sql).run(undefined)));
check('several statements in one exec all run', tableNames.join() === 'a,b');   // CREATE a; CREATE b;
```

- [x] The adapter throws a `TypeError` for `undefined` and boolean parameters, as `node:sqlite` does.
- [x] `fakeStorage()` runs every statement of a multi-statement string. Today it silently runs only
  the first, which would make Task 4 pass with one table.
- [x] `run` and `exec` read their cursor to the end, so `INSERT ... RETURNING` completes.
- [x] PASS, suite, commit.

### Task 3: Export and import

**Files:** create `src/portable.js`, `tests/portable.test.js`.

**Produces:**
- `exportDatabase(db, { skip = ['login_failures'] } = {}) -> Dump`
- `importDatabase(db, dump) -> { tables: Record<string, number> }`
- `Dump = { format: 'medix-export', version: 1, tables: { [name]: { columns: string[], rows: any[][] } } }`,
  BLOB cells as `{ "$b64": "..." }`. Table names starting `sqlite_`, `_cf_` or `__cf_` are never read.

- [x] Write the failing test. Seed a demo database with `seedDatabase`, add one document BLOB, then:

```js
check('round trip keeps every row', sameRows(source, target), diff);
check('the document bytes are identical', targetDoc.equals(sourceDoc));
check('import over existing users is refused', refused && countsUnchanged);
check('a bad row near the end changes nothing', threw && sameRows(emptyBefore, emptyAfter));
check('the same round trip works through the adapter', sameRows(source, adapterDb));
```

- [x] Implement. `importDatabase` refuses when `users` has rows, then inside `transaction()` runs
  `PRAGMA defer_foreign_keys = ON`, deletes every table and inserts row by row. An unknown table or
  column throws. If the Durable Object rejects that PRAGMA (checked in Task 10), insert tables in
  foreign-key order instead.
- [x] Tests PASS, suite, commit.

### Task 4: Cloud schema file

**Files:** create `scripts/dump-cloud-schema.mjs`, `cloudflare/schema.sql` (generated),
`tests/cloud-schema.test.js`.

**Produces:** `cloudSchema(): string`, the `CREATE TABLE` then `CREATE INDEX` statements of
`openDatabase(':memory:')`. Running the script writes `cloudflare/schema.sql`.

- [x] Failing test:

```js
check('cloudflare/schema.sql is up to date', readFile('cloudflare/schema.sql') === cloudSchema());
check('it applies to an empty adapter database', appliedWithoutError);
check('approval requests accept loans', /request_type[^)]*'loan'/s.test(cloudSchema()));
```

- [x] Implement, generate, PASS, suite, commit.

### Task 5: Files without a filesystem

**Files:** create `src/files.js`, `tests/files.test.js`; modify `src/db.js`, `src/pdf/font.js`,
`src/pdf/document.js`, `src/payslip-pdf.js`, `src/api/imports.js`.

**Produces:**
- `readBundled(name: string): Buffer` reads `ROOT/name` from disk unless provided.
- `provideFiles(map: Record<string, Uint8Array>): void`
- Names: `assets/pdf/IBMPlexSansArabic-Regular.map.json`, `assets/pdf/IBMPlexSansArabic-Regular.ttf`,
  `public/assets/logo-print.png`, `public/templates/employee-import.xlsx`.

- [x] Failing test: a provided name is returned instead of the disk file; with the four real files
  provided, a payslip PDF (fixed `generatedAt`) is byte-identical to the one built from disk.
- [x] Route font, map, logo and template reads through `readBundled` (no `readdirSync`). The
  template route sends `ctx.res.end(bytes)` with the same headers.
- [x] No module may call `fileURLToPath(import.meta.url)` or read a file at import time unless it
  is guarded, so the bundle loads when `import.meta.url` is not a file URL.
- [x] PASS, suite, commit.

### Task 6: Changes a public address and the free plan need

**Files:** modify `src/api/employees.js`, `src/api/attendance.js`, `src/api/imports.js`,
`src/documents.js`, `src/auth.js`, `src/config.js`, `public/js/dict.js`,
`public/js/views/employees.js`, `public/js/views/import-employees.js`,
`tests/document-upload.test.js`; create `tests/public-address.test.js`.

**Produces:** `temporaryPassword(): string` (10 characters, `crypto.randomInt`, no look-alike
characters) in `src/auth.js`; `config.randomTempPasswords` from `HRM_RANDOM_TEMP_PASSWORDS`.

- [x] Failing test, server started with `HRM_RANDOM_TEMP_PASSWORDS=1`:

```js
check('a long Arabic name is found', found.body.total === 1, found.body);      // 30+ letters
check('latin search ignores case', upper.body.total === lower.body.total);
check('12345 signs nobody new in', old.status === 401);
check('each new account gets its own password', new Set(passwords).size === passwords.length);
check('the temporary password signs in and must be changed', login.body.user.mustChangePassword === true);
```

- [x] Name search in both files: `instr(lower(column), lower(?)) > 0`, parameter without `%`.
- [x] `MAX_DOCUMENT_BYTES = 7 * 1024 * 1024`; update the message, `dict.js` `doc.tooBig`, the
  screen check and the existing test to 7.
- [x] With the flag on and no password sent, `/api/employees/roster` and
  `/api/imports/employees/accounts` give each account its own password and return it as
  `created[].password`. The import screen lists username and password once, after creation.
  With the flag off, behaviour is unchanged.
- [x] PASS, suite, commit.

### Task 7: Shared request handling and the request adapter

**Files:** create `src/app.js`, `cloudflare/node-bridge.js`, `tests/cloud-bridge.test.js`;
modify `server.js`.

**Produces:**
- `createApi(db, { setupAllowed = true } = {}) -> async (req, res) => void` with `.refresh()`
  (re-reads whether setup is needed). Holds the security headers, sign-in gates, page gate and
  error handling moved out of `server.js`.
- `runNodeHandler(handler, request: Request, { ip }) -> Promise<Response>`

- [x] Failing test: build a `createApi` over the adapter on `fakeStorage()` with seeded demo data
  and drive it with `new Request(...)`:

```js
check('health answers', health.status === 200);
check('sign-in sets the session cookie', /hrm_session=.+HttpOnly.+Secure/.test(login.headers.get('set-cookie')));
check('the cookie is accepted', me.status === 200);
check('the caller address replaces a forged header', sessionRow.ip === '203.0.113.7');
check('setup is refused when switched off', setup.status === 403);
check('security headers are present', health.headers.get('content-security-policy') !== null);
```

- [x] With `setupAllowed: false`, `POST /api/setup` returns 403 `setup_disabled`,
  `/api/setup/status` reports `required: false`, and there is no 409 `setup_required` gate.
- [x] The adapter **overwrites** `x-forwarded-for` with `ip` and sets `socket.encrypted = true`.
  `server.js` uses `createApi`; its behaviour does not change.
- [x] PASS, suite, commit.

### Task 8: Yearly work

**Files:** create `src/services/year-start.js`, `tests/year-start.test.js`; modify
`src/migrations.js` (export `ensureShiftEntitlements(db, year?)`, `backfillLeaveBalances(db, year?)`,
`ensureHolidayCalendar(db, years?)`; defaults keep today's behaviour).

**Produces:** `runYearStart(db, now = new Date()) -> { year, ran }`, run once per year, remembered
as `app_meta` key `year_start.<year>`, inside one transaction, in this order: `grantLeaveYear`,
`ensureShiftEntitlements`, `backfillLeaveBalances`, `ensureHolidayCalendar(db, [year + 1])`.

- [x] Failing test on demo data with some employees taken off every shift, `now` = 2 Jan next year:

```js
check('every active employee has next year balances', without.length === 0, without);
check('shift employees get the shift entitlement', shiftRow.entitled_days === 21);   // set 21 for next year first
check('holidays for the year after are added', holidays.length === 7);
check('a second run does nothing', second.ran === false && counts() === after);
check('a deleted holiday stays deleted', stillDeleted);
```

- [x] Implement, PASS, suite, commit.

### Task 9: Worker, Durable Object and static files

**Files:** create `wrangler.jsonc`, `cloudflare/worker.js`, `cloudflare/hrm-object.js`,
`cloudflare/files.js`, `public/_headers`, `tests/helpers/wrangler.js`, `tests/cloud-smoke.test.js`;
modify `package.json` (dev dependency `wrangler`).

**Consumes:** Tasks 2, 4, 5, 7.
**Produces:** `startCloud({ port, vars }) -> { base, stop() }` (runs `wrangler dev` with a fresh
`--persist-to` folder; on Windows `stop` kills the whole process tree). Class `Hrm`.

- [x] `wrangler.jsonc`: name `medix-hrm`, main `cloudflare/worker.js`, compatibility date
  `2026-12-26`; `Hrm` bound as `HRM`, declared in `exports` with SQLite storage;
  `assets`: `./public`, binding `ASSETS`, `run_worker_first: ["/api/*"]`,
  `not_found_handling: "single-page-application"`, `html_handling: "none"`; a `Data` rule for
  `**/*.ttf`, `**/*.png`, `**/*.xlsx` with `fallthrough: true`; vars `NODE_ENV=production`,
  `HRM_DEMO=0`, `COOKIE_SECURE=1`, `HRM_OBJECT_NAME=main`, `HRM_RANDOM_TEMP_PASSWORDS=1`;
  observability on. Secrets (not in the file): `SESSION_SECRET`, `IMPORT_KEY`.
- [x] Worker: `env.HRM.getByName(env.HRM_OBJECT_NAME, { locationHint: 'weur' }).fetch(request)`.
- [x] Object constructor, inside `blockConcurrencyWhile`: if there is no `app_meta` table, apply
  `cloudflare/schema.sql`. `fetch` uses `createApi(db, { setupAllowed: false })` through
  `runNodeHandler`.
- [x] `_headers`: the headers of `SECURITY_HEADERS`, HSTS, and `Content-Disposition` for
  `/templates/employee-import.xlsx`.
- [x] Failing test, then implement until it passes:

```js
check('health', (await get('/api/health')).status === 200);
check('the app loads', (await get('/')).headers.get('content-type').includes('text/html'));
check('kiosk and check-in pages load by name', kiosk.status === 200 && checkin.status === 200);
check('an unknown page falls back to the app', deep.status === 200);
check('assets carry the security headers', page.headers.get('x-frame-options') === 'DENY');
check('setup is refused', setup.status === 403);
```

- [x] Commit.

### Task 10: Import, backup and the sign-in limit

**Files:** create `cloudflare/routes.js`, `cloudflare/login-limit.js`,
`tests/cloud-import.test.js`; modify `cloudflare/hrm-object.js`.

**Produces:**
- `POST /api/admin/import`, header `x-import-key`: no `IMPORT_KEY` set → 404; wrong key → 403;
  users already exist → 409; success → `{ tables }` and `.refresh()`. Body limit 20 MB.
- `GET /api/admin/backup` (super admin): the `Dump` as `medix-backup-<stamp>.json`, audited.
  `/api/admin/restore` → 410.
- `createLoginLimiter(db, { max = 20, windowMs = 900000, now = Date.now }) -> { blocked(ip), recordFailure(ip) }`,
  table `login_failures`, created by the object. A blocked address gets 429 on sign-in.
- `POST /api/admin/recover`, header `x-import-key`, body `{ "time": "<ISO>" }`: restores the object
  to that moment with `getBookmarkForTime`, `onNextSessionRestoreBookmark` and `ctx.abort()`, and
  returns the undo bookmark. Same 404 and 403 rules as import. It cannot run locally, so only the
  key check is tested here.

- [x] Failing test on a running cloud build, loading a demo `Dump`:

```js
check('wrong key is refused', wrong.status === 403);
check('the demo data imports', ok.status === 200 && ok.body.tables.users > 0);
check('a second import is refused', again.status === 409);
check('the owner signs in', login.status === 200);
check('an old cookie is a clean 401', stale.status === 401);
check('backup holds every table', backup.body.format === 'medix-export');
check('restore is gone', restore.status === 410);
check('the 21st failure is refused', statuses.at(-1) === 429);   // 21 usernames, forged X-Forwarded-For
check('recovery needs the key', recoverNoKey.status === 403);
check('without a key the import does not exist', noKey.status === 404);
```

- [x] Implement, PASS, commit.

### Task 11: The timer

**Files:** modify `cloudflare/hrm-object.js`; create `cloudflare/tick.js`, `tests/cloud-tick.test.js`.

**Produces:** `runTick(db, now = new Date()) -> Promise<void>`: `runNotificationRules`,
`deliverQueued` for `email` and `whatsapp`, `runYearStart`, then `grantLeaveYearIfDue` (today's
server runs this daily). Each step catches and logs its own error.

- [x] Failing test in Node over the adapter:

```js
check('a new employee on a shift gets balances on the next tick', added > 0);
check('a failing notification step does not stop the leave work', yearRan);
check('runTick never rejects', !rejected);
```

- [x] Object: the constructor sets an alarm only when `getAlarm()` is null. `alarm()` runs
  `runTick` and always sets the next alarm 30 minutes ahead, in a `finally`.
- [x] PASS, suite, commit.

### Task 12: Whole-system check on the local cloud build

**Files:** create `tests/cloud-flow.test.js`.

- [x] Load demo data through the import, then check in order: forced password change; search with
  a long Arabic name; check-in; a leave through every approval level; a payroll run, approval, and a
  refused recompute; payslip PDF starts `%PDF`; Excel export opens; a 6 MB document uploads and
  downloads byte-for-byte; a new employee has leave balances; with three such documents, backup
  then import into a second object name gives identical tables.
- [x] Export the cloud data, import it into a Node database, run `openDatabase` and
  `ensureReferenceData`, and compare. The only differences allowed are those in spec part 4. Report
  any other: it is a startup step the cloud build still needs.
- [x] PASS, suite, commit and push.

### Task 13: Data preparation script

**Files:** create `scripts/prepare-cloud-data.mjs`, `tests/prepare-cloud-data.test.js`.

**Produces:** `node scripts/prepare-cloud-data.mjs <source.sqlite> <out-dir>` writes
`<out-dir>/export.json` and `<out-dir>/passwords.csv`, and prints counts only.

- [x] Steps, on a temporary copy that is deleted afterwards: startup upgrade as `server.js` does it;
  delete sessions; delete attendance corrections whose day is gone; give every account whose
  password is `12345` its own `temporaryPassword()` with `must_change_password = 1`; set
  `year_start.<current year>`; fail if `PRAGMA foreign_key_check` returns anything; export.
- [x] Failing test on a demo database with two `12345` accounts and one orphan correction:

```js
check('the source file is untouched', sha256(source) === before);
check('no account still has 12345', weak === 0);
check('both new passwords are listed', csvLines === 3);      // header + 2
check('orphan and sessions are gone', orphans === 0 && sessions === 0);
check('an output folder inside the project is refused', refused);
check('nothing personal is printed', !stdout.includes(sampleName));
```

- [x] Implement, PASS, suite, commit and push.

### Task 14: Go live

The current system is in daily use, so the data moves on a chosen evening, not before.

- [x] Batches 1 and 1b reviewed 2026-12-26. The data move was rehearsed on a local Worker: all 43 tables
  loaded, payroll and leave totals identical.
- [x] Done 2026-12-26, tested online with made-up data in a separate space. Deploy the empty system to the customer's account with `SESSION_SECRET` and
  `IMPORT_KEY` set. Check health, that setup is refused and nobody can sign in, and that
  `/api/admin/recover` works on this account.
- [ ] **ASK FIRST, switch evening (Claude + owner):** staff stop using the old system; download a fresh
  copy from it; prepare it with `scripts/prepare-cloud-data.mjs` outside the project; load it once;
  compare row counts, payroll totals, leave balances and one payslip; delete `IMPORT_KEY` and the
  export; the customer hands out the temporary passwords; the old system is switched off.
- [ ] Take a backup file right after loading: Cloudflare keeps no history for the first minute or two.
- [ ] If a custom domain is added, switch on "Always Use HTTPS" for it.
