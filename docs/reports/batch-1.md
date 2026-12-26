# Batch 1: locally tested Cloudflare build

## Task 2b: Close two gaps in the adapter

- **Status:** done
- **Date:** 2026-12-26
- **Commits:** `fb07d9d` Make the SQLite adapter refuse bad parameters and run every statement in exec.
- **Pushed:** no. The plan asks to push after Tasks 7, 10 and 13.

### What changed
- `tests/cloud-adapter.test.js`: checks that the adapter itself refuses `undefined` and booleans, that one `exec` can create two tables, and that `INSERT ... RETURNING` completes.
- `cloudflare/sqlite-adapter.js`: throws `TypeError` for `undefined` and boolean parameters; splits multi-statement `exec`; `run` and `exec` read the cursor to the end.
- `tests/helpers/fake-storage.js`: runs every statement of a multi-statement string.

### Tests
- New test, failing first: `node tests/cloud-adapter.test.js`

```
  ✗ the adapter itself refuses undefined
  ✗ the adapter itself refuses a boolean
  ✗ several statements in one exec all run — ["a"]

Result: 7 passed, 3 failed
```

- New test, after the work: `node tests/cloud-adapter.test.js`

```
  ✓ run reports the new id
  ✓ get of nothing is null
  ✓ a throw inside transaction rolls back
  ✓ a blob comes back as a Buffer
  ✓ undefined parameter throws like node:sqlite
  ✓ all returns the inserted rows
  ✓ the adapter itself refuses undefined
  ✓ the adapter itself refuses a boolean
  ✓ several statements in one exec all run
  ✓ INSERT RETURNING completes through run

Result: 10 passed, 0 failed
```

- Full suite: `node scripts/test-all.mjs` → `52 passed, 3 failed, 13 s` / `Failing: import-hourly.test.js, migration.test.js, shift-rates.test.js` / `No new failures.`

### Different from the plan
- The adapter also splits statements, not only `fakeStorage()`. Cloudflare `sql.exec` is treated as one statement at a time, so Task 4's schema file can still apply.
- This Node's `node:sqlite` accepts boolean parameters. The adapter still throws `TypeError` for them, as the plan asks.

### Questions or problems
none

## Task 3: Export and import

- **Status:** done
- **Date:** 2026-12-26
- **Commits:** `dd94184` Add JSON export and import so a database can move without a SQLite file.
- **Pushed:** no. The plan asks to push after Tasks 7, 10 and 13.

### What changed
- `src/portable.js`: `exportDatabase` and `importDatabase`.
- `tests/portable.test.js`: round trip, document bytes, refuse overwrite, rollback, adapter round trip.

### Tests
- New test, failing first: `node tests/portable.test.js`

```
Error [ERR_MODULE_NOT_FOUND]: Cannot find module 'C:\Users\Marco\Desktop\hrm\medix-build\src\portable.js' imported from C:\Users\Marco\Desktop\hrm\medix-build\tests\portable.test.js
```

- New test, after the work: `node tests/portable.test.js`

```
  ✓ round trip keeps every row
  ✓ the document bytes are identical
  ✓ import over existing users is refused
  ✓ a bad row near the end changes nothing
  ✓ the same round trip works through the adapter

Result: 5 passed, 0 failed
```

- Full suite: `node scripts/test-all.mjs` → `53 passed, 3 failed, 19 s` / `Failing: import-hourly.test.js, migration.test.js, shift-rates.test.js` / `No new failures.`

### Different from the plan
- After the first implementation the adapter round-trip check failed because Node returns BLOBs as `Uint8Array` and the adapter returns `Buffer`. The test now compares BLOB cells as base64. The five planned checks are unchanged.

### Questions or problems
none

## Task 4: Cloud schema file

- **Status:** done
- **Date:** 2026-12-26
- **Commits:** `6a2c1a7` Generate the Cloudflare schema from a freshly upgraded Node database.
- **Pushed:** no. The plan asks to push after Tasks 7, 10 and 13.

