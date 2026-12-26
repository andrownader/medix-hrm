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
- **Pushed:** pending until this section is committed; the plan asks to push after Task 7.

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
