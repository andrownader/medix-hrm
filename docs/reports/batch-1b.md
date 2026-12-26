# Batch 1b: fixes before go-live

## F1: Accounts from the employee screens

- **Status:** done
- **Date:** 2026-12-26
- **Commits:** pending
- **Pushed:** no. The batch asks to push at the end.

### What changed
- `tests/access-rules.test.js`: starts a demo server and checks that an account made from the employee form stays an employee when a role is sent, and that HR is refused on the owner's PIN, active and archive routes.
- `src/api/employees.js`: accounts created from the employee screens always get the employee role. PIN, active and archive on an account whose role is not employee are allowed only for a super admin, and never on the last active super admin.

### Tests
- New test, failing first: `node tests/access-rules.test.js`

```
  ✗ HR sending a role gets an employee — {"status":200,"role":"super_admin"}
  ✗ HR gets 403 on the owner PIN route — {"status":200}
  ✗ HR gets 403 on the owner active route — {"status":200}
  ✗ HR gets 403 on the owner archive route — {"status":200}

Result: 0 passed, 4 failed
```

- New test, after the work: `node tests/access-rules.test.js`

```
  ✓ HR sending a role gets an employee
  ✓ HR gets 403 on the owner PIN route
  ✓ HR gets 403 on the owner active route
  ✓ HR gets 403 on the owner archive route

Result: 4 passed, 0 failed
```

- Full suite: `node scripts/test-all.mjs`

```
64 passed, 3 failed, 16 s
Failing: import-hourly.test.js, migration.test.js, shift-rates.test.js
No new failures.
```

### Different from the plan
nothing

### Questions or problems
none
