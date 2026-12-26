# Batch 1b: fixes before go-live

## F1: Accounts from the employee screens

- **Status:** done
- **Date:** 2026-12-26
- **Commits:** `b92175a` Keep employee-screen accounts as employees and refuse HR on owner account actions.
- **Pushed:** yes, to `andrownader/medix-hrm` at the end of the batch.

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

## F2: Payslip printers

- **Status:** done
- **Date:** 2026-12-26
- **Commits:** `4aabde7` Match payslip printers on staff usernames and refuse employee emails that copy a login name.
- **Pushed:** yes, to `andrownader/medix-hrm` at the end of the batch.

### What changed
- `tests/access-rules.test.js`: creates the three named printer accounts, prints a payslip with each, and checks that a new employee whose email is a printer username or has no `@` is refused.
- `src/payslip-access.js`: a printer match uses the account username, or the email only when the account role is not employee. Employee emails must contain `@` and must not equal an existing username.
- `src/api/employees.js`: create and edit refuse an employee email that fails that check.
- `src/api/users.js`: creating an employee-role account, or changing a role to employee, applies the same email check.

### Tests
- New test, failing first: `node tests/access-rules.test.js`

```
  ✓ the three named printer accounts are created
  ✓ the three named accounts still print
  ✗ a new employee with such an email is refused — {"usernameEmail":200,"bareEmail":200}

Result: 6 passed, 1 failed
```

- New test, after the work: `node tests/access-rules.test.js`

```
  ✓ HR sending a role gets an employee
  ✓ HR gets 403 on the owner PIN route
  ✓ HR gets 403 on the owner active route
  ✓ HR gets 403 on the owner archive route
  ✓ the three named printer accounts are created
  ✓ the three named accounts still print
  ✓ a new employee with such an email is refused

Result: 7 passed, 0 failed
```

- Full suite: `node scripts/test-all.mjs`

```
64 passed, 3 failed, 26 s
Failing: import-hourly.test.js, migration.test.js, shift-rates.test.js
No new failures.
```

### Different from the plan
nothing

### Questions or problems
none

## F3: Approval seat

- **Status:** done
- **Date:** 2026-12-26
- **Commits:** `c914b0f` Let only the named manager decide a named department or shift approval step.
- **Pushed:** yes, to `andrownader/medix-hrm` at the end of the batch.

### What changed
- `tests/access-rules.test.js`: raises a permission request, then checks that another department's manager is refused and does not see it, and that the named manager can sign.
- `src/services/approvals.js`: when a step names a person, only that person may decide it or see it in the inbox. Unnamed account seats keep the existing role and empty-seat cover rules.

### Tests
- New test, failing first: `node tests/access-rules.test.js`

```
  ✗ another department's manager gets 403 and an empty inbox — {"status":200,"inbox":[3],"approvalId":3,"permission":200}
  ✗ the named one signs — {"status":403,"body":{"error":{"code":"forbidden","message":"You are not the approver for this step","details":null}}}

Result: 7 passed, 2 failed
```

- New test, after the work: `node tests/access-rules.test.js`

```
  ✓ HR sending a role gets an employee
  ✓ HR gets 403 on the owner PIN route
  ✓ HR gets 403 on the owner active route
  ✓ HR gets 403 on the owner archive route
  ✓ the three named printer accounts are created
  ✓ the three named accounts still print
  ✓ a new employee with such an email is refused
  ✓ another department's manager gets 403 and an empty inbox
  ✓ the named one signs

Result: 9 passed, 0 failed
```

- Full suite: `node scripts/test-all.mjs`

```
64 passed, 3 failed, 48 s
Failing: import-hourly.test.js, migration.test.js, shift-rates.test.js
No new failures.
```

### Different from the plan
nothing

### Questions or problems
none

## F4: Dates

- **Status:** done
- **Date:** 2026-12-26
- **Commits:** `85a13bd` Accept only real calendar dates and refuse ranges longer than 366 days.
- **Pushed:** yes, to `andrownader/medix-hrm` at the end of the batch.

