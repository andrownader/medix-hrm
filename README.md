# Smart HRM — نظام إدارة الموارد البشرية

Arabic-first HR management system: real database, real authentication, real attendance math.
This is **stage one** of the project: the foundation plus one complete working vertical slice,
not all 18 modules.

> **ملخص بالعربي:** النظام ده أساس شغّال — قاعدة بيانات كاملة، تسجيل دخول حقيقي بصلاحيات على السيرفر،
> ومسار واحد كامل من تسجيل الحضور لحد موافقة المدير وظهوره في التقرير. الواجهة عربي أولاً مع RTL
> كامل ووضع ليلي، وفيه بيانات تجريبية (٥٠ موظف، ٥ أقسام، ٣ فروع). الباقي من الموديولات لسه،
> والقائمة الكاملة في آخر الملف.

---

## 1. Run it

Requirements: **Node.js 22.5 or newer** (it uses the built-in `node:sqlite`). Nothing else — no npm
install, no database server, no build step.

```bash
cd smart-hrm
node server.js          # or: npm start
```

Open **http://localhost:4000**. The database is created and seeded automatically on first run at
`data/hrm.sqlite`.

```bash
PORT=8080 node server.js    # different port
HRM_DB=/tmp/my.sqlite node server.js   # different database file
npm test                    # end-to-end test of the whole slice (57 checks)
npm run seed                # wipe and re-seed the demo data
```

### Demo accounts

| Role | Email | Password |
| --- | --- | --- |
| Super Admin | `admin@smarthrm.local` | `Admin@12345` |
| HR Manager | `hr@smarthrm.local` | `Hr@12345` |
| Department Manager (IT) | `manager@smarthrm.local` | `Manager@12345` |
| Employee (IT) | `employee@smarthrm.local` | `Employee@12345` |

Other department heads also have accounts: `finance.manager@`, `ops.manager@`, `sales.manager@`
(same password as the manager demo account). The login screen has one-tap chips for the four main
roles.

---

## 2. Production install (real company data, one server)

A production install starts **empty**. There is no admin account and no demo data, so the app opens a
setup screen where the owner creates the first account with their own email and password. No password
is shipped with the code and none is ever sent through chat.

```bash
NODE_ENV=production node server.js        # or: npm run start:prod
```

First visit: **إعداد أول مرة** — company name (Arabic/English), your name, email, password (10+
characters, letters and numbers), timezone. Submitting creates the company, one branch, one
department, a default shift, the leave types, the approval policies, and your `super_admin` account,
then signs you in. Every other endpoint returns `409 setup_required` until that happens, so nothing
can be read or written before an admin exists.

### Configuration (environment)

| Variable | Default | Meaning |
| --- | --- | --- |
| `NODE_ENV` | `development` | `production` turns on secure cookies, disables demo data, adds HSTS |
| `PORT` / `HOST` | `4000` / `0.0.0.0` | Listen address |
| `HRM_DB` | `data/hrm.sqlite` | Database file; its folder also holds `backups/` and `session.secret` |
| `HRM_DEMO` | `1` in development, `0` in production | Installs the 50-employee demo dataset and the four demo logins |
| `SESSION_SECRET` | generated once beside the database (0600) | Peppers stored session hashes; rotating it signs everyone out |
| `COOKIE_SECURE` | `auto` | `auto` marks the cookie Secure only when the request arrived over HTTPS (correct behind a proxy), `1` forces it, `0` disables it for plain-HTTP testing |
| `TRUST_PROXY` | `1` in production | Trust `X-Forwarded-For` behind a reverse proxy |
| `SESSION_HOURS` | `12` | Session lifetime |

Demo accounts are a flag, not a fixture: with `HRM_DEMO=0` the login form has no demo chips, the four
`@smarthrm.local` accounts do not exist, and login with them fails with 401. The server warns at start
if demo accounts are found in a database while the flag is off.

### Railway (free tier) — what is already wired

Railway builds the root `Dockerfile` automatically; `railway.json` pins the builder, the start command
and the health check at `/api/health`.

1. Deploy the repo as a service.
2. Add a **volume mounted at `/data`**.
3. Set `HRM_DB=/data/hrm.sqlite`, `HRM_DEMO=0`, `NODE_ENV=production`, `TRUST_PROXY=1`, and
   `SESSION_SECRET` (32+ characters). Leave `COOKIE_SECURE` unset: it detects HTTPS from the proxy.
4. Generate a domain and open it — the setup screen creates the admin account on the empty volume.

Details that matter on a platform like this:

