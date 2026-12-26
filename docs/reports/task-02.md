# Task 02: Database adapter

- **Status:** done
- **Date:** 2026-12-26
- **Commits:** `fb04446` Add a SQLite adapter so the existing query helpers can run on Durable Object storage.
- **Pushed:** no. The plan for this task asks for a commit, not a push. The earlier docs commit `b7d6a58` is also still local.

## What changed
- `tests/cloud-adapter.test.js`: new test for the adapter, using `transaction`, `run`, `get` and `all` from `src/db.js`.
- `tests/helpers/fake-storage.js`: in-memory Durable Object storage stand-in over `node:sqlite`.
- `cloudflare/sqlite-adapter.js`: `createSqliteAdapter(storage)` with `prepare().all/get/run`, `exec`, `close` and `transaction`.
- `src/db.js`: `transaction(db, fn)` calls `db.transaction(fn)` when that function exists.

## Tests
- New test, failing first: `node tests/cloud-adapter.test.js`

```
Error [ERR_MODULE_NOT_FOUND]: Cannot find module 'C:\Users\Marco\Desktop\hrm\medix-build\cloudflare\sqlite-adapter.js' imported from C:\Users\Marco\Desktop\hrm\medix-build\tests\cloud-adapter.test.js
```

- New test, after the work: `node tests/cloud-adapter.test.js`

```
  ✓ run reports the new id
  ✓ get of nothing is null
  ✓ a throw inside transaction rolls back
  ✓ a blob comes back as a Buffer
  ✓ undefined parameter throws like node:sqlite
  ✓ all returns the inserted rows

Result: 6 passed, 0 failed
```

- Full suite: 52 passed, 3 failed. Failing files: `import-hourly.test.js`, `migration.test.js`, `shift-rates.test.js`.

## Different from the plan
- The new test also checks that `all` returns the inserted rows. The plan listed five checks; this one is extra.
- `fakeStorage()` also has `close()`, so the adapter's `close()` can shut the in-memory database. The required storage shape is unchanged.

## Questions or problems
none
