/**
 * The company's leave types: exactly three, fixed by the owner's decision.
 *
 *   اعتيادي  regular  the standard paid leave
 *   عارضة    casual   short notice leave, a few days per request
 *   مرضي     sick     needs a medical report reference
 *
 * Nothing else exists. Install, seed and migration all read this list, so the
 * three types cannot drift apart between a fresh database and an old one.
 *
 * This module is deliberately dependency-free: db.js imports it for migrations.
 */

export const LEAVE_TYPES = [
  {
    key: 'regular',
    nameAr: 'إجازة اعتيادية',
    nameEn: 'Regular leave',
    isPaid: 1,
    deductsBalance: 1,
    requiresAttachment: 0,
    maxDaysPerRequest: null,
    color: '#2F5BFF',
    entitlementSetting: 'leave.annual_entitlement',
    // The owner's split: 15 اعتيادي + 6 عارضة = 21 annual days in total.
    defaultEntitlement: 15,
  },
  {
    key: 'casual',
    nameAr: 'إجازة عارضة',
    nameEn: 'Casual leave',
    isPaid: 1,
    deductsBalance: 1,
    requiresAttachment: 0,
    maxDaysPerRequest: 3,
    color: '#F59E0B',
    entitlementSetting: 'leave.casual_entitlement',
    defaultEntitlement: 6,
  },
  {
    key: 'sick',
    nameAr: 'إجازة مرضية',
    nameEn: 'Sick leave',
    isPaid: 1,
    deductsBalance: 1,
    requiresAttachment: 1,
    maxDaysPerRequest: null,
    color: '#DC2626',
    // Sick leave carries no entitlement and no cap: it is recorded and reported,
    // never blocked for lack of balance. The medical report reference is the only
    // control on it.
    capped: false,
    entitlementSetting: null,
    defaultEntitlement: 0,
  },
];

export const LEAVE_TYPE_KEYS = LEAVE_TYPES.map((type) => type.key);

export function isCappedType(key) {
  const type = LEAVE_TYPES.find((candidate) => candidate.key === key);
  return type ? type.capped !== false : true;
}

export function leaveTypeByKey(key) {
  return LEAVE_TYPES.find((type) => type.key === key) || null;
}

/**
 * Leave approval chain: the named substitute first, then the general manager of
 * the employee's shift, then the owner (صاحب المعمل), who approves through the
 * admin account. There is no unit-head level: units sit inside a shift, and the
 * shift's general manager is the approver for everyone on that shift.
 * The substitute is per request, so the chain stores a role and the request
 * supplies the person.
 */
export const LEAVE_APPROVAL_CHAIN = [
  { level: 1, role: 'substitute' },
  { level: 2, role: 'shift_manager' },
  { level: 3, role: 'owner' },
];