- **The volume is root-owned**, so the container's entrypoint fixes ownership of the data directory and
  then drops to the unprivileged `node` user (`deploy/entrypoint.sh`).
- **`PORT` is injected by the platform**; the server binds `0.0.0.0` on it.
- **Cold start is one Node process with no build step**: measured 158 ms from spawn to a healthy
  `/api/health` in `npm run test:prod`. Reference data is inserted idempotently, and the schema only
  runs on a fresh file.
- **Sleeping does not break anything**: sessions live in the database, not memory, so a signed-in user
  stays signed in after the service wakes. SIGTERM closes the database cleanly (WAL checkpoint).
- **No shell needed for backups**: the owner downloads a consistent copy from `/api/admin/backup`
  (super admin only, audited), and restores by uploading it to `/api/admin/restore` with
  `x-confirm-restore: RESTORE`. The upload is validated, staged beside the database, and applied on
  the next restart — the live file is never swapped under an open handle.

The click-only Arabic instructions for this path are in **[docs/RAILWAY-AR.md](docs/RAILWAY-AR.md)**.

### Deploy package (`deploy/`)

| File | What it is |
| --- | --- |
| `../Dockerfile` | Node 22 Alpine image at the repo root (auto-detected by Railway), entrypoint drops root, health check, database on a volume |
| `docker-compose.yml` | App + Caddy, no ports exposed except 80/443 |
| `Caddyfile` | HTTPS termination with automatic certificate renewal |
| `.env.example` | Copy to `.env`; `DOMAIN`, `SESSION_SECRET`, `ACME_EMAIL` |
| `smart-hrm.service` | systemd unit for an install without Docker |
| `backup.mjs` | `VACUUM INTO` backup while the app runs, with pruning and a sanity check |
| `entrypoint.sh` | Fixes volume ownership when started as root, then drops to `node` |

The step-by-step Arabic guide for a non-sysadmin is in **[docs/DEPLOY-AR.md](docs/DEPLOY-AR.md)**:
buy the server, point the domain, install Docker, set the secret, start it, create the admin, set up
backups, and how to restore.

### Backups

```bash
npm run backup          # writes data/backups/hrm-<timestamp>.sqlite, keeps the newest 14
npm run backup:list     # what exists, with sizes and times
node deploy/backup.mjs --keep 30
```

`VACUUM INTO` produces a consistent single-file copy without stopping the server, and the script
re-opens the copy to confirm it holds the data. Restore: stop the app, replace the database file,
delete the `-wal`/`-shm` siblings, start again. Both steps are in the Arabic guide with the exact
commands. A backup that has never been restored is not a backup — the guide says to test it once.

### Security in production mode

- Session tokens are stored as SHA-256 hashes peppered with `SESSION_SECRET`; a copy of the database
  alone cannot be replayed as a live session.
- Cookies are `HttpOnly`, `SameSite=Lax`, and `Secure` in production; HSTS is sent when cookies are secure.
- Login lockout after 5 failed attempts, scrypt password hashing, server-side permission checks on
  every endpoint, and CSP / `X-Frame-Options: DENY` / `nosniff` on every response.
- The setup endpoint closes permanently once an admin exists (second attempt returns 409).
- Database download and restore are super-admin only and written to the audit log; restore requires an
  explicit confirmation header and a file that opens as this system's database.
- The app container publishes no port; only the proxy reaches it.

## 3. What actually works (verified by `npm test`)

The vertical slice, end to end:

1. **Employee checks in** from `/attendance/me`. The browser asks for GPS, the server computes the
   distance to the employee's branch, and records the event.
2. **The system calculates against the assigned shift** — lateness against the shift start plus the
   configured grace period, worked minutes minus the shift break, early departure, overtime past the
   shift threshold. Overnight shifts (22:00 → 06:00) are handled by resolving the shift start to a real
   instant, not by clock arithmetic.
3. **It routes to the department manager** when company policy says the record needs approval
   (late / early departure / overtime / outside the geofence — all configurable). The approval chain
   is read from the database, not hardcoded.
4. **The manager approves or rejects** from `/approvals`. The decision, comment, timestamp and
   approver are written to the approval steps, and the attendance record flips to `approved`.
5. **The approved record appears in the report** at `/reports` with its approval status and late
   minutes, and exports to CSV that opens correctly in Excel with Arabic text.

Also working:

- Session authentication (scrypt password hashing, HttpOnly + SameSite cookies, session table,
  login lockout after 5 failures), server-side RBAC on every endpoint.
- Arabic/English UI with full RTL, light and dark themes, responsive layout, sidebar, notification
  centre, charts.