### What changed
- `scripts/dump-cloud-schema.mjs`: `cloudSchema()` and a script that writes `cloudflare/schema.sql`.
- `cloudflare/schema.sql`: generated CREATE TABLE then CREATE INDEX statements.
- `tests/cloud-schema.test.js`: file matches `cloudSchema()`, applies on the adapter, and loans are allowed.

### Tests
- New test, failing first: `node tests/cloud-schema.test.js`

```
Error [ERR_MODULE_NOT_FOUND]: Cannot find module 'C:\Users\Marco\Desktop\hrm\medix-build\scripts\dump-cloud-schema.mjs' imported from C:\Users\Marco\Desktop\hrm\medix-build\tests\cloud-schema.test.js
```

- New test, after the work: `node tests/cloud-schema.test.js`

```
  ✓ cloudflare/schema.sql is up to date
  ✓ it applies to an empty adapter database
  ✓ approval requests accept loans

Result: 3 passed, 0 failed
```

- Full suite: `node scripts/test-all.mjs` → `54 passed, 3 failed, 20 s` / `Failing: import-hourly.test.js, migration.test.js, shift-rates.test.js` / `No new failures.`

### Different from the plan
nothing

### Questions or problems
none

## Task 5: Files without a filesystem

- **Status:** done
- **Date:** 2026-12-26
- **Commits:** `ebe1d6d` Read fonts, logo, and the import template through bundled files.
- **Pushed:** no. The plan asks to push after Tasks 7, 10 and 13.

### What changed
- `src/files.js`: `readBundled` and `provideFiles`.
- `tests/files.test.js`: provided name wins over disk; payslip from provided files matches disk.
- `src/db.js`: `fileURLToPath(import.meta.url)` is guarded so a non-file URL does not crash import.
- `src/pdf/font.js`: loads the map and TTF through `readBundled`, no `readdirSync`.
- `src/pdf/document.js`: `readPng` accepts a Buffer.
- `src/payslip-pdf.js`: logo comes from `readBundled`.
- `src/api/imports.js`: template route sends `ctx.res.end(bytes)` with the same headers.

### Tests
- New test, failing first: `node tests/files.test.js`

```
Error [ERR_MODULE_NOT_FOUND]: Cannot find module 'C:\Users\Marco\Desktop\hrm\medix-build\src\files.js' imported from C:\Users\Marco\Desktop\hrm\medix-build\tests\files.test.js
```

- New test, after the work: `node tests/files.test.js`

```
  ✓ a provided name is returned instead of the disk file
  ✓ a payslip from provided files is byte-identical to disk

Result: 2 passed, 0 failed
```

- Full suite: `node scripts/test-all.mjs` → `55 passed, 3 failed, 22 s` / `Failing: import-hourly.test.js, migration.test.js, shift-rates.test.js` / `No new failures.`

### Different from the plan
nothing

### Questions or problems
none

## Task 7: Shared request handling and the request adapter

- **Status:** done
- **Date:** 2026-12-26
- **Commits:** `475bc8a` Share request handling between Node and the Cloudflare request adapter.
- **Pushed:** yes, to `andrownader/medix-hrm` after Task 7, as the plan asks.

### What changed
- `src/app.js`: `createApi` with security headers, sign-in gates, page gate, error handling, and `refresh()`.
- `cloudflare/node-bridge.js`: `runNodeHandler`; overwrites `x-forwarded-for` and sets `socket.encrypted`.
- `server.js`: `/api/*` goes through `createApi`; static responses still get the same security headers.
- `tests/cloud-bridge.test.js`: health, cookie, forged header, setup off, security headers.

### Tests
- New test, failing first: `node tests/cloud-bridge.test.js`

```
Error [ERR_MODULE_NOT_FOUND]: Cannot find module 'C:\Users\Marco\Desktop\hrm\medix-build\src\app.js' imported from C:\Users\Marco\Desktop\hrm\medix-build\tests\cloud-bridge.test.js
```

- New test, after the work: `node tests/cloud-bridge.test.js`

```
  ✓ health answers
  ✓ sign-in sets the session cookie
  ✓ the cookie is accepted
  ✓ the caller address replaces a forged header
  ✓ setup is refused when switched off
  ✓ security headers are present
  ✓ setup status reports required false

Result: 7 passed, 0 failed
```

