import { api, setChangedHandler, setSetupRequiredHandler, setUnauthorizedHandler } from './api.js';
import { installPressFeedback } from './feedback.js';
import i18n from './i18n.js';
import { h, clear, icon, avatar, toast, themedMark } from './ui.js';
import { renderLogin, renderPasswordChange } from './views/login.js';
import { renderSetup } from './views/setup.js';
import { renderDashboard } from './views/dashboard.js';
import { renderMyAttendance, renderAttendanceRecords } from './views/attendance.js';
import { renderApprovals, renderApprovalDetail } from './views/approvals.js';
import { renderAdvances } from './views/advances.js';
import { renderBulkIncentives } from './views/bulk-incentives.js';
import { renderEmployees, renderEmployeeProfile } from './views/employees.js';
import { renderEmployeeForm } from './views/employee-form.js';
import { renderImportEmployees } from './views/import-employees.js';
import { renderLeaves } from './views/leaves.js';
import { renderReports } from './views/reports.js';
import { renderSettings } from './views/settings.js';
import { renderPermissions, renderApprovalChains } from './views/access.js';
import { renderPermits } from './views/permits.js';
import { renderShifts } from './views/shifts.js';
import { renderDepartments } from './views/departments.js';
import { renderPayroll, renderPayrollRun } from './views/payroll.js';
import { renderPayslipSearch } from './views/payslip-search.js';
import { renderPayrollReadiness } from './views/payroll-readiness.js';
import { renderDeductions } from './views/deductions.js';
import { renderMyPayslips } from './views/payslips.js';
import { renderAccounts } from './views/accounts.js';
import { renderAnnouncements } from './views/announcements.js';
import { renderLoans } from './views/loans.js';
import { renderLoan } from './views/loan-page.js';
import { renderMissingPunches } from './views/missing-punches.js';
import { renderProfile } from './views/profile.js';
import { renderNotifications } from './views/notifications.js';
import { renderPayRules } from './views/pay-rules.js';
import { renderLeaveRules } from './views/leave-rules.js';
import { renderFellowship } from './views/fellowship.js';
import { renderBonuses } from './views/bonuses.js';
import { renderHolidays } from './views/holidays.js';
import { renderCashSheet } from './views/cash-sheet.js';
import { renderAudit } from './views/audit.js';

const t = (key, fallback) => i18n.t(key, fallback);

export const state = {
  user: null,
  meta: null,
  unread: 0,
  approvalsCount: 0,
};

/* -------------------------------- routes -------------------------------- */