- Employee directory with search, filters and pagination; employee profile with restricted
  salary/national ID.
- Leave requests with working-day calculation (weekends and official holidays excluded), balance
  validation, overlap prevention, and a **two-level** approval chain (department manager → HR) that
  deducts the balance only on final approval and writes `on_leave` records into the calendar.
- Attendance correction by HR with a mandatory reason, before/after snapshots, and an audit log entry.
- Seven reports (daily, monthly, late, absence, leave balances, department, branch) sharing one
  engine, with date/department/branch filters, CSV export and print styling.
- Settings page for attendance policy, geofence enforcement, allowed methods, leave entitlements,
  working days, and a read-only view of the approval chains.
- Audit log for settings changes, employee updates, corrections and archiving.

Run `npm test` to see all 57 checks pass (they run against a throwaway database and a real server
process). `npm run test:prod` adds 28 production checks: fresh install, setup screen validation, no
demo accounts, secure cookies, session hashing, and a backup that re-opens.

---

## 4. Architecture

```
smart-hrm/
├── server.js                 HTTP server, static files, session attach, error handling
├── src/
│   ├── schema.sql            full relational schema (26 tables)
│   ├── config.js             environment-driven config, session secret
│   ├── install.js            setup detection, reference data, first admin
│   ├── db.js                 connection, migration, query + settings helpers
│   ├── auth.js               scrypt hashing, sessions, permission lookup
│   ├── time.js               timezone-aware date/minute helpers (Africa/Cairo default)
│   ├── permissions.js        permission catalogue and role → permission map
│   ├── seed.js               demo data (50 employees, 5 departments, 3 branches)
│   ├── http.js               tiny router, JSON helpers, static file serving
│   ├── services/
│   │   ├── attendance.js     shift window + late/early/overtime math, approval reasons
│   │   ├── approvals.js      configurable approval chains, decide(), inbox
│   │   └── notify.js         in-app notifications
│   └── api/
│       ├── setup.js          first-run status and admin creation
│       ├── core.js           auth, meta, dashboard, notifications, settings, audit
│       ├── employees.js      directory, profile, create/update/archive
│       ├── attendance.js     check-in/out, records, corrections, manual entry
│       ├── approvals.js      inbox, detail, decision + per-type side effects
│       ├── leaves.js         leave requests, balances, permission requests
│       └── reports.js        report engine + CSV export
├── public/
│   ├── index.html
│   ├── css/app.css           design system: tokens, RTL, dark mode, components
│   └── js/
│       ├── app.js            shell, router, nav, notifications, theme/language
│       ├── api.js            fetch wrapper
│       ├── i18n.js           ar/en dictionary (~230 keys), formatters
│       ├── ui.js             components, icons, SVG charts, modal, toast
│       └── views/            login, dashboard, attendance, approvals, employees,
│                             leaves, reports, settings, profile, notifications
├── deploy/                   Dockerfile, compose + Caddy, systemd unit, backup script
├── docs/DEPLOY-AR.md         Arabic step-by-step deploy guide
├── tests/e2e.test.js         end-to-end test of the slice + RBAC
├── tests/production.test.js  fresh-install, setup, production-mode and backup checks
└── scripts/screenshot.mjs    dev utility: screenshots as each role via headless Chrome
```

**No dependencies.** Express, an ORM, Tailwind and a chart library were all replaced by ~200 lines
of small, readable code. For a 130-employee single company that is a feature, not a shortcut: there
is nothing to upgrade, nothing to audit in `node_modules`, and the whole thing starts in 200ms.

### Database

26 tables covering: `companies`, `branches`, `departments`, `shifts`, `holidays`, `employees`,
`users`, `sessions`, `roles`, `permissions`, `role_permissions`, `attendance_records`,
`attendance_events`, `attendance_corrections`, `leave_types`, `leave_balances`, `leave_requests`,
`permission_requests`, `approval_policies`, `approval_requests`, `approval_steps`, `notifications`,
`employee_documents`, `audit_logs`, `settings`.

Design rules:

- Instants are stored as ISO-8601 UTC; business dates (`work_date`, leave ranges) are local calendar
  dates in the company timezone.
- `attendance_events` keeps every raw check-in/out attempt, including rejected ones — that is the
  audit trail behind `attendance_records`.
- Nothing is hard-deleted. Employees are archived, attendance is corrected (with before/after
  snapshots), and administrative operations land in `audit_logs`.
- Salary and national ID are returned only to `employees.view_sensitive` holders.

### Roles and permissions