### What changed
- `tests/limits.test.js`: asks reports, leaves and permissions for year 275000 and `2026-02-31`, and checks each answer is 400 in under 100 ms.
- `src/time.js`: a date is accepted only when it is a real `YYYY-MM-DD` day. A from/to or start/end pair may cover at most 366 days. `eachDate` stops on a bad or oversized range.
- `src/api/reports.js`, `src/api/leaves.js`, `src/api/attendance.js`, `src/api/holidays.js`, `src/api/employees.js`: those checks run on the routes that take a date or a date range.

### Tests
- New test, failing first: `node tests/limits.test.js`

```
  ✗ reports year 275000 gives 400 in under 100 ms — {"status":200,"ms":3}
  ✗ reports 2026-02-31 gives 400 in under 100 ms — {"status":200,"ms":1}
  ✓ leaves year 275000 gives 400 in under 100 ms
  ✓ leaves 2026-02-31 gives 400 in under 100 ms
  ✓ permissions year 275000 gives 400 in under 100 ms
  ✗ permissions 2026-02-31 gives 400 in under 100 ms — {"status":200,"ms":5}

Result: 3 passed, 3 failed
```

- New test, after the work: `node tests/limits.test.js`

```
  ✓ reports year 275000 gives 400 in under 100 ms
  ✓ reports 2026-02-31 gives 400 in under 100 ms
  ✓ leaves year 275000 gives 400 in under 100 ms
  ✓ leaves 2026-02-31 gives 400 in under 100 ms
  ✓ permissions year 275000 gives 400 in under 100 ms
  ✓ permissions 2026-02-31 gives 400 in under 100 ms

Result: 6 passed, 0 failed
```

- Full suite: `node scripts/test-all.mjs`

```
65 passed, 3 failed, 19 s
Failing: import-hourly.test.js, migration.test.js, shift-rates.test.js
No new failures.
```

### Different from the plan
nothing

### Questions or problems
none

## F7: Excel reader

- **Status:** done
- **Date:** 2026-12-26
- **Commits:** `bbfd1b8` Limit spreadsheet unpacking to the parts that are read and cap sheet size.
- **Pushed:** yes, to `andrownader/medix-hrm` at the end of the batch.

### What changed
- `tests/limits.test.js`: refuses a sheet with a cell at `ZZZZZZ1` and a sheet entry larger than 20 MB, and still reads the employee import template.
- `src/xlsx.js`: only the worksheet and shared strings are unpacked, each entry is capped at 20 MB, and a sheet may have at most 200 columns and 5,000 rows.

### Tests
- New test, failing first: `node tests/limits.test.js`

```
  ✗ a cell at ZZZZZZ1 is refused — {"status":400,"body":{"error":{"code":"bad_request","message":"Invalid array length","details":null}}}
  ✗ an oversized entry is refused — {"status":400,"body":{"error":{"code":"bad_request","message":"الملف مش قالب الاستيراد: مش لاقي صف العناوين","details":null}}}
  ✓ the template still imports

Result: 7 passed, 2 failed
```

- New test, after the work: `node tests/limits.test.js`

```
  ✓ reports year 275000 gives 400 in under 100 ms
  ✓ reports 2026-02-31 gives 400 in under 100 ms
  ✓ leaves year 275000 gives 400 in under 100 ms
  ✓ leaves 2026-02-31 gives 400 in under 100 ms
  ✓ permissions year 275000 gives 400 in under 100 ms
  ✓ permissions 2026-02-31 gives 400 in under 100 ms
  ✓ a cell at ZZZZZZ1 is refused
  ✓ an oversized entry is refused
  ✓ the template still imports

Result: 9 passed, 0 failed
```

- Full suite: `node scripts/test-all.mjs`

```
65 passed, 3 failed, 19 s
Failing: import-hourly.test.js, migration.test.js, shift-rates.test.js
No new failures.
```