const ROUTES = [
  { pattern: /^#\/dashboard$/, view: renderDashboard, title: 'nav.home' },
  {
    pattern: /^#\/attendance\/me$/,
    view: renderMyAttendance,
    title: 'nav.myAttendance',
    requiresEmployee: true,
  },
  { pattern: /^#\/attendance$/, view: renderAttendanceRecords, title: 'nav.attendance' },
  { pattern: /^#\/approvals$/, view: renderApprovals, title: 'nav.approvals' },
  { pattern: /^#\/approvals\/(\d+)$/, view: renderApprovalDetail, title: 'appr.details' },
  { pattern: /^#\/employees$/, view: renderEmployees, title: 'nav.employees' },
  { pattern: /^#\/employees\/new$/, view: renderEmployeeForm, title: 'emp.newTitle', perm: 'employees.manage' },
  { pattern: /^#\/employees\/(\d+)\/edit$/, view: renderEmployeeForm, title: 'emp.editTitle', perm: 'employees.manage' },
  { pattern: /^#\/employees\/import$/, view: renderImportEmployees, title: 'imp.title', perm: 'employees.manage' },
  { pattern: /^#\/employees\/(\d+)$/, view: renderEmployeeProfile, title: 'emp.profile' },
  { pattern: /^#\/employees\/(\d+)\/pay$/, view: renderEmployeeProfile, title: 'emp.profile' },
  { pattern: /^#\/leaves$/, view: renderLeaves, title: 'nav.leaves' },
  { pattern: /^#\/reports$/, view: renderReports, title: 'nav.reports' },
  { pattern: /^#\/settings$/, view: renderSettings, title: 'nav.settings' },
  { pattern: /^#\/permits$/, view: renderPermits, title: 'nav.permits' },
  { pattern: /^#\/permissions$/, view: renderPermissions, title: 'nav.permissions' },
  { pattern: /^#\/announcements$/, view: renderAnnouncements, title: 'ann.title', page: 'announcements' },
  { pattern: /^#\/accounts$/, view: renderAccounts, title: 'acc.title', page: 'accounts' },
  { pattern: /^#\/approval-chains$/, view: renderApprovalChains, title: 'nav.approvalChains' },
  { pattern: /^#\/shifts$/, view: renderShifts, title: 'shifts.title' },
  { pattern: /^#\/departments/, view: renderDepartments, title: 'nav.departments' },
  { pattern: /^#\/fellowship$/, view: renderFellowship, title: 'fund.title' },
  { pattern: /^#\/bonuses$/, view: renderBonuses, title: 'bonus.title', perm: 'bonuses.manage' },
  { pattern: /^#\/holidays$/, view: renderHolidays, title: 'cal.title' },
  { pattern: /^#\/payroll\/cash(?:\/(\d{4})-(\d{2}))?$/, view: renderCashSheet, title: 'cash.title', perm: 'payroll.view' },
  { pattern: /^#\/payroll\/readiness$/, view: renderPayrollReadiness, title: 'nav.payrollReadiness' },
  { pattern: /^#\/payroll\/(\d+)$/, view: renderPayrollRun, title: 'nav.payroll' },
  { pattern: /^#\/deductions$/, view: renderDeductions, title: 'nav.deductions' },
  { pattern: /^#\/payroll$/, view: renderPayroll, title: 'nav.payroll' },
  { pattern: /^#\/advances$/, view: renderAdvances, title: 'adv.pageTitle' },
  { pattern: /^#\/bulk-incentives$/, view: renderBulkIncentives, title: 'bin.pageTitle' },
  { pattern: /^#\/payslips$/, view: renderPayslipSearch, title: 'nav.payslips' },
  { pattern: /^#\/my-payslips$/, view: renderMyPayslips, title: 'nav.myPayslips' },
  { pattern: /^#\/loans$/, view: renderLoans, title: 'nav.loans' },
  { pattern: /^#\/loans\/(\d+)$/, view: renderLoan, title: 'loan.page' },
  { pattern: /^#\/attendance\/missing(?:\/(\d{4}-\d{2}))?$/, view: renderMissingPunches, title: 'att.missingTitle' },
  { pattern: /^#\/profile$/, view: renderProfile, title: 'nav.profile', requiresEmployee: true },
  { pattern: /^#\/notifications$/, view: renderNotifications, title: 'nav.notifications' },
  { pattern: /^#\/audit$/, view: renderAudit, title: 'audit.title', perm: 'audit.view' },
  { pattern: /^#\/pay-rules$/, view: renderPayRules, title: 'payRules.title', perm: 'rules.manage' },
  { pattern: /^#\/leave-rules$/, view: renderLeaveRules, title: 'leaveRules.title', perm: 'leave_days.manage' },
];

/**
 * The menu: a few places, each holding the pages that belong to one job. The
 * pages of a place are its tabs. What an account may open is decided exactly as
 * before, page by page; a place with nothing open in it is not shown.
 */
const SECTIONS = [
  { key: 'home', label: 'nav.home', icon: 'home', items: [{ route: '#/dashboard', label: 'nav.dashboard' }] },
  {
    key: 'requests',
    label: 'nav.requests',
    icon: 'request',
    badge: 'approvals',
    items: [
      { route: '#/approvals', label: 'nav.approvals', perm: 'notifications.view', badge: 'approvals' },
      { route: '#/leaves', label: 'nav.leaves', perm: 'leaves.view_self' },
      { route: '#/permits', label: 'nav.permits', perm: 'permissions.request' },
      { route: '#/loans', label: 'nav.loans', perm: 'loans.view_self' },
      { route: '#/fellowship', label: 'fund.nav', perm: 'fellowship.request' },
      { route: '#/deductions', label: 'nav.deductions', when: () => handlesDeductions() && !can('payroll.view') },
    ],
  },
  {
    key: 'attendance',
    label: 'nav.attendanceShort',
    icon: 'clock',
    items: [
      { route: '#/attendance', label: 'nav.attendance', perm: ['attendance.view_all', 'attendance.view_department'] },
      { route: '#/attendance/missing', label: 'att.missingTitle', perm: 'attendance.manage' },
    ],
  },
  {
    key: 'employees',
    label: 'nav.people',
    icon: 'users',
    items: [
      { route: '#/employees', label: 'nav.employees', perm: ['employees.view_all', 'employees.view_department'] },
      { route: '#/payroll/readiness', label: 'nav.payrollReadiness', when: () => can('employees.manage') && !can('payroll.view') },
      { route: '#/departments', label: 'nav.departments', perm: ['org.manage', 'positions.manage'] },
      { route: '#/shifts', label: 'shifts.title', perm: 'shifts.manage', page: 'departments' },
      { route: '#/leave-rules', label: 'leaveRules.nav', perm: 'leave_days.manage' },
      { route: '#/holidays', label: 'cal.nav', perm: ['holidays.manage', 'leaves.view_self'] },
      { route: '#/announcements', label: 'ann.nav', perm: 'employees.manage' },
      { route: '#/employees/import', label: 'imp.title', perm: 'employees.manage' },
    ],
  },
  {
    // In the order a month is closed, so the numbers on the tabs mean something.
    key: 'pay',
    label: 'nav.pay',
    icon: 'wallet',
    numbered: true,
    items: [
      { route: '#/payroll/readiness', label: 'nav.payrollReadiness', perm: 'payroll.view' },
      { route: '#/bulk-incentives', label: 'bin.nav', perm: 'payroll.manage' },
      { route: '#/bonuses', label: 'bonus.nav', perm: 'bonuses.manage' },
      { route: '#/advances', label: 'adv.nav', perm: 'payroll.manage' },
      { route: '#/deductions', label: 'nav.deductions', when: () => handlesDeductions() && can('payroll.view') },
      { route: '#/payroll', label: 'nav.payrollRuns', perm: 'payroll.view' },
      { route: '#/payroll/cash', label: 'cash.nav', perm: 'payroll.view' },
      { route: '#/payslips', label: 'nav.payslips', perm: 'payroll.view' },
      { route: '#/pay-rules', label: 'payRules.nav', perm: 'rules.manage' },
    ],
  },
  { key: 'reports', label: 'nav.reports', icon: 'bars', items: [{ route: '#/reports', label: 'nav.reports', perm: 'reports.view_self' }] },
  {
    key: 'settings',
    label: 'nav.settings',
    icon: 'sliders',
    items: [
      { route: '#/settings', label: 'nav.settings', perm: 'settings.manage' },
      { route: '#/accounts', label: 'nav.accounts', page: 'accounts' },
      // What each role may do is the system manager's page, not the owner's.
      { route: '#/permissions', label: 'nav.rolePermissions', when: () => state.user.role === 'super_admin' },
      { route: '#/approval-chains', label: 'nav.approvalChains', perm: 'settings.manage' },
      { route: '#/audit', label: 'nav.audit', perm: 'audit.view' },
    ],
  },
];

/** A person's own pages, opened from his name. */
const MY_PAGES = [
  { route: '#/attendance/me', label: 'nav.myAttendance', perm: 'attendance.check_self', requiresEmployee: true },
  { route: '#/my-payslips', label: 'nav.myPay', requiresEmployee: true },
  { route: '#/profile', label: 'nav.profile', requiresEmployee: true },
  { route: '#/notifications', label: 'nav.notifications' },
];

/** Staff with no office and nobody under them. A representative is one, without attendance or leave. */
const isStaff = () => ['employee', 'representative'].includes(state.user.role);

/** For an employee his own pages are the whole site, so they are the menu. */
const EMPLOYEE_SECTIONS = [
  SECTIONS[0],
  { key: 'my-attendance', label: 'nav.myAttendance', icon: 'clock', items: [MY_PAGES[0]] },
  {
    key: 'my-requests',
    label: 'nav.myRequests',
    icon: 'request',
    badge: 'approvals',
    items: [
      { route: '#/leaves', label: 'nav.leaves', perm: 'leaves.view_self' },
      { route: '#/permits', label: 'nav.permits', perm: 'permissions.request' },
      { route: '#/loans', label: 'nav.loans', perm: 'loans.view_self' },
      { route: '#/fellowship', label: 'fund.nav', perm: 'fellowship.request' },
      { route: '#/holidays', label: 'cal.nav', perm: 'leaves.view_self' },
      // A colleague's leave can wait on him as the substitute.
      { route: '#/approvals', label: 'nav.approvals', badge: 'approvals', when: () => state.approvalsCount > 0 },
    ],
  },
  { key: 'my-pay', label: 'nav.myPay', icon: 'wallet', items: [MY_PAGES[1]] },
];

/* ------------------------------- helpers -------------------------------- */

/** The pages this account may open, as the server reported them. */
export function pages() {
  return (state.user && state.user.pages) || [];
}

/** Which page each screen belongs to. The server enforces the same split. */
const ROUTE_PAGES = [
  ['#/dashboard', 'dashboard'],
  ['#/attendance/me', 'attendance-me'],
  ['#/attendance', 'attendance'],
  ['#/approvals', 'approvals'],
  ['#/employees', 'employees'],
  ['#/leaves', 'leaves'],
  ['#/permits', 'permits'],
  ['#/loans', 'loans'],
  ['#/reports', 'reports'],
  ['#/departments', 'departments'],
  ['#/shifts', 'departments'],
  ['#/payslips', 'payroll'],
  ['#/payroll', 'payroll'],
  ['#/payroll/readiness', 'payroll-readiness'],
  ['#/advances', 'advances'],
  ['#/bulk-incentives', 'bulk-incentives'],
  ['#/deductions', 'deductions'],
  ['#/my-payslips', 'my-payslips'],
  ['#/announcements', 'announcements'],
  ['#/accounts', 'accounts'],
  ['#/permissions', 'accounts'],
  ['#/approval-chains', 'approval-chains'],
  ['#/audit', 'audit'],
  ['#/settings', 'settings'],
  ['#/pay-rules', 'pay-rules'],
  ['#/leave-rules', 'leave-rules'],
  ['#/fellowship', 'fellowship'],
  ['#/bonuses', 'bonuses'],
  ['#/holidays', 'holidays'],
];

/** The page a screen belongs to, or null for a screen that is always open. */
export function pageForRoute(hash) {
  const route = String(hash || '').split('?')[0];
  let best = null;
  let bestLength = -1;
  for (const [prefix, key] of ROUTE_PAGES) {
    if (route !== prefix && !route.startsWith(`${prefix}/`)) continue;
    if (prefix.length > bestLength) {
      best = key;
      bestLength = prefix.length;
    }
  }
  return best;
}

export function canOpenPage(pageKey) {
  // The dashboard is where every account lands, so the menu always offers it.
  if (!pageKey || pageKey === 'dashboard') return true;
  return pages().includes(pageKey);
}

export function can(permission) {
  if (!state.user) return false;
  if (state.user.role === 'super_admin') return true;
  if (Array.isArray(permission)) return permission.some((p) => state.user.permissions.includes(p));
  return state.user.permissions.includes(permission);
}

function handlesDeductions() {
  // Whoever asks for one, finance, who makes its own, whoever decides it, and HR, who reads the list without the money.
  return can(['deductions.request', 'deductions.any', 'employees.manage']) || Boolean(state.user?.decidesDeductions);
}

/** The employee search answers only people who may open the employee list. */
export function canSearchEmployees() {
  return can(['employees.view_all', 'employees.view_department']) && canOpenPage('employees');
}

function isOpen(item) {
  return (
    (!item.perm || can(item.perm)) &&
    (!item.when || item.when()) &&
    (!item.requiresEmployee || state.user.employeeId) &&
    canOpenPage(item.page || pageForRoute(item.route) || null)
  );
}

/** The places this account has, each with only the pages it may open. */
function mySections() {
  const own = isStaff();
  const base = own ? EMPLOYEE_SECTIONS : SECTIONS;
  const taken = new Set(base.flatMap((section) => section.items.map((item) => item.route)));
  // An employee who was given an extra page finds it under its own place.
  const extra = own
    ? SECTIONS.slice(1).map((section) => ({ ...section, items: section.items.filter((item) => !taken.has(item.route)) }))
    : [];
  return [...base, ...extra]
    .map((section) => ({ ...section, items: section.items.filter(isOpen) }))
    .filter((section) => section.items.length);
}

/** The menu entry a screen belongs to: the longest route that starts it. */
function currentPlace(sections) {
  const hash = (location.hash || '#/dashboard').split('?')[0];
  let best = { section: null, item: null, length: 0 };
  const consider = (section, item) => {
    if (hash !== item.route && !hash.startsWith(`${item.route}/`)) return;
    if (item.route.length > best.length) best = { section, item, length: item.route.length };
  };
  for (const section of sections) for (const item of section.items) consider(section, item);
  for (const item of MY_PAGES.filter(isOpen)) consider({ key: 'me', items: MY_PAGES.filter(isOpen) }, item);
  return best;
}

export function navigate(route) {
  if (location.hash === route) renderRoute();
  else location.hash = route;
}

function parseRoute() {
  const hash = location.hash || '#/dashboard';
  for (const route of ROUTES) {
    const match = hash.match(route.pattern);
    if (match) return { ...route, params: match.slice(1) };
  }
  return ROUTES[0];
}

/* ------------------------------- theming -------------------------------- */

function applyTheme(theme) {
  document.documentElement.dataset.theme = theme;
  localStorage.setItem('hrm.theme', theme);
}

function currentTheme() {
  return document.documentElement.dataset.theme || localStorage.getItem('hrm.theme') || 'light';
}

/* -------------------------------- shell --------------------------------- */

let shell = null;
let viewEl = null;
let navEl = null;
let tabsEl = null;
let bottomEl = null;

function buildShell() {
  navEl = h('nav', { class: 'sidebar-scroll', 'aria-label': t('nav.menu') });
  bottomEl = h('nav', { class: 'bottom-bar', 'aria-label': t('nav.menu') });
  tabsEl = h('nav', { class: 'section-tabs', hidden: true });
  const sidebar = h(
    'aside',
    { class: 'sidebar', id: 'sidebar' },
    h(
      'div',
      { class: 'sidebar-head' },
      // MEDIX is the product and the lab is whose system this is: both marks, as
      // on every printed page.
      h(
        'span',
        { class: 'sidebar-marks' },
        themedMark({ size: 40 }),
        h('img', { class: 'sidebar-lab', src: '/assets/lab-mark.png', alt: 'معامل النيل مصر — Nile Egypt Lab', width: 30, height: 42, decoding: 'sync' }),
      ),
      h('span', { class: 'sidebar-company' }, i18n.pick(state.meta.company, 'name')),
    ),
    navEl,
    h(
      'div',
      { class: 'sidebar-foot' },
      h('div', { class: 'sidebar-tools' }, langToggle(), themeButton()),
      pinButton(),
      userChip(),
      h('button', { class: 'logout-btn', type: 'button', onclick: logout }, icon('logout', { size: 17 }), t('nav.logout')),
    ),
  );

  viewEl = h('div', { class: 'content-inner', id: 'view' });

  // Global employee search: a name, a code or a phone, from any page, straight
  // to the record. It sits in the topbar because that is where people look.
  function employeeSearchBox() {
    const results = h('div', { class: 'search-results', hidden: true });
    let timer = null;
    const input = h('input', {
      class: 'search-input',
      type: 'search',
      placeholder: t('search.employee'),
      'aria-label': t('search.employee'),
      oninput: (event) => {
        const value = event.target.value.trim();
        clearTimeout(timer);
        if (value.length < 2) {
          results.replaceChildren();
          results.hidden = true;
          return;
        }
        timer = setTimeout(async () => {
          try {
            const data = await api.employees({ search: value, pageSize: '6' });
            const items = data.items || [];
            results.replaceChildren(
              ...(items.length
                ? items.map((row) =>
                    h(
                      'a',
                      { class: 'search-hit', href: `#/employees/${row.id}` },
                      h('b', {}, i18n.pick(row, 'name')),
                      h('span', { class: 'muted' }, [row.code, i18n.pick(row, 'department')].filter(Boolean).join(' · ')),
                    ),
                  )
                : [h('div', { class: 'search-empty' }, t('search.none'))]),
            );
            results.hidden = false;
          } catch {
            /* a failed lookup is not worth a toast on every keystroke */
          }
        }, 220);
      },
      onfocus: () => {
        if (results.childElementCount) results.hidden = false;
      },
      onblur: () =>
        setTimeout(() => {
          results.hidden = true;
          document.querySelector('.topbar')?.classList.remove('searching');
        }, 160),
    });
    return h('div', { class: 'search-box' }, icon('search', { size: 16 }), input, results);
  }

  const canSearch = canSearchEmployees();
  const topbar = h(
    'header',
    { class: 'topbar' },
    h(
      'div',
      { class: 'page-names' },
      h('div', { class: 'page-title', id: 'page-title' }, ''),
      h('div', { class: 'page-sub', id: 'page-sub' }, ''),
    ),
    h('div', { class: 'topbar-spacer' }),
    canSearch ? employeeSearchBox() : null,
    canSearch
      ? h(
          'button',
          {
            class: 'icon-btn phone-only',
            type: 'button',
            'aria-label': t('search.employee'),
            onclick: () => {
              topbar.classList.add('searching');
              topbar.querySelector('.search-input')?.focus();
            },
          },
          icon('search'),
        )
      : null,
    langToggle(),
    themeButton(),
    bellButton(),
    // An employee's bottom bar is full, so his name opens the rest.
    isStaff()
      ? h(
          'button',
          { class: 'icon-btn phone-only', type: 'button', 'aria-label': t('nav.account'), onclick: () => toggleSidebar() },
          icon('user'),
        )
      : null,
  );

  shell = h('div', { class: 'shell' }, sidebar, h('div', { class: 'main' }, topbar, h('main', { class: 'content' }, tabsEl, viewEl)), bottomEl);
  return shell;
}

function themeButton() {
  return h(
    'button',
    {
      class: 'icon-btn theme-btn',
      type: 'button',
      'aria-label': t('nav.theme'),
      title: t('nav.theme'),
      onclick: () => {
        const next = currentTheme() === 'dark' ? 'light' : 'dark';
        applyTheme(next);
        api.prefs({ theme: next }).catch(() => {});
        refreshIcons();
      },
    },
    icon(currentTheme() === 'dark' ? 'sun' : 'moon'),
  );
}

function refreshIcons() {
  for (const btn of document.querySelectorAll('.theme-btn')) {
    clear(btn).append(icon(currentTheme() === 'dark' ? 'sun' : 'moon'));
  }
}

function langToggle() {
  const make = (lang, label) =>
    h(
      'button',
      {
        class: i18n.lang === lang ? 'active' : '',
        type: 'button',
        lang,
        'aria-pressed': String(i18n.lang === lang),
        onclick: () => {
          if (i18n.lang === lang) return;
          i18n.setLang(lang);
          api.prefs({ locale: lang }).catch(() => {});
          rebuild();
        },
      },
      label,
    );
  return h('div', { class: 'lang-toggle' }, make('ar', 'ع'), make('en', 'EN'));
}

function userChip() {
  const employee = state.user.employee;
  const firstName = employee ? i18n.pick(employee, 'firstName') : '';
  const fullName = employee ? `${firstName} ${i18n.pick(employee, 'lastName')}` : i18n.pick(state.user, 'roleName');
  return h(
    'button',
    {
      class: 'user-chip',
      id: 'user-chip',
      type: 'button',
      title: t('nav.account'),
      onclick: () => {
        // His attendance and pay are already on an employee's menu.
        const mine = isStaff() ? MY_PAGES.slice(2) : MY_PAGES;
        const first = mine.find(isOpen);
        closeDrawer();
        if (first) navigate(first.route);
      },
    },
    avatar(fullName, 'sm'),
    h(
      'div',
      { class: 'meta' },
      h('div', { class: 'name' }, firstName || fullName),
      h('div', { class: 'role' }, i18n.pick(state.user, 'roleName')),
    ),
  );
}

function bellButton() {
  const count = h('span', { class: 'count', id: 'notif-count', hidden: !state.unread }, unreadText());
  const button = h(
    'button',
    {
      class: 'icon-btn',
      id: 'bell',
      type: 'button',
      onclick: (event) => toggleNotifications(event.currentTarget),
      'aria-label': t('nav.notifications'),
      title: t('nav.notifications'),
    },
    icon('bell'),
    count,
  );
  return h('div', { class: 'bell-box', style: { position: 'relative' } }, button);
}

function unreadText() {
  return state.unread > 9 ? '+9' : i18n.fmtNumber(state.unread);
}

let dropdownEl = null;
async function toggleNotifications(anchor) {
  if (dropdownEl) {
    dropdownEl.remove();
    dropdownEl = null;
    return;
  }
  const panel = h('div', { class: 'dropdown' }, h('div', { class: 'dropdown-body' }, h('div', { style: { padding: '20px' } }, t('common.loading'))));
  dropdownEl = panel;
  anchor.parentElement.append(panel);
  const close = (event) => {
    if (!panel.contains(event.target) && !anchor.contains(event.target)) {
      panel.remove();
      dropdownEl = null;
      document.removeEventListener('click', close);
    }
  };
  setTimeout(() => document.addEventListener('click', close), 0);

  try {
    const data = await api.notifications();
    state.unread = data.unread;
    updateNotifDot();
    clear(panel);
    panel.append(
      h(
        'div',
        { class: 'dropdown-head' },
        t('notif.title'),
        h('div', { class: 'spacer' }),
        h(
          'button',
          {
            class: 'btn sm ghost',
            onclick: async () => {
              await api.readAll();
              state.unread = 0;
              updateNotifDot();
              panel.remove();
              dropdownEl = null;
            },
          },
          t('notif.markAll'),
        ),
      ),
      h(
        'div',
        { class: 'dropdown-body' },
        data.items.length
          ? data.items.slice(0, 8).map((n) =>
              h(
                'div',
                {
                  class: `notif${n.read_at ? '' : ' unread'}`,
                  onclick: () => {
                    panel.remove();
                    dropdownEl = null;
                    if (n.link) navigate(n.link);
                  },
                },
                h('div', { class: 'ico' }, icon('bell', { size: 18 })),
                h(
                  'div',
                  { class: 'body' },
                  h('div', { class: 't' }, i18n.pick(n, 'title')),
                  n.body_ar || n.body_en ? h('div', { class: 'd' }, i18n.pick(n, 'body')) : null,
                  h('div', { class: 'when' }, i18n.fmtDateTime(n.created_at)),
                ),
              ),
            )
          : h('div', { style: { padding: '24px', textAlign: 'center', color: 'var(--muted)' } }, t('notif.empty')),
      ),
      h(
        'div',
        { class: 'dropdown-foot' },
        h(
          'button',
          {
            class: 'btn sm soft block',
            onclick: () => {
              panel.remove();
              dropdownEl = null;
              navigate('#/notifications');
            },
          },
          t('notif.all'),
        ),
      ),
    );
  } catch {
    panel.remove();
    dropdownEl = null;
  }
}

function updateNotifDot() {
  const count = document.getElementById('notif-count');
  if (!count) return;
  count.hidden = !state.unread;
  count.textContent = unreadText();
}

let lastGlance = Date.now();
/** A look at the bell while the person works, at most once a minute. */
async function glanceAtBell(force = false) {
  if (!state.user || (!force && Date.now() - lastGlance < 60000)) return;
  lastGlance = Date.now();
  try {
    const data = await api.get('/api/notifications?limit=1');
    const more = data.unread > state.unread;
    state.unread = data.unread;
    updateNotifDot();
    if (more) {
      const bell = document.getElementById('bell');
      bell?.classList.add('ring');
      setTimeout(() => bell?.classList.remove('ring'), 900);
    }
  } catch {
    /* the bell can wait for the next look */
  }
}

/* The drawer slides away on a phone so the screen is the content's, and the
   bottom of the sidebar carries a pin for the times the user would rather keep
   it open while he works. The pin is remembered, so it is not re-set per screen. */
const PIN_KEY = 'hrm.sidebarPinned';

function sidebarPinned() {
  try {
    return localStorage.getItem(PIN_KEY) === '1';
  } catch {
    return false;
  }
}

function setSidebarPinned(value) {
  try {
    localStorage.setItem(PIN_KEY, value ? '1' : '0');
  } catch {
    /* private mode: the drawer simply forgets between visits */
  }
}

function pinButton() {
  return h(
    'button',
    {
      class: 'sidebar-pin',
      id: 'sidebar-pin',
      type: 'button',
      'aria-pressed': sidebarPinned() ? 'true' : 'false',
      onclick: () => {
        const next = !sidebarPinned();
        setSidebarPinned(next);
        const sidebar = document.getElementById('sidebar');
        if (sidebar) sidebar.classList.toggle('open', next);
        syncSidebar();
      },
    },
    icon('pushpin'),
    h('span', { id: 'sidebar-pin-label' }, t(sidebarPinned() ? 'nav.unpin' : 'nav.pin')),
  );
}

function syncSidebar() {
  const sidebar = document.getElementById('sidebar');
  if (!sidebar) return;
  const mobile = window.innerWidth <= 900;
  const open = sidebar.classList.contains('open');
  const pinned = mobile && open && sidebarPinned();
  sidebar.classList.toggle('pinned', pinned);
  // Pinned means the user is working with the drawer open, so the screen behind
  // it stays reachable: no scrim, and no closing on a tap outside.
  const wantScrim = mobile && open && !pinned;
  let scrim = document.querySelector('.sidebar-scrim');
  if (wantScrim && !scrim) {
    scrim = h('div', { class: 'sidebar-scrim', onclick: () => toggleSidebar() });
    // Beside the sheet, not above the whole app: the shell is its own layer.
    sidebar.before(scrim);
  } else if (!wantScrim && scrim) {
    scrim.remove();
  }
  const label = document.getElementById('sidebar-pin-label');
  if (label) label.textContent = t(sidebarPinned() ? 'nav.unpin' : 'nav.pin');
  const btn = document.getElementById('sidebar-pin');
  if (btn) btn.setAttribute('aria-pressed', sidebarPinned() ? 'true' : 'false');
}

function closeDrawer() {
  const sidebar = document.getElementById('sidebar');
  if (window.innerWidth <= 900 && sidebar?.classList.contains('open') && !sidebarPinned()) toggleSidebar();
}

function toggleSidebar() {
  const sidebar = document.getElementById('sidebar');
  if (!sidebar) return;
  if (sidebar.classList.contains('open')) {
    sidebar.classList.remove('open');
    // Closing the drawer by hand drops the pin too, so it does not spring back
    // open on the next screen.
    setSidebarPinned(false);
  } else {
    sidebar.classList.add('open');
  }
  syncSidebar();
}

function badgeFor(entry) {
  if (entry.badge !== 'approvals' || !(state.approvalsCount > 0)) return null;
  return h('span', { class: 'pill' }, i18n.fmtNumber(state.approvalsCount));
}

function buildNav() {
  const sections = mySections();
  const { section: open, item: openItem } = currentPlace(sections);
  const go = (section) => {
    closeDrawer();
    navigate(section.items[0].route);
  };
  const entry = (cls, section) => {
    const active = open?.key === section.key;
    return h(
      'button',
      {
        class: `${cls}${active ? ' active' : ''}`,
        type: 'button',
        'aria-current': active ? 'page' : undefined,
        onclick: () => go(section),
      },
      icon(section.icon, { size: 23, cls: 'ico' }),
      h('span', {}, t(section.label)),
      badgeFor(section),
    );
  };

  clear(navEl).append(...sections.map((section) => entry('nav-item', section)));
  document.getElementById('user-chip')?.classList.toggle('active', open?.key === 'me');

  // The phone shows four places. Whoever has more finds them behind the last key.
  const fits = sections.length <= 4 && isStaff();
  const shown = sections.slice(0, 4);
  clear(bottomEl).append(...shown.map((section) => entry('bottom-item', section)));
  if (!fits) {
    const hidden = open && !shown.some((section) => section.key === open.key);
    bottomEl.append(
      h(
        'button',
        { class: `bottom-item${hidden ? ' active' : ''}`, type: 'button', onclick: () => toggleSidebar() },
        icon('menu', { size: 23 }),
        h('span', {}, t('nav.more')),
      ),
    );
  }

  const tabs = open?.items || [];
  tabsEl.hidden = tabs.length < 2;
  clear(tabsEl).append(
    ...tabs.map((item, i) =>
      h(
        'button',
        {
          class: `section-tab${item === openItem ? ' active' : ''}`,
          type: 'button',
          'aria-current': item === openItem ? 'page' : undefined,
          onclick: () => navigate(item.route),
        },
        open.numbered ? h('span', { class: 'n' }, i18n.fmtNumber(i + 1)) : null,
        t(item.label),
        badgeFor(item),
      ),
    ),
  );
  const on = tabsEl.querySelector('.active');
  // Only the strip moves: scrollIntoView would also pull the page.
  if (on) tabsEl.scrollLeft += on.getBoundingClientRect().left - tabsEl.getBoundingClientRect().left - 40;
}

/* ------------------------------- routing -------------------------------- */

// Each drawing of a screen has a number. A slow answer for a screen the person
// has already left finds a newer number and is dropped.
let drawing = 0;
let shownHash = null;

async function renderRoute() {
  if (!state.user) return;
  const turn = (drawing += 1);
  const hash = location.hash || '#/dashboard';
  // The same screen again, after a save: it stays where it is and dims.
  const again = hash === shownHash && Boolean(viewEl.firstChild);
  viewEl.classList.remove('refreshing');
  if (!again) {
    shownHash = null;
    window.scrollTo(0, 0);
    glanceAtBell();
  }
  const route = parseRoute();
  buildNav();
  const titleEl = document.getElementById('page-title');
  if (titleEl) titleEl.textContent = t(route.title);
  const subEl = document.getElementById('page-sub');
  if (subEl) subEl.textContent = i18n.pick(state.meta.company, 'name');
  // Keeps the drawer's pin label in the current language on every screen.
  syncSidebar();

  // A page this account may not open says so plainly, here and in the sidebar.
  // The dashboard is the exception: it is where every account lands, it is not a
  // page to tick, and the server answers it with the caller's own figures when
  // he holds no admin pages.
  const pageKey = pageForRoute(location.hash);
  // The dashboard and the approvals inbox are reachable by every signed-in
  // account: the dashboard is the landing screen, and the inbox only ever holds
  // the steps waiting on this person, which is how a substitute signs a leave.
  // A colleague named as a substitute signs from here whatever his menu holds.
  const alwaysOpenRoute = /^#\/(dashboard$|approvals(\/\d+)?$)/.test((location.hash || '#/dashboard').split('?')[0]);
  if (pageKey && !canOpenPage(pageKey) && !alwaysOpenRoute) {
    clear(viewEl).append(
      h(
        'div',
        { class: 'view-enter' },
        h(
          'div',
          { class: 'card card-pad' },
          h('h3', {}, t('acc.deniedTitle')),
          // Opening it for him would not help: a representative has none of the three.
          h('p', { class: 'muted' }, t(state.user.role === 'representative' && ['attendance-me', 'leaves', 'permits'].includes(pageKey) ? 'repHome.closed' : 'acc.deniedBody')),
        ),
      ),
    );
    return;
  }

  // Screens that need an employee file: an account without one gets a plain
  // explanation instead of a failed API call and a raw error box.
  if (route.requiresEmployee && !state.user.employeeId) {
    clear(viewEl).append(
      h(
        'div',
        { class: 'view-enter' },
        h(
          'div',
          { class: 'card card-pad' },
          h('h3', {}, t('noEmployee.title')),
          h('p', { class: 'muted' }, t('noEmployee.body')),
        ),
      ),
    );
    return;
  }

  if (again) viewEl.classList.add('refreshing');
  else clear(viewEl).append(pageSkeleton());
  try {
    const node = await route.view({
      params: route.params,
      user: state.user,
      meta: state.meta,
      navigate,
      refresh: () => renderRoute(),
      reloadShell: rebuild,
    });
    if (turn !== drawing) return;
    clear(viewEl).append(again ? h('div', {}, node) : h('div', { class: 'view-enter' }, node));
    shownHash = hash;
  } catch (error) {
    if (turn !== drawing) return;
    // A screen the account may not open says so plainly, instead of showing the
    // raw server message as if something had gone wrong.
    const denied = error && error.status === 403;
    // A screen that breaks says where and why. "حدث خطأ غير متوقع" alone told
    // nobody anything: the message and the screen are what make it fixable.
    const where = location.hash || '#/';
    const detail = (error && (error.message || String(error))) || '';
    clear(viewEl).append(
      h(
        'div',
        { class: 'card card-pad' },
        h('h3', {}, denied ? t('err.noAccess', 'مالكش صلاحية للشاشة دي') : t('err.screenFailed', 'الشاشة دي حصل فيها خطأ')),
        h(
          'p',
          { class: 'muted' },
          denied
            ? t('err.noAccessHint', 'اطلب من مدير النظام يفتحها لحسابك لو محتاجها.')
            : t('err.screenFailedHint', 'الشاشة اللي اتكسرت والتاريخ اللي تحت دول اللي بيساعدوا نصلّحها.'),
        ),
        denied
          ? null
          : h(
              'div',
              { class: 'card', style: { marginBlock: '12px', background: 'var(--bg-soft)' } },
              h('div', { class: 'hint' }, `${t('err.where', 'الشاشة')}: ${where}`),
              h('div', { class: 'hint', style: { marginBlockStart: '6px' } }, `${t('err.what', 'الخطأ')}: ${detail}`),
              h('div', { class: 'hint', style: { marginBlockStart: '6px' } }, `${t('err.when', 'الوقت')}: ${new Date().toLocaleString(i18n.lang === 'ar' ? 'ar-EG' : 'en-GB')}`),
            ),
        h('button', { class: 'btn ghost', onclick: () => navigate('#/dashboard') }, t('err.backHome', 'رجوع للوحة التحكم')),
      ),
    );
  } finally {
    if (turn === drawing) viewEl.classList.remove('refreshing');
  }
}

/** The shape of a page while its figures are on the way. */
function pageSkeleton() {
  const block = (height, width = '100%') => h('div', { class: 'skeleton', style: { height, width, borderRadius: '18px' } });
  return h(
    'div',
    { class: 'grid', 'aria-busy': 'true', 'aria-label': t('common.loading') },
    block('30px', '220px'),
    h('div', { class: 'grid kpi' }, block('104px'), block('104px'), block('104px'), block('104px')),
    block('260px'),
  );
}

/**
 * Errors that escape a view (a click handler, a promise nobody awaited) used to
 * disappear into the console. They are shown as a toast with the real message.
 */
function installErrorReporter() {
  if (window.__hrmErrorReporter) return;
  window.__hrmErrorReporter = true;
  window.addEventListener('error', (event) => {
    if (!event || !event.message) return;
    toast(`${t('err.what', 'الخطأ')}: ${event.message}`, 'error', 6000);
  });
  window.addEventListener('unhandledrejection', (event) => {
    const reason = event?.reason;
    const message = reason?.message || String(reason || '');
    if (!message) return;
    toast(`${t('err.what', 'الخطأ')}: ${message}`, 'error', 6000);
  });
}

function rebuild() {
  const app = document.getElementById('app');
  clear(app).append(buildShell());
  const sidebar = document.getElementById('sidebar');
  if (sidebar && window.innerWidth <= 900 && sidebarPinned()) sidebar.classList.add('open');
  syncSidebar();
  shownHash = null;
  renderRoute();
}

/* -------------------------------- boot ---------------------------------- */

async function boot() {
  i18n.setLang(i18n.lang);
  applyTheme(localStorage.getItem('hrm.theme') || 'light');
  installErrorReporter();
  installPressFeedback();
  window.addEventListener(
    'scroll',
    () => document.querySelector('.topbar')?.classList.toggle('lifted', window.scrollY > 6),
    { passive: true },
  );
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) glanceAtBell();
  });
  // A decision or a new request changes what is waiting: the number on the menu
  // follows it, instead of staying as it was at sign-in.
  let counting = null;
  setChangedHandler((path) => {
    if (!/^\/api\/(approvals|leaves|loans|permission-requests|attendance)/.test(path)) return;
    clearTimeout(counting);
    counting = setTimeout(async () => {
      if (!state.user) return;
      const before = state.approvalsCount;
      await refreshCounts();
      if (state.user && before !== state.approvalsCount) buildNav();
    }, 500);
  });

  setUnauthorizedHandler(() => {
    state.user = null;
    showLogin();
  });
  setSetupRequiredHandler(() => {
    state.user = null;
    showSetup();
  });

  try {
    const me = await api.me();
    state.user = me.user;
    state.unread = me.unread;
    if (me.user.theme) applyTheme(me.user.theme);
    if (me.user.locale) i18n.setLang(me.user.locale);
    // A temporary password or PIN only opens the page that replaces it. Leaving that
    // page unfinished ends the sign-in, so a refresh starts from the sign-in page.
    if (me.user.mustChangePin || me.user.mustChangePassword) {
      await api.logout();
      throw new Error('unfinished sign-in');
    }
    state.meta = await api.meta();
    await refreshCounts();
    showApp();
  } catch {
    // No finished session: either a fresh install that needs setup, or an ordinary login.
    try {
      const status = await api.setupStatus();
      if (status.required) {
        showSetup(status);
        document.getElementById('boot')?.classList.add('done');
        setTimeout(() => document.getElementById('boot')?.remove(), 400);
        return;
      }
    } catch {
      /* fall through to login */
    }
    showLogin();
  }

  document.getElementById('boot')?.classList.add('done');
  setTimeout(() => document.getElementById('boot')?.remove(), 400);
}

async function refreshCounts() {
  try {
    const inbox = await api.inbox();
    state.approvalsCount = inbox.count;
  } catch {
    state.approvalsCount = 0;
  }
}

function showApp() {
  const app = document.getElementById('app');
  app.hidden = false;
  document.getElementById('login-root').hidden = true;
  if (!location.hash) location.hash = '#/dashboard';
  rebuild();
  // Once per page load: signing in again must not draw every screen twice.
  if (!window.__hrmRouting) {
    window.__hrmRouting = true;
    window.addEventListener('hashchange', () => {
      closeDrawer();
      renderRoute();
    });
  }
}

async function showLogin() {
  const app = document.getElementById('app');
  app.hidden = true;
  clear(app);
  const root = document.getElementById('login-root');
  root.hidden = false;
  // The company name and the demo flag come from the server, so the card waits
  // for them instead of being built twice: the second build re-created the logo
  // and moved the lockup, which is what read as the page buffering.
  const status = await api.setupStatus().catch(() => null);
  clear(root).append(
    renderLogin({
      status,
      onSuccess: async (user) => {
        state.user = user;
        if (user.mustChangePassword) {
          showPasswordChange(user);
          return;
        }
        state.meta = await api.meta();
        await refreshCounts();
        showApp();
      },
    }),
  );
  // Do not reveal the page until the mark is decoded, so the lockup is never
  // painted as an empty box and then filled in.
  await Promise.all([...root.querySelectorAll('img')].map((img) => img.decode().catch(() => {})));
}

function showPasswordChange(user) {
  const app = document.getElementById('app');
  app.hidden = true;
  clear(app);
  const root = document.getElementById('login-root');
  root.hidden = false;
  clear(root).append(
    renderPasswordChange({
      user,
      onSuccess: async () => {
        state.user = { ...user, mustChangePassword: false };
        state.meta = await api.meta();
        await refreshCounts();
        showApp();
      },
      onCancel: async () => {
        await logout();
      },
    }),
  );
}

async function showSetup() {
  const app = document.getElementById('app');
  app.hidden = true;
  clear(app);
  const root = document.getElementById('login-root');
  root.hidden = false;
  clear(root).append(
    renderSetup({
      onSuccess: async (user) => {
        state.user = user;
        if (user.mustChangePassword) {
          showPasswordChange(user);
          return;
        }
        state.meta = await api.meta();
        await refreshCounts();
        showApp();
      },
    }),
  );
}

async function logout() {
  try {
    await api.logout();
  } catch {
    /* ignore */
  }
  state.user = null;
  toast(t('login.signedOut'), 'info', 2000);
  showLogin();
}

window.addEventListener('resize', () => {
  const sidebar = document.getElementById('sidebar');
  if (sidebar && window.innerWidth <= 900 && sidebarPinned()) sidebar.classList.add('open');
  syncSidebar();
});

boot();

export { t };
