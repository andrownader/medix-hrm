/**
 * The pages of the app, as the sidebar groups them.
 *
 * One row per page. A role opens the pages its permissions reveal, and the accounts
 * page can tick others for one account. A page owns the API paths
 * that belong to it, so a page that is not ticked is refused by the server even
 * when the URL is typed by hand.
 *
 * `perm` is only used to snapshot existing accounts on the day this shipped:
 * every account keeps exactly the pages its permissions already revealed.
 */
export const PAGES = [
  {
    key: 'dashboard',
    group: 'nav.overview',
    labelAr: 'لوحة التحكم',
    labelEn: 'Dashboard',
    perm: null,
    api: ['/api/dashboard'],
  },
  {
    key: 'attendance-me',
    group: 'nav.workforce',
    labelAr: 'حضوري',
    labelEn: 'My attendance',
    perm: 'attendance.check_self',
    api: ['/api/attendance/me', '/api/attendance/today', '/api/attendance/check-in', '/api/attendance/check-out'],
  },
  {
    key: 'attendance',
    group: 'nav.workforce',
    labelAr: 'سجلات الحضور',
    labelEn: 'Attendance records',
    perm: ['attendance.view_all', 'attendance.view_department'],
    // Reading the attendance list is already scoped by permission inside the
    // endpoint (an employee only ever sees his own), and the "my attendance"
    // screen reads the same list. What belongs to this page is correcting it.
    api: ['/api/attendance-missing'],
    writeOnly: ['/api/attendance'],
  },
  {
    key: 'approvals',
    group: 'nav.workforce',
    labelAr: 'الموافقات',
    labelEn: 'Approvals',
    perm: 'notifications.view',
    api: ['/api/approvals'],
  },
  {
    key: 'employees',
    group: 'nav.people',
    labelAr: 'دليل الموظفين',
    labelEn: 'Employees',
    perm: ['employees.view_all', 'employees.view_department'],
    api: ['/api/employees', '/api/imports'],
  },
  {
    key: 'leaves',
    group: 'nav.people',
    labelAr: 'الإجازات',
    labelEn: 'Leaves',
    perm: 'leaves.view_self',
    api: ['/api/leaves', '/api/leave-entitlements'],
  },
  {
    key: 'permits',
    group: 'nav.people',
    labelAr: 'الأذونات',
    labelEn: 'Permissions',
    perm: 'permissions.request',
    api: ['/api/permission-requests'],
  },
  {
    key: 'loans',
    group: 'nav.people',
    labelAr: 'السلف',
    labelEn: 'Loans',
    perm: 'loans.view_self',
    api: ['/api/loans'],
  },
  {
    key: 'fellowship',
    group: 'nav.people',
    labelAr: 'صندوق الزمالة',
    labelEn: 'Fellowship fund',
    perm: 'fellowship.request',
    api: ['/api/fellowship'],
  },
  {
    key: 'holidays',
    group: 'nav.people',
    labelAr: 'تقويم العطلات الرسمية',
    labelEn: 'Official holidays',
    // Everybody who takes leave reads it; changing it is `holidays.manage`.
    perm: ['holidays.manage', 'leaves.view_self'],
    api: [],
    writeOnly: ['/api/holidays'],
  },
  {
    key: 'reports',
    group: 'nav.administration',
    labelAr: 'التقارير',
    labelEn: 'Reports',
    perm: 'reports.view_self',
    api: ['/api/reports'],
  },
  {
    key: 'departments',
    group: 'nav.administration',
    labelAr: 'الأقسام والفروع والشيفتات',
    labelEn: 'Departments, branches and shifts',
    // HR runs the departments; the owner says who manages each of them.
    perm: ['org.manage', 'positions.manage'],
    api: ['/api/departments', '/api/branches', '/api/shifts'],
  },
  {
    key: 'payroll',
    group: 'nav.administration',
    labelAr: 'الرواتب',
    labelEn: 'Payroll',
    // Pay only: HR adds people and never opens a page with an amount on it.
    perm: 'payroll.view',
    api: ['/api/payroll'],
  },
  {
    key: 'payroll-readiness',
    group: 'nav.administration',
    labelAr: 'جاهزية المرتبات',
    labelEn: 'Payroll readiness',
    // What is missing in people's files before a month is run: HR fills it in.
    perm: ['employees.manage', 'payroll.view'],
    api: ['/api/payroll/readiness'],
  },
  {
    key: 'bulk-incentives',
    group: 'nav.administration',
    labelAr: 'الحوافز الجماعية',
    labelEn: 'Bulk bonuses',
    perm: 'payroll.manage',
    api: ['/api/payroll/incentives/bulk'],
  },
  {
    key: 'bonuses',
    group: 'nav.administration',
    labelAr: 'المكافآت والمعايدات',
    labelEn: 'Bonuses and holiday gifts',
    perm: 'bonuses.manage',
    api: ['/api/bonuses'],
  },
  {
    key: 'advances',
    group: 'nav.administration',
    labelAr: 'الدفعة المقدمة',
    labelEn: 'Pay advance',
    perm: 'payroll.manage',
    api: ['/api/payroll/advances'],
  },
  {
    key: 'deductions',
    group: 'nav.administration',
    labelAr: 'الخصومات والجزاءات',
    labelEn: 'Deductions and penalties',
    // HR reads the list too, without the money: the endpoint leaves it out.
    perm: ['deductions.request', 'deductions.any', 'payroll.view', 'employees.manage'],
    api: ['/api/deductions', '/api/penalties'],
  },
  {
    key: 'pay-rules',
    group: 'nav.insights',
    labelAr: 'أرقام الخصم والإضافي',
    labelEn: 'Deduction and overtime numbers',
    perm: 'rules.manage',
    api: ['/api/pay-rules'],
  },
  {
    key: 'leave-rules',
    group: 'nav.people',
    labelAr: 'أيام الإجازة من غير خصم',
    labelEn: 'Leave days without a deduction',
    perm: 'leave_days.manage',
    api: ['/api/leave-rules'],
  },
  {
    key: 'my-payslips',
    group: 'nav.administration',
    labelAr: 'كشفي',
    labelEn: 'My payslips',
    perm: null,
    api: ['/api/payroll/my-payslips'],
  },
  {
    key: 'announcements',
    group: 'nav.people',
    labelAr: 'إشعار للأقسام',
    labelEn: 'Announcements',
    perm: 'employees.manage',
    api: ['/api/announcements'],
  },
  {
    key: 'accounts',
    group: 'nav.administration',
    labelAr: 'الأكونتات والصلاحيات',
    labelEn: 'Accounts and access',
    perm: 'users.manage',
    api: ['/api/users', '/api/access', '/api/admin', '/api/accounts'],
  },
  {
    key: 'approval-chains',
    group: 'nav.administration',
    labelAr: 'سلاسل الموافقات',
    labelEn: 'Approval chains',
    perm: 'settings.manage',
    // Reading a chain is part of asking for leave or an approval, so only the
    // editing of chains belongs to this page. Nobody loses a read they had.
    api: [],
    writeOnly: ['/api/approval-policies'],
  },
  {
    key: 'audit',
    group: 'nav.administration',
    labelAr: 'سجل العمليات',
    labelEn: 'Audit log',
    perm: 'audit.view',
    api: ['/api/audit'],
  },
  {
    key: 'settings',
    group: 'nav.administration',
    labelAr: 'الإعدادات',
    labelEn: 'Settings',
    perm: 'settings.manage',
    api: ['/api/settings', '/api/notification-channels', '/api/notification-outbox'],
  },
];