- Full suite: `node scripts/test-all.mjs` → `56 passed, 3 failed, 11 s` / `Failing: import-hourly.test.js, migration.test.js, shift-rates.test.js` / `No new failures.`

### Different from the plan
- The test also checks that `/api/setup/status` reports `required: false` when setup is switched off.

### Questions or problems
none

## Task 9: Worker, Durable Object and static files

- **Status:** done
- **Date:** 2026-12-26
- **Commits:** `116e836` Run the HRM API in a SQLite Durable Object behind Wrangler.
- **Pushed:** yes, to `andrownader/medix-hrm` after Task 10, as the plan asks.

### What changed
- `wrangler.jsonc`: Worker `medix-hrm`, Durable Object `Hrm` as `HRM`, static assets from `public/`.
- `cloudflare/worker.js`: forwards each request to the named object.
- `cloudflare/hrm-object.js`: applies `cloudflare/schema.sql` when `app_meta` is missing; serves the API with setup off.
- `cloudflare/files.js`: provides the schema, font, logo and import template to the object.
- `public/_headers`: security headers, HSTS, and the template download name.
- `tests/helpers/wrangler.js`: `startCloud({ port, vars })`.
- `tests/cloud-smoke.test.js`: health, pages, security headers, setup refused.
- `package.json` / `package-lock.json`: `wrangler` as a dev dependency.
- `src/db.js` and `src/backup.js`: load `node:sqlite` only when Node is running, so the Worker bundle does not import it.

### Tests
- New test, failing first: `node tests/cloud-smoke.test.js`

```
Error [ERR_MODULE_NOT_FOUND]: Cannot find module 'C:\Users\Marco\Desktop\hrm\medix-build\tests\helpers\wrangler.js' imported from C:\Users\Marco\Desktop\hrm\medix-build\tests\cloud-smoke.test.js
```

- New test, after the work: `node tests/cloud-smoke.test.js`

```
  ✓ health
  ✓ the app loads
  ✓ kiosk and check-in pages load by name
  ✓ an unknown page falls back to the app
  ✓ assets carry the security headers
  ✓ setup is refused

Result: 6 passed, 0 failed
```

- Full suite: `node scripts/test-all.mjs` → `57 passed, 3 failed, 13 s` / `Failing: import-hourly.test.js, migration.test.js, shift-rates.test.js` / `No new failures.`

### Different from the plan
- `wrangler.jsonc` also has a Text rule for `**/*.sql` so the object can import the schema file.
- `src/db.js` and `src/backup.js` load `node:sqlite` through `process.getBuiltinModule`, because a static import stopped the Worker from starting.
- The test helper starts `node_modules/wrangler/bin/wrangler.js` directly.

### Questions or problems
none

## Task 10: Import, backup and the sign-in limit

- **Status:** done
- **Date:** 2026-12-26
- **Commits:** `fa6487a` Add cloud import, backup, restore refusal, and the sign-in limit.
- **Pushed:** yes, to `andrownader/medix-hrm` after Task 10, as the plan asks.

### What changed
- `cloudflare/routes.js`: import, backup, restore 410, and recover.
- `cloudflare/login-limit.js`: `createLoginLimiter` on table `login_failures`.
- `cloudflare/hrm-object.js`: creates `login_failures`, handles the cloud routes, returns 429 after 20 failed sign-ins from one address.
- `tests/cloud-import.test.js`: import, backup, restore, old cookie, sign-in limit with a forged `X-Forwarded-For`, recover key, missing `IMPORT_KEY`.

### Tests
- New test, failing first: `node tests/cloud-import.test.js`

```
  ✗ wrong key is refused — {"status":404}
  ✗ the demo data imports — {"status":404}
  ✗ a second import is refused — {"status":404}
  ✗ the owner signs in — {"status":401}
  ✓ an old cookie is a clean 401
  ✗ backup holds every table — {"status":401}
  ✗ restore is gone — {"status":401}
  ✗ the 21st failure is refused — {"statuses":[401,401,401,401,401,401,401,401,401,401,401,401,401,401,401,401,401,401,401,401,401]}
  ✗ recovery needs the key — {"status":404}
  ✓ without a key the import does not exist

Result: 2 passed, 8 failed
```

