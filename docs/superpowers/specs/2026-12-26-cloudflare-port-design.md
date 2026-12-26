# MEDIX HRM on Cloudflare's free plan: design

Status: approved 2026-12-26. Nothing is built. Plan: `docs/superpowers/plans/2026-12-26-cloudflare-port.md`. Checked once against the code by a fresh reviewer.

## Intent

Put the current system online for the customer at no monthly cost, behaving as it does today, with
its current data. Grok Build does the building; Claude leads and reviews.

**Goals**
- Same screens, rules and Arabic text as today.
- All current data carried over and checked.
- Workers Free plan only.
- No default or guessable password reachable from the internet.

**Not in this piece of work:** structure and UI/UX changes, the full security and performance
audit, email and WhatsApp sending, a custom domain (can be added later).

**Would count as failure:** payroll or leave figures that differ from the current system; employee
data in GitHub; a public address where anyone can claim an account.

## What the test showed (2026-12-26, Workers Free)

| Finding | Consequence |
| --- | --- |
| A Durable Object ran every password check (51 ms CPU for one, 1.4 s for 30) | All system logic runs inside a Durable Object |
| A plain Worker was stopped on single checks (limit seen at 20 ms) | The front Worker only forwards requests |
| `PRAGMA foreign_keys = OFF` is ignored | Broken rows must be fixed before import; table rebuilds use `PRAGMA defer_foreign_keys` |
| All other SQL checks passed | The current SQL can stay |

## Approaches

| | How | Trade-off |
| --- | --- | --- |
| **A. Same code, two adapters (chosen)** | The app runs inside one SQLite Durable Object; a database adapter and a request adapter stand in for Node | Smallest change; business rules untouched; the Node version and its tests keep working |
| B. Move to D1 | Rewrite about 700 database calls as async | Much more risk; D1 free allows 50 queries per request; hashing would still need a Durable Object |
| C. Rewrite on a web framework, D1 or Supabase | New backend | The most work, nothing gained for this goal |

One object for everything is deliberate: one company, about 40 accounts, and the data must change
in single transactions.

## Parts

### 1. Front Worker (`cloudflare/worker.js`)
- `/api/*` goes to the object `HRM` (name from a setting, `main` by default; location hint `weur`).
- Everything else is served from `public/` as static assets, which does not run the Worker.
- Assets config: `run_worker_first: ["/api/*"]`, `not_found_handling: "single-page-application"`,
  `html_handling: "none"` so `.html` addresses keep working.
- A `_headers` file repeats the security headers from `server.js` and names the `.xlsx` template.

### 2. Shared request handling (`src/app.js`)
Move the request handler, sign-in gates, page gate and error handling out of `server.js` into one
function used by both `server.js` and the Durable Object. Node behaviour does not change.

### 3. Database adapter (`cloudflare/sqlite-adapter.js`)
Offers what the code already uses (`prepare().all/get/run`, `exec`, `close`) over `ctx.storage.sql`.
- `run` returns `changes` and `lastInsertRowid` (from `changes()` and `last_insert_rowid()`).
- BLOBs come back as `ArrayBuffer`; return `Buffer`, or documents will not download.
- `transaction()` in `src/db.js` uses `ctx.storage.transactionSync` when the adapter provides it.

### 4. No startup upgrades on Cloudflare
The object never runs `applyMigrations` or `ensureReferenceData`. Reasons:
- On a new database they cannot run there: several use `BEGIN` directly (`migrations.js` lines 633,
  820, 1248, 1487, 1708), and one of those always runs on a new database.
- An object restarts often, and each start would undo owner changes: removed role permissions, the
  leave approval chain, a 250 m geofence, deleted holidays.

Instead:
- Tables are created from a final schema file, generated from a freshly upgraded empty Node
  database. A test fails if the two drift apart.
- Data arrives already upgraded (see 9).
- Later schema changes are numbered steps that run once, inside a transaction.

**One intended difference from today:** those owner changes now stay. Today a restart reverts them.

