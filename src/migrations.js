/**
 * Schema and reference-data migrations for databases that already exist.
 *
 * `schema.sql` only runs on a fresh file, so anything that changes after the
 * first install has to be applied here: it runs on every start and every step
 * checks the current state before touching it, so running it twice is harmless.
 *
 * This module talks to the raw node:sqlite handle and imports nothing from
 * db.js, which keeps db.js free to import it without a cycle.
 */
import { DEFAULT_APPROVAL_FLAGS, DEFAULT_CHAINS, LAB_DEPARTMENTS, chainJson } from './defaults.js';
import { nationalDays } from './holiday-calendar.js';
import { LEAVE_TYPES, LEAVE_TYPE_KEYS } from './leave-types.js';
import { PERMISSIONS, ROLES, ROLE_PERMISSIONS } from './permissions.js';
import { defaultPagesForRole, pagesForPermissions } from './pages.js';
import fs from 'node:fs';
import path from 'node:path';

const SCHEMA_VERSION = 8;

function tableColumns(db, table) {
  try {
    return db.prepare(`PRAGMA table_info(${table})`).all().map((row) => row.name);
  } catch {
    return [];
  }
}

function hasTable(db, table) {
  return Boolean(
    db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name = ?").get(table),
  );
}

function getMeta(db, key) {
  if (!hasTable(db, 'app_meta')) return null;
  return db.prepare('SELECT value FROM app_meta WHERE key = ?').get(key)?.value ?? null;
}

function setMeta(db, key, value) {
  db.prepare('INSERT OR REPLACE INTO app_meta (key, value) VALUES (?, ?)').run(key, String(value));
}

function ensureColumn(db, table, column, definition) {
  if (!hasTable(db, table)) return false;
  if (tableColumns(db, table).includes(column)) return false;
  db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  return true;
}

function ensureSetting(db, key, value) {
  if (!hasTable(db, 'settings')) return false;
  const existing = db.prepare('SELECT key FROM settings WHERE key = ?').get(key);
  if (existing) return false;
  db.prepare("INSERT INTO settings (key, value_json) VALUES (?, ?)").run(key, JSON.stringify(value));
  return true;
}

/** Exactly the three leave types, for every company. Other types are retired. */
function normalizeLeaveTypes(db) {
  if (!hasTable(db, 'leave_types')) return 0;
  const companies = db.prepare('SELECT id FROM companies').all();
  let changed = 0;

  for (const { id: companyId } of companies) {
    // The old annual type becomes the regular one; keeping the row keeps the
    // balances and past requests that point at it.
    const regular = db
      .prepare('SELECT id FROM leave_types WHERE company_id = ? AND key = ?')
      .get(companyId, 'regular');
    const annual = db
      .prepare('SELECT id FROM leave_types WHERE company_id = ? AND key = ?')
      .get(companyId, 'annual');
    if (!regular && annual) {
      db.prepare('UPDATE leave_types SET key = ? WHERE id = ?').run('regular', annual.id);
      changed += 1;
    }

    for (const type of LEAVE_TYPES) {
      const row = db
        .prepare('SELECT id FROM leave_types WHERE company_id = ? AND key = ?')
        .get(companyId, type.key);
      const values = [
        type.nameAr,
        type.nameEn,
        type.isPaid,
        type.deductsBalance,
        type.requiresAttachment,
        type.maxDaysPerRequest,
        type.color,
      ];
      if (row) {
        db.prepare(
          `UPDATE leave_types
           SET name_ar = ?, name_en = ?, is_paid = ?, deducts_balance = ?, requires_attachment = ?,
               max_days_per_request = ?, color = ?, is_active = 1
           WHERE id = ?`,
        ).run(...values, row.id);
      } else {
        db.prepare(
          `INSERT INTO leave_types
             (company_id, key, name_ar, name_en, is_paid, deducts_balance, requires_attachment,
              max_days_per_request, color, is_active)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`,
        ).run(companyId, type.key, ...values);
        changed += 1;
      }
    }

    const placeholders = LEAVE_TYPE_KEYS.map(() => '?').join(',');
    const others = db
      .prepare(`SELECT id FROM leave_types WHERE company_id = ? AND key NOT IN (${placeholders})`)
      .all(companyId, ...LEAVE_TYPE_KEYS);
    for (const row of others) {
      const requests = db
        .prepare('SELECT COUNT(*) AS c FROM leave_requests WHERE leave_type_id = ?')
        .get(row.id)?.c;
      if (Number(requests || 0) === 0) {
        db.prepare('DELETE FROM leave_types WHERE id = ?').run(row.id);
      } else {
        // A retired type that old requests still point at stays readable, but
        // it can no longer be chosen.
        db.prepare('UPDATE leave_types SET is_active = 0 WHERE id = ?').run(row.id);
      }
      changed += 1;
    }
  }
  return changed;
}

/** The leave chain: substitute -> direct manager -> owner. */
function normalizeLeavePolicy(db) {
  if (!hasTable(db, 'approval_policies')) return 0;
  const companies = db.prepare('SELECT id FROM companies').all();
  const wanted = chainJson(DEFAULT_CHAINS.leave);
  let changed = 0;
  for (const { id: companyId } of companies) {
    const row = db
      .prepare("SELECT id, levels_json FROM approval_policies WHERE company_id = ? AND request_type = 'leave'")
      .get(companyId);
    if (!row) {
      db.prepare(
        "INSERT INTO approval_policies (company_id, request_type, levels_json, is_active) VALUES (?, 'leave', ?, 1)",
      ).run(companyId, wanted);
      changed += 1;
    } else if (row.levels_json !== wanted && !getMeta(db, 'update.2026-12-30')) {
      db.prepare(
        "UPDATE approval_policies SET levels_json = ?, is_active = 1, updated_at = datetime('now') WHERE id = ?",
      ).run(wanted, row.id);
      changed += 1;
    }
  }
  return changed;
}

/** Entitlement balances for the three types, for employees that lack a row. */
export function backfillLeaveBalances(db, year = new Date().getFullYear()) {
  if (!hasTable(db, 'leave_balances')) return 0;
  const setting = (key, fallback) => {
    const raw = db.prepare('SELECT value_json FROM settings WHERE key = ?').get(key)?.value_json;
    if (raw == null) return fallback;
    try {
      return Number(JSON.parse(raw));
    } catch {
      return fallback;
    }
  };
  // A representative has no leave (`services/representatives.js`), so this never opens any for him.
  const staff = hasTable(db, 'users') && hasTable(db, 'roles')
    ? "WHERE NOT EXISTS (SELECT 1 FROM users u JOIN roles r ON r.id = u.role_id WHERE u.employee_id = e.id AND r.key = 'representative')"
    : '';
  const employees = db.prepare(`SELECT e.id FROM employees e ${staff}`).all();
  const types = db.prepare('SELECT * FROM leave_types WHERE is_active = 1').all();
  let added = 0;
  for (const employee of employees) {
    for (const type of types) {
      const exists = db
        .prepare('SELECT id FROM leave_balances WHERE employee_id = ? AND leave_type_id = ? AND year = ?')
        .get(employee.id, type.id, year);
      if (exists) continue;
      const definition = LEAVE_TYPES.find((t) => t.key === type.key);
      const entitled = definition
        ? setting(definition.entitlementSetting || '', definition.defaultEntitlement)
        : 0;
      db.prepare(
        'INSERT INTO leave_balances (employee_id, leave_type_id, year, entitled_days) VALUES (?, ?, ?, ?)',
      ).run(employee.id, type.id, year, entitled);
      added += 1;
    }
  }
  return added;
}

const PERMISSION_KINDS = [
  'late_arrival',
  'early_departure',
  'hourly',
  'work_from_home',
  'business_mission',
  'external_work',
];

/** Many-to-many employee <-> shift, plus the tables that hang off it. */
function ensureShiftModel(db) {
  if (!hasTable(db, 'shifts')) return 0;
  let changed = 0;

  db.exec(`CREATE TABLE IF NOT EXISTS employee_shifts (
    id          INTEGER PRIMARY KEY,
    employee_id INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
    shift_id    INTEGER NOT NULL REFERENCES shifts(id) ON DELETE CASCADE,
    is_primary  INTEGER NOT NULL DEFAULT 0,
    created_at  TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE (employee_id, shift_id)
  )`);

  // Every employee's current single shift becomes their first row.
  if (hasTable(db, 'employees')) {
    const rows = db
      .prepare(
        `SELECT e.id, e.shift_id FROM employees e
         WHERE e.shift_id IS NOT NULL
           AND NOT EXISTS (SELECT 1 FROM employee_shifts es WHERE es.employee_id = e.id)`,
      )
      .all();
    for (const row of rows) {
      db.prepare(
        'INSERT OR IGNORE INTO employee_shifts (employee_id, shift_id, is_primary) VALUES (?, ?, 1)',
      ).run(row.id, row.shift_id);
      changed += 1;
    }
  }

  // Balances become per shift: rebuild the table once, keeping the old numbers
  // on the shift the employee actually works.
  const balanceColumns = tableColumns(db, 'leave_balances');
  if (balanceColumns.length && !balanceColumns.includes('shift_id')) {
    db.exec('ALTER TABLE leave_balances RENAME TO leave_balances_old');
    db.exec(`CREATE TABLE leave_balances (
      id             INTEGER PRIMARY KEY,
      employee_id    INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
      leave_type_id  INTEGER NOT NULL REFERENCES leave_types(id) ON DELETE CASCADE,
      shift_id       INTEGER REFERENCES shifts(id),
      year           INTEGER NOT NULL,
      entitled_days  REAL NOT NULL DEFAULT 0,
      used_days      REAL NOT NULL DEFAULT 0,
      carried_over   REAL NOT NULL DEFAULT 0,
      UNIQUE (employee_id, leave_type_id, shift_id, year)
    )`);
    db.exec(`INSERT INTO leave_balances (employee_id, leave_type_id, shift_id, year, entitled_days, used_days, carried_over)
             SELECT b.employee_id, b.leave_type_id,
                    COALESCE((SELECT e.shift_id FROM employees e WHERE e.id = b.employee_id),
                             (SELECT id FROM shifts ORDER BY id LIMIT 1)),
                    b.year, b.entitled_days, b.used_days, b.carried_over
             FROM leave_balances_old b`);
    db.exec('DROP TABLE leave_balances_old');
    changed += 1;
  }

  db.exec(`CREATE TABLE IF NOT EXISTS leave_request_shifts (
    id                INTEGER PRIMARY KEY,
    leave_request_id  INTEGER NOT NULL REFERENCES leave_requests(id) ON DELETE CASCADE,
    shift_id          INTEGER NOT NULL REFERENCES shifts(id),
    days              REAL NOT NULL DEFAULT 0,
    UNIQUE (leave_request_id, shift_id)
  )`);

  db.exec(`CREATE TABLE IF NOT EXISTS shift_permission_allowances (
    id                      INTEGER PRIMARY KEY,
    shift_id                INTEGER NOT NULL REFERENCES shifts(id) ON DELETE CASCADE,
    kind                    TEXT NOT NULL,
    max_per_month           INTEGER,
    max_minutes_per_month   INTEGER,
    is_active               INTEGER NOT NULL DEFAULT 1,
    updated_at              TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE (shift_id, kind)
  )`);

  changed += Number(ensureColumn(db, 'permission_requests', 'shift_id', 'INTEGER REFERENCES shifts(id)'));
  changed += Number(ensureColumn(db, 'approval_steps', 'shift_id', 'INTEGER REFERENCES shifts(id)'));

  // A default allowance for every shift and every kind, so nothing is unbounded
  // and the owner can tune it from the screen later.
  for (const shift of db.prepare('SELECT id FROM shifts').all()) {
    for (const kind of PERMISSION_KINDS) {
      const exists = db
        .prepare('SELECT id FROM shift_permission_allowances WHERE shift_id = ? AND kind = ?')
        .get(shift.id, kind);
      if (exists) continue;
      db.prepare(
        `INSERT INTO shift_permission_allowances (shift_id, kind, max_per_month, max_minutes_per_month)
         VALUES (?, ?, 2, 240)`,
      ).run(shift.id, kind);
      changed += 1;
    }
  }
  return changed;
}

/**
 * A balance row for every employee, every shift they work and every leave type,
 * so per-shift entitlements exist before anyone requests leave.
 */