export const PAGE_KEYS = PAGES.map((page) => page.key);

/**
 * What a brand-new account starts with, per role.
 *
 * A plain employee gets his own five screens and nothing else: his attendance,
 * his leaves, his permits, his loans, his payslips. Everything else in the app
 * is somebody else's work. The dashboard is not on the list because it is where
 * he lands, not a page he ticks. Roles without an entry keep the pages their
 * permissions reveal.
 */
export const ROLE_PAGE_PRESETS = {
  employee: ['attendance-me', 'leaves', 'permits', 'loans', 'fellowship', 'holidays', 'my-payslips'],
  // No attendance, no leave, no permits: his loans and his pay.
  representative: ['loans', 'fellowship', 'my-payslips'],
};

/** The pages a new account of this role starts with. */
export function defaultPagesForRole(roleKey, permissionKeys) {
  const preset = ROLE_PAGE_PRESETS[roleKey];
  if (preset) return preset.filter((key) => PAGE_KEYS.includes(key));
  return pagesForPermissions(permissionKeys);
}

/** Paths that are never gated by a page: sign-in, the shell, notifications. */
const ALWAYS_OPEN = [
  '/api/auth',
  // The dashboard is the landing screen for every signed-in account, and it
  // answers with the caller's own figures when he holds no admin pages.
  '/api/dashboard',
  // The approvals inbox is where a substitute signs his step in somebody's leave
  // chain. It only ever lists the steps waiting on the caller, and deciding is
  // checked inside the endpoint, so it is not a page an employee must be given:
  // the bell brings him here even when the sidebar does not list it.
  '/api/approvals',
  '/api/meta',
  '/api/health',
  '/api/setup',
  '/api/notifications',
  '/api/prefs',
  '/api/kiosk',
  // Payslip PDFs answer to their own rule, inside the endpoint: the employee
  // whose sheet it is, and whoever may print payroll. The page gate
  // cannot express that, and an employee must reach his own sheet without the
  // payroll page, so the path is open here and closed there.
  '/api/payslips',
];

/**
 * The page a request belongs to, or null when the path is not page-gated.
 * A page listed under `writeOnly` gates changing the thing, not reading it.
 */
export function pageForPath(pathname) {
  const path = String(pathname || '');
  const open = ALWAYS_OPEN.some((prefix) => path === prefix || path.startsWith(`${prefix}/`));
  if (open) return null;

  const match = (prefix) => path === prefix || path.startsWith(`${prefix}/`);

  let best = null;
  let bestLength = -1;
  for (const page of PAGES) {
    for (const prefix of page.api || []) {
      if (!match(prefix)) continue;
      if (prefix.length > bestLength) {
        best = { page, writeOnly: false };
        bestLength = prefix.length;
      }
    }
    for (const prefix of page.writeOnly || []) {
      if (!match(prefix)) continue;
      if (prefix.length > bestLength) {
        best = { page, writeOnly: true };
        bestLength = prefix.length;
      }
    }
  }
  return best;
}

/** The pages an account's role permissions reveal, for the one-time snapshot. */
export function pagesForPermissions(permissionKeys) {
  const granted = new Set(permissionKeys || []);
  return PAGES.filter((page) => {
    if (!page.perm) return true;
    const needed = Array.isArray(page.perm) ? page.perm : [page.perm];
    return needed.some((key) => granted.has(key));
  }).map((page) => page.key);
}