### Different from the plan
nothing

### Questions or problems
none

## F5: Page gate

- **Status:** done
- **Date:** 2026-12-26
- **Commits:** `ae7c345` Refuse API paths that contain a double slash before routing.
- **Pushed:** yes, to `andrownader/medix-hrm` at the end of the batch.

### What changed
- `tests/access-rules.test.js`: unticks the employees page for HR and checks that both `/api/employees` and `/api//employees` are refused.
- `src/app.js`: a request whose path contains `//` is answered with 404 before routing.

### Tests
- New test, failing first: `node tests/access-rules.test.js`

```
  ✗ with a page unticked, both /api/employees and /api//employees are refused — {"saved":200,"plain":403,"doubled":200}

Result: 9 passed, 1 failed
```

- New test, after the work: `node tests/access-rules.test.js`

```
  ✓ HR sending a role gets an employee
  ✓ HR gets 403 on the owner PIN route
  ✓ HR gets 403 on the owner active route
  ✓ HR gets 403 on the owner archive route
  ✓ the three named printer accounts are created
  ✓ the three named accounts still print
  ✓ a new employee with such an email is refused
  ✓ another department's manager gets 403 and an empty inbox
  ✓ the named one signs
  ✓ with a page unticked, both /api/employees and /api//employees are refused

Result: 10 passed, 0 failed
```

- Full suite: `node scripts/test-all.mjs`

```
65 passed, 3 failed, 28 s
Failing: import-hourly.test.js, migration.test.js, shift-rates.test.js
No new failures.
```

### Different from the plan
nothing

### Questions or problems
none

## F6: Sessions

- **Status:** done
- **Date:** 2026-12-26
- **Commits:** `1387f71` Revoke other sessions after password, PIN, deactivation, and archive changes.
- **Pushed:** yes, to `andrownader/medix-hrm` at the end of the batch.

### What changed
- `tests/access-rules.test.js`: opens two sessions and checks the second one is refused after a password change, a PIN change, a password reset, a PIN reset, deactivation and archive.
- `src/auth.js`: `revokeSessions` ends every open session for an account, optionally keeping the current one. Wrong current passwords and PINs count toward the same lockout as a failed sign-in.
- `src/api/core.js`, `src/api/users.js`, `src/api/employees.js`: those events call `revokeSessions`. A PIN change keeps the current session.

### Tests
- New test, failing first: `node tests/access-rules.test.js`

```
  ✗ a second session gets 401 after a password change — {"changed":200,"second":200}
  ✗ a second session gets 401 after a PIN change — {"changed":200,"kept":200,"second":200,"code":"EMP-0052"}
  ✗ a second session gets 401 after a password reset — {"reset":200,"second":200,"created":200,"id":14}
  ✗ a second session gets 401 after a PIN reset — {"reset":200,"second":200}
  ✓ a second session gets 401 after deactivation
  ✓ a second session gets 401 after archive

Result: 12 passed, 4 failed
```

- New test, after the work: `node tests/access-rules.test.js`

```
  ✓ HR sending a role gets an employee
  ✓ HR gets 403 on the owner PIN route
  ✓ HR gets 403 on the owner active route
  ✓ HR gets 403 on the owner archive route
  ✓ the three named printer accounts are created
  ✓ the three named accounts still print
  ✓ a new employee with such an email is refused
  ✓ another department's manager gets 403 and an empty inbox
  ✓ the named one signs
  ✓ with a page unticked, both /api/employees and /api//employees are refused
  ✓ a second session gets 401 after a password change
  ✓ a second session gets 401 after a PIN change
  ✓ a second session gets 401 after a password reset
  ✓ a second session gets 401 after a PIN reset
  ✓ a second session gets 401 after deactivation
  ✓ a second session gets 401 after archive

Result: 16 passed, 0 failed
```

- Full suite: `node scripts/test-all.mjs`

```
65 passed, 3 failed, 45 s
Failing: import-hourly.test.js, migration.test.js, shift-rates.test.js
No new failures.
```