function backfillShiftBalances(db) {
  if (!hasTable(db, 'employee_shifts') || !hasTable(db, 'leave_balances')) return 0;
  const year = new Date().getFullYear();
  const setting = (key, fallback) => {
    const raw = db.prepare('SELECT value_json FROM settings WHERE key = ?').get(key)?.value_json;
    if (raw == null) return fallback;
    try {
      return Number(JSON.parse(raw));
    } catch {
      return fallback;
    }
  };
  const types = db
    .prepare('SELECT * FROM leave_types WHERE is_active = 1')
    .all()
    .filter((type) => {
      const definition = LEAVE_TYPES.find((candidate) => candidate.key === type.key);
      return !definition || definition.capped !== false;
    });
  const pairs = db.prepare('SELECT employee_id, shift_id FROM employee_shifts').all();
  let added = 0;
  for (const pair of pairs) {
    for (const type of types) {
      const exists = db
        .prepare(
          'SELECT id FROM leave_balances WHERE employee_id = ? AND leave_type_id = ? AND shift_id = ? AND year = ?',
        )
        .get(pair.employee_id, type.id, pair.shift_id, year);
      if (exists) continue;
      const definition = LEAVE_TYPES.find((t) => t.key === type.key);
      const entitled = definition
        ? setting(definition.entitlementSetting || '', definition.defaultEntitlement)
        : 0;
      db.prepare(
        'INSERT INTO leave_balances (employee_id, leave_type_id, shift_id, year, entitled_days) VALUES (?, ?, ?, ?, ?)',
      ).run(pair.employee_id, type.id, pair.shift_id, year, entitled);
      added += 1;
    }
  }
  return added;
}

/**
 * The annual entitlement is 21 days in total: 15 اعتيادي and 6 عارضة. The first
 * build shipped اعتيادي as 21 on its own, so a database created before the split
 * carries 21 regular days plus 6 casual on top. Rows still holding exactly that
 * old default move to 15; anything already changed by hand is left alone.
 */
/**
 * A shift's leave entitlement gets its own row.
 *
 * The number used to live only on the balance rows of the employees who work
 * the shift, so a shift nobody is assigned to had no row at all: saving its
 * entitlement updated nothing and the screen fell back to zero on reload.
 * The entitlement now belongs to the shift, and the balances follow it.
 */
export function ensureShiftEntitlements(db, year = new Date().getFullYear()) {
  if (!hasTable(db, 'leave_balances') || !hasTable(db, 'shifts') || !hasTable(db, 'leave_types')) return 0;
  db.exec(`CREATE TABLE IF NOT EXISTS shift_leave_entitlements (
    id            INTEGER PRIMARY KEY,
    shift_id      INTEGER NOT NULL REFERENCES shifts(id) ON DELETE CASCADE,
    leave_type_id INTEGER NOT NULL REFERENCES leave_types(id) ON DELETE CASCADE,
    year          INTEGER NOT NULL,
    entitled_days REAL NOT NULL DEFAULT 0,
    UNIQUE (shift_id, leave_type_id, year)
  )`);
  const readSetting = (key, fallback) => {
    if (!key || !hasTable(db, 'settings')) return fallback;
    const raw = db.prepare('SELECT value_json FROM settings WHERE key = ?').get(key)?.value_json;
    if (raw == null) return fallback;
    try {
      return Number(JSON.parse(raw));
    } catch {
      return fallback;
    }
  };
  const shifts = db.prepare('SELECT id FROM shifts WHERE is_active = 1').all();
  const types = db
    .prepare('SELECT id, key FROM leave_types WHERE is_active = 1')
    .all()
    .filter((type) => {
      const definition = LEAVE_TYPES.find((candidate) => candidate.key === type.key);
      return !definition || definition.capped !== false;
    });
  const insert = db.prepare(
    `INSERT OR IGNORE INTO shift_leave_entitlements (shift_id, leave_type_id, year, entitled_days)
     VALUES (?, ?, ?, ?)`,
  );
  const latestBalance = db.prepare(
    `SELECT entitled_days FROM leave_balances
     WHERE shift_id = ? AND leave_type_id = ? AND year = ? ORDER BY id DESC LIMIT 1`,
  );
  let added = 0;
  for (const shift of shifts) {
    for (const type of types) {
      const definition = LEAVE_TYPES.find((candidate) => candidate.key === type.key);
      const fallback = definition
        ? readSetting(definition.entitlementSetting, definition.defaultEntitlement)
        : 0;
      const existing = latestBalance.get(shift.id, type.id, year);
      added +=
        Number(
          insert.run(shift.id, type.id, year, existing ? existing.entitled_days : fallback).changes || 0,
        );
    }
  }
  return added;
}

/** مرضي carries no balance: its rows go, its history stays in the requests. */
function dropUncappedBalances(db) {
  if (!hasTable(db, 'leave_balances') || !hasTable(db, 'leave_types')) return 0;
  let removed = 0;
  for (const type of db.prepare('SELECT id, key FROM leave_types').all()) {
    const definition = LEAVE_TYPES.find((candidate) => candidate.key === type.key);
    if (definition && definition.capped === false) {
      removed += Number(
        db.prepare('DELETE FROM leave_balances WHERE leave_type_id = ?').run(type.id).changes || 0,
      );
    }
  }
  return removed;
}

