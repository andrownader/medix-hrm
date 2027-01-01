/**
 * What an installation starts with, and what the update of 30 December 2026 sets
 * once on one that was already running. Afterwards the screens decide.
 */
export const DEFAULT_CHAINS = {
  attendance: ['department_manager'],
  leave: ['substitute', 'department_manager', 'owner'],
  permission: ['department_manager'],
};

/** Which attendance days wait for a manager. Late, early and overtime are priced by themselves. */
export const DEFAULT_APPROVAL_FLAGS = ['out_of_geofence'];

export const chainJson = (roles) => JSON.stringify(roles.map((role, index) => ({ level: index + 1, role })));

/** The lab's departments by their English name: how each is managed, and whether its people are chemists. */
export const LAB_DEPARTMENTS = [
  ['culture', 'shift', 1],
  ['chemistry', 'shift', 1],
  ['haematology', 'shift', 1],
  ['immunology', 'shift', 1],
  ['hormones', 'shift', 1],
  ['pcr', 'team', 1],
  ['sample collection', 'department_shift', 0],
  ['stores', 'department_shift', 0],
  ['services', 'department_shift', 0],
  ['data entry', 'department', 0],
  ['call center', 'department', 0],
  ['not assigned', 'department', 0],
];