- New test, after the work: `node tests/cloud-import.test.js`

```
  ✓ wrong key is refused
  ✓ the demo data imports
  ✓ a second import is refused
  ✓ the owner signs in
  ✓ an old cookie is a clean 401
  ✓ backup holds every table
  ✓ restore is gone
  ✓ the 21st failure is refused
  ✓ recovery needs the key
  ✓ without a key the import does not exist

Result: 10 passed, 0 failed
```

- Full suite: `node scripts/test-all.mjs` → `58 passed, 3 failed, 57 s` / `Failing: import-hourly.test.js, migration.test.js, shift-rates.test.js` / `No new failures.`

### Different from the plan
- The Durable Object accepted `PRAGMA defer_foreign_keys = ON` during the demo import, so tables were not reordered.
- Recovery with a correct key is not exercised locally, as the plan says.

### Questions or problems
none

## Task 8: Yearly work

- **Status:** done
- **Date:** 2026-12-26
- **Commits:** `57d1e71` Add once-a-year leave balances, shift entitlements, and holidays.
- **Pushed:** yes, to `andrownader/medix-hrm` after Task 13, as the plan asks.

### What changed
- `src/services/year-start.js`: `runYearStart(db, now)`, once per year, in one transaction.
- `src/migrations.js`: exports `ensureShiftEntitlements`, `backfillLeaveBalances`, and `ensureHolidayCalendar` with optional year arguments; defaults keep today's behaviour.
- `tests/year-start.test.js`: next-year balances, shift entitlement 21, holidays, second run, deleted holiday.

### Tests
- New test, failing first: `node tests/year-start.test.js`

```
Error [ERR_MODULE_NOT_FOUND]: Cannot find module 'C:\Users\Marco\Desktop\hrm\medix-build\src\services\year-start.js' imported from C:\Users\Marco\Desktop\hrm\medix-build\tests\year-start.test.js
```

- New test, after the work: `node tests/year-start.test.js`

```
  ✓ every active employee has next year balances
  ✓ shift employees get the shift entitlement
  ✓ holidays for the year after are added
  ✓ a second run does nothing
  ✓ a deleted holiday stays deleted

Result: 5 passed, 0 failed
```

- Full suite: `node scripts/test-all.mjs` → `59 passed, 3 failed, 17 s` / `Failing: import-hourly.test.js, migration.test.js, shift-rates.test.js` / `No new failures.`

### Different from the plan
nothing

### Questions or problems
none

## Task 11: The timer

- **Status:** done
- **Date:** 2026-12-26
- **Commits:** `a79b6e2` Run notification, yearly, and leave-grant work on a Durable Object alarm.
- **Pushed:** yes, to `andrownader/medix-hrm` after Task 13, as the plan asks.

### What changed
- `cloudflare/tick.js`: `runTick` runs notification rules, email, WhatsApp, year start, then the daily leave grant; each step catches its own error.
- `cloudflare/hrm-object.js`: sets an alarm when none exists; `alarm()` runs `runTick` and always schedules the next one 30 minutes ahead.
- `tests/cloud-tick.test.js`: new employee balances, a failing notification step, `runTick` never rejects.

### Tests
- New test, failing first: `node tests/cloud-tick.test.js`

```
Error [ERR_MODULE_NOT_FOUND]: Cannot find module 'C:\Users\Marco\Desktop\hrm\medix-build\cloudflare\tick.js' imported from C:\Users\Marco\Desktop\hrm\medix-build\tests\cloud-tick.test.js
```

- New test, after the work: `node tests/cloud-tick.test.js`

```
[hrm] notification rules failed: notification step failed
  ✓ a new employee on a shift gets balances on the next tick
  ✓ a failing notification step does not stop the leave work
  ✓ runTick never rejects

Result: 3 passed, 0 failed
```

- Full suite: `node scripts/test-all.mjs` → `60 passed, 3 failed, 19 s` / `Failing: import-hourly.test.js, migration.test.js, shift-rates.test.js` / `No new failures.`

### Different from the plan
nothing

### Questions or problems
none

