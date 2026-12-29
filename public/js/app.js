import { api, setSetupRequiredHandler, setUnauthorizedHandler } from './api.js';
import i18n from './i18n.js';
import { h, clear, icon, avatar, toast, brandMark, logoMark } from './ui.js';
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
import { renderMissingPunches } from './views/missing-punches.js';
import { renderProfile } from './views/profile.js';
import { renderNotifications } from './views/notifications.js';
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
  { pattern: /^#\/dashboard$/, view: renderDashboard, title: 'nav.dashboard' },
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
  { pattern: /^#\/payroll\/readiness$/, view: renderPayrollReadiness, title: 'nav.payrollReadiness' },
  { pattern: /^#\/payroll\/(\d+)$/, view: renderPayrollRun, title: 'nav.payroll' },
  { pattern: /^#\/deductions$/, view: renderDeductions, title: 'nav.deductions' },
  { pattern: /^#\/payroll$/, view: renderPayroll, title: 'nav.payroll' },
  { pattern: /^#\/advances$/, view: renderAdvances, title: 'adv.pageTitle' },
  { pattern: /^#\/bulk-incentives$/, view: renderBulkIncentives, title: 'bin.pageTitle' },
  { pattern: /^#\/payslips$/, view: renderPayslipSearch, title: 'nav.payslips' },
  { pattern: /^#\/my-payslips$/, view: renderMyPayslips, title: 'nav.myPayslips' },
  { pattern: /^#\/loans$/, view: renderLoans, title: 'nav.loans' },
  { pattern: /^#\/attendance\/missing$/, view: renderMissingPunches, title: 'att.missingTitle' },
  { pattern: /^#\/profile$/, view: renderProfile, title: 'nav.profile', requiresEmployee: true },
  { pattern: /^#\/notifications$/, view: renderNotifications, title: 'nav.notifications' },
  { pattern: /^#\/audit$/, view: renderAudit, title: 'audit.title', perm: 'audit.view' },
];

const NAV = [
  {
    label: 'nav.overview',
    items: [{ route: '#/dashboard', label: 'nav.dashboard', icon: 'dashboard' }],
  },
  {
    label: 'nav.workforce',
    items: [
      {
        route: '#/attendance/me',
        label: 'nav.myAttendance',
        icon: 'clock',
        perm: 'attendance.check_self',
        requiresEmployee: true,
      },
      {
        route: '#/attendance',
        label: 'nav.attendance',
        icon: 'calendar',
        perm: ['attendance.view_all', 'attendance.view_department'],
      },
      { route: '#/approvals', label: 'nav.approvals', icon: 'inbox', perm: 'notifications.view', badge: 'approvals' },
    ],
  },
  {
    label: 'nav.people',
    items: [
      {
        route: '#/employees',
        label: 'nav.employees',
        icon: 'users',
        perm: ['employees.view_all', 'employees.view_department'],
      },
      { route: '#/employees/import', label: 'imp.title', icon: 'download', perm: 'employees.manage' },
      { route: '#/leaves', label: 'nav.leaves', icon: 'file', perm: 'leaves.view_self' },
      { route: '#/permits', label: 'nav.permits', icon: 'check', perm: 'permissions.request' },
      { route: '#/loans', label: 'nav.loans', icon: 'briefcase', perm: 'loans.view_self' },
    ],
  },
  {
    label: 'nav.administration',
    items: [
      { route: '#/reports', label: 'nav.reports', icon: 'chart', perm: 'reports.view_self' },
      { route: '#/departments', label: 'nav.departments', icon: 'building', perm: 'org.manage' },
      { route: '#/payroll', label: 'nav.payroll', icon: 'chart', perm: 'payroll.view' },
      { route: '#/payroll/readiness', label: 'nav.payrollReadiness', icon: 'check', perm: ['employees.manage', 'payroll.view'] },
      { route: '#/advances', label: 'adv.nav', icon: 'briefcase', perm: 'payroll.manage' },
      { route: '#/bulk-incentives', label: 'bin.nav', icon: 'chart', perm: 'payroll.manage' },
      { route: '#/payslips', label: 'nav.payslips', icon: 'file', perm: ['payroll.view'] },
      { route: '#/deductions', label: 'nav.deductions', icon: 'clipboard', when: (user) => can('employees.view_department') || user.decidesDeductions },
      { route: '#/my-payslips', label: 'nav.myPayslips', icon: 'file' },
      { route: '#/announcements', label: 'ann.nav', icon: 'inbox', perm: 'employees.manage' },
      { route: '#/accounts', label: 'acc.title', icon: 'shield', page: 'accounts' },
      { route: '#/permissions', label: 'nav.permissions', icon: 'shield', perm: 'users.manage' },
      { route: '#/approval-chains', label: 'nav.approvalChains', icon: 'check', perm: 'settings.manage' },
      { route: '#/audit', label: 'nav.audit', icon: 'file', perm: 'audit.view' },
      { route: '#/settings', label: 'nav.settings', icon: 'settings', perm: 'settings.manage' },
    ],
  },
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
  ['#/payroll', 'payroll'],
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

/** The employee search answers only people who may open the employee list. */
export function canSearchEmployees() {
  return can(['employees.view_all', 'employees.view_department']) && canOpenPage('employees');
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

function buildShell() {
  navEl = h('nav', { class: 'sidebar-scroll' });
  const sidebar = h(
    'aside',
    { class: 'sidebar', id: 'sidebar' },
    h(
      'div',
      { class: 'sidebar-head' },
      brandMark({ size: 36, subtitle: false, light: true }),
      // The lab's own mark sits under MEDIX, beside its name: the product is
      // MEDIX, the company it runs for is the lab.
      h(
        'span',
        { class: 'sub sidebar-company' },
        h('span', { class: 'sidebar-company-logo' }, logoMark({ size: 20, tile: true })),
        h('span', { class: 'sidebar-company-name' }, i18n.pick(state.meta.company, 'name')),
      ),
    ),
    navEl,
    h('div', { class: 'sidebar-foot' }, pinButton(), userChip()),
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
                      h('span', { class: 'muted' }, `${row.code}${row.departmentNameAr || row.departmentNameEn ? ` · ${i18n.pick({ nameAr: row.departmentNameAr, nameEn: row.departmentNameEn }, 'name')}` : ''}`),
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
      onblur: () => setTimeout(() => { results.hidden = true; }, 160),
    });
    return h('div', { class: 'search-box' }, icon('search', { size: 16 }), input, results);
  }

  const topbar = h(
    'header',
    { class: 'topbar' },
    h(
      'button',
      {
        class: 'icon-btn',
        style: { display: 'none' },
        id: 'menu-btn',
        onclick: toggleSidebar,
        'aria-label': 'menu',
      },
      icon('menu'),
    ),
    h(
      'div',
      {},
      h('div', { class: 'page-title', id: 'page-title' }, ''),
      h('div', { class: 'page-sub', id: 'page-sub' }, ''),
    ),
    h('div', { class: 'topbar-spacer' }),
    canSearchEmployees() ? employeeSearchBox() : null,
    langToggle(),
    h(
      'button',
      {
        class: 'icon-btn',
        onclick: () => {
          const next = currentTheme() === 'dark' ? 'light' : 'dark';
          applyTheme(next);
          api.prefs({ theme: next }).catch(() => {});
          if (shell) refreshIcons();
        },
        'aria-label': 'theme',
      },
      icon(currentTheme() === 'dark' ? 'sun' : 'moon'),
    ),
    bellButton(),
  );

  shell = h('div', { class: 'shell' }, sidebar, h('div', { class: 'main' }, topbar, h('main', { class: 'content' }, viewEl)));
  return shell;
}

function refreshIcons() {
  const btn = document.querySelector('.topbar .icon-btn[aria-label="theme"]');
  if (btn) {
    clear(btn).append(icon(currentTheme() === 'dark' ? 'sun' : 'moon'));
  }
}

function langToggle() {
  const make = (lang, label) =>
    h(
      'button',
      {
        class: i18n.lang === lang ? 'active' : '',
        onclick: () => {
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
  const name = i18n.pick(state.user.employee || {}, 'firstName');
  const fullName = state.user.employee
    ? `${i18n.pick(state.user.employee, 'firstName')} ${i18n.pick(state.user.employee, 'lastName')}`
    : state.user.email;
  return h(
    'div',
    { class: 'user-chip' },
    avatar(fullName, 'sm'),
    h(
      'div',
      { class: 'meta', style: { flex: '1', minWidth: '0' } },
      h('div', { class: 'name' }, fullName || name),
      h('div', { class: 'role' }, i18n.pick(state.user, 'roleName')),
    ),
    h(
      'button',
      {
        class: 'icon-btn',
        style: { width: '30px', height: '30px', border: '0', background: 'transparent', color: '#8fa4c9' },
        title: t('nav.logout'),
        'aria-label': t('nav.logout'),
        onclick: logout,
      },
      icon('logout', { size: 16 }),
    ),
  );
}

function bellButton() {
  const dot = h('span', { class: 'dot', id: 'notif-dot', style: { display: state.unread ? 'block' : 'none' } });
  const button = h(
    'button',
    { class: 'icon-btn', onclick: (event) => toggleNotifications(event.currentTarget), 'aria-label': 'notifications' },
    icon('bell'),
    dot,
  );
  return h('div', { style: { position: 'relative' } }, button);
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
                h('div', { class: 'ico' }, '•'),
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
    );
  } catch {
    panel.remove();
    dropdownEl = null;
  }
}

function updateNotifDot() {
  const dot = document.getElementById('notif-dot');
  if (dot) dot.style.display = state.unread ? 'block' : 'none';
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
    document.body.append(scrim);
  } else if (!wantScrim && scrim) {
    scrim.remove();
  }
  const label = document.getElementById('sidebar-pin-label');
  if (label) label.textContent = t(sidebarPinned() ? 'nav.unpin' : 'nav.pin');
  const btn = document.getElementById('sidebar-pin');
  if (btn) btn.setAttribute('aria-pressed', sidebarPinned() ? 'true' : 'false');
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

function buildNav() {
  clear(navEl);
  const active = location.hash || '#/dashboard';
  for (const group of NAV) {
    const items = group.items.filter(
      (item) =>
        (!item.perm || can(item.perm)) &&
        (!item.when || item.when(state.user)) &&
        (!item.requiresEmployee || state.user.employeeId) &&
        canOpenPage(pageForRoute(item.route)),
    );
    if (!items.length) continue;
    navEl.append(
      h(
        'div',
        { class: 'nav-group' },
        h('div', { class: 'nav-group-label' }, t(group.label)),
        items.map((item) => {
          const badge =
            item.badge === 'approvals' && state.approvalsCount > 0
              ? h('span', { class: 'pill' }, i18n.fmtNumber(state.approvalsCount))
              : null;
          return h(
            'button',
            {
              class: `nav-item${(active === item.route || (active.startsWith(`${item.route}/`) && !['#/payroll/readiness', '#/employees/import', '#/attendance/me'].includes(active))) && (item.route !== '#/dashboard' || active === '#/dashboard') ? ' active' : ''}`,
              onclick: () => {
                if (window.innerWidth <= 900 && document.querySelector('.sidebar-scrim')) toggleSidebar();
                navigate(item.route);
              },
            },
            icon(item.icon, { size: 18, cls: 'ico' }),
            h('span', {}, t(item.label)),
            badge,
          );
        }),
      ),
    );
  }
}

/* ------------------------------- routing -------------------------------- */

let rendering = false;

async function renderRoute() {
  if (!state.user) return;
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
  const alwaysOpenRoute = ['#/dashboard', '#/approvals'].includes((location.hash || '#/dashboard').split('?')[0]);
  if (pageKey && !canOpenPage(pageKey) && !alwaysOpenRoute) {
    clear(viewEl).append(
      h(
        'div',
        { class: 'view-enter' },
        h(
          'div',
          { class: 'card card-pad' },
          h('h3', {}, t('acc.deniedTitle')),
          h('p', { class: 'muted' }, t('acc.deniedBody')),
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

  clear(viewEl).append(h('div', { class: 'view-enter' }, h('div', { class: 'skeleton', style: { height: '22px', width: '180px' } })));
  rendering = true;
  try {
    const node = await route.view({
      params: route.params,
      user: state.user,
      meta: state.meta,
      navigate,
      refresh: renderRoute,
      reloadShell: rebuild,
    });
    if (!rendering) return;
    clear(viewEl).append(h('div', { class: 'view-enter' }, node));
  } catch (error) {
    if (!rendering) return;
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
    rendering = false;
  }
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
  const menu = document.getElementById('menu-btn');
  if (menu && window.innerWidth <= 900) menu.style.display = 'grid';
  const sidebar = document.getElementById('sidebar');
  if (sidebar && window.innerWidth <= 900 && sidebarPinned()) sidebar.classList.add('open');
  syncSidebar();
  renderRoute();
}

/* -------------------------------- boot ---------------------------------- */

async function boot() {
  i18n.setLang(i18n.lang);
  applyTheme(localStorage.getItem('hrm.theme') || 'light');
  installErrorReporter();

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
  window.addEventListener('hashchange', () => {
    renderRoute();
  });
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
  toast(t('login.footer'), 'info', 2000);
  showLogin();
}

window.addEventListener('resize', () => {
  const menu = document.getElementById('menu-btn');
  if (menu) menu.style.display = window.innerWidth <= 900 ? 'grid' : 'none';
  const sidebar = document.getElementById('sidebar');
  if (sidebar && window.innerWidth <= 900 && sidebarPinned()) sidebar.classList.add('open');
  syncSidebar();
});

boot();

export { t };