Four roles seeded exactly as specified: `super_admin`, `hr_manager`, `department_manager`,
`employee`, with 28 granular permissions. Two rules worth knowing:

- Company policy settings (`settings.manage`) are **super admin only**; HR manages employees,
  attendance, leaves, shifts and reports but cannot change company policy.
- A manager sees only their own department, and an employee only their own records — enforced in SQL
  in every list endpoint, not just hidden in the UI.

### Configuration, not code

Everything the spec said must not be hardcoded lives in `settings` or `approval_policies`:

| Setting | Default | Meaning |
| --- | --- | --- |
| `attendance.approval_mode` | `exceptions` | `exceptions`, `all` or `none` |
| `attendance.approval_flags` | late, early_departure, overtime, out_of_geofence | which exceptions need approval |
| `attendance.geofence_enforcement` | `flag` | `flag` records and warns, `block` rejects |
| `attendance.methods` | gps, qr, wifi, web, fingerprint | allowed check-in methods |
| `attendance.gps_required` | `false` | require a location on check-in |
| `work.working_days` | Sun–Thu | weekend definition (Egypt: Fri/Sat) |
| `leave.annual_entitlement` | 21 | annual days |
| `leave.sick_entitlement` | 14 | sick days |

Approval chains live in `approval_policies.levels_json`, e.g.
`[{"level":1,"role":"department_manager"},{"level":2,"role":"hr_manager"}]`. Adding a level is a row
update, not a code change.

### Geofencing, honestly

Each branch has coordinates and a radius (250–300m in the seed). The server computes the distance and
either flags or blocks the check-in according to policy. In central Cairo, phone GPS is often 50–150m
off, which is why the policy default is `flag` and why the schema also carries `wifi_ssid` and
`qr_secret` per branch for the fallback methods the spec asked for. **Wi-Fi and QR validation are not
implemented yet** — the fields and the `method` enum are there, the verification is not.

---

## 5. Not built yet

Being explicit, because "all buttons work" is the standard the spec set:

- **File uploads** (leave attachments, employee documents): the tables and fields exist,
  `employee_documents` is read-only, and sick leave asks for a document note instead of a file.
- **PDF export**: reports print cleanly through the browser (`Ctrl/Cmd+P`); there is no server-side
  PDF generator. Excel export is CSV with a UTF-8 BOM, which Excel opens correctly with Arabic —
  not a native `.xlsx`.
- **Fingerprint devices**: no adapter. The schema has `method = 'fingerprint'` and
  `attendance_events` is designed to accept device pushes, but nothing polls or receives from a
  device yet.
- **Email / WhatsApp notifications**: in-app only. `notifications` and the `notify*` helpers are the
  extension points; the settings flags exist and are `false`.
- **Employee CRUD from the UI**: the API supports create/update/archive (with audit entries), but the
  directory page is read-only; there is no add-employee form yet.
- **Permissions (أذونات) UI**: the API creates permission requests with their own approval chain;
  there is no dedicated screen for them yet.
- **Rotating shifts, shift assignment by department/branch, payroll, recruitment, training,
  performance**: not started.
- **Backups / restore**: none. `data/hrm.sqlite` is a single file — copy it, but there is no scheduled
  backup or retention policy.
- **Hardening for the open internet**: no HTTPS termination, no CSRF token beyond `SameSite=Lax` plus
  a JSON content-type requirement, no rate limiting outside login lockout, no password reset flow.
  Fine behind a company network or a reverse proxy; not fine exposed as-is.
- Server error messages are English-only; UI copy is fully bilingual.

---

## 6. Notes for whoever picks this up

- `src/services/attendance.js` is pure and has no database access — that is where shift math lives
  and where it should stay testable.
- Every list endpoint builds its `WHERE` clause from the caller's scope first, then filters. Keep
  that order.
- `attendance_records` has `UNIQUE(employee_id, work_date)`: one row per employee per day, with the
  event log beside it. Anything that writes attendance must respect that.
- The seed is deterministic (seeded PRNG), so the demo looks the same on every machine.
- `scripts/screenshot.mjs` drives headless Chrome over CDP to screenshot every screen as each role;
  useful when changing the design system.

Built with the spec's stack intent (Node, relational DB, React-style component structure, Recharts-style
charts) adapted to a zero-dependency constraint: server-rendered JSON API + vanilla ES modules, which
keeps `node server.js` as the only thing anyone has to learn.

---

## 7. Screenshots

`docs/screenshots/` holds real captures of this build (taken with `scripts/screenshot.mjs`):
login, manager dashboard, employee attendance, approvals inbox, reports, dark mode, English/LTR and
mobile.