## Task 6: Changes a public address and the free plan need

- **Status:** done
- **Date:** 2026-12-26
- **Commits:** `ed6691f` Fit search, uploads, and new-account passwords to a public free-plan address.
- **Pushed:** yes, to `andrownader/medix-hrm` after Task 13, as the plan asks.

### What changed
- `src/auth.js`: `temporaryPassword()`.
- `src/config.js`: `randomTempPasswords` from `HRM_RANDOM_TEMP_PASSWORDS`.
- `src/api/employees.js` and `src/api/attendance.js`: name search uses `instr(lower(column), lower(?))`.
- `src/api/employees.js` and `src/api/imports.js`: with the flag on and no password sent, each new account gets its own password.
- `src/documents.js`, `public/js/dict.js`, `public/js/views/employees.js`, `tests/document-upload.test.js`: document limit 7 MB.
- `public/js/views/import-employees.js`: lists username and password once after accounts are created.
- `tests/public-address.test.js`: long Arabic search, case-insensitive Latin search, random temporary passwords.

### Tests
- New test, failing first: `node tests/public-address.test.js`

```
  ✓ a long Arabic name is found
  ✓ latin search ignores case
  ✗ 12345 signs nobody new in — {"status":200,"roster":200}
  ✗ each new account gets its own password — {"count":3}
  ✓ the temporary password signs in and must be changed

Result: 3 passed, 2 failed
```

- New test, after the work: `node tests/public-address.test.js`

```
  ✓ a long Arabic name is found
  ✓ latin search ignores case
  ✓ 12345 signs nobody new in
  ✓ each new account gets its own password
  ✓ the temporary password signs in and must be changed

Result: 5 passed, 0 failed
```

- Full suite: `node scripts/test-all.mjs` → `61 passed, 3 failed, 15 s` / `Failing: import-hourly.test.js, migration.test.js, shift-rates.test.js` / `No new failures.`

### Different from the plan
- Search also uses `instr` for employee code, email and job title, because a long Arabic `LIKE` pattern would still hit those columns on Cloudflare.
- `config.randomTempPasswords` is read when asked, so the Durable Object sees the Worker setting after startup.

### Questions or problems
none

## Task 12: Whole-system check on the local cloud build

- **Status:** done
- **Date:** 2026-12-26
- **Commits:** `e4a6fc7` Check the local cloud build end to end, including backup of large documents.
- **Pushed:** yes, to `andrownader/medix-hrm` after Task 13.

### What changed
- `tests/cloud-flow.test.js`: demo import, password change, search, check-in, leave chain, payroll, payslip, Excel, 6 MB documents, balances, backup into a second object, Node startup compare.
- `src/portable.js`: skips `__miniflare` tables that the local Wrangler runtime adds.
- `cloudflare/routes.js`: import body limit raised so a backup with three 6 MB documents can be imported.

### Tests
- New test, failing first: `node tests/cloud-flow.test.js`

```
  ✓ demo data imports
  ✓ the owner signs in
  ✓ a new employee is created with a temporary password
  ✓ the new account must change its password
  ✓ forced password change succeeds
  ✓ search finds the long Arabic name
  ✓ check-in succeeds
  ✓ leave request is created
  ✓ leave passes every approval level
  ✓ a payroll run is prepared
  ✓ the payroll run is approved
  ✓ recompute after approval is refused
  ✗ payslip PDF starts with %PDF — {"status":403,"head":"{\"error\""}
  ✓ Excel export opens
  ✓ a 6 MB document uploads and downloads byte-for-byte
  ✓ a new employee has leave balances
  ✓ backup holds every table
  ✗ the backup imports into a second object — {"status":413,"body":{"error":{"code":"too_large","message":"Body too large"}}}
  ✗ the second object holds identical tables — {"diffs":["__miniflare_do_name","app_meta","approval_policies","approval_requests","approval_steps","attendance_corrections","attendance_events","attendance_records","branches","companies","deduction_requests","department_shifts","departments","employee_documents","employee_shift_rates","employee_shifts","employees","holidays","kiosk_devices","leave_balances","leave_request_shifts","leave_requests","leave_types","loan_deductions","loans","notification_outbox","notifications","payroll_adjustments
```

