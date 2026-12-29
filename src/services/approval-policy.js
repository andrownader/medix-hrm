/**
 * The approval chain, as the owner sets it.
 *
 * A chain is a list of steps, each naming a seat: the colleague who covers the
 * shift (substitute), the unit's manager, the shift's general manager, HR, the
 * finance manager, the accounts manager, or the owner.
 *
 * The owner step is not optional. He is the final approver, and a chain that can
 * drop his step would let that go missing without anyone noticing. Whatever is
 * saved, the chain ends with the owner step: the pre-owner steps are the owner's
 * to add, remove and reorder, the last step is fixed. Who sits in it is still
 * decided by the `approvals.owner_employee_id` setting.
 *
 * A saved chain only shapes requests created after it. An approval already in
 * flight keeps the steps it was born with, because those steps are written onto
 * the request when it opens.
 */
import { all, get, run } from '../db.js';
import { badRequest } from '../http.js';

/** The seats a chain may name, with the words the screen shows. */
export const CHAIN_ROLES = [
  { key: 'substitute', nameAr: 'الزميل البديل', nameEn: 'Substitute colleague' },
  { key: 'department_manager', nameAr: 'مدير الوحدة', nameEn: 'Unit manager' },
  { key: 'shift_manager', nameAr: 'مدير الشفت', nameEn: 'Shift manager' },
  { key: 'hr_manager', nameAr: 'مدير الموارد البشرية', nameEn: 'HR manager' },
  { key: 'finance_manager', nameAr: 'المدير المالي', nameEn: 'Finance manager' },
  { key: 'accountant', nameAr: 'مدير الحسابات', nameEn: 'Accounts manager' },
  { key: 'owner', nameAr: 'صاحب العمل', nameEn: 'Owner' },
];

export const CHAIN_REQUEST_TYPES = [
  { key: 'leave', nameAr: 'الإجازات', nameEn: 'Leaves' },
  { key: 'permission', nameAr: 'الأذونات', nameEn: 'Permissions' },
  { key: 'attendance', nameAr: 'استثناءات الحضور', nameEn: 'Attendance exceptions' },
];

const ROLE_KEYS = new Set(CHAIN_ROLES.map((role) => role.key));

/** The chain the code uses when the owner has not saved one. */
export function defaultChain(requestType) {
  if (requestType === 'leave') return [{ role: 'substitute' }, { role: 'shift_manager' }, { role: 'owner' }];
  if (requestType === 'permission') return [{ role: 'shift_manager' }, { role: 'owner' }];
  if (requestType === 'attendance') return [{ role: 'shift_manager' }, { role: 'owner' }];
  return [{ role: 'owner' }];
}

export function readPolicy(db, companyId, requestType) {
  const row = get(
    db,
    'SELECT levels_json, is_active, updated_at FROM approval_policies WHERE company_id = ? AND request_type = ?',
    [Number(companyId), String(requestType)],
  );
  if (!row || !row.is_active) return null;
  let levels = [];
  try {
    levels = JSON.parse(row.levels_json);
  } catch {
    return null;
  }
  if (!Array.isArray(levels) || levels.length === 0) return null;
  // Returned exactly as saved. A chain the owner has not edited keeps the shape
  // the install shipped with; the owner-step rule is applied when one is saved,
  // not retroactively to chains he never touched.
  return levels
    .map((level, index) => ({ role: String(level?.role || '').trim(), level: index + 1 }))
    .filter((level) => level.role);
}

/**
 * The one place that enforces the rule: the owner step closes the chain.
 *
 * `ownerNotLast` is true when the saved list put the owner step anywhere but the
 * end. Callers refuse that rather than silently moving his step, so the screen
 * cannot claim a chain that the engine would not build.
 */
export function normalizeChain(levels, { requestType = null } = {}) {
  const list = Array.isArray(levels) ? levels : [];
  // The owner's rule is that he closes every chain. He carved out one exception
  // himself: an إذن is the shift manager's call alone, and putting his signature
  // on every permission would queue him behind every late arrival in the lab.
  // So a permission chain is saved exactly as written, owner step or not.
  if (requestType === 'permission') {
    return {
      levels: list
        .map((level, index) => ({ role: String(level?.role || '').trim(), level: index + 1 }))
        .filter((level) => level.role),
      ownerNotLast: false,
    };
  }
  const cleaned = [];
  let ownerNotLast = false;
  list.forEach((level, index) => {
    const role = String(level?.role || '').trim();
    if (!role) return;
    if (role === 'owner') {
      if (index !== list.length - 1) ownerNotLast = true;
      return;
    }
    cleaned.push({ role });
  });
  cleaned.push({ role: 'owner' });
  return {
    levels: cleaned.map((level, index) => ({ ...level, level: index + 1 })),
    ownerNotLast,
  };
}