function fixRegularEntitlement(db) {
  if (!hasTable(db, 'leave_balances')) return 0;
  const regular = db.prepare("SELECT id FROM leave_types WHERE key = 'regular'").get();
  if (!regular) return 0;
  const moved = db
    .prepare('UPDATE leave_balances SET entitled_days = 15 WHERE leave_type_id = ? AND entitled_days = 21')
    .run(regular.id);
  const setting = db.prepare("SELECT value_json FROM settings WHERE key = 'leave.annual_entitlement'").get();
  if (setting && String(setting.value_json).replace(/"/g, '') === '21') {
    db.prepare(
      "UPDATE settings SET value_json = '15', updated_at = datetime('now') WHERE key = 'leave.annual_entitlement'",
    ).run();
  }
  return Number(moved.changes || 0);
}

/**
 * Three shifts, each with a general manager, for a database that predates them.
 * An install created by the older code has a single shift, no shift manager and
 * units with no shift; without this, every approval would stall on an empty step.
 */
const DEFAULT_SHIFTS = [
  ['SH-MORN', 'الوردية الصباحية', 'Morning shift', '07:00', '15:00'],
  ['SH-EVE', 'الوردية المسائية', 'Evening shift', '15:00', '23:00'],
  ['SH-NIGHT', 'الوردية الليلية', 'Night shift', '23:00', '07:00'],
];

function ensureShifts(db) {
  if (!hasTable(db, 'shifts') || !hasTable(db, 'companies')) return 0;
  let changed = 0;
  const companies = db.prepare('SELECT id FROM companies').all();
  for (const { id: companyId } of companies) {
    const owner = db
      .prepare(
        `SELECT u.employee_id FROM users u JOIN roles r ON r.id = u.role_id
         WHERE r.key = 'super_admin' AND u.company_id = ? AND u.employee_id IS NOT NULL
         ORDER BY u.id LIMIT 1`,
      )
      .get(companyId);
    const ownerEmployeeId = owner?.employee_id ?? null;

    for (const [code, nameAr, nameEn, start, end] of DEFAULT_SHIFTS) {
      const existing = db.prepare('SELECT id, manager_employee_id FROM shifts WHERE code = ?').get(code);
      if (!existing) {
        db.prepare(
          `INSERT INTO shifts (company_id, code, name_ar, name_en, start_time, end_time, break_minutes,
                               grace_minutes, working_days, overtime_after_minutes, manager_employee_id)
           VALUES (?, ?, ?, ?, ?, ?, 60, 10, '[0,1,2,3,4]', 30, ?)`,
        ).run(companyId, code, nameAr, nameEn, start, end, ownerEmployeeId);
        changed += 1;
      } else if (!existing.manager_employee_id && ownerEmployeeId) {
        // Until a general manager is named, the owner holds the seat: an empty
        // step would stall every approval behind it.
        db.prepare('UPDATE shifts SET manager_employee_id = ? WHERE id = ?').run(ownerEmployeeId, existing.id);
        changed += 1;
      }
    }

    // One-time backfill for databases from before shifts existed. It must not
    // run again: a unit the owner deliberately leaves without a shift (stores,
    // services, the call centre) would be quietly dropped onto the first shift
    // on the next restart, and inherit that shift's manager with it.
    const firstShift =
      db.prepare("SELECT id FROM shifts WHERE code = 'SH-MORN'").get() ||
      db.prepare('SELECT id FROM shifts ORDER BY id LIMIT 1').get();
    // Only a database that has never had a shift assigned needs this. Once any
    // unit or employee sits on a shift, the backfill is over for good, so a unit
    // deliberately left without one stays that way.
    const anyShiftAssigned =
      Number(db.prepare('SELECT COUNT(*) AS c FROM departments WHERE shift_id IS NOT NULL').get()?.c || 0) +
      Number(db.prepare('SELECT COUNT(*) AS c FROM employees WHERE shift_id IS NOT NULL').get()?.c || 0);
    if (firstShift && !anyShiftAssigned && !getMeta(db, 'shift_backfill_done')) {
      changed += Number(
        db.prepare('UPDATE departments SET shift_id = ? WHERE shift_id IS NULL').run(firstShift.id).changes || 0,
      );
      changed += Number(
        db.prepare('UPDATE employees SET shift_id = ? WHERE shift_id IS NULL').run(firstShift.id).changes || 0,
      );
      setMeta(db, 'shift_backfill_done', '1');
      changed += 1;
    }
  }
  return changed;
}

/**
 * The reception kiosk: an authorised device, the short-lived tokens it hands
 * out, and the columns that trace an attendance record back to both.
 */
function ensureKiosk(db) {
  let changed = 0;
  db.exec(`CREATE TABLE IF NOT EXISTS kiosk_devices (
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
  )`);
  db.exec(`CREATE TABLE IF NOT EXISTS qr_tokens (
    id                   INTEGER PRIMARY KEY,
    company_id           INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    branch_id            INTEGER REFERENCES branches(id),
    kiosk_device_id      INTEGER REFERENCES kiosk_devices(id) ON DELETE CASCADE,
    token_hash           TEXT NOT NULL UNIQUE,
    created_at           TEXT NOT NULL DEFAULT (datetime('now')),
    expires_at           TEXT NOT NULL,
    used_at              TEXT,
    used_by_employee_id  INTEGER REFERENCES employees(id)
  )`);
  db.exec('CREATE INDEX IF NOT EXISTS idx_qr_tokens_device ON qr_tokens(kiosk_device_id)');
  changed += ensureColumn(db, 'attendance_records', 'qr_token_id', 'INTEGER REFERENCES qr_tokens(id)');
  changed += ensureColumn(db, 'attendance_records', 'kiosk_device_id', 'INTEGER REFERENCES kiosk_devices(id)');
  return changed;
}

/**
 * Incentives live outside the wage formula: a named bonus per employee per
 * month, frozen into the run snapshot when the run is prepared.
 */
function ensurePayrollAdjustments(db) {
  let changed = 0;
  db.exec(`CREATE TABLE IF NOT EXISTS payroll_adjustments (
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
  )`);
  db.exec('CREATE INDEX IF NOT EXISTS idx_adjustments_month ON payroll_adjustments(employee_id, period_year, period_month)');
  // Where a bonus came from: typed for one person, or a percentage of the
  // month's gross given to everybody at once.
  changed += ensureColumn(db, 'payroll_adjustments', 'source', "TEXT NOT NULL DEFAULT 'single'");
  changed += ensureColumn(db, 'payroll_adjustments', 'percent', 'REAL');
  changed += ensureColumn(db, 'payroll_lines', 'incentive_amount', 'REAL');
  changed += ensureColumn(db, 'payroll_lines', 'insurance_amount', 'REAL');
  changed += ensureColumn(db, 'payroll_lines', 'adjustments_json', 'TEXT');
  return changed;
}

/**
 * Insurance: a flat monthly amount per employee, kept as a setting because the
 * figure changes by law. Off until an admin turns it on.
 */
/**
 * Permissions: four hours a month per employee, renewed every month.
 *
 * The owner's rule: each person gets four hours of أذونات in a month and the
 * balance starts again on the first of the next one - nothing carries over. The
 * balance is counted from the month's own requests, so "renewal" needs no job.
 * Past the four hours the setting decides: 'deduct' keeps the request and pays
 * the minutes above the allowance as lateness, 'block' refuses it outright.
 */
/**
 * A balance correction for one person, added on top of what the shift gives.
 *
 * The shift sets the entitlement for everybody on it; this is the exception for
 * one employee - five extra days agreed with him, or days taken back. It is
 * additive by design (it never overwrites the shift's number), it carries its
 * reason, and it is written to the audit log with the value before and after.
 */
function ensureLeaveAdjustments(db) {
  if (!hasTable(db, 'employees') || !hasTable(db, 'leave_types')) return false;
  db.exec(`CREATE TABLE IF NOT EXISTS leave_adjustments (
    id INTEGER PRIMARY KEY,
    employee_id INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
    leave_type_id INTEGER NOT NULL REFERENCES leave_types(id),
    shift_id INTEGER REFERENCES shifts(id),
    year INTEGER NOT NULL,
    days REAL NOT NULL,
    reason TEXT NOT NULL,
    created_by_user_id INTEGER REFERENCES users(id),
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`);
  db.exec('CREATE INDEX IF NOT EXISTS idx_leave_adjustments_person ON leave_adjustments(employee_id, year)');
  return true;
}

function ensurePermissionAllowance(db) {
  let changed = 0;
  changed += ensureColumn(db, 'permission_requests', 'covered_minutes', 'INTEGER');
  changed += ensureSetting(db, 'permissions.monthly_minutes', 240);
  // The owner's decision: past the four hours the request is refused outright.
  // No deduction, no overrun; the balance comes back on the first of the month.
  changed += ensureSetting(db, 'permissions.over_allowance', 'block');
  return changed;
}

/**
 * An advance paid out of the month's pay before the money is due.
 *
 * The owner's procedure: before a holiday he pays a share of the month's pay in
 * cash, and the rest is paid at the usual time. The advance is a percentage of
 * the month's gross, taken off the top; the month's deductions come out of what
 * is left, so what is handed over on payday is (gross - advance) - deductions.
 *
 * It is recorded per person and per month, not per run: the advance is paid
 * before the payroll is prepared, and a re-prepared run must find it again.
 */
/**
 * The advance screen is a page like any other: an account only opens it when the
 * page is granted. The accounts that already run payroll get it once, the same
 * way the payroll page was handed out - and an admin who turns it off later
 * stays off, because the marker makes this run once.
 */
export function grantAdvancesPage(db) {
  if (getMeta(db, 'user_pages.advances_v1')) return 0;
  if (!hasTable(db, 'user_pages')) return 0;
  const rows = db
    .prepare(
      `SELECT DISTINCT up.user_id FROM user_pages up
       WHERE up.page_key = 'payroll'`,
    )
    .all();
  const insert = db.prepare("INSERT OR IGNORE INTO user_pages (user_id, page_key) VALUES (?, 'advances')");
  const insertBulk = db.prepare("INSERT OR IGNORE INTO user_pages (user_id, page_key) VALUES (?, 'bulk-incentives')");
  let changed = 0;
  for (const row of rows) {
    insert.run(row.user_id);
    insertBulk.run(row.user_id);
    changed += 1;
  }
  setMeta(db, 'user_pages.advances_v1', new Date().toISOString());
  return changed;
}

/** The bulk-bonus screen, handed to the same accounts the same way, once. */
export function grantBulkIncentivesPage(db) {
  if (getMeta(db, 'user_pages.bulk_incentives_v1')) return 0;
  if (!hasTable(db, 'user_pages')) return 0;
  const rows = db
    .prepare(
      `SELECT DISTINCT up.user_id FROM user_pages up
       WHERE up.page_key = 'payroll'`,
    )
    .all();
  const insert = db.prepare("INSERT OR IGNORE INTO user_pages (user_id, page_key) VALUES (?, 'bulk-incentives')");
  let changed = 0;
  for (const row of rows) {
    insert.run(row.user_id);
    changed += 1;
  }
  setMeta(db, 'user_pages.bulk_incentives_v1', new Date().toISOString());
  return changed;
}

export function ensurePayrollAdvances(db) {
  let changed = 0;
  if (hasTable(db, 'payroll_advances')) return 0;
  db.exec(`
    CREATE TABLE IF NOT EXISTS payroll_advances (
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
    CREATE INDEX IF NOT EXISTS idx_payroll_advances_period ON payroll_advances(period_year, period_month);
  `);
  changed += 1;
  changed += ensureColumn(db, 'payroll_lines', 'advance_amount', 'REAL');
  changed += ensureColumn(db, 'payroll_lines', 'advance_paid_on', 'TEXT');
  changed += ensureColumn(db, 'payroll_lines', 'payable_amount', 'REAL');
  return changed;
}

function ensureInsuranceSettings(db) {
  let changed = 0;
  changed += ensureSetting(db, 'payroll.insurance_enabled', false);
  changed += ensureSetting(db, 'payroll.insurance_monthly', 10);
  // The owner confirmed the rule: a flat 10 EGP a month per employee. Switch it
  // on once, and only once, so an admin who turns it off later stays off.
  if (hasTable(db, 'settings')) {
    const marker = db.prepare("SELECT key FROM settings WHERE key = 'payroll.insurance_activated'").get();
    if (!marker) {
      db.prepare("UPDATE settings SET value_json = 'true' WHERE key = 'payroll.insurance_enabled'").run();
      db.prepare("INSERT INTO settings (key, value_json) VALUES ('payroll.insurance_activated', 'true')").run();
      changed += 1;
    }
  }
  return changed;
}

/**
 * A check-in with no GPS fix must say so instead of looking verified.
 * inside | outside | unavailable | not_required
 */
function ensureLocationStatus(db) {
  return ensureColumn(db, 'attendance_records', 'location_status', 'TEXT');
}

/**
 * Indoor fixes are 50-150m off, so the old 250m ring was tight. Branches still
 * on that default get a generous ring; a radius an admin chose is left alone.
 */
function widenDefaultRadius(db) {
  if (!hasTable(db, 'branches')) return 0;
  const result = db.prepare('UPDATE branches SET geofence_radius_m = 400 WHERE geofence_radius_m = 250').run();
  return result.changes;
}

/**
 * Employees sign in with their employee code and a short numeric PIN, so a user
 * record may have no email at all and no password. SQLite cannot drop the NOT
 * NULL constraints in place, so the table is rebuilt once and copied across.
 */
function ensurePinLogin(db) {
  if (!hasTable(db, 'users')) return 0;
  const columns = tableColumns(db, 'users');
  if (columns.includes('pin_hash')) return 0;

  const emailNotNull = db
    .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'users'")
    .get()?.sql?.match(/email\s+TEXT\s+NOT\s+NULL/i);
  if (!emailNotNull) {
    db.exec('ALTER TABLE users ADD COLUMN pin_hash TEXT');
    db.exec('ALTER TABLE users ADD COLUMN must_change_pin INTEGER NOT NULL DEFAULT 0');
    db.exec('ALTER TABLE users ADD COLUMN pin_updated_at TEXT');
    return 1;
  }

  db.exec('PRAGMA foreign_keys = OFF');
  try {
    db.exec('BEGIN');
    db.exec(`CREATE TABLE users_rebuilt (
      id             INTEGER PRIMARY KEY,
      company_id     INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      email          TEXT UNIQUE,
      phone          TEXT,
      password_hash  TEXT,
      pin_hash       TEXT,
      must_change_pin INTEGER NOT NULL DEFAULT 0,
      pin_updated_at TEXT,
      role_id        INTEGER NOT NULL REFERENCES roles(id),
      employee_id    INTEGER REFERENCES employees(id),
      is_active      INTEGER NOT NULL DEFAULT 1,
      locale         TEXT NOT NULL DEFAULT 'ar',
      theme          TEXT NOT NULL DEFAULT 'light',
      last_login_at  TEXT,
      failed_attempts INTEGER NOT NULL DEFAULT 0,
      locked_until   TEXT,
      created_at     TEXT NOT NULL DEFAULT (datetime('now'))
    )`);
    db.exec(`INSERT INTO users_rebuilt
      (id, company_id, email, phone, password_hash, role_id, employee_id, is_active, locale, theme,
       last_login_at, failed_attempts, locked_until, created_at)
      SELECT id, company_id, email, phone, password_hash, role_id, employee_id, is_active, locale, theme,
             last_login_at, failed_attempts, locked_until, created_at FROM users`);
    db.exec('DROP TABLE users');
    db.exec('ALTER TABLE users_rebuilt RENAME TO users');
    db.exec('COMMIT');
  } catch (error) {
    try {
      db.exec('ROLLBACK');
    } catch {
      /* the transaction may already be closed */
    }
    throw error;
  } finally {
    db.exec('PRAGMA foreign_keys = ON');
  }
  return 1;
}

/**
 * The old monthly basic salary is NOT the price of one shift: copying it across
 * would pay a chemist thirty-eight thousand per shift. Any row that still
 * carries the copy (shift_rate equal to basic_salary on a per-shift basis) is
 * cleared, so the real price of a shift has to be entered by a person.
 */
function clearBackfilledShiftRate(db) {
  if (!hasTable(db, 'employees')) return 0;
  const columns = tableColumns(db, 'employees');
  if (!columns.includes('shift_rate') || !columns.includes('basic_salary')) return 0;
  const result = db
    .prepare(
      `UPDATE employees SET shift_rate = NULL
       WHERE shift_rate IS NOT NULL AND basic_salary IS NOT NULL AND shift_rate = basic_salary
         AND COALESCE(pay_basis, 'per_shift') = 'per_shift'`,
    )
    .run();
  return result.changes;
}

/**
 * The company record shipped with the starter seed used a placeholder name.
 * Point it at the real lab name unless someone already set their own.
 */
function fixCompanyName(db) {
  if (!hasTable(db, 'companies') || !hasTable(db, 'users')) return 0;
  // Only a database still carrying the starter demo accounts gets the rename;
  // a real installation keeps whatever name its admin entered.
  const seeded = db.prepare("SELECT 1 FROM users WHERE email LIKE '%@smarthrm.local' LIMIT 1").get();
  if (!seeded) return 0;
  const result = db
    .prepare(
      `UPDATE companies SET name_ar = 'معامل النيل مصر', name_en = 'Nile Egypt Labs'
       WHERE name_ar IN ('شركة النيل للتقنية', 'Nile Technology') OR name_en = 'Nile Technology'`,
    )
    .run();
  return result.changes;
}


/**
 * Loans (سلف): the request, the three-step chain and the monthly deduction.
 *
 * The tables are new, `approval_requests` needs its request_type CHECK widened to
 * accept 'loan', payroll lines need a loan column, and accounts need a username
 * so a manager can sign in as "lab.manager" rather than an email address.
 */
function ensureLoanModule(db) {
  let changed = 0;

  if (!hasTable(db, 'loans')) {
    db.exec(`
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
      )`);
    db.exec('CREATE INDEX IF NOT EXISTS idx_loans_employee ON loans(employee_id, status)');
    changed += 1;
  }

  if (!hasTable(db, 'loan_deductions')) {
    db.exec(`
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
      )`);
    changed += 1;
  }

  if (ensureColumn(db, 'payroll_lines', 'loan_amount', 'REAL')) changed += 1;

  if (ensureColumn(db, 'users', 'username', 'TEXT')) {
    db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_users_username ON users(username COLLATE NOCASE)');
    changed += 1;
  }

  if (ensureColumn(db, 'users', 'must_change_password', 'INTEGER NOT NULL DEFAULT 0')) changed += 1;

  changed += ensureRolesAndPermissions(db);
  changed += ensureLoanApprovalType(db);
  return changed;
}

/** Adds any role or permission the code knows about to an existing database. */
function ensureRolesAndPermissions(db) {
  if (!hasTable(db, 'roles') || !hasTable(db, 'permissions') || !hasTable(db, 'role_permissions')) return 0;
  let changed = 0;
  const insertRole = db.prepare('INSERT OR IGNORE INTO roles (key, name_ar, name_en, rank) VALUES (?, ?, ?, ?)');
  const newRoles = new Set();
  for (const [key, ar, en, rank] of ROLES) {
    const added = Number(insertRole.run(key, ar, en, rank).changes);
    if (added) newRoles.add(key);
    changed += added;
  }
  const insertPerm = db.prepare('INSERT OR IGNORE INTO permissions (key, name_ar, name_en) VALUES (?, ?, ?)');
  for (const [key, ar, en] of PERMISSIONS) changed += insertPerm.run(key, ar, en).changes;

  const roles = Object.fromEntries(db.prepare('SELECT id, key FROM roles').all().map((row) => [row.key, row.id]));
  const perms = Object.fromEntries(
    db.prepare('SELECT id, key FROM permissions').all().map((row) => [row.key, row.id]),
  );
  const link = db.prepare('INSERT OR IGNORE INTO role_permissions (role_id, permission_id) VALUES (?, ?)');
  // The matrix is editable from the owner's screen, so a restart must not put
  // back a permission he took away. A permission nobody holds at all is a new
  // one: it gets its default grants. A permission somebody holds is left exactly
  // as the owner set it. A role that was not there before has nothing to keep.
  const held = new Set(db.prepare('SELECT DISTINCT permission_id FROM role_permissions').all().map((row) => row.permission_id));
  for (const [roleKey, list] of Object.entries(ROLE_PERMISSIONS)) {
    if (!roles[roleKey]) continue;
    for (const permission of list) {
      if (!perms[permission]) continue;
      if (held.has(perms[permission]) && !newRoles.has(roleKey)) continue;
      changed += link.run(roles[roleKey], perms[permission]).changes;
    }
  }
  return changed;
}

/**
 * approval_requests.request_type is a CHECK, so a new request type needs the table
 * rebuilt. Ids are copied across unchanged and foreign keys are off for the swap,
 * which keeps every approval_step pointing at the same request.
 */
function ensureLoanApprovalType(db) {
  if (!hasTable(db, 'approval_requests')) return 0;
  const sql = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'approval_requests'").get()?.sql || '';
  if (/'loan'/.test(sql)) return 0;

  db.exec('PRAGMA foreign_keys = OFF');
  try {
    db.exec('BEGIN');
    db.exec(`CREATE TABLE approval_requests_rebuilt (
      id                     INTEGER PRIMARY KEY,
      company_id             INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      request_type           TEXT NOT NULL CHECK (request_type IN ('leave','permission','attendance','loan')),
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
    )`);
    db.exec(`INSERT INTO approval_requests_rebuilt
      (id, company_id, request_type, request_id, requester_employee_id, title_ar, title_en,
       status, current_level, total_levels, created_at, decided_at)
      SELECT id, company_id, request_type, request_id, requester_employee_id, title_ar, title_en,
             status, current_level, total_levels, created_at, decided_at FROM approval_requests`);
    db.exec('DROP TABLE approval_requests');
    db.exec('ALTER TABLE approval_requests_rebuilt RENAME TO approval_requests');
    db.exec('CREATE INDEX IF NOT EXISTS idx_approval_requests_status ON approval_requests(status, request_type)');
    db.exec('COMMIT');
  } catch (error) {
    try {
      db.exec('ROLLBACK');
    } catch {
      /* the transaction may already be closed */
    }
    throw error;
  } finally {
    db.exec('PRAGMA foreign_keys = ON');
  }
  return 1;
}



/**
 * One-time org data from the deploy environment.
 *
 * The three manager accounts have to be real employees: the owner wants them in
 * the employee directory and on a payslip like anyone else. This creates the
 * department when it is missing, the employee record, its leave balances and its
 * primary shift, and then points the account at it. Running it twice changes
 * nothing: every step looks for what it is about to create.
 */
function ensureBootstrapOrg(db) {
  const raw = process.env.HRM_BOOTSTRAP_ORG;
  if (!raw || !hasTable(db, 'employees') || !hasTable(db, 'users')) return 0;
  let list;
  try {
    list = JSON.parse(raw);
  } catch {
    console.warn('[hrm] HRM_BOOTSTRAP_ORG is not valid JSON; ignored');
    return 0;
  }
  if (!Array.isArray(list)) return 0;

  const company = db.prepare('SELECT id FROM companies ORDER BY id LIMIT 1').get();
  if (!company) return 0;
  let changed = 0;

  for (const entry of list) {
    const username = String(entry?.username || '').trim();
    const departmentAr = String(entry?.department_ar || '').trim();
    if (!username || !departmentAr) continue;
    const user = db.prepare('SELECT * FROM users WHERE username = ? COLLATE NOCASE').get(username);
    if (!user || user.employee_id) continue;

    // Department: by Arabic name, created on the branch when it does not exist.
    let department = db.prepare('SELECT id FROM departments WHERE name_ar = ?').get(departmentAr);
    if (!department) {
      const branch = db.prepare('SELECT id FROM branches ORDER BY id LIMIT 1').get();
      const code = `DEP-${String(db.prepare('SELECT COUNT(*) AS c FROM departments').get().c + 1).padStart(3, '0')}`;
      db.prepare(
        'INSERT INTO departments (company_id, branch_id, code, name_ar, name_en) VALUES (?, ?, ?, ?, ?)',
      ).run(company.id, branch?.id ?? null, code, departmentAr, String(entry.department_en || departmentAr));
      department = db.prepare('SELECT id FROM departments WHERE name_ar = ?').get(departmentAr);
      changed += 1;
    }

    const branchId = Number(entry.branch_id || db.prepare('SELECT id FROM branches ORDER BY id LIMIT 1').get()?.id);
    const shift = entry.shift_ar
      ? db.prepare('SELECT id FROM shifts WHERE name_ar = ?').get(String(entry.shift_ar))
      : db.prepare('SELECT id FROM shifts WHERE is_active = 1 ORDER BY id LIMIT 1').get();
    const count = db.prepare('SELECT COUNT(*) AS c FROM employees').get().c;
    const code = String(entry.employee_code || `EMP-${String(Number(count) + 1).padStart(4, '0')}`);
    const email = String(entry.email || `${username}@nilelabs.local`).toLowerCase();
    const hireDate = String(entry.hire_date || new Date().toISOString().slice(0, 10));
    const settingNumber = (key, fallback) => {
      if (!hasTable(db, 'settings')) return fallback;
      const row = db.prepare('SELECT value_json FROM settings WHERE key = ?').get(key);
      if (!row) return fallback;
      try {
        const value = JSON.parse(row.value_json);
        return Number.isFinite(Number(value)) ? Number(value) : fallback;
      } catch {
        return fallback;
      }
    };
    const annualEntitlement = settingNumber('leave.annual_entitlement', 15);
    const sickEntitlement = settingNumber('leave.sick_entitlement', 14);

    const inserted = db
      .prepare(
        `INSERT INTO employees
           (company_id, employee_code, first_name_ar, last_name_ar, first_name_en, last_name_en, email,
            branch_id, department_id, job_title_ar, job_title_en, hire_date, employment_status, contract_type,
            pay_basis, shift_rate, shift_id, annual_leave_balance, sick_leave_balance)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', 'full_time', 'per_shift', NULL, ?, ?, ?)`,
      )
      .run(
        company.id,
        code,
        String(entry.first_name_ar || username),
        String(entry.last_name_ar || ''),
        String(entry.first_name_en || username),
        String(entry.last_name_en || ''),
        email,
        branchId,
        department.id,
        entry.job_title_ar || null,
        entry.job_title_en || null,
        hireDate,
        shift?.id ?? null,
        annualEntitlement,
        sickEntitlement,
      );
    const employeeId = Number(inserted.lastInsertRowid);

    // Leave balances for the year, exactly as the create-employee route does.
    const year = new Date().getFullYear();
    for (const leaveType of db.prepare('SELECT * FROM leave_types WHERE is_active = 1').all()) {
      db.prepare(
        'INSERT INTO leave_balances (employee_id, leave_type_id, year, entitled_days) VALUES (?, ?, ?, ?)',
      ).run(
        employeeId,
        leaveType.id,
        year,
        leaveType.key === 'sick' ? sickEntitlement : annualEntitlement,
      );
    }
    if (shift?.id) {
      db.prepare(
        'INSERT OR IGNORE INTO employee_shifts (employee_id, shift_id, is_primary) VALUES (?, ?, 1)',
      ).run(employeeId, shift.id);
    }
    db.prepare('UPDATE users SET employee_id = ? WHERE id = ?').run(employeeId, user.id);
    changed += 1;
  }
  if (changed) console.log(`[hrm] bootstrap org rows created: ${changed}`);
  return changed;
}



/**
 * A demo month, from the deploy environment: HRM_DEMO_SCENARIO=nov2026.
 *
 * The owner asked to see one payslip that exercises every column. This writes a
 * November for EMP-0001 with ordinary days, absences, lateness, overtime, one
 * early departure with an approved permission and one without, a bonus, and a
 * loan whose first installment falls in November. Every row is skipped when it
 * already exists, so a second boot changes nothing. `HRM_DEMO_SCENARIO=nov2026:clear`
 * removes exactly what this created.
 */
function ensureDemoScenario(db) {
  const raw = process.env.HRM_DEMO_SCENARIO;
  if (!raw || !hasTable(db, 'attendance_records')) return 0;
  const [name, mode] = String(raw).split(':');
  if (name !== 'nov2026') return 0;

  const employee = db.prepare("SELECT * FROM employees WHERE employee_code = 'EMP-0001'").get();
  if (!employee) return 0;
  const year = 2026;
  const month = 11;

  if (mode === 'clear') {
    let removed = 0;
    removed += db.prepare("DELETE FROM attendance_records WHERE employee_id = ? AND work_date LIKE '2026-11-%'").run(employee.id).changes;
    if (hasTable(db, 'permission_requests')) {
      removed += db.prepare("DELETE FROM permission_requests WHERE employee_id = ? AND request_date LIKE '2026-11-%'").run(employee.id).changes;
    }
    if (hasTable(db, 'payroll_adjustments')) {
      removed += db
        .prepare('DELETE FROM payroll_adjustments WHERE employee_id = ? AND period_year = ? AND period_month = ?')
        .run(employee.id, year, month).changes;
    }
    if (hasTable(db, 'loans')) {
      const loan = db
        .prepare("SELECT id, approval_request_id FROM loans WHERE employee_id = ? AND reason = 'سلفة تجريبية لكشف نوفمبر'")
        .get(employee.id);
      if (loan) {
        if (hasTable(db, 'loan_deductions')) db.prepare('DELETE FROM loan_deductions WHERE loan_id = ?').run(loan.id);
        if (loan.approval_request_id) {
          db.prepare('DELETE FROM approval_steps WHERE approval_request_id = ?').run(loan.approval_request_id);
          db.prepare('DELETE FROM approval_requests WHERE id = ?').run(loan.approval_request_id);
        }
        db.prepare('DELETE FROM loans WHERE id = ?').run(loan.id);
        removed += 1;
      }
    }
    console.log(`[hrm] demo scenario cleared: ${removed} rows`);
    return removed;
  }

  const shift = employee.shift_id
    ? db.prepare('SELECT * FROM shifts WHERE id = ?').get(employee.shift_id)
    : db.prepare('SELECT * FROM shifts WHERE is_active = 1 ORDER BY id LIMIT 1').get();
  const startTime = shift?.start_time || '09:00';
  const endTime = shift?.end_time || '17:00';
  const breakMinutes = Number(shift?.break_minutes ?? 60);
  const at = (date, time) => `${date}T${time}:00`;
  const minutes = (from, to) => {
    const [fh, fm] = from.split(':').map(Number);
    const [th, tm] = to.split(':').map(Number);
    return th * 60 + tm - (fh * 60 + fm);
  };

  const rows = [];
  for (const date of [
    '2026-11-01', '2026-11-02', '2026-11-03', '2026-11-04', '2026-11-05',
    '2026-11-08', '2026-11-09', '2026-11-10',
    '2026-11-11', '2026-11-12', '2026-11-15',
  ]) {
    rows.push({ date, in: startTime, out: endTime, status: 'present', late: 0, early: 0, overtime: 0 });
  }
  rows.push({ date: '2026-11-16', in: null, out: null, status: 'absent', late: 0, early: 0, overtime: 0 });
  rows.push({ date: '2026-11-17', in: null, out: null, status: 'absent', late: 0, early: 0, overtime: 0 });
  rows.push({ date: '2026-11-18', in: '09:45', out: endTime, status: 'late', late: 45, early: 0, overtime: 0 });
  rows.push({ date: '2026-11-19', in: startTime, out: '20:00', status: 'present', late: 0, early: 0, overtime: 180 });
  rows.push({ date: '2026-11-22', in: startTime, out: '15:00', status: 'early_departure', late: 0, early: 120, overtime: 0 });
  rows.push({ date: '2026-11-23', in: startTime, out: '15:30', status: 'early_departure', late: 0, early: 90, overtime: 0 });

  let changed = 0;
  // The demo seed already writes ordinary November days for every employee, so
  // this has to overwrite the days the scenario defines rather than skip them -
  // otherwise the absences, lateness and early departures never land. The WHERE
  // on the upsert keeps a second boot from rewriting rows that already match.
  const insert = db.prepare(
    `INSERT INTO attendance_records
       (employee_id, work_date, shift_id, branch_id, check_in_at, check_out_at, check_in_method, check_out_method,
        worked_minutes, late_minutes, early_departure_minutes, overtime_minutes, status, approval_status, notes)
     VALUES (?, ?, ?, ?, ?, ?, 'web', 'web', ?, ?, ?, ?, ?, 'auto_approved', ?)
     ON CONFLICT(employee_id, work_date, shift_id) DO UPDATE SET
       check_in_at = excluded.check_in_at,
       check_out_at = excluded.check_out_at,
       worked_minutes = excluded.worked_minutes,
       late_minutes = excluded.late_minutes,
       early_departure_minutes = excluded.early_departure_minutes,
       overtime_minutes = excluded.overtime_minutes,
       status = excluded.status,
       notes = excluded.notes
     WHERE attendance_records.check_in_at IS NOT excluded.check_in_at
        OR attendance_records.check_out_at IS NOT excluded.check_out_at
        OR attendance_records.status IS NOT excluded.status
        OR attendance_records.late_minutes <> excluded.late_minutes
        OR attendance_records.early_departure_minutes <> excluded.early_departure_minutes
        OR attendance_records.overtime_minutes <> excluded.overtime_minutes`,
  );
  for (const row of rows) {
    const worked = row.in && row.out ? Math.max(0, minutes(row.in, row.out) - breakMinutes) : 0;
    changed += insert.run(
      employee.id,
      row.date,
      shift?.id ?? null,
      employee.branch_id,
      row.in ? at(row.date, row.in) : null,
      row.out ? at(row.date, row.out) : null,
      worked,
      row.late,
      row.early,
      row.overtime,
      row.status,
      'بيانات تجريبية لكشف نوفمبر',
    ).changes;
  }

  if (hasTable(db, 'permission_requests')) {
    const exists = db
      .prepare("SELECT id FROM permission_requests WHERE employee_id = ? AND request_date = '2026-11-22'")
      .get(employee.id);
    if (!exists) {
      db.prepare(
        `INSERT INTO permission_requests
           (employee_id, kind, shift_id, request_date, start_time, end_time, minutes, reason, status, decided_at)
         VALUES (?, 'early_departure', ?, '2026-11-22', '15:00', ?, 120, 'ظرف عائلي', 'approved', datetime('now'))`,
      ).run(employee.id, shift?.id ?? null, endTime);
      changed += 1;
    }
  }

  if (hasTable(db, 'payroll_adjustments')) {
    const exists = db
      .prepare(
        "SELECT id FROM payroll_adjustments WHERE employee_id = ? AND period_year = ? AND period_month = ? AND kind = 'incentive'",
      )
      .get(employee.id, year, month);
    if (!exists) {
      db.prepare(
        `INSERT INTO payroll_adjustments (company_id, employee_id, period_year, period_month, kind, amount, reason_ar)
         VALUES (?, ?, ?, ?, 'incentive', 500, 'حافز تجريبي لكشف نوفمبر')`,
      ).run(employee.company_id, employee.id, year, month);
      changed += 1;
    }
  }

  if (hasTable(db, 'loans')) {
    const existing = db
      .prepare("SELECT id FROM loans WHERE employee_id = ? AND reason = 'سلفة تجريبية لكشف نوفمبر'")
      .get(employee.id);
    if (!existing) {
      const amount = 6000;
      const months = 4;
      const installment = Math.round((amount / months) * 100) / 100;
      const loanId = db
        .prepare(
          `INSERT INTO loans (company_id, employee_id, amount, months, installment, remaining_amount, status,
                              reason, first_deduction_month, created_by_user_id)
           VALUES (?, ?, ?, ?, ?, ?, 'pending', 'سلفة تجريبية لكشف نوفمبر', '2026-11', NULL)`,
        )
        .run(employee.company_id, employee.id, amount, months, installment, amount).lastInsertRowid;
      const approvalId = db
        .prepare(
          `INSERT INTO approval_requests
             (company_id, request_type, request_id, requester_employee_id, title_ar, title_en, status,
              current_level, total_levels)
           VALUES (?, 'loan', ?, ?, ?, ?, 'pending', 1, 3)`,
        )
        .run(
          employee.company_id,
          Number(loanId),
          employee.id,
          `طلب سلفة ${amount} جنيه على ${months} شهر`,
          `Loan request ${amount} EGP over ${months} months`,
        ).lastInsertRowid;
      const step = db.prepare(
        `INSERT INTO approval_steps (approval_request_id, level, approver_role, status) VALUES (?, ?, ?, 'pending')`,
      );
      step.run(approvalId, 1, 'owner');
      step.run(approvalId, 2, 'finance_manager');
      step.run(approvalId, 3, 'accountant');
      db.prepare('UPDATE loans SET approval_request_id = ? WHERE id = ?').run(approvalId, loanId);
      changed += 1;
    }
  }

  if (changed) console.log(`[hrm] demo scenario nov2026: ${changed} rows`);
  return changed;
}

/**
 * Brings an existing database up to the shape of schema.sql.
 *
 * schema.sql only runs on a brand-new file, so a database created by an older
 * build can be missing whole tables that later versions assume (the live install
 * was missing payroll_runs, which broke the payroll screen). Every statement here
 * is IF NOT EXISTS, and a statement that fails because the object is already there
 * is skipped, so running it on every boot is harmless.
 */
function ensureSchemaTables(db) {
  if (!hasTable(db, 'app_meta')) return 0;
  let schema;
  try {
    schema = fs.readFileSync(new URL('./schema.sql', import.meta.url), 'utf8');
  } catch {
    return 0;
  }
  let created = 0;
  for (const statement of schema.split(/;\s*(?:\r?\n|$)/)) {
    const sql = statement.trim();
    // A chunk may start with comment lines, so look for the verb anywhere.
    const verb = sql.match(/\b(CREATE|ALTER)\s+(TABLE|INDEX)\b/i);
    if (!sql || !verb) continue;
    try {
      db.exec(`${sql};`);
      if (/CREATE/i.test(verb[1])) created += 1;
    } catch (error) {
      const message = String(error?.message || '');
      if (/already exists|duplicate column name/i.test(message)) continue;
      console.warn(`[hrm] schema step skipped: ${message.slice(0, 160)}`);
    }
  }
  return created;
}

/**
 * The owner asked for the light look as the house style. Any account still
 * carrying the dark theme goes back to light once; the toggle keeps working for
 * anyone who picks dark afterwards.
 */
function resetThemeToLight(db) {
  if (!hasTable(db, 'users')) return 0;
  if (getMeta(db, 'theme.light_reset')) return 0;
  const result = db.prepare("UPDATE users SET theme = 'light' WHERE COALESCE(theme, 'light') <> 'light'").run();
  setMeta(db, 'theme.light_reset', new Date().toISOString());
  return result.changes;
}


/**
 * A day can carry more than one shift for the same person.
 *
 * attendance_records used to allow exactly one row per person per date. The key
 * is now (employee, date, shift), so a person who works shift A and shift B on
 * the same day has two rows. SQLite cannot drop an inline UNIQUE constraint, so
 * the table is rebuilt with every row copied across unchanged.
 */
export function ensureMultiShiftAttendance(db) {
  if (!hasTable(db, 'attendance_records')) return 0;
  const row = db
    .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'attendance_records'")
    .get();
  if (!row || /UNIQUE\s*\(\s*employee_id\s*,\s*work_date\s*,\s*shift_id\s*\)/i.test(row.sql)) return 0;

  // The new table is the old table's own definition with only the key widened,
  // so every column the migrations added over time survives the rebuild.
  const widened = row.sql
    .replace(/CREATE\s+TABLE\s+(IF\s+NOT\s+EXISTS\s+)?["'`]?attendance_records["'`]?/i, 'CREATE TABLE attendance_records_new')
    .replace(/UNIQUE\s*\(\s*employee_id\s*,\s*work_date\s*\)/i, 'UNIQUE (employee_id, work_date, shift_id)');
  if (widened === row.sql || !/attendance_records_new/.test(widened)) return 0;

  db.exec('PRAGMA foreign_keys = OFF');
  db.exec('PRAGMA legacy_alter_table = ON');
  try {
    db.exec('BEGIN');
    db.exec(widened);
    db.exec('INSERT INTO attendance_records_new SELECT * FROM attendance_records');
    db.exec('DROP TABLE attendance_records');
    db.exec('ALTER TABLE attendance_records_new RENAME TO attendance_records');
    db.exec('COMMIT');
  } catch (error) {
    try {
      db.exec('ROLLBACK');
    } catch {
      /* nothing to roll back */
    }
    db.exec('PRAGMA legacy_alter_table = OFF');
    db.exec('PRAGMA foreign_keys = ON');
    throw error;
  }
  db.exec('PRAGMA legacy_alter_table = OFF');
  db.exec('PRAGMA foreign_keys = ON');
  db.exec('CREATE INDEX IF NOT EXISTS idx_attendance_date ON attendance_records(work_date)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_attendance_approval ON attendance_records(approval_status)');
  return 1;
}


/**
 * Every department gets the three shifts, each with an open/closed state and its
 * own manager. The owner's rule: he sets the manager of each shift himself, and
 * he decides which shifts are open in a department.
 *
 * Nothing looks different on the first day: each department's current manager
 * is carried onto the row of the shift that department sits on (for a per-shift
 * department that is that shift's manager, for a single-manager department it is
 * its own manager), and every shift starts open.
 */
export function ensureDepartmentShifts(db) {
  if (!hasTable(db, 'department_shifts') || !hasTable(db, 'departments') || !hasTable(db, 'shifts')) return 0;
  const shifts = db.prepare('SELECT id, manager_employee_id FROM shifts WHERE is_active = 1 ORDER BY start_time, id').all();
  if (!shifts.length) return 0;
  const departments = db
    .prepare(
      `SELECT d.id, d.shift_id, d.manager_scope, d.manager_employee_id,
              s.manager_employee_id AS shift_manager
       FROM departments d LEFT JOIN shifts s ON s.id = d.shift_id`,
    )
    .all();
  const insert = db.prepare(
    `INSERT OR IGNORE INTO department_shifts (department_id, shift_id, is_open, manager_employee_id)
     VALUES (?, ?, 1, ?)`,
  );
  let created = 0;
  for (const department of departments) {
    for (const shift of shifts) {
      // The manager the department reads today, on the shift it sits on.
      let manager = null;
      if (Number(department.shift_id) === Number(shift.id)) {
        manager =
          department.manager_scope === 'department'
            ? department.manager_employee_id
            : department.shift_manager || shift.manager_employee_id;
      }
      const result = insert.run(department.id, shift.id, manager || null);
      created += Number(result.changes || 0);
    }
  }
  return created;
}

/**
 * Runs every migration. Returns a summary of what changed, which the server
 * logs once at boot so an upgrade is visible instead of silent.
 */
/**
 * Every live database gets the fixed-date national holidays of the current year
 * and the next one, so the calendar is never empty and a public holiday never
 * lands in payroll as an absence. The rest of a year is filled from the calendar
 * page, where a person looks at the dates first.
 *
 * A year is filled once. This runs at every start, and a day that was moved to the
 * end of the week, or deleted, must not come back on its old date as a second paid day.
 */
export function ensureHolidayCalendar(db, years) {
  if (!hasTable(db, 'holidays')) return 0;
  const company = db.prepare('SELECT id FROM companies ORDER BY id LIMIT 1').get();
  if (!company) return 0;
  const exists = db.prepare('SELECT id FROM holidays WHERE holiday_date = ?');
  // A database from before the mark: its own yearly rows say the year was filled.
  const filledBefore = db.prepare('SELECT id FROM holidays WHERE is_recurring = 1 AND holiday_date LIKE ? LIMIT 1');
  const insert = db.prepare(
    'INSERT INTO holidays (company_id, name_ar, name_en, holiday_date, is_recurring, is_expected) VALUES (?, ?, ?, ?, 1, ?)',
  );
  const thisYear = new Date().getFullYear();
  const targetYears = years ?? [thisYear, thisYear + 1];
  let added = 0;
  for (const year of targetYears) {
    const mark = `holidays.filled.${year}`;
    if (getMeta(db, mark)) continue;
    if (!filledBefore.get(`${year}-%`)) {
      for (const { date, nameAr, nameEn, expected } of nationalDays(year)) {
        if (exists.get(date)) continue;
        insert.run(company.id, nameAr, nameEn, date, expected ? 1 : 0);
        added += 1;
      }
    }
    setMeta(db, mark, new Date().toISOString());
  }
  return added;
}

/**
 * Bank details and the penalty catalogue.
 *
 * The treasury needs an account to pay into, so each employee can carry a bank
 * name and an account/IBAN. Penalties are a named list with a ceiling, so a
 * deduction is chosen rather than invented and can never take a whole salary.
 */
function ensureBankAndPenalties(db) {
  const changes = {};
  changes.bankName = ensureColumn(db, 'employees', 'bank_name', 'TEXT');
  changes.bankAccount = ensureColumn(db, 'employees', 'bank_account', 'TEXT');
  db.exec(`
    CREATE TABLE IF NOT EXISTS penalty_catalogue (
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
    CREATE INDEX IF NOT EXISTS idx_penalty_catalogue_company ON penalty_catalogue(company_id, is_active);
  `);
  // A starter list the owner can edit: nothing fires by itself.
  const count = db.prepare('SELECT COUNT(*) AS c FROM penalty_catalogue').get();
  if (Number(count?.c || 0) === 0) {
    const company = db.prepare('SELECT id FROM companies ORDER BY id LIMIT 1').get();
    if (company) {
      const insert = db.prepare(
        `INSERT INTO penalty_catalogue (company_id, name_ar, name_en, kind, amount, max_amount)
         VALUES (?, ?, ?, ?, ?, ?)`,
      );
      insert.run(company.id, 'إنذار كتابي', 'Written warning', 'fixed', 0, 0);
      insert.run(company.id, 'غياب بدون إذن — يوم', 'Unexcused absence — one day', 'shift', 0, 0);
      insert.run(company.id, 'انصراف مبكر — نصف يوم', 'Early leave — half day', 'half_shift', 0, 0);
      insert.run(company.id, 'تلف عهدة', 'Damaged equipment', 'fixed', 0, 1000);
      changes.penaltySeeds = 4;
    }
  }
  return changes;
}

/**
 * The notification outbox.
 *
 * Every message a rule wants to send is written here first, with the channel it
 * would go on and whether that channel is switched on. In-app is delivered at
 * once; email and WhatsApp stay blocked until an account exists, so nothing is
 * silently sent to a real person and nothing is silently lost either.
 */
function ensureNotificationOutbox(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS notification_outbox (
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
    CREATE INDEX IF NOT EXISTS idx_outbox_status ON notification_outbox(status, channel);
  `);
  return true;
}

/**
 * An account does not have to have an email.
 *
 * People sign in with a username, and the owner does not have addresses for
 * everyone he hires. The two tables that carried `email TEXT NOT NULL` are
 * rebuilt with the constraint dropped: SQLite cannot alter a column, and a
 * UNIQUE column accepts any number of NULLs, so two accounts with no address
 * are fine. The table is rebuilt from its own stored CREATE statement with one
 * clause changed, so every other column, check and default stays as it is on
 * this database. The guard runs before anything is dropped: if the statement
 * does not look the way it is expected to, nothing is touched.
 */
export function ensureOptionalEmail(db) {
  const plan = [];
  for (const table of ['users', 'employees']) {
    const row = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?").get(table);
    if (!row || !row.sql) continue;
    let patched = row.sql.replace(/email(\s+)TEXT(\s+)NOT\s+NULL(\s+UNIQUE)?/i, (whole, a, b, c) => `email${a}TEXT${c ? ' UNIQUE' : ''}`);
    // An account can also exist without a password: an employee is issued a PIN,
    // and the password is the owner/HR way in, added later if it is wanted.
    if (table === 'users') {
      patched = patched.replace(/password_hash(\s+)TEXT(\s+)NOT\s+NULL/i, 'password_hash$1TEXT');
    }
    if (patched === row.sql) continue; // no such constraint: nothing to widen
    if (/email\s+TEXT\s+NOT\s+NULL/i.test(patched) || /password_hash\s+TEXT\s+NOT\s+NULL/i.test(patched)) {
      throw new Error(`could not widen the account rules on ${table}`);
    }
    plan.push({ table, sql: patched });
  }
  if (!plan.length) return 0;

  // A database can already carry orphan rows from older versions of the app. The
  // rebuild must not make that worse, but it is not the place to fail over
  // something that was there before it started: only new issues count.
  const fkKey = (issue) => `${issue.table}|${issue.rowid}|${issue.parent}|${issue.fkid}`;
  const fkBefore = new Set(db.prepare('PRAGMA foreign_key_check').all().map(fkKey));

  // What has to survive the rebuild, checked after it.
  const before = {};
  for (const { table } of plan) {
    before[table] = db.prepare(`SELECT COUNT(*) AS c FROM ${table}`).get().c;
  }
  const indexes = {};
  for (const { table } of plan) {
    indexes[table] = db
      .prepare("SELECT sql FROM sqlite_master WHERE type = 'index' AND tbl_name = ? AND sql IS NOT NULL")
      .all(table)
      .map((index) => index.sql);
  }

  db.exec('PRAGMA foreign_keys = OFF');
  try {
    db.exec('BEGIN');
    for (const { table, sql } of plan) {
      const rebuilt = sql
        .replace(new RegExp(`CREATE TABLE( IF NOT EXISTS)?\\s+"?${table}"?`, 'i'), `CREATE TABLE ${table}__email_optional`);
      db.exec(rebuilt);
      db.exec(`INSERT INTO ${table}__email_optional SELECT * FROM ${table}`);
      db.exec(`DROP TABLE ${table}`);
      db.exec(`ALTER TABLE ${table}__email_optional RENAME TO ${table}`);
      for (const indexSql of indexes[table]) db.exec(indexSql);
    }
    for (const { table } of plan) {
      const after = db.prepare(`SELECT COUNT(*) AS c FROM ${table}`).get().c;
      if (after !== before[table]) throw new Error(`${table} row count changed in the rebuild`);
    }
    const fkNew = db.prepare('PRAGMA foreign_key_check').all().map(fkKey).filter((issue) => !fkBefore.has(issue));
    if (fkNew.length) throw new Error(`foreign key check found new issues after the rebuild: ${fkNew.slice(0, 3).join(', ')}`);
    db.exec('COMMIT');
  } catch (error) {
    try {
      db.exec('ROLLBACK');
    } catch {
      /* nothing to roll back */
    }
    throw error;
  } finally {
    db.exec('PRAGMA foreign_keys = ON');
  }
  return plan.length;
}

/**
 * Everything the 29 December version adds to a database.
 *
 * Apart from the rest because the live database runs this alone: it was loaded
 * already upgraded and never passes through the older steps. Every line here can
 * run again without changing anything, and none of them touches what people typed.
 */
export function applyUpdate20261229(db) {
  const changes = {};
  // Asked for after that version: a bonus's origin, on an installation that
  // already had the bonuses.
  changes.adjustmentSource = ensureColumn(db, 'payroll_adjustments', 'source', "TEXT NOT NULL DEFAULT 'single'");
  changes.adjustmentPercent = ensureColumn(db, 'payroll_adjustments', 'percent', 'REAL');
  changes.permissionAllowance = ensurePermissionAllowance(db);
  changes.leaveAdjustments = ensureLeaveAdjustments(db);
  changes.payrollAdvances = ensurePayrollAdvances(db);
  changes.advancesPage = grantAdvancesPage(db);
  changes.bulkIncentivesPage = grantBulkIncentivesPage(db);
  // The department a shift is worked in. A person can work shift A in one
  // department and shift B in another, so the department is set per shift next
  // to its price; a shift with none falls back to the employee's own department.
  changes.shiftRateDepartment = ensureColumn(
    db,
    'employee_shift_rates',
    'department_id',
    'INTEGER REFERENCES departments(id)',
  );
  changes.attendanceDepartment = ensureColumn(
    db,
    'attendance_records',
    'department_id',
    'INTEGER REFERENCES departments(id)',
  );
  changes.attendanceDepartmentBackfill = backfillAttendanceDepartment(db);

  // Punching from anywhere: the owner clears one person, the ring steps aside for
  // him alone, and the record keeps the fact that the punch was taken outside.
  changes.locationExemption = ensureColumn(
    db,
    'employees',
    'allow_any_location',
    'INTEGER NOT NULL DEFAULT 0',
  );
  changes.attendanceOutsideGeofence = ensureColumn(
    db,
    'attendance_records',
    'outside_geofence',
    'INTEGER NOT NULL DEFAULT 0',
  );

  // How the treasury pays this person: a bank transfer to the account on the
  // record, or cash by hand. The account itself is the same column the bank file
  // already reads - this only says whether the person is paid through it.
  changes.payMethod = ensureColumn(
    db,
    'employees',
    'pay_method',
    "TEXT NOT NULL DEFAULT 'bank'",
  );

  // Religion on the employee, a scope on the holiday. A religious holiday is a
  // closed day for its own people and a normal working day for the rest, and a
  // person with no religion keeps the national holidays only.
  changes.employeeReligion = ensureColumn(db, 'employees', 'religion', 'TEXT');
  changes.holidayScope = ensureColumn(
    db,
    'holidays',
    'scope',
    "TEXT NOT NULL DEFAULT 'all'",
  );
  changes.holidayScopeBackfill = db
    .prepare("UPDATE holidays SET scope = 'all' WHERE scope IS NULL OR scope = ''")
    .run().changes;

  // One person's own hours on a shift, and the hours each day was judged by.
  if (hasTable(db, 'employees') && hasTable(db, 'shifts')) {
    db.exec(`CREATE TABLE IF NOT EXISTS employee_shift_times (
      id          INTEGER PRIMARY KEY,
      employee_id INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
      shift_id    INTEGER NOT NULL REFERENCES shifts(id) ON DELETE CASCADE,
      start_time  TEXT NOT NULL,
      end_time    TEXT NOT NULL,
      updated_at  TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE (employee_id, shift_id)
    )`);
  }
  changes.dayShiftStart = ensureColumn(db, 'attendance_records', 'shift_start', 'TEXT');
  changes.dayShiftEnd = ensureColumn(db, 'attendance_records', 'shift_end', 'TEXT');

  // How an approved line is paid, and the place of a person in the bank's sheet.
  changes.linePayMethod = ensureColumn(db, 'payroll_lines', 'pay_method', 'TEXT');
  changes.lineAccount = ensureColumn(db, 'payroll_lines', 'bank_account', 'TEXT');
  // Not read any more: the bank's own template decides the order. It stays because
  // the live database has it and its backups carry it.
  changes.bankOrder = ensureColumn(db, 'employees', 'bank_order', 'INTEGER');

  // The bank's transfer sheet as uploaded. The latest one is the one in use.
  if (hasTable(db, 'companies') && hasTable(db, 'users')) {
    db.exec(`CREATE TABLE IF NOT EXISTS bank_templates (
      id                  INTEGER PRIMARY KEY,
      company_id          INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      filename            TEXT NOT NULL,
      content             BLOB NOT NULL,
      people              INTEGER NOT NULL,
      uploaded_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      uploaded_at         TEXT NOT NULL DEFAULT (datetime('now'))
    )`);
  }

  // The two permissions that version brought, with their default holders.
  changes.rolesAndPermissions = ensureRolesAndPermissions(db);
  return changes;
}

/**
 * The customer's structure of 30 December 2026: the owner and the administrative
 * manager as roles of their own, how each department is managed, rules that change
 * on a screen, and leave days with and without a deduction.
 */
export function applyUpdate20261230(db) {
  const changes = {};
  if (!hasTable(db, 'departments') || !hasTable(db, 'employees') || !hasTable(db, 'users')) return changes;

  // Several managers for one department: PCR, where each stands in for the others.
  db.exec(`CREATE TABLE IF NOT EXISTS department_managers (
    id            INTEGER PRIMARY KEY,
    department_id INTEGER NOT NULL REFERENCES departments(id) ON DELETE CASCADE,
    shift_id      INTEGER REFERENCES shifts(id) ON DELETE CASCADE,
    employee_id   INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
    created_at    TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE (department_id, shift_id, employee_id)
  )`);
  // A rule is never rewritten: a new row counts from its own day.
  db.exec(`CREATE TABLE IF NOT EXISTS pay_rules (
    id                 INTEGER PRIMARY KEY,
    key                TEXT NOT NULL CHECK (key IN ('late','early','overtime','absence')),
    value              REAL NOT NULL CHECK (value >= 0),
    effective_from     TEXT NOT NULL,
    changed_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at         TEXT NOT NULL DEFAULT (datetime('now'))
  )`);
  // One row for each day of an approved leave: payroll reads the days charged to pay.
  db.exec(`CREATE TABLE IF NOT EXISTS leave_request_days (
    id               INTEGER PRIMARY KEY,
    leave_request_id INTEGER NOT NULL REFERENCES leave_requests(id) ON DELETE CASCADE,
    employee_id      INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
    shift_id         INTEGER REFERENCES shifts(id),
    work_date        TEXT NOT NULL,
    charge           TEXT NOT NULL CHECK (charge IN ('free','balance','pay')),
    UNIQUE (leave_request_id, shift_id, work_date)
  )`);
  db.exec('CREATE INDEX IF NOT EXISTS idx_leave_days_person ON leave_request_days(employee_id, work_date)');

  changes.isChemists = ensureColumn(db, 'departments', 'is_chemists', 'INTEGER NOT NULL DEFAULT 0');
  changes.freeLeaveDays = ensureColumn(db, 'employees', 'free_leave_days', 'REAL');
  // A step signed by the system manager for somebody who was away says so.
  changes.stepStandIn = ensureColumn(db, 'approval_steps', 'stand_in', 'INTEGER NOT NULL DEFAULT 0');

  // A month finance has sent to the owner, and who signed in whose place.
  changes.runSubmitted = ensureColumn(db, 'payroll_runs', 'submitted_at', 'TEXT');
  changes.runStandIn = ensureColumn(db, 'payroll_runs', 'stand_in', 'INTEGER NOT NULL DEFAULT 0');
  changes.deductionStandIn = ensureColumn(db, 'deduction_requests', 'stand_in', 'INTEGER NOT NULL DEFAULT 0');
  // The most a penalty may take, kept with the request: it is held to when it is decided.
  changes.deductionMax = ensureColumn(db, 'deduction_requests', 'max_amount', 'REAL');

  // Roles and permissions this version adds. Grants the owner changed stay as they are.
  changes.newRoles = ensureRolesAndPermissions(db);

  // Once, on an installation that already has people: who may do what, and which
  // requests wait for whom, are what the customer signed. The screens decide after that.
  const people = Number(db.prepare('SELECT COUNT(*) AS c FROM users').get().c);
  if (people && hasTable(db, 'app_meta') && !getMeta(db, 'update.2026-12-30')) {
    changes.signedStructure = applySignedStructure(db);
    setMeta(db, 'update.2026-12-30', new Date().toISOString());
  }
  return changes;
}

/**
 * The customer's notes of 30 December 2026, after trying the copy: the fellowship
 * fund, a loan that waits for the one before it, postponing and part payments, a
 * representative, a fixed weekly day off, bonuses from the owner, and photos that
 * delete themselves.
 */
export function applyUpdate20270102(db) {
  const changes = {};
  if (!hasTable(db, 'employees') || !hasTable(db, 'users') || !hasTable(db, 'loans')) return changes;
  changes.fellowshipApprovals = widenApprovalTypes(db);

  db.exec(`CREATE TABLE IF NOT EXISTS fellowship_requests (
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
  )`);
  db.exec('CREATE INDEX IF NOT EXISTS idx_fellowship_employee ON fellowship_requests(employee_id, status)');

  // A month of a loan that finance set apart from the plan: another amount, or nothing (postponed).
  db.exec(`CREATE TABLE IF NOT EXISTS loan_month_changes (
    id                 INTEGER PRIMARY KEY,
    loan_id            INTEGER NOT NULL REFERENCES loans(id) ON DELETE CASCADE,
    period             TEXT NOT NULL,
    amount             REAL NOT NULL CHECK (amount >= 0),
    reason             TEXT,
    changed_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at         TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE (loan_id, period)
  )`);
  // Money the employee paid back by hand, outside his salary. A mistake is voided, never erased.
  db.exec(`CREATE TABLE IF NOT EXISTS loan_payments (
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
  )`);
  db.exec('CREATE INDEX IF NOT EXISTS idx_loan_payments_loan ON loan_payments(loan_id)');

  // Days of the week he never works, as [5]. Null follows the shift and the company.
  changes.weeklyOff = ensureColumn(db, 'employees', 'weekly_off_days', 'TEXT');
  // Paid a share of his own work. `pay_basis` has a CHECK that cannot be widened on the
  // live database, so the share is a mark beside it.
  changes.payByPercent = ensureColumn(db, 'employees', 'pay_by_percent', 'INTEGER NOT NULL DEFAULT 0');
  changes.workPercent = ensureColumn(db, 'employees', 'work_percent', 'REAL');
  db.exec(`CREATE TABLE IF NOT EXISTS employee_month_work (
    id                 INTEGER PRIMARY KEY,
    employee_id        INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
    period_year        INTEGER NOT NULL,
    period_month       INTEGER NOT NULL CHECK (period_month BETWEEN 1 AND 12),
    work_amount        REAL NOT NULL CHECK (work_amount >= 0),
    note               TEXT,
    entered_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    updated_at         TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE (employee_id, period_year, period_month)
  )`);
  changes.lineWork = ensureColumn(db, 'payroll_lines', 'work_amount', 'REAL');
  changes.linePercent = ensureColumn(db, 'payroll_lines', 'work_percent', 'REAL');
  changes.lineBonus = ensureColumn(db, 'payroll_lines', 'bonus_amount', 'REAL');

  // Made by finance itself: it counts at once and waits for nobody.
  changes.directDeduction = ensureColumn(db, 'deduction_requests', 'direct', 'INTEGER NOT NULL DEFAULT 0');
  // A date that follows the moon, until somebody confirms it.
  changes.expectedHoliday = ensureColumn(db, 'holidays', 'is_expected', 'INTEGER NOT NULL DEFAULT 0');

  // A small photo with a request. The bytes go after a while; the row stays and says so.
  db.exec(`CREATE TABLE IF NOT EXISTS request_photos (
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
  )`);
  db.exec('CREATE INDEX IF NOT EXISTS idx_request_photos_request ON request_photos(request_kind, request_id)');

  changes.representative = ensureRolesAndPermissions(db);
  return changes;
}

/**
 * `approval_requests.request_type` is a CHECK, and the live database keeps foreign keys
 * on: dropping the table there would take every signature with it. So both tables are
 * copied, the signatures first to go, and renaming the copies points one at the other.
 */
function widenApprovalTypes(db) {
  const sqlOf = (name) => db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?").get(name)?.sql || '';
  if (!hasTable(db, 'approval_requests') || /'fellowship'/.test(sqlOf('approval_requests'))) return 0;
  const copy = (name, change) => {
    const sql = change(sqlOf(name)).replace(/CREATE TABLE\s+(IF NOT EXISTS\s+)?["']?\w+["']?/i, `CREATE TABLE ${name}_2027`);
    const columns = tableColumns(db, name).join(', ');
    db.exec(sql);
    db.exec(`INSERT INTO ${name}_2027 (${columns}) SELECT ${columns} FROM ${name}`);
  };
  copy('approval_requests', (sql) => sql.replace(/CHECK\s*\(\s*request_type\s+IN\s*\([^)]*\)\s*\)/i, "CHECK (request_type IN ('leave','permission','attendance','loan','fellowship'))"));
  copy('approval_steps', (sql) => sql.replace(/REFERENCES\s+["']?approval_requests["']?/i, 'REFERENCES approval_requests_2027'));
  db.exec('DROP TABLE approval_steps');
  db.exec('DROP TABLE approval_requests');
  db.exec('ALTER TABLE approval_requests_2027 RENAME TO approval_requests');
  db.exec('ALTER TABLE approval_steps_2027 RENAME TO approval_steps');
  db.exec('CREATE INDEX IF NOT EXISTS idx_approval_requests_status ON approval_requests(status, request_type)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_approval_requests_status_created ON approval_requests(status, created_at)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_steps_request ON approval_steps(approval_request_id)');
  return 1;
}

function applySignedStructure(db) {
  const roleId = Object.fromEntries(db.prepare('SELECT id, key FROM roles').all().map((row) => [row.key, row.id]));
  const permissionId = Object.fromEntries(db.prepare('SELECT id, key FROM permissions').all().map((row) => [row.key, row.id]));
  const rename = db.prepare('UPDATE permissions SET name_ar = ?, name_en = ? WHERE key = ?');
  for (const [key, ar, en] of PERMISSIONS) rename.run(ar, en, key);
  const grant = db.prepare('INSERT OR IGNORE INTO role_permissions (role_id, permission_id) VALUES (?, ?)');
  db.prepare('DELETE FROM role_permissions').run();
  for (const [role, keys] of Object.entries(ROLE_PERMISSIONS)) for (const key of keys) grant.run(roleId[role], permissionId[key]);
  // The role brings its pages again; ticks for one account are set from the accounts page.
  if (hasTable(db, 'user_pages')) db.prepare('DELETE FROM user_pages').run();

  for (const { id } of db.prepare('SELECT id FROM companies').all()) {
    for (const [type, roles] of Object.entries(DEFAULT_CHAINS)) {
      const row = db.prepare('SELECT id FROM approval_policies WHERE company_id = ? AND request_type = ?').get(id, type);
      if (row) {
        db.prepare("UPDATE approval_policies SET levels_json = ?, is_active = 1, updated_at = datetime('now') WHERE id = ?").run(chainJson(roles), row.id);
      } else {
        db.prepare('INSERT INTO approval_policies (company_id, request_type, levels_json) VALUES (?, ?, ?)').run(id, type, chainJson(roles));
      }
    }
  }
  db.prepare("UPDATE settings SET value_json = ? WHERE key = 'attendance.approval_flags'").run(JSON.stringify(DEFAULT_APPROVAL_FLAGS));

  // How each department of a lab is managed. A department the list does not know
  // keeps what it has.
  const set = db.prepare('UPDATE departments SET manager_scope = ?, is_chemists = ? WHERE lower(name_en) = ?');
  for (const [name, scope, chemists] of LAB_DEPARTMENTS) set.run(scope, chemists, name);
  return 1;
}

export function applyMigrations(db) {
  const summary = { version: SCHEMA_VERSION, changes: {} };

  if (!hasTable(db, 'app_meta')) return summary; // nothing installed yet

  summary.changes.substituteColumn = ensureColumn(
    db,
    'leave_requests',
    'substitute_employee_id',
    'INTEGER REFERENCES employees(id)',
  );

  summary.changes.shiftRate = ensureColumn(db, 'employees', 'shift_rate', 'REAL');
  summary.changes.payBasis = ensureColumn(
    db,
    'employees',
    'pay_basis',
    "TEXT NOT NULL DEFAULT 'per_shift'",
  );
  summary.changes.monthlySalary = ensureColumn(db, 'employees', 'monthly_salary', 'REAL');
  summary.changes.payBasisLines = ensureColumn(db, 'payroll_lines', 'pay_basis', 'TEXT');
  summary.changes.monthlySalaryLines = ensureColumn(db, 'payroll_lines', 'monthly_salary', 'REAL');
  summary.changes.paidShiftsLines = ensureColumn(db, 'payroll_lines', 'paid_shifts', 'REAL');
  summary.changes.shiftManager = ensureColumn(
    db,
    'shifts',
    'manager_employee_id',
    'INTEGER REFERENCES employees(id)',
  );
  summary.changes.unitShift = ensureColumn(db, 'departments', 'shift_id', 'INTEGER REFERENCES shifts(id)');
  // Every existing unit keeps today's behaviour: the manager of its shift. The
  // owner flips the administrative units to a single manager from the screen.
  summary.changes.managerScope = ensureColumn(
    db,
    'departments',
    'manager_scope',
    "TEXT NOT NULL DEFAULT 'shift'",
  );

  summary.changes.casualEntitlement = ensureSetting(db, 'leave.casual_entitlement', 6);
  summary.changes.companyName = fixCompanyName(db);
  summary.changes.pinLogin = ensurePinLogin(db);
  summary.changes.kiosk = ensureKiosk(db);
  summary.changes.payrollAdjustments = ensurePayrollAdjustments(db);
  summary.changes.insurance = ensureInsuranceSettings(db);
  summary.changes.locationStatus = ensureLocationStatus(db);
  summary.changes.cancelledDay = ensureColumn(db, 'attendance_records', 'is_cancelled', 'INTEGER NOT NULL DEFAULT 0');
  summary.changes.cancelledReason = ensureColumn(db, 'attendance_records', 'cancel_reason', 'TEXT');
  summary.changes.multiShiftDay = ensureMultiShiftAttendance(db);
  summary.changes.generousRadius = widenDefaultRadius(db);
  summary.changes.loans = ensureLoanModule(db);
  summary.changes.themeLight = resetThemeToLight(db);
  summary.changes.bootstrapOrg = ensureBootstrapOrg(db);
  summary.changes.schemaTables = ensureSchemaTables(db);
  summary.changes.departmentShifts = ensureDepartmentShifts(db);
  summary.changes.deductionKind = ensureColumn(db, 'deduction_requests', 'kind', "TEXT NOT NULL DEFAULT 'fixed'");
  summary.changes.deductionShift = ensureColumn(db, 'deduction_requests', 'shift_id', 'INTEGER REFERENCES shifts(id)');
  summary.changes.demoScenario = ensureDemoScenario(db);
  summary.changes.bankAndPenalties = ensureBankAndPenalties(db);
  summary.changes.announcementPages = ensureAnnouncementsPage(db);
  summary.changes.hourlyBasis = ensureHourlyBasis(db);
  summary.changes.optionalEmail = ensureOptionalEmail(db);
  summary.changes.notificationOutbox = ensureNotificationOutbox(db);
  // Who raised a permission request: the employee himself, or HR/the owner on
  // his behalf. The record has to say which, or "he asked for it" is a claim.
  summary.changes.permissionRaisedBy = ensureColumn(
    db,
    'permission_requests',
    'created_by_user_id',
    'INTEGER REFERENCES users(id)',
  );
  // A substitute day off filed instead of double pay for a worked holiday.
  summary.changes.holidaySubstitute = ensureColumn(
    db,
    'attendance_records',
    'holiday_substitute',
    'INTEGER NOT NULL DEFAULT 0',
  );

  summary.changes.shiftRates = backfillShiftRates(db);

  Object.assign(summary.changes, applyUpdate20261229(db));

  summary.changes.shifts = ensureShifts(db);
  summary.changes.shiftModel = ensureShiftModel(db);
  summary.changes.shiftBalances = backfillShiftBalances(db);
  summary.changes.shiftEntitlements = ensureShiftEntitlements(db);
  summary.changes.clearedShiftRate = clearBackfilledShiftRate(db);
  summary.changes.leaveTypes = normalizeLeaveTypes(db);
  summary.changes.regularEntitlement = fixRegularEntitlement(db);
  summary.changes.uncappedBalances = dropUncappedBalances(db);
  summary.changes.leavePolicy = normalizeLeavePolicy(db);
  summary.changes.leaveBalances = backfillLeaveBalances(db);
  summary.changes.userPages = ensureUserPages(db);
  summary.changes.documentContent = ensureDocumentContent(db);
  summary.changes.payrollReadIndexes = ensurePayrollReadIndexes(db);

  Object.assign(summary.changes, applyUpdate20261230(db));
  Object.assign(summary.changes, applyUpdate20270102(db));
  // After the update, which adds the mark of an expected date.
  summary.changes.holidayCalendar = ensureHolidayCalendar(db);

  const current = Number(getMeta(db, 'schema_version') || 1);
  if (current < SCHEMA_VERSION) {
    setMeta(db, 'schema_version', SCHEMA_VERSION);
    summary.changes.schemaVersion = `${current} -> ${SCHEMA_VERSION}`;
  }
  return summary;
}



/**
 * Documents move into the database.
 *
 * They used to sit as files in a folder beside the database, which meant a
 * backup of the database alone lost them. The bytes now live on the row; this
 * one-time pass reads any file that was already stored that way, so nothing
 * uploaded before the change is left behind.
 */
function ensureDocumentContent(db) {
  if (!hasTable(db, 'employee_documents')) return 0;
  ensureColumn(db, 'employee_documents', 'content', 'BLOB');
  if (getMeta(db, 'documents.inline_v1')) return 0;

  const rows = db
    .prepare('SELECT id, file_path FROM employee_documents WHERE content IS NULL AND file_path IS NOT NULL')
    .all();
  const root = path.dirname(process.env.HRM_DB || path.join(process.cwd(), 'data', 'hrm.sqlite'));
  let moved = 0;
  for (const row of rows) {
    const absolute = path.resolve(root, 'documents', String(row.file_path));
    try {
      const bytes = fs.readFileSync(absolute);
      db.prepare('UPDATE employee_documents SET content = ?, byte_size = COALESCE(byte_size, ?) WHERE id = ?').run(
        bytes,
        bytes.length,
        row.id,
      );
      moved += 1;
    } catch {
      /* a record whose file is already gone stays a record without bytes */
    }
  }
  setMeta(db, 'documents.inline_v1', new Date().toISOString());
  return moved;
}

/**
 * Page access, introduced after accounts already existed.
 *
 * The table starts empty, so the first run after this shipped fills it from each
 * account's current permissions: every page the sidebar already showed them is
 * ticked, and nothing else. Nobody gains or loses a page on the day this lands,
 * and the flag keeps a later deliberate untick from being undone at every boot.
 */
/**
 * The announcements page, given once to the two roles the owner named.
 *
 * Every other account keeps exactly the pages it has: this only adds the new
 * page to the owner and HR, and only to an account the owner has not configured
 * by hand (the '' sentinel means he did, and his choice stands).
 */
/**
 * The third pay basis: by the hour, for the doctors.
 *
 * pay_basis carries a CHECK, and SQLite cannot widen a CHECK in place, so the
 * table is rebuilt once: the rows are copied into a new table with the wider
 * rule, the old one is dropped, and the new one takes its name. The rebuild runs
 * inside one transaction with foreign keys off, so either all of it lands or
 * none of it does.
 */
function ensureHourlyBasis(db) {
  if (!hasTable(db, 'employees')) return 0;
  let changed = 0;
  const tableSql = db
    .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'employees'")
    .get()?.sql || '';
  // A table that carries no pay_basis CHECK at all (the column was added to an
  // older table, and ALTER TABLE cannot add a CHECK) already accepts the third
  // value, so there is nothing to rebuild there.
  const payBasisCheck = /CHECK\s*\(\s*pay_basis\s+IN\s*\([^)]*\)\s*\)/i;
  const needsRebuild = payBasisCheck.test(tableSql) && !/hourly/i.test(tableSql);
  if (needsRebuild) {
    const columns = db.prepare("PRAGMA table_info('employees')").all().map((column) => column.name);
    // The indexes go with the old table, so their definitions are kept first.
    const indexes = db
      .prepare("SELECT sql FROM sqlite_master WHERE type = 'index' AND tbl_name = 'employees' AND sql IS NOT NULL")
      .all()
      .map((row) => row.sql);
    const rebuilt = tableSql
      .replace(/CREATE TABLE\s+(IF NOT EXISTS\s+)?["']?employees["']?/i, 'CREATE TABLE employees_new')
      .replace(
        /CHECK\s*\(\s*pay_basis\s+IN\s*\([^)]*\)\s*\)/i,
        "CHECK (pay_basis IN ('per_shift','monthly','hourly'))",
      );
    if (!/hourly/.test(rebuilt)) throw new Error('could not widen the pay_basis rule');
    db.exec('PRAGMA foreign_keys = OFF');
    db.exec('BEGIN');
    try {
      db.exec(rebuilt);
      db.exec(
        `INSERT INTO employees_new (${columns.join(', ')}) SELECT ${columns.join(', ')} FROM employees`,
      );
      db.exec('DROP TABLE employees');
      db.exec('ALTER TABLE employees_new RENAME TO employees');
      for (const index of indexes) db.exec(index);
      db.exec('COMMIT');
      changed += 1;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    } finally {
      db.exec('PRAGMA foreign_keys = ON');
    }
  }
  if (ensureColumn(db, 'employees', 'hourly_rate', 'REAL')) changed += 1;
  if (ensureColumn(db, 'payroll_lines', 'hourly_rate', 'REAL')) changed += 1;
  if (ensureColumn(db, 'payroll_lines', 'worked_hours', 'REAL')) changed += 1;
  return changed;
}

function ensureAnnouncementsPage(db) {
  if (!hasTable(db, 'users')) return 0;
  if (getMeta(db, 'user_pages.announcements_v1')) return 0;
  const users = db
    .prepare(
      `SELECT u.id FROM users u JOIN roles r ON r.id = u.role_id
       WHERE r.key IN ('super_admin', 'hr_manager')`,
    )
    .all();
  const configured = db.prepare("SELECT 1 AS one FROM user_pages WHERE user_id = ? AND page_key = ''");
  const insert = db.prepare("INSERT OR IGNORE INTO user_pages (user_id, page_key) VALUES (?, 'announcements')");
  let added = 0;
  for (const user of users) {
    if (configured.get(user.id)) continue;
    insert.run(user.id);
    added += 1;
  }
  setMeta(db, 'user_pages.announcements_v1', new Date().toISOString());
  return added;
}

function ensureUserPages(db) {
  if (!hasTable(db, 'users')) return 0;
  db.exec(`CREATE TABLE IF NOT EXISTS user_pages (
    user_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    page_key  TEXT NOT NULL,
    PRIMARY KEY (user_id, page_key)
  )`);
  if (getMeta(db, 'user_pages.backfill_v1')) return 0;

  const users = db
    .prepare(
      `SELECT u.id, u.role_id, r.key AS role_key FROM users u JOIN roles r ON r.id = u.role_id`,
    )
    .all();
  const permsFor = db.prepare(
    `SELECT p.key FROM role_permissions rp JOIN permissions p ON p.id = rp.permission_id
     WHERE rp.role_id = ?`,
  );
  const insert = db.prepare('INSERT OR IGNORE INTO user_pages (user_id, page_key) VALUES (?, ?)');
  let ticked = 0;
  for (const user of users) {
    const keys = permsFor.all(user.role_id).map((row) => row.key);
    for (const page of defaultPagesForRole(user.role_key, keys)) {
      insert.run(user.id, page);
      ticked += 1;
    }
  }
  setMeta(db, 'user_pages.backfill_v1', new Date().toISOString());
  return ticked;
}

/**
 * The single shift price becomes one price per shift.
 *
 * Every employee who already had a shift price keeps it: the number is copied
 * onto the shift they are assigned to, so payroll for an untouched employee
 * comes out exactly as before. One-time, guarded by a flag, because a price the
 * owner later clears must stay cleared instead of coming back at every boot.
 */
function backfillShiftRates(db) {
  if (!hasTable(db, 'employee_shift_rates') || !hasTable(db, 'employees')) return 0;
  if (getMeta(db, 'shift_rates.backfill_v1')) return 0;
  const rows = db
    .prepare(
      `SELECT e.id, e.shift_id, e.shift_rate,
              (SELECT es.shift_id FROM employee_shifts es
               WHERE es.employee_id = e.id ORDER BY es.is_primary DESC, es.shift_id LIMIT 1) AS primary_shift
       FROM employees e WHERE e.shift_rate IS NOT NULL`,
    )
    .all();
  let copied = 0;
  const insert = db.prepare(
    `INSERT OR IGNORE INTO employee_shift_rates (employee_id, shift_id, rate) VALUES (?, ?, ?)`,
  );
  for (const row of rows) {
    const shiftId = row.shift_id ?? row.primary_shift;
    if (!shiftId) continue;
    insert.run(row.id, shiftId, row.shift_rate);
    copied += 1;
  }
  setMeta(db, 'shift_rates.backfill_v1', new Date().toISOString());
  return copied;
}

/** Indexes the payroll day query and the related employee lookups read. */
function ensurePayrollReadIndexes(db) {
  if (hasTable(db, 'permission_requests')) {
    db.exec('CREATE INDEX IF NOT EXISTS idx_permission_requests_employee_date ON permission_requests(employee_id, request_date)');
  }
  if (hasTable(db, 'users')) {
    db.exec('CREATE INDEX IF NOT EXISTS idx_users_employee ON users(employee_id)');
  }
  if (hasTable(db, 'employee_documents')) {
    db.exec('CREATE INDEX IF NOT EXISTS idx_employee_documents_employee ON employee_documents(employee_id)');
  }
  if (hasTable(db, 'approval_requests')) {
    db.exec('CREATE INDEX IF NOT EXISTS idx_approval_requests_status_created ON approval_requests(status, created_at)');
  }
  return 1;
}

/**
 * Every attendance record carries the department it was worked in.
 *
 * Rows written before the department sat on the record get it from the shift's
 * own department for that employee, and fall back to his own department, which
 * is exactly what the check-in path does today.
 */
function backfillAttendanceDepartment(db) {
  if (!hasTable(db, 'attendance_records') || !hasTable(db, 'employee_shift_rates')) return 0;
  if (getMeta(db, 'attendance.department_backfill_v1')) return 0;
  const result = db
    .prepare(
      `UPDATE attendance_records
          SET department_id = COALESCE(
                (SELECT r.department_id FROM employee_shift_rates r
                  WHERE r.employee_id = attendance_records.employee_id
                    AND r.shift_id = attendance_records.shift_id),
                (SELECT e.department_id FROM employees e WHERE e.id = attendance_records.employee_id))
        WHERE department_id IS NULL`,
    )
    .run();
  db.prepare('CREATE INDEX IF NOT EXISTS idx_attendance_department ON attendance_records(department_id)').run();
  setMeta(db, 'attendance.department_backfill_v1', new Date().toISOString());
  return Number(result.changes || 0);
}