The first run then stopped:

```
Error: unknown table: __miniflare_do_name
```

- New test, after the work: `node tests/cloud-flow.test.js`

```
  ✓ demo data imports
  ✓ the owner signs in
  ✓ a new employee is created with a temporary password
  ✓ the new account must change its password
  ✓ forced password change succeeds
  ✓ search finds the long Arabic name
  ✓ check-in succeeds
  ✓ leave request is created
  ✓ leave passes every approval level
  ✓ a payroll run is prepared
  ✓ the payroll run is approved
  ✓ recompute after approval is refused
  ✓ payslip PDF starts with %PDF
  ✓ Excel export opens
  ✓ a 6 MB document uploads and downloads byte-for-byte
  ✓ a new employee has leave balances
  ✓ backup holds every table
  ✓ the backup imports into a second object
  ✓ the second object holds identical tables
  ✓ Node startup changes only the differences part 4 allows

Result: 20 passed, 0 failed
```

- Full suite: `node scripts/test-all.mjs` → `62 passed, 3 failed, 23 s` / `Failing: import-hourly.test.js, migration.test.js, shift-rates.test.js` / `No new failures.`

### Different from the plan
- The payslip is printed by the employee whose sheet it is. The demo owner is not on the payslip printer list.
- Import accepts 50 MB, because three 6 MB documents become about 24 MB as base64 and the Task 10 limit of 20 MB refused that backup.
- Export skips `__miniflare` tables from local Wrangler. They are not company data.
- The second-object compare ignores `sessions`, `audit_logs`, and `users.last_login_at`, because signing in to download the second backup writes those.

### Questions or problems
none

## Task 13: Data preparation script

- **Status:** done
- **Date:** 2026-12-26
- **Commits:** `54e5d6a` Prepare a demo database copy for cloud import without touching the source.
- **Pushed:** yes, to `andrownader/medix-hrm` after Task 13, as the plan asks.

### What changed
- `scripts/prepare-cloud-data.mjs`: copies the source, upgrades it, deletes sessions and orphan corrections, replaces `12345` passwords, sets `year_start.<year>`, checks foreign keys, writes `export.json` and `passwords.csv`, prints counts only. Refuses an output folder inside the project.
- `tests/prepare-cloud-data.test.js`: source untouched, no `12345` left, two passwords listed, orphans and sessions gone, inside-project output refused, no personal name printed.
- `tests/helpers/wrangler.js`: waits until the port is free before start and after stop, and does not inherit `IMPORT_KEY` unless the test passed it.

### Tests
- New test, failing first: `node tests/prepare-cloud-data.test.js`

```
  ✓ the source file is untouched
  ✗ no account still has 12345 — {"weak":-1,"status":1}
  ✗ both new passwords are listed — {"csvLines":0}
  ✗ orphan and sessions are gone — {"orphans":-1,"sessions":-1}
  ✓ an output folder inside the project is refused
  ✓ nothing personal is printed

Result: 3 passed, 3 failed
```

- New test, after the work: `node tests/prepare-cloud-data.test.js`

```
  ✓ the source file is untouched
  ✓ no account still has 12345
  ✓ both new passwords are listed
  ✓ orphan and sessions are gone
  ✓ an output folder inside the project is refused
  ✓ nothing personal is printed

Result: 6 passed, 0 failed
```

- Full suite, first run: `node scripts/test-all.mjs` → `62 passed, 4 failed, 33 s` / `Failing: cloud-import.test.js, import-hourly.test.js, migration.test.js, shift-rates.test.js` / `NEW FAILURES: 1`

```
  ✗ without a key the import does not exist — {"status":403}
```

- Full suite, after the helper wait: `node scripts/test-all.mjs` → `63 passed, 3 failed, 16 s` / `Failing: import-hourly.test.js, migration.test.js, shift-rates.test.js` / `No new failures.`

### Different from the plan
- The first suite run after Task 13 failed `cloud-import.test.js` because the second `wrangler dev` on the same port answered from the previous process, which still had `IMPORT_KEY`. The helper now waits for the port to go free. A later full suite passed.

### Questions or problems
none