### Different from the plan
nothing

### Questions or problems
none

## F8: Payroll reads

- **Status:** done
- **Date:** 2026-12-26
- **Commits:** `aa33e8c` Add payroll lookup indexes so the day query no longer scans permission rows.
- **Pushed:** yes, to `andrownader/medix-hrm` at the end of the batch.

### What changed
- `tests/limits.test.js`: reads the payroll day query plan and checks it has no `SCAN`, then prepares a payroll run and checks the figures stay the same on a second read.
- `src/schema.sql`, `src/migrations.js`, `cloudflare/schema.sql`: indexes on `permission_requests(employee_id, request_date)`, `users(employee_id)`, `employee_documents(employee_id)` and `approval_requests(status, created_at)`.

### Tests
- New test, failing first: `node tests/limits.test.js`

```
  ✗ the payroll day query plan shows no SCAN — {"plan":"SEARCH ar USING INDEX sqlite_autoindex_attendance_records_1 (employee_id=? AND work_date>? AND work_date<?) | CORRELATED SCALAR SUBQUERY 1 | SCAN pr"}
  ✓ payroll figures are unchanged

Result: 10 passed, 1 failed
```

- New test, after the work: `node tests/limits.test.js`

```
  ✓ reports year 275000 gives 400 in under 100 ms
  ✓ reports 2026-02-31 gives 400 in under 100 ms
  ✓ leaves year 275000 gives 400 in under 100 ms
  ✓ leaves 2026-02-31 gives 400 in under 100 ms
  ✓ permissions year 275000 gives 400 in under 100 ms
  ✓ permissions 2026-02-31 gives 400 in under 100 ms
  ✓ a cell at ZZZZZZ1 is refused
  ✓ an oversized entry is refused
  ✓ the template still imports
  ✓ the payroll day query plan shows no SCAN
  ✓ payroll figures are unchanged

Result: 11 passed, 0 failed
```

- Full suite: `node scripts/test-all.mjs`

```
65 passed, 3 failed, 32 s
Failing: import-hourly.test.js, migration.test.js, shift-rates.test.js
No new failures.
```

### Different from the plan
nothing

### Questions or problems
none

## F9: Small safety fixes

- **Status:** done
- **Date:** 2026-12-26
- **Commits:** `ff2778f` Keep sign-in, CSV, kiosk, and document reads safer on Node and Cloudflare.
- **Pushed:** yes, to `andrownader/medix-hrm` at the end of the batch.

### What changed
- `tests/limits.test.js`: checks one sign-in error for unknown and wrong names, both forced-change routes, a CSV cell that starts with `=`, a bad URL, the kiosk clock, expired kiosk codes, and the employee document query.
- `server.js`: `new URL` runs inside the request `try`, so a bad URL answers 500 and the server keeps listening.
- `src/csv.js`: CSV cells that start with `=`, `+`, `-`, `@` or a tab get a leading `'`, unless the cell is a number. Report and payroll CSV downloads use this helper.
- `src/api/reports.js`, `src/api/payroll.js`: CSV export uses the shared helper.
- `src/auth.js`, `src/api/core.js`: unknown sign-in names are checked against a stored dummy hash, and a failed sign-in always returns the same error message.
- `src/app.js`: a forced password change can still open the PIN route, and a forced PIN change can still open the password route.
- `public/js/kiosk.js`: the countdown uses `performance.now()`, and the next token is requested after at least 5 seconds.
- `src/api/kiosk.js`: switching a kiosk off marks only unused codes that have not yet expired.
- `src/api/employees.js`: the employee page loads document rows without the file `content`.

### Tests
- New test, failing first: `node tests/limits.test.js`