### 5. Timer work
A Durable Object alarm every 30 minutes, set again after each run, does what `setInterval` does
today: notification rules and the daily `grantLeaveYearIfDue`. On the first run of a new year it
also does, in this order:
1. `grantLeaveYear` (employees with a shift, from the shift's entitlement);
2. the shift entitlement rows for the year;
3. `backfillLeaveBalances` (everyone without a row, mostly employees with no shift);
4. the fixed holidays for the following year.

Step 3 matters: the yearly grant skips employees with no shift, and today only the startup code
gives them balances. On a copy of the data, dated 2 January 2027, grant-then-backfill produced the
same 102 balance rows as today's code.

### 6. Request adapter
Builds the `req` and `res` objects the handlers expect. It **overwrites** `x-forwarded-for` with
`CF-Connecting-IP`, so a caller cannot fake the address in the audit log.

### 7. Things Node did that change

| Today | On Cloudflare |
| --- | --- |
| Font, payslip logo, schema, import template read from disk | Bundled with the Worker |
| Module-level `import.meta.url` / file paths | Guarded so the bundle loads |
| `SESSION_SECRET` file beside the database | Worker secret, 32+ characters |
| Environment variables | `NODE_ENV=production`, `HRM_DEMO=0`, `COOKIE_SECURE=1` |
| First-run setup screen | **Switched off**, or anyone could claim the admin account |
| `VACUUM INTO` backup, restart-based restore | See 8 |

### 8. Changes needed because of the free plan and a public address
- **Search:** a `LIKE` pattern is limited to 50 bytes, about 24 Arabic letters. Name search in
  `employees.js` and `attendance.js` uses `instr(lower(column), lower(?)) > 0`.
- **Documents:** a row is limited to 8 MB. The upload limit drops from 10 MB to 7 MB, message and
  screen text included. No documents are stored yet.
- **New accounts:** today they get `12345` (`employees.js:372`, `imports.js:209`). On Cloudflare
  each gets a random temporary password, shown once on screen. Node keeps its behaviour.
- **Guessing:** today only the account locks (5 tries, 15 minutes). Add a limit per caller address:
  20 failed sign-ins in 15 minutes, then refuse.
- **Daily allowance:** 100,000 requests, 5 million rows read, 100,000 rows written. If exceeded,
  the system stops until 00:00 UTC (2 a.m. in Cairo in winter). Expected use is far below.

**Backup and restore**
- `GET /api/admin/backup` (super admin) returns every table as one JSON file. Take one after each
  payroll approval.
- A real `.sqlite` copy can be pulled with `cf durable-objects export`.
- Within 30 days: restore with the object's point-in-time recovery (confirm it during the build).
- Older: point the setting at a new object name, import the JSON backup into it (needs a new
  one-time key). The old object is left untouched.

### 9. Moving the data
A script on the development computer. The raw database is never uploaded or committed.
1. Copy `data/hrm.sqlite` and run today's startup upgrade on the copy. On the delivered data this
   changes nothing now.
2. Delete the sign-in sessions.
3. Leave out 9 attendance-correction rows that point to deleted attendance days. They are from a
   November payroll rehearsal and no screen can show them. Copied as they are, the next new
   attendance days would take those ids and show these notes as their own history.
4. Give each account still on `12345` (33 of 36) its own temporary password, to be changed at first
   sign-in. Write the list to a private file outside the project for the owner.
5. Check there are no broken references, export to JSON.
6. Send it once to `POST /api/admin/import`: needs a one-time secret key, works only while there are
   no users, runs as one transaction with `defer_foreign_keys`.
7. Compare row counts table by table, delete the key and the export file.

### 10. Code and deployment
- GitHub repository, public by the owner's choice (2026-12-26). `data/`, the ZIP, exports and the password list are never committed.
- Deploy with Wrangler to the customer's account. A deploy restarts the object, so a request in
  flight can fail once; deploy outside working hours.

## Checks before it counts as done

1. The existing Node tests that pass today still pass. Baseline, 2026-12-26 on Windows: 49 of 54
   files. The 5 that fail today:
   - `payslip-pdf`, `approved-month-frozen`: `src/pdf/font.js` builds its folder from
     `new URL(import.meta.url).pathname`, which breaks on Windows. Fixed with the port.
   - `import-hourly`, `shift-rates`: need `data/demo.backup.sqlite`, which was not delivered.
   - `migration`: one check fails ("every unit sits inside a shift"), on upgrading a much older
     database.
2. A new test runs the Cloudflare build locally (`wrangler dev`) on demo data loaded through the
   import: sign-in and forced password change, search with a long Arabic name, check-in, a leave
   through its approval chain, a payroll run and approval, payslip PDF, Excel export, document
   upload and download byte-for-byte, a new employee with balances, backup then import.
3. The year change, with the date forced to January: balances and holidays appear once.
4. After test 2, export and run today's Node startup on it: it may change only what part 4 lists.
   Anything else is a startup step the Cloudflare build still needs.
5. Online: row counts match, the November payroll totals match, the leave balances match, one
   payslip opens correctly, `12345` signs nobody in, and the setup screen refuses.
6. CPU time of a payroll run and a payslip is read from the logs.

## Decisions for the owner

- Is the current system in daily use anywhere? If so, the data is copied again on switch day and
  the old one stops being used from then.
- Who hands out the temporary passwords?
- The data will sit on Cloudflare's servers, most likely in Europe.

## Left to the builder

File layout inside `cloudflare/`, how assets are bundled, the JSON export shape, and test helpers.