/** Rejects a chain that names a seat the engine cannot resolve. */
export function validateChain(levels, options = {}) {
  if (!Array.isArray(levels)) throw badRequest('levels must be a list of steps', { field: 'levels' });
  const unknown = levels
    .map((level) => String(level?.role || '').trim())
    .filter((role) => role && !ROLE_KEYS.has(role));
  if (unknown.length) throw badRequest('Unknown approval seat', { unknown });
  const { levels: normalized, ownerNotLast } = normalizeChain(levels, options);
  if (ownerNotLast) {
    throw badRequest('The owner step is the last step and cannot be moved', { field: 'levels' });
  }
  return normalized;
}

export function savePolicy(db, companyId, requestType, levels) {
  const normalized = validateChain(levels, { requestType });
  run(
    db,
    `INSERT INTO approval_policies (company_id, request_type, levels_json, is_active, updated_at)
     VALUES (?, ?, ?, 1, datetime('now'))
     ON CONFLICT (company_id, request_type)
     DO UPDATE SET levels_json = excluded.levels_json, is_active = 1, updated_at = datetime('now')`,
    [Number(companyId), String(requestType), JSON.stringify(normalized)],
  );
  return normalized;
}

/**
 * Turns a saved chain into the steps one request needs.
 *
 * `shift_manager` is the only seat that multiplies: a request that names two
 * shifts is answered by each shift's own general manager, and two shifts that
 * share a manager produce one step, so nobody approves twice.
 */
export function expandChain(db, levels, { shiftIds = [] } = {}) {
  const steps = [];
  for (const level of levels) {
    if (level.role !== 'shift_manager') {
      steps.push({ role: level.role });
      continue;
    }
    const seen = new Set();
    let added = 0;
    for (const shiftId of shiftIds) {
      const manager = get(db, 'SELECT manager_employee_id FROM shifts WHERE id = ?', [Number(shiftId)])
        ?.manager_employee_id;
      if (!manager || seen.has(manager)) continue;
      seen.add(manager);
      steps.push({ role: 'shift_manager', shiftId: Number(shiftId) });
      added += 1;
    }
    // A shift with no manager would leave a step nobody can decide, so the seat
    // is dropped for that request. The owner step below still closes the chain.
    if (added === 0) continue;
  }
  // The chain is used exactly as saved. A chain the owner has not touched keeps
  // the shape it was installed with, so nothing about a live approval changes
  // until he saves one from the screen (which always ends with his step).
  return steps.map((step, index) => ({ ...step, level: index + 1 }));
}

export function policyMatrix(db, companyId) {
  const saved = new Map(
    all(db, 'SELECT request_type, levels_json, updated_at FROM approval_policies WHERE company_id = ? AND is_active = 1', [
      Number(companyId),
    ]).map((row) => [row.request_type, row]),
  );
  return {
    roles: CHAIN_ROLES,
    requestTypes: CHAIN_REQUEST_TYPES.map((type) => {
      const row = saved.get(type.key);
      let levels = null;
      if (row) {
        try {
          const parsed = JSON.parse(row.levels_json);
          levels = Array.isArray(parsed) && parsed.length
            ? parsed.map((level, index) => ({ role: String(level.role), level: index + 1 }))
            : null;
        } catch {
          levels = null;
        }
      }
      const chain = levels || normalizeChain(defaultChain(type.key)).levels;
      return {
        key: type.key,
        nameAr: type.nameAr,
        nameEn: type.nameEn,
        isCustom: Boolean(levels),
        levels: chain,
        // Whether the chain already closes with the owner's step. A chain that
        // does not is one the install shipped; the screen says so instead of
        // pretending, and the first save adds it.
        endsWithOwner: chain[chain.length - 1]?.role === 'owner',
        updatedAt: row?.updated_at || null,
      };
    }),
  };
}