```
  ✓ reports year 275000 gives 400 in under 100 ms
  ✓ reports 2026-02-31 gives 400 in under 100 ms
  ✓ leaves year 275000 gives 400 in under 100 ms
  ✓ leaves 2026-02-31 gives 400 in under 100 ms
  ✓ permissions year 275000 gives 400 in under 100 ms
  ✓ permissions 2026-02-31 gives 400 in under 100 ms
  ✓ a cell at ZZZZZZ1 is refused
  ✓ an oversized entry is refused
  ✓ the template still imports
  ✓ the payroll day query plan shows no SCAN
  ✓ payroll figures are unchanged
  ✗ unknown and wrong sign-in share one error message — {"unknown":{"error":{"code":"unauthorized","message":"Invalid email or password","details":null}},"wrong":{"error":{"code":"unauthorized","message":"Invalid email or password","details":null}}}
  ✗ a forced password change can still open the PIN route — {"status":403,"body":{"error":{"code":"password_change_required","message":"Set a new password to continue"}}}
  ✗ a forced PIN change can still open the password route — {"status":403,"body":{"error":{"code":"pin_change_required","message":"Set a new PIN to continue"}}}
  ✗ a CSV cell that starts with = is quoted with a leading apostrophe — {"status":200,"hasFormula":false,"sample":"﻿التاريخ,الكود,الموظف,القسم,الشيفت,الفرع,الحضور,الانصراف,ساعات العمل,دقائق التأخير,انصراف مبكر,عمل إضافي,الحالة,الاعتماد\r\n2026-12-01,EMP-0001,Mostafa El-Shamy,Information Technology,Morning Shift,Cairo HQ,08:51,17:12,7.4,0,0,0,present,auto_approved\r\n2026-12-01,EMP-0002,Ahmed El-Nady,Information Tech","created":200}
  ✗ a bad URL does not stop the server — {"bad":200,"health":200,"tryAt":1703,"urlAt":1637}
  ✗ the kiosk timer uses its own clock and waits at least 5 seconds — {"hasOwnClock":false}
  ✗ kiosk switch-off leaves an expired code unused — {"revoked":200,"expired":{"used_at":"2026-12-26T11:50:37.749Z"},"device":200}
  ✗ the employee page does not select document content

Result: 11 passed, 8 failed
```

- New test, after the work: `node tests/limits.test.js`

```
  ✓ reports year 275000 gives 400 in under 100 ms
  ✓ reports 2026-02-31 gives 400 in under 100 ms
  ✓ leaves year 275000 gives 400 in under 100 ms
  ✓ leaves 2026-02-31 gives 400 in under 100 ms
  ✓ permissions year 275000 gives 400 in under 100 ms
  ✓ permissions 2026-02-31 gives 400 in under 100 ms
  ✓ a cell at ZZZZZZ1 is refused
  ✓ an oversized entry is refused
  ✓ the template still imports
  ✓ the payroll day query plan shows no SCAN
  ✓ payroll figures are unchanged
  ✓ unknown and wrong sign-in share one error message
  ✓ a forced password change can still open the PIN route
  ✓ a forced PIN change can still open the password route
  ✓ a CSV cell that starts with = is quoted with a leading apostrophe
  ✓ a bad URL does not stop the server
  ✓ the kiosk timer uses its own clock and waits at least 5 seconds
  ✓ kiosk switch-off leaves an expired code unused
  ✓ the employee page does not select document content

Result: 19 passed, 0 failed
```

- Full suite, first run after the dummy hash was computed at module load: `node scripts/test-all.mjs`

```
62 passed, 6 failed, 71 s
Failing: cloud-flow.test.js, cloud-import.test.js, cloud-smoke.test.js, import-hourly.test.js, migration.test.js, shift-rates.test.js
NEW FAILURES: 3
```

- Full suite, after the dummy hash was stored as a constant: `node scripts/test-all.mjs`

```
65 passed, 3 failed, 28 s
Failing: import-hourly.test.js, migration.test.js, shift-rates.test.js
No new failures.
```

### Different from the plan
- The dummy hash is stored as a constant. Computing it when the module loads stopped the local Cloudflare Worker, which cannot generate random values at startup.

### Questions or problems
none
