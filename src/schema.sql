-- MEDIX - relational schema (SQLite)
-- Design notes:
--  * All timestamps are ISO-8601 UTC strings. Business dates (work_date, leave start/end)
--    are local calendar dates in the company timezone, stored as YYYY-MM-DD.
--  * Company policy lives in `settings` and `approval_policies`, never in code.
--  * Salary and national ID are restricted fields; the API strips them unless the
--    caller holds employees.view_sensitive.
--  * Nothing is hard-deleted: employees are archived, attendance is corrected with an
--    audit trail, and audit_logs records administrative operations.

PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS app_meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS companies (
  id         INTEGER PRIMARY KEY,
  name_ar    TEXT NOT NULL,
  name_en    TEXT NOT NULL,
  timezone   TEXT NOT NULL DEFAULT 'Africa/Cairo',
  currency   TEXT NOT NULL DEFAULT 'EGP',
  logo_url   TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS branches (
  id                 INTEGER PRIMARY KEY,
  company_id         INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  code               TEXT NOT NULL UNIQUE,
  name_ar            TEXT NOT NULL,
  name_en            TEXT NOT NULL,
  address            TEXT,
  phone              TEXT,
  latitude           REAL,
  longitude          REAL,
  geofence_radius_m  INTEGER NOT NULL DEFAULT 250,
  wifi_ssid          TEXT,
  qr_secret          TEXT,
  timezone           TEXT,
  is_active          INTEGER NOT NULL DEFAULT 1,
  created_at         TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS shifts (
  id                      INTEGER PRIMARY KEY,
  company_id              INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  code                    TEXT NOT NULL UNIQUE,
  name_ar                 TEXT NOT NULL,
  name_en                 TEXT NOT NULL,
  start_time              TEXT NOT NULL,           -- HH:MM local
  end_time                TEXT NOT NULL,           -- HH:MM local
  break_minutes           INTEGER NOT NULL DEFAULT 60,
  grace_minutes           INTEGER NOT NULL DEFAULT 10,
  working_days            TEXT NOT NULL DEFAULT '[0,1,2,3,4]', -- 0=Sunday .. 6=Saturday
  overtime_after_minutes  INTEGER NOT NULL DEFAULT 30,
  is_flexible             INTEGER NOT NULL DEFAULT 0,
  flexible_window_minutes INTEGER NOT NULL DEFAULT 0,
  is_active               INTEGER NOT NULL DEFAULT 1,
  -- The shift's general manager: the approver for everyone working that shift.
  manager_employee_id     INTEGER REFERENCES employees(id),
  created_at              TEXT NOT NULL DEFAULT (datetime('now'))
);

-- One employee can work more than one shift; each shift is a separate row.
CREATE TABLE IF NOT EXISTS employee_shifts (
  id          INTEGER PRIMARY KEY,
  employee_id INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  shift_id    INTEGER NOT NULL REFERENCES shifts(id) ON DELETE CASCADE,
  is_primary  INTEGER NOT NULL DEFAULT 0,
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (employee_id, shift_id)
);
CREATE INDEX IF NOT EXISTS idx_employee_shifts_shift ON employee_shifts(shift_id);

-- The price of one shift, per employee and per shift. A person may work shift A
-- on one day and shift C on another, so the price is not one number per person.
-- employees.shift_rate stays as the legacy single price: it is copied here for
-- the employee's assigned shift, and kept in step whenever it is written.
CREATE TABLE IF NOT EXISTS employee_shift_rates (
  id          INTEGER PRIMARY KEY,
  employee_id INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  shift_id    INTEGER NOT NULL REFERENCES shifts(id) ON DELETE CASCADE,
  rate        REAL NOT NULL,
  -- The department this shift is worked in. A person can work shift A in one
  -- department and shift B in another, so the department belongs next to the
  -- price, per shift; a shift with none falls back to the employee's own.
  department_id INTEGER REFERENCES departments(id),
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at  TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (employee_id, shift_id)
);
CREATE INDEX IF NOT EXISTS idx_employee_shift_rates_shift ON employee_shift_rates(shift_id);

-- One row per department per shift: whether that shift is open there, and who
-- manages it in that department. The owner sets both himself.
CREATE TABLE IF NOT EXISTS department_shifts (
  id                  INTEGER PRIMARY KEY,
  department_id       INTEGER NOT NULL REFERENCES departments(id) ON DELETE CASCADE,
  shift_id            INTEGER NOT NULL REFERENCES shifts(id) ON DELETE CASCADE,
  is_open             INTEGER NOT NULL DEFAULT 1,
  manager_employee_id INTEGER REFERENCES employees(id),
  created_at          TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at          TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (department_id, shift_id)
);
CREATE INDEX IF NOT EXISTS idx_department_shifts_department ON department_shifts(department_id);

CREATE TABLE IF NOT EXISTS departments (
  id         INTEGER PRIMARY KEY,
  company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  branch_id  INTEGER REFERENCES branches(id),
  shift_id   INTEGER REFERENCES shifts(id),
  code       TEXT NOT NULL UNIQUE,
  name_ar    TEXT NOT NULL,
  name_en    TEXT NOT NULL,
  cost_center TEXT,
  is_active  INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS roles (
  id      INTEGER PRIMARY KEY,
  key     TEXT NOT NULL UNIQUE,
  name_ar TEXT NOT NULL,
  name_en TEXT NOT NULL,
  rank    INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS permissions (
  id      INTEGER PRIMARY KEY,
  key     TEXT NOT NULL UNIQUE,
  name_ar TEXT NOT NULL,
  name_en TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS role_permissions (
  role_id       INTEGER NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
  permission_id INTEGER NOT NULL REFERENCES permissions(id) ON DELETE CASCADE,
  PRIMARY KEY (role_id, permission_id)
);

CREATE TABLE IF NOT EXISTS employees (
  id                      INTEGER PRIMARY KEY,
  company_id              INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  employee_code           TEXT NOT NULL UNIQUE,
  first_name_ar           TEXT NOT NULL,
  last_name_ar            TEXT NOT NULL,
  first_name_en           TEXT NOT NULL,
  last_name_en            TEXT NOT NULL,
  email                   TEXT UNIQUE,
  phone                   TEXT,
  address                 TEXT,
  national_id             TEXT,                  -- restricted
  birth_date              TEXT,
  gender                  TEXT CHECK (gender IN ('male','female')),
  branch_id               INTEGER NOT NULL REFERENCES branches(id),
  department_id           INTEGER NOT NULL REFERENCES departments(id),
  job_title_ar            TEXT,
  job_title_en            TEXT,
  manager_id              INTEGER REFERENCES employees(id),
  hire_date               TEXT NOT NULL,
  employment_status       TEXT NOT NULL DEFAULT 'active'
                          CHECK (employment_status IN ('active','probation','on_leave','suspended','terminated')),
  contract_type           TEXT NOT NULL DEFAULT 'full_time'
                          CHECK (contract_type IN ('full_time','part_time','contract','intern')),
  basic_salary            REAL,                  -- restricted
  -- The price of ONE shift for this employee. Restricted like basic_salary.
  shift_rate              REAL,
  -- How this employee is paid: per shift, or a fixed monthly amount. Per employee,
  -- not per company: chemists are per shift, administrators are not.
  pay_basis               TEXT NOT NULL DEFAULT 'per_shift'
                          CHECK (pay_basis IN ('per_shift','monthly','hourly')),
  -- What an hour costs, for the doctors paid by the hour. Restricted like the
  -- other two prices.
  hourly_rate             REAL,
  monthly_salary          REAL,                  -- restricted
  shift_id                INTEGER REFERENCES shifts(id),
  annual_leave_balance    REAL NOT NULL DEFAULT 0,
  sick_leave_balance      REAL NOT NULL DEFAULT 0,
  emergency_contact_name  TEXT,
  emergency_contact_phone TEXT,
  photo_url               TEXT,
  archived_at             TEXT,
  created_at              TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at              TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_employees_department ON employees(department_id);
CREATE INDEX IF NOT EXISTS idx_employees_branch ON employees(branch_id);
CREATE INDEX IF NOT EXISTS idx_employees_manager ON employees(manager_id);

-- Department head: added after employees exists so the FK is real.
ALTER TABLE departments ADD COLUMN manager_employee_id INTEGER REFERENCES employees(id);
-- How a department's responsible manager is decided: 'shift' takes the general
-- manager of whichever shift the unit sits on (the chemists), 'department' keeps
-- one manager for every shift (administration, accounts, sample collection).
ALTER TABLE departments ADD COLUMN manager_scope TEXT NOT NULL DEFAULT 'shift';

CREATE TABLE IF NOT EXISTS users (
  id             INTEGER PRIMARY KEY,
  company_id     INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  email          TEXT UNIQUE,
  phone          TEXT,
  password_hash  TEXT,
  role_id        INTEGER NOT NULL REFERENCES roles(id),
  employee_id    INTEGER REFERENCES employees(id),
  is_active      INTEGER NOT NULL DEFAULT 1,
  locale         TEXT NOT NULL DEFAULT 'ar',
  theme          TEXT NOT NULL DEFAULT 'light',
  last_login_at  TEXT,
  failed_attempts INTEGER NOT NULL DEFAULT 0,
  locked_until   TEXT,
  created_at     TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS sessions (
  id         INTEGER PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  expires_at TEXT NOT NULL,
  revoked_at TEXT,
  ip         TEXT,
  user_agent TEXT
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_users_employee ON users(employee_id);

CREATE TABLE IF NOT EXISTS holidays (
  id          INTEGER PRIMARY KEY,
  company_id  INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  name_ar     TEXT NOT NULL,
  name_en     TEXT NOT NULL,
  holiday_date TEXT NOT NULL,          -- YYYY-MM-DD
  is_recurring INTEGER NOT NULL DEFAULT 0,
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS attendance_records (
  id                      INTEGER PRIMARY KEY,
  employee_id             INTEGER NOT NULL REFERENCES employees(id),
  work_date               TEXT NOT NULL,             -- YYYY-MM-DD (company local)
  shift_id                INTEGER REFERENCES shifts(id),
  -- The department the day was worked in: the department set on that shift for
  -- this employee, else his own. Kept on the record so a person who moves
  -- between departments is reported in the department he actually worked.
  department_id           INTEGER REFERENCES departments(id),
  check_in_at             TEXT,
  check_out_at            TEXT,
  check_in_method         TEXT,
  check_out_method        TEXT,
  check_in_lat            REAL,
  check_in_lng            REAL,
  check_in_accuracy_m     REAL,
  check_in_distance_m     REAL,
  branch_id               INTEGER REFERENCES branches(id),
  is_remote               INTEGER NOT NULL DEFAULT 0,
  worked_minutes          INTEGER NOT NULL DEFAULT 0,
  late_minutes            INTEGER NOT NULL DEFAULT 0,
  early_departure_minutes INTEGER NOT NULL DEFAULT 0,
  overtime_minutes        INTEGER NOT NULL DEFAULT 0,
  status                  TEXT NOT NULL DEFAULT 'present'
                          CHECK (status IN ('present','late','absent','early_departure','on_leave','holiday','weekend','remote','business_trip')),
  approval_status         TEXT NOT NULL DEFAULT 'auto_approved'
                          CHECK (approval_status IN ('not_required','pending','approved','rejected','auto_approved')),
  approval_request_id     INTEGER,
  approved_by_user_id     INTEGER REFERENCES users(id),
  approved_at             TEXT,
  notes                   TEXT,
  created_at              TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at              TEXT NOT NULL DEFAULT (datetime('now')),
  -- A day can carry more than one shift for the same person, so the day alone
  -- is not the key: the pair of day and shift is.
  UNIQUE (employee_id, work_date, shift_id)
);
CREATE INDEX IF NOT EXISTS idx_attendance_date ON attendance_records(work_date);
CREATE INDEX IF NOT EXISTS idx_attendance_approval ON attendance_records(approval_status);

CREATE TABLE IF NOT EXISTS attendance_events (
  id                   INTEGER PRIMARY KEY,
  employee_id          INTEGER NOT NULL REFERENCES employees(id),
  kind                 TEXT NOT NULL CHECK (kind IN ('check_in','check_out')),
  occurred_at          TEXT NOT NULL,
  work_date            TEXT NOT NULL,
  method               TEXT NOT NULL,
  latitude             REAL,
  longitude            REAL,
  accuracy_m           REAL,
  distance_m           REAL,
  branch_id            INTEGER REFERENCES branches(id),
  ip                   TEXT,
  user_agent           TEXT,
  result               TEXT NOT NULL CHECK (result IN ('accepted','rejected')),
  reason               TEXT,
  attendance_record_id INTEGER REFERENCES attendance_records(id),
  created_at           TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_events_employee ON attendance_events(employee_id, occurred_at);

CREATE TABLE IF NOT EXISTS attendance_corrections (
  id                    INTEGER PRIMARY KEY,
  attendance_record_id  INTEGER NOT NULL REFERENCES attendance_records(id) ON DELETE CASCADE,
  corrected_by_user_id  INTEGER NOT NULL REFERENCES users(id),
  reason                TEXT NOT NULL,
  before_json           TEXT NOT NULL,
  after_json            TEXT NOT NULL,
  created_at            TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS leave_types (
  id                    INTEGER PRIMARY KEY,
  company_id            INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  key                   TEXT NOT NULL,
  name_ar               TEXT NOT NULL,
  name_en               TEXT NOT NULL,
  is_paid               INTEGER NOT NULL DEFAULT 1,
  deducts_balance       INTEGER NOT NULL DEFAULT 1,
  requires_attachment   INTEGER NOT NULL DEFAULT 0,
  max_days_per_request  INTEGER,
  color                 TEXT NOT NULL DEFAULT '#2F5BFF',
  is_active             INTEGER NOT NULL DEFAULT 1,
  UNIQUE (company_id, key)
);

-- Balances are per shift: an employee on two shifts has two separate balances.
CREATE TABLE IF NOT EXISTS leave_balances (
  id             INTEGER PRIMARY KEY,
  employee_id    INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  leave_type_id  INTEGER NOT NULL REFERENCES leave_types(id) ON DELETE CASCADE,
  shift_id       INTEGER REFERENCES shifts(id),
  year           INTEGER NOT NULL,
  entitled_days  REAL NOT NULL DEFAULT 0,
  used_days      REAL NOT NULL DEFAULT 0,
  carried_over   REAL NOT NULL DEFAULT 0,
  UNIQUE (employee_id, leave_type_id, shift_id, year)
);

-- What a shift entitles each of its employees to, per leave type and year.
-- It lives here rather than only on the balances so a shift nobody is assigned
-- to yet still has a number to show and to save.
CREATE TABLE IF NOT EXISTS shift_leave_entitlements (
  id            INTEGER PRIMARY KEY,
  shift_id      INTEGER NOT NULL REFERENCES shifts(id) ON DELETE CASCADE,
  leave_type_id INTEGER NOT NULL REFERENCES leave_types(id) ON DELETE CASCADE,
  year          INTEGER NOT NULL,
  entitled_days REAL NOT NULL DEFAULT 0,
  UNIQUE (shift_id, leave_type_id, year)
);

-- What each shift allows in permissions (أذونات): per month, per kind.
CREATE TABLE IF NOT EXISTS shift_permission_allowances (
  id                      INTEGER PRIMARY KEY,
  shift_id                INTEGER NOT NULL REFERENCES shifts(id) ON DELETE CASCADE,
  kind                    TEXT NOT NULL,
  max_per_month           INTEGER,
  max_minutes_per_month   INTEGER,
  is_active               INTEGER NOT NULL DEFAULT 1,
  updated_at              TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (shift_id, kind)
);

CREATE TABLE IF NOT EXISTS leave_requests (
  id                  INTEGER PRIMARY KEY,
  employee_id         INTEGER NOT NULL REFERENCES employees(id),
  leave_type_id       INTEGER NOT NULL REFERENCES leave_types(id),
  start_date          TEXT NOT NULL,
  end_date            TEXT NOT NULL,
  days                REAL NOT NULL,
  reason              TEXT,
  attachment_path     TEXT,
  contact_during_leave TEXT,
  -- The colleague from the same department who covers the work and approves first.
  substitute_employee_id INTEGER REFERENCES employees(id),
  status              TEXT NOT NULL DEFAULT 'pending'
                      CHECK (status IN ('pending','approved','rejected','cancelled')),
  approval_request_id INTEGER,
  submitted_at        TEXT NOT NULL DEFAULT (datetime('now')),
  decided_at          TEXT,
  created_at          TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_leave_employee ON leave_requests(employee_id, start_date);

-- The shifts a leave request takes the employee away from, with the days each
-- shift loses. One approval step per shift follows from these rows.
CREATE TABLE IF NOT EXISTS leave_request_shifts (
  id                INTEGER PRIMARY KEY,
  leave_request_id  INTEGER NOT NULL REFERENCES leave_requests(id) ON DELETE CASCADE,
  shift_id          INTEGER NOT NULL REFERENCES shifts(id),
  days              REAL NOT NULL DEFAULT 0,
  UNIQUE (leave_request_id, shift_id)
);

CREATE TABLE IF NOT EXISTS permission_requests (
  id                  INTEGER PRIMARY KEY,
  employee_id         INTEGER NOT NULL REFERENCES employees(id),
  kind                TEXT NOT NULL
                      CHECK (kind IN ('late_arrival','early_departure','hourly','work_from_home','business_mission','external_work')),
  shift_id            INTEGER REFERENCES shifts(id),
  request_date        TEXT NOT NULL,
  start_time          TEXT,
  end_time            TEXT,
  minutes             INTEGER,
  reason              TEXT,
  attachment_path     TEXT,
  status              TEXT NOT NULL DEFAULT 'pending'
                      CHECK (status IN ('pending','approved','rejected','cancelled')),
  approval_request_id INTEGER,
  submitted_at        TEXT NOT NULL DEFAULT (datetime('now')),
  decided_at          TEXT,
  created_at          TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_permission_requests_employee_date ON permission_requests(employee_id, request_date);

CREATE TABLE IF NOT EXISTS approval_policies (
  id            INTEGER PRIMARY KEY,
  company_id    INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  request_type  TEXT NOT NULL CHECK (request_type IN ('leave','permission','attendance')),
  levels_json   TEXT NOT NULL,
  is_active     INTEGER NOT NULL DEFAULT 1,
  updated_at    TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (company_id, request_type)
);

CREATE TABLE IF NOT EXISTS approval_requests (
  id                     INTEGER PRIMARY KEY,
  company_id             INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  request_type           TEXT NOT NULL CHECK (request_type IN ('leave','permission','attendance')),
  request_id             INTEGER NOT NULL,
  requester_employee_id  INTEGER NOT NULL REFERENCES employees(id),
  title_ar               TEXT,
  title_en               TEXT,
  status                 TEXT NOT NULL DEFAULT 'pending'
                         CHECK (status IN ('pending','approved','rejected','cancelled')),
  current_level          INTEGER NOT NULL DEFAULT 1,
  total_levels           INTEGER NOT NULL DEFAULT 1,
  created_at             TEXT NOT NULL DEFAULT (datetime('now')),
  decided_at             TEXT
);
CREATE INDEX IF NOT EXISTS idx_approval_requests_status ON approval_requests(status, request_type);
CREATE INDEX IF NOT EXISTS idx_approval_requests_status_created ON approval_requests(status, created_at);

CREATE TABLE IF NOT EXISTS approval_steps (
  id                   INTEGER PRIMARY KEY,
  approval_request_id  INTEGER NOT NULL REFERENCES approval_requests(id) ON DELETE CASCADE,
  level                INTEGER NOT NULL,
  approver_role        TEXT NOT NULL,
  shift_id             INTEGER REFERENCES shifts(id),
  approver_employee_id INTEGER REFERENCES employees(id),
  approver_user_id     INTEGER REFERENCES users(id),
  status               TEXT NOT NULL DEFAULT 'pending'
                       CHECK (status IN ('pending','approved','rejected','skipped')),
  comment              TEXT,
  decided_at           TEXT
);
CREATE INDEX IF NOT EXISTS idx_steps_request ON approval_steps(approval_request_id);

CREATE TABLE IF NOT EXISTS notifications (
  id         INTEGER PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  type       TEXT NOT NULL,
  title_ar   TEXT NOT NULL,
  title_en   TEXT NOT NULL,
  body_ar    TEXT,
  body_en    TEXT,
  link       TEXT,
  read_at    TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications(user_id, read_at);

-- Payroll: a run per month, with one snapshot line per employee so a later rate
-- change never rewrites history. Amounts stay null until the owner confirms the
-- formula; the run can be prepared but not finalised before then.
CREATE TABLE IF NOT EXISTS payroll_runs (
  id                  INTEGER PRIMARY KEY,
  company_id          INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  period_year         INTEGER NOT NULL,
  period_month        INTEGER NOT NULL CHECK (period_month BETWEEN 1 AND 12),
  status              TEXT NOT NULL DEFAULT 'draft'
                      CHECK (status IN ('draft','approved','paid','cancelled')),
  formula_version     TEXT,
  notes               TEXT,
  created_by_user_id  INTEGER REFERENCES users(id),
  approved_by_user_id INTEGER REFERENCES users(id),
  approved_at         TEXT,
  created_at          TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (company_id, period_year, period_month)
);

CREATE TABLE IF NOT EXISTS payroll_lines (
  id                 INTEGER PRIMARY KEY,
  run_id             INTEGER NOT NULL REFERENCES payroll_runs(id) ON DELETE CASCADE,
  employee_id        INTEGER NOT NULL REFERENCES employees(id),
  employee_code      TEXT,
  employee_name_ar   TEXT,
  employee_name_en   TEXT,
  -- the snapshot: the rate and the count as they were when the run was made
  pay_basis          TEXT,
  shift_rate         REAL,
  monthly_salary     REAL,
  paid_shifts        REAL,
  shift_count        REAL,
  scheduled_shifts   REAL,
  worked_shifts      REAL,
  leave_shifts       REAL,
  absent_shifts      REAL,
  gross_amount       REAL,
  deduction_amount   REAL,
  net_amount         REAL,
  currency           TEXT,
  snapshot_json      TEXT,
  computed_at        TEXT,
  UNIQUE (run_id, employee_id)
);
CREATE INDEX IF NOT EXISTS idx_payroll_lines_run ON payroll_lines(run_id);

CREATE TABLE IF NOT EXISTS employee_documents (
  id           INTEGER PRIMARY KEY,
  employee_id  INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  doc_type     TEXT NOT NULL,
  title        TEXT NOT NULL,
  -- The bytes live in the database, not in a folder beside it, so a backup
  -- taken with VACUUM INTO carries the documents as well as the records.
  content      BLOB,
  file_path    TEXT,
  mime_type    TEXT,
  byte_size    INTEGER,
  uploaded_by_user_id INTEGER REFERENCES users(id),
  uploaded_at  TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_employee_documents_employee ON employee_documents(employee_id);

CREATE TABLE IF NOT EXISTS user_pages (
  user_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  page_key  TEXT NOT NULL,
  PRIMARY KEY (user_id, page_key)
);

CREATE TABLE IF NOT EXISTS audit_logs (
  id            INTEGER PRIMARY KEY,
  company_id    INTEGER,
  actor_user_id INTEGER REFERENCES users(id),
  action        TEXT NOT NULL,
  entity_type   TEXT NOT NULL,
  entity_id     TEXT,
  before_json   TEXT,
  after_json    TEXT,
  ip            TEXT,
  created_at    TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_audit_created ON audit_logs(created_at);

CREATE TABLE IF NOT EXISTS settings (
  key        TEXT PRIMARY KEY,
  value_json TEXT NOT NULL,
  updated_by_user_id INTEGER REFERENCES users(id),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- A deduction a manager raises against someone under them, and the owner
-- approves. Approved, it becomes a payroll adjustment for that month and shows
-- on the payslip as its own line.
CREATE TABLE IF NOT EXISTS deduction_requests (
  id                       INTEGER PRIMARY KEY,
  company_id               INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  employee_id              INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  requested_by_user_id     INTEGER REFERENCES users(id),
  requested_by_employee_id INTEGER REFERENCES employees(id),
  -- fixed EGP, one full shift, or half a shift: a shift is priced from the
  -- employee's own price for that shift, never from a global number.
  kind                     TEXT NOT NULL DEFAULT 'fixed',
  shift_id                 INTEGER REFERENCES shifts(id),
  amount                   REAL NOT NULL,
  reason_ar                TEXT NOT NULL,
  period_year              INTEGER NOT NULL,
  period_month             INTEGER NOT NULL,
  status                   TEXT NOT NULL DEFAULT 'pending'
                           CHECK (status IN ('pending','approved','rejected')),
  decided_by_user_id       INTEGER REFERENCES users(id),
  decided_at               TEXT,
  decision_note            TEXT,
  adjustment_id            INTEGER,
  created_at               TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_deduction_requests_employee ON deduction_requests(employee_id, period_year, period_month);
CREATE INDEX IF NOT EXISTS idx_deduction_requests_status ON deduction_requests(status);
