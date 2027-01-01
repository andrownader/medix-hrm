CREATE TABLE app_meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE approval_policies (
  id            INTEGER PRIMARY KEY,
  company_id    INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  request_type  TEXT NOT NULL CHECK (request_type IN ('leave','permission','attendance')),
  levels_json   TEXT NOT NULL,
  is_active     INTEGER NOT NULL DEFAULT 1,
  updated_at    TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (company_id, request_type)
);

CREATE TABLE "approval_requests" (
      id                     INTEGER PRIMARY KEY,
      company_id             INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      request_type           TEXT NOT NULL CHECK (request_type IN ('leave','permission','attendance','loan','fellowship')),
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

CREATE TABLE "approval_steps" (
  id                   INTEGER PRIMARY KEY,
  approval_request_id  INTEGER NOT NULL REFERENCES "approval_requests"(id) ON DELETE CASCADE,
  level                INTEGER NOT NULL,
  approver_role        TEXT NOT NULL,
  shift_id             INTEGER REFERENCES shifts(id),
  approver_employee_id INTEGER REFERENCES employees(id),
  approver_user_id     INTEGER REFERENCES users(id),
  status               TEXT NOT NULL DEFAULT 'pending'
                       CHECK (status IN ('pending','approved','rejected','skipped')),
  comment              TEXT,
  decided_at           TEXT
, stand_in INTEGER NOT NULL DEFAULT 0);

CREATE TABLE attendance_corrections (
  id                    INTEGER PRIMARY KEY,
  attendance_record_id  INTEGER NOT NULL REFERENCES attendance_records(id) ON DELETE CASCADE,
  corrected_by_user_id  INTEGER NOT NULL REFERENCES users(id),
  reason                TEXT NOT NULL,
  before_json           TEXT NOT NULL,
  after_json            TEXT NOT NULL,
  created_at            TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE attendance_events (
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

CREATE TABLE attendance_records (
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
  updated_at              TEXT NOT NULL DEFAULT (datetime('now')), qr_token_id INTEGER REFERENCES qr_tokens(id), kiosk_device_id INTEGER REFERENCES kiosk_devices(id), location_status TEXT, is_cancelled INTEGER NOT NULL DEFAULT 0, cancel_reason TEXT, holiday_substitute INTEGER NOT NULL DEFAULT 0, outside_geofence INTEGER NOT NULL DEFAULT 0, shift_start TEXT, shift_end TEXT,
  -- A day can carry more than one shift for the same person, so the day alone
  -- is not the key: the pair of day and shift is.
  UNIQUE (employee_id, work_date, shift_id)
);

CREATE TABLE audit_logs (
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

CREATE TABLE bank_templates (
      id                  INTEGER PRIMARY KEY,
      company_id          INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      filename            TEXT NOT NULL,
      content             BLOB NOT NULL,
      people              INTEGER NOT NULL,
      uploaded_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      uploaded_at         TEXT NOT NULL DEFAULT (datetime('now'))
    );

CREATE TABLE branches (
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

CREATE TABLE companies (
  id         INTEGER PRIMARY KEY,
  name_ar    TEXT NOT NULL,
  name_en    TEXT NOT NULL,
  timezone   TEXT NOT NULL DEFAULT 'Africa/Cairo',
  currency   TEXT NOT NULL DEFAULT 'EGP',
  logo_url   TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE deduction_requests (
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
, stand_in INTEGER NOT NULL DEFAULT 0, max_amount REAL, direct INTEGER NOT NULL DEFAULT 0);

CREATE TABLE department_managers (
    id            INTEGER PRIMARY KEY,
    department_id INTEGER NOT NULL REFERENCES departments(id) ON DELETE CASCADE,
    shift_id      INTEGER REFERENCES shifts(id) ON DELETE CASCADE,
    employee_id   INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
    created_at    TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE (department_id, shift_id, employee_id)
  );

CREATE TABLE department_shifts (
  id                  INTEGER PRIMARY KEY,
  department_id       INTEGER NOT NULL REFERENCES departments(id) ON DELETE CASCADE,
  shift_id            INTEGER NOT NULL REFERENCES shifts(id) ON DELETE CASCADE,
  is_open             INTEGER NOT NULL DEFAULT 1,
  manager_employee_id INTEGER REFERENCES employees(id),
  created_at          TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at          TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (department_id, shift_id)
);

CREATE TABLE departments (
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
, manager_employee_id INTEGER REFERENCES employees(id), manager_scope TEXT NOT NULL DEFAULT 'shift', is_chemists INTEGER NOT NULL DEFAULT 0);

CREATE TABLE employee_documents (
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

CREATE TABLE employee_month_work (
    id                 INTEGER PRIMARY KEY,
    employee_id        INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
    period_year        INTEGER NOT NULL,
    period_month       INTEGER NOT NULL CHECK (period_month BETWEEN 1 AND 12),
    work_amount        REAL NOT NULL CHECK (work_amount >= 0),
    note               TEXT,
    entered_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    updated_at         TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE (employee_id, period_year, period_month)
  );

CREATE TABLE employee_shift_rates (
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

CREATE TABLE employee_shift_times (
      id          INTEGER PRIMARY KEY,
      employee_id INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
      shift_id    INTEGER NOT NULL REFERENCES shifts(id) ON DELETE CASCADE,
      start_time  TEXT NOT NULL,
      end_time    TEXT NOT NULL,
      updated_at  TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE (employee_id, shift_id)
    );

CREATE TABLE employee_shifts (
  id          INTEGER PRIMARY KEY,
  employee_id INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  shift_id    INTEGER NOT NULL REFERENCES shifts(id) ON DELETE CASCADE,
  is_primary  INTEGER NOT NULL DEFAULT 0,
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (employee_id, shift_id)
);

CREATE TABLE employees (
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
, bank_name TEXT, bank_account TEXT, allow_any_location INTEGER NOT NULL DEFAULT 0, pay_method TEXT NOT NULL DEFAULT 'bank', religion TEXT, bank_order INTEGER, free_leave_days REAL, weekly_off_days TEXT, pay_by_percent INTEGER NOT NULL DEFAULT 0, work_percent REAL);

CREATE TABLE fellowship_requests (
    id                  INTEGER PRIMARY KEY,
    company_id          INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    employee_id         INTEGER NOT NULL REFERENCES employees(id),
    approval_request_id INTEGER,
    reason              TEXT NOT NULL CHECK (reason IN ('marriage','engagement','newborn','death')),
    amount              REAL NOT NULL,
    approved_amount     REAL,
    note                TEXT,
    status              TEXT NOT NULL DEFAULT 'pending'
                        CHECK (status IN ('pending','approved','rejected','cancelled')),
    decision_note       TEXT,
    requested_at        TEXT NOT NULL DEFAULT (datetime('now')),
    decided_at          TEXT,
    paid_on             TEXT,
    paid_by_user_id     INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_by_user_id  INTEGER REFERENCES users(id) ON DELETE SET NULL
  );

CREATE TABLE holidays (
  id          INTEGER PRIMARY KEY,
  company_id  INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  name_ar     TEXT NOT NULL,
  name_en     TEXT NOT NULL,
  holiday_date TEXT NOT NULL,          -- YYYY-MM-DD
  is_recurring INTEGER NOT NULL DEFAULT 0,
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
, scope TEXT NOT NULL DEFAULT 'all', is_expected INTEGER NOT NULL DEFAULT 0);

CREATE TABLE kiosk_devices (
    id                 INTEGER PRIMARY KEY,
    company_id         INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    branch_id          INTEGER REFERENCES branches(id),
    label              TEXT NOT NULL,
    secret_hash        TEXT NOT NULL,
    created_by_user_id INTEGER REFERENCES users(id),
    created_at         TEXT NOT NULL DEFAULT (datetime('now')),
    last_seen_at       TEXT,
    expires_at         TEXT,
    revoked_at         TEXT
  );

CREATE TABLE leave_adjustments (
    id INTEGER PRIMARY KEY,
    employee_id INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
    leave_type_id INTEGER NOT NULL REFERENCES leave_types(id),
    shift_id INTEGER REFERENCES shifts(id),
    year INTEGER NOT NULL,
    days REAL NOT NULL,
    reason TEXT NOT NULL,
    created_by_user_id INTEGER REFERENCES users(id),
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

CREATE TABLE leave_balances (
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

CREATE TABLE leave_request_days (
    id               INTEGER PRIMARY KEY,
    leave_request_id INTEGER NOT NULL REFERENCES leave_requests(id) ON DELETE CASCADE,
    employee_id      INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
    shift_id         INTEGER REFERENCES shifts(id),
    work_date        TEXT NOT NULL,
    charge           TEXT NOT NULL CHECK (charge IN ('free','balance','pay')),
    UNIQUE (leave_request_id, shift_id, work_date)
  );

CREATE TABLE leave_request_shifts (
  id                INTEGER PRIMARY KEY,
  leave_request_id  INTEGER NOT NULL REFERENCES leave_requests(id) ON DELETE CASCADE,
  shift_id          INTEGER NOT NULL REFERENCES shifts(id),
  days              REAL NOT NULL DEFAULT 0,
  UNIQUE (leave_request_id, shift_id)
);

CREATE TABLE leave_requests (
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

CREATE TABLE leave_types (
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

CREATE TABLE loan_deductions (
        id           INTEGER PRIMARY KEY,
        loan_id      INTEGER NOT NULL REFERENCES loans(id) ON DELETE CASCADE,
        run_id       INTEGER NOT NULL REFERENCES payroll_runs(id) ON DELETE CASCADE,
        period_year  INTEGER NOT NULL,
        period_month INTEGER NOT NULL,
        amount       REAL NOT NULL,
        applied_at   TEXT,
        created_at   TEXT NOT NULL DEFAULT (datetime('now')),
        UNIQUE (loan_id, period_year, period_month)
      );

CREATE TABLE loan_month_changes (
    id                 INTEGER PRIMARY KEY,
    loan_id            INTEGER NOT NULL REFERENCES loans(id) ON DELETE CASCADE,
    period             TEXT NOT NULL,
    amount             REAL NOT NULL CHECK (amount >= 0),
    reason             TEXT,
    changed_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at         TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE (loan_id, period)
  );

CREATE TABLE loan_payments (
    id                  INTEGER PRIMARY KEY,
    loan_id             INTEGER NOT NULL REFERENCES loans(id) ON DELETE CASCADE,
    amount              REAL NOT NULL CHECK (amount > 0),
    paid_on             TEXT NOT NULL,
    note                TEXT,
    recorded_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at          TEXT NOT NULL DEFAULT (datetime('now')),
    voided_at           TEXT,
    voided_by_user_id   INTEGER REFERENCES users(id) ON DELETE SET NULL,
    void_reason         TEXT
  );

CREATE TABLE loans (
        id                    INTEGER PRIMARY KEY,
        company_id            INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
        employee_id           INTEGER NOT NULL REFERENCES employees(id),
        approval_request_id   INTEGER,
        amount                REAL NOT NULL,
        months                INTEGER NOT NULL,
        installment           REAL NOT NULL,
        remaining_amount      REAL NOT NULL,
        status                TEXT NOT NULL DEFAULT 'pending'
                              CHECK (status IN ('pending','approved','rejected','cancelled','settled')),
        reason                TEXT,
        decision_note         TEXT,
        first_deduction_month TEXT,
        requested_at          TEXT NOT NULL DEFAULT (datetime('now')),
        approved_at           TEXT,
        created_by_user_id    INTEGER REFERENCES users(id)
      );

CREATE TABLE notification_outbox (
      id          INTEGER PRIMARY KEY,
      company_id  INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      kind        TEXT NOT NULL,
      channel     TEXT NOT NULL DEFAULT 'in_app',
      user_id     INTEGER REFERENCES users(id) ON DELETE SET NULL,
      email       TEXT,
      phone       TEXT,
      title_ar    TEXT NOT NULL,
      title_en    TEXT,
      body_ar     TEXT,
      body_en     TEXT,
      link        TEXT,
      status      TEXT NOT NULL DEFAULT 'queued'
                  CHECK (status IN ('queued','sent','failed','blocked')),
      dedupe_key  TEXT UNIQUE,
      error       TEXT,
      created_at  TEXT NOT NULL DEFAULT (datetime('now')),
      sent_at     TEXT
    );

CREATE TABLE notifications (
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

CREATE TABLE pay_rules (
    id                 INTEGER PRIMARY KEY,
    key                TEXT NOT NULL CHECK (key IN ('late','early','overtime','absence')),
    value              REAL NOT NULL CHECK (value >= 0),
    effective_from     TEXT NOT NULL,
    changed_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at         TEXT NOT NULL DEFAULT (datetime('now'))
  );

CREATE TABLE payroll_adjustments (
    id                 INTEGER PRIMARY KEY,
    company_id         INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    employee_id        INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
    period_year        INTEGER NOT NULL,
    period_month       INTEGER NOT NULL,
    kind               TEXT NOT NULL DEFAULT 'incentive',
    amount             REAL NOT NULL,
    reason_ar          TEXT,
    created_by_user_id INTEGER REFERENCES users(id),
    created_at         TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at         TEXT,
    run_id             INTEGER REFERENCES payroll_runs(id),
    frozen_at          TEXT
  , source TEXT NOT NULL DEFAULT 'single', percent REAL);

CREATE TABLE payroll_advances (
      id                 INTEGER PRIMARY KEY,
      company_id         INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      employee_id        INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
      period_year        INTEGER NOT NULL,
      period_month       INTEGER NOT NULL CHECK (period_month BETWEEN 1 AND 12),
      percent            REAL NOT NULL,
      base_amount        REAL NOT NULL,
      amount             REAL NOT NULL,
      paid_on            TEXT NOT NULL,
      source             TEXT NOT NULL DEFAULT 'bulk',
      note_ar            TEXT,
      created_by_user_id INTEGER REFERENCES users(id),
      created_at         TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE (employee_id, period_year, period_month)
    );

CREATE TABLE payroll_lines (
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
  computed_at        TEXT, incentive_amount REAL, insurance_amount REAL, adjustments_json TEXT, loan_amount REAL, hourly_rate REAL, worked_hours REAL, advance_amount REAL, advance_paid_on TEXT, payable_amount REAL, pay_method TEXT, bank_account TEXT, work_amount REAL, work_percent REAL, bonus_amount REAL,
  UNIQUE (run_id, employee_id)
);

CREATE TABLE payroll_runs (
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
  created_at          TEXT NOT NULL DEFAULT (datetime('now')), submitted_at TEXT, stand_in INTEGER NOT NULL DEFAULT 0,
  UNIQUE (company_id, period_year, period_month)
);

CREATE TABLE penalty_catalogue (
      id             INTEGER PRIMARY KEY,
      company_id     INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      name_ar        TEXT NOT NULL,
      name_en        TEXT NOT NULL,
      kind           TEXT NOT NULL DEFAULT 'fixed'
                     CHECK (kind IN ('fixed','shift','half_shift')),
      amount         REAL NOT NULL DEFAULT 0,
      max_amount     REAL NOT NULL DEFAULT 0,
      is_active      INTEGER NOT NULL DEFAULT 1,
      created_at     TEXT NOT NULL DEFAULT (datetime('now'))
    );

CREATE TABLE permission_requests (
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
, created_by_user_id INTEGER REFERENCES users(id), covered_minutes INTEGER);

CREATE TABLE permissions (
  id      INTEGER PRIMARY KEY,
  key     TEXT NOT NULL UNIQUE,
  name_ar TEXT NOT NULL,
  name_en TEXT NOT NULL
);

CREATE TABLE qr_tokens (
    id                   INTEGER PRIMARY KEY,
    company_id           INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    branch_id            INTEGER REFERENCES branches(id),
    kiosk_device_id      INTEGER REFERENCES kiosk_devices(id) ON DELETE CASCADE,
    token_hash           TEXT NOT NULL UNIQUE,
    created_at           TEXT NOT NULL DEFAULT (datetime('now')),
    expires_at           TEXT NOT NULL,
    used_at              TEXT,
    used_by_employee_id  INTEGER REFERENCES employees(id)
  );

CREATE TABLE request_photos (
    id                  INTEGER PRIMARY KEY,
    request_kind        TEXT NOT NULL CHECK (request_kind IN ('leave','fellowship')),
    request_id          INTEGER NOT NULL,
    employee_id         INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
    mime_type           TEXT NOT NULL,
    byte_size           INTEGER NOT NULL,
    content             BLOB,
    uploaded_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    uploaded_at         TEXT NOT NULL DEFAULT (datetime('now')),
    deleted_at          TEXT
  );

CREATE TABLE role_permissions (
  role_id       INTEGER NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
  permission_id INTEGER NOT NULL REFERENCES permissions(id) ON DELETE CASCADE,
  PRIMARY KEY (role_id, permission_id)
);

CREATE TABLE roles (
  id      INTEGER PRIMARY KEY,
  key     TEXT NOT NULL UNIQUE,
  name_ar TEXT NOT NULL,
  name_en TEXT NOT NULL,
  rank    INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE sessions (
  id         INTEGER PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  expires_at TEXT NOT NULL,
  revoked_at TEXT,
  ip         TEXT,
  user_agent TEXT
);

CREATE TABLE settings (
  key        TEXT PRIMARY KEY,
  value_json TEXT NOT NULL,
  updated_by_user_id INTEGER REFERENCES users(id),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE shift_leave_entitlements (
  id            INTEGER PRIMARY KEY,
  shift_id      INTEGER NOT NULL REFERENCES shifts(id) ON DELETE CASCADE,
  leave_type_id INTEGER NOT NULL REFERENCES leave_types(id) ON DELETE CASCADE,
  year          INTEGER NOT NULL,
  entitled_days REAL NOT NULL DEFAULT 0,
  UNIQUE (shift_id, leave_type_id, year)
);

CREATE TABLE shift_permission_allowances (
  id                      INTEGER PRIMARY KEY,
  shift_id                INTEGER NOT NULL REFERENCES shifts(id) ON DELETE CASCADE,
  kind                    TEXT NOT NULL,
  max_per_month           INTEGER,
  max_minutes_per_month   INTEGER,
  is_active               INTEGER NOT NULL DEFAULT 1,
  updated_at              TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (shift_id, kind)
);

CREATE TABLE shifts (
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

CREATE TABLE user_pages (
  user_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  page_key  TEXT NOT NULL,
  PRIMARY KEY (user_id, page_key)
);

CREATE TABLE users (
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
, pin_hash TEXT, must_change_pin INTEGER NOT NULL DEFAULT 0, pin_updated_at TEXT, username TEXT, must_change_password INTEGER NOT NULL DEFAULT 0);

CREATE INDEX idx_adjustments_month ON payroll_adjustments(employee_id, period_year, period_month);

CREATE INDEX idx_approval_requests_status ON approval_requests(status, request_type);

CREATE INDEX idx_approval_requests_status_created ON approval_requests(status, created_at);

CREATE INDEX idx_attendance_approval ON attendance_records(approval_status);

CREATE INDEX idx_attendance_date ON attendance_records(work_date);

CREATE INDEX idx_attendance_department ON attendance_records(department_id);

CREATE INDEX idx_audit_created ON audit_logs(created_at);

CREATE INDEX idx_deduction_requests_employee ON deduction_requests(employee_id, period_year, period_month);

CREATE INDEX idx_deduction_requests_status ON deduction_requests(status);

CREATE INDEX idx_department_shifts_department ON department_shifts(department_id);

CREATE INDEX idx_employee_documents_employee ON employee_documents(employee_id);

CREATE INDEX idx_employee_shift_rates_shift ON employee_shift_rates(shift_id);

CREATE INDEX idx_employee_shifts_shift ON employee_shifts(shift_id);

CREATE INDEX idx_employees_branch ON employees(branch_id);

CREATE INDEX idx_employees_department ON employees(department_id);

CREATE INDEX idx_employees_manager ON employees(manager_id);

CREATE INDEX idx_events_employee ON attendance_events(employee_id, occurred_at);

CREATE INDEX idx_fellowship_employee ON fellowship_requests(employee_id, status);

CREATE INDEX idx_leave_adjustments_person ON leave_adjustments(employee_id, year);

CREATE INDEX idx_leave_days_person ON leave_request_days(employee_id, work_date);

CREATE INDEX idx_leave_employee ON leave_requests(employee_id, start_date);

CREATE INDEX idx_loan_payments_loan ON loan_payments(loan_id);

CREATE INDEX idx_loans_employee ON loans(employee_id, status);

CREATE INDEX idx_notifications_user ON notifications(user_id, read_at);

CREATE INDEX idx_outbox_status ON notification_outbox(status, channel);

CREATE INDEX idx_payroll_advances_period ON payroll_advances(period_year, period_month);

CREATE INDEX idx_payroll_lines_run ON payroll_lines(run_id);

CREATE INDEX idx_penalty_catalogue_company ON penalty_catalogue(company_id, is_active);

CREATE INDEX idx_permission_requests_employee_date ON permission_requests(employee_id, request_date);

CREATE INDEX idx_qr_tokens_device ON qr_tokens(kiosk_device_id);

CREATE INDEX idx_request_photos_request ON request_photos(request_kind, request_id);

CREATE INDEX idx_sessions_user ON sessions(user_id);

CREATE INDEX idx_steps_request ON approval_steps(approval_request_id);

CREATE INDEX idx_users_employee ON users(employee_id);

CREATE UNIQUE INDEX idx_users_username ON users(username COLLATE NOCASE);
