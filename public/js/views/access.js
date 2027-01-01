import { api } from '../api.js';
import i18n from '../i18n.js';
import { h, card, pageHead, table, toast, field, select, icon, clear, emptyState } from '../ui.js';

const t = (key, fallback) => i18n.t(key, fallback);

/**
 * Who may do what, and who approves what.
 *
 * Two screens in one: the permission matrix (a role per column, a permission per
 * row) and the approval chains. The owner step is the last step of every chain
 * and cannot be removed here - the server enforces the same rule, so this screen
 * cannot show a chain the engine would not build.
 */

const GROUPS = [
  { key: 'employees', nameAr: 'الموظفون', nameEn: 'Employees' },
  { key: 'positions', nameAr: 'المناصب', nameEn: 'Positions' },
  { key: 'attendance', nameAr: 'الحضور', nameEn: 'Attendance' },
  { key: 'leaves', nameAr: 'الإجازات', nameEn: 'Leaves' },
  { key: 'leave_days', nameAr: 'أيام الإجازة من غير خصم', nameEn: 'Leave days without a deduction' },
  { key: 'permissions', nameAr: 'الأذونات', nameEn: 'Permissions' },
  { key: 'reports', nameAr: 'التقارير', nameEn: 'Reports' },
  { key: 'payroll', nameAr: 'الرواتب', nameEn: 'Payroll' },
  { key: 'rules', nameAr: 'أرقام الخصم والإضافي', nameEn: 'Deduction and overtime numbers' },
  { key: 'deductions', nameAr: 'الخصومات', nameEn: 'Deductions' },
  { key: 'loans', nameAr: 'السلف', nameEn: 'Loans' },
  { key: 'settings', nameAr: 'الإعدادات', nameEn: 'Settings' },
  { key: 'users', nameAr: 'المستخدمون', nameEn: 'Users' },
  { key: 'org', nameAr: 'الفروع والأقسام', nameEn: 'Branches and departments' },
  { key: 'shifts', nameAr: 'الشيفتات', nameEn: 'Shifts' },
  { key: 'holidays', nameAr: 'العطلات', nameEn: 'Holidays' },
  { key: 'audit', nameAr: 'سجل العمليات', nameEn: 'Audit log' },
  { key: 'notifications', nameAr: 'الإشعارات', nameEn: 'Notifications' },
];

const groupOf = (key) => String(key).split('.')[0];

function groupLabel(key) {
  const found = GROUPS.find((group) => group.key === key);
  return found ? (i18n.lang === 'ar' ? found.nameAr : found.nameEn) : key;
}

const roleLabel = (role) => (i18n.lang === 'ar' ? role.nameAr : role.nameEn);
const permissionLabel = (permission) => (i18n.lang === 'ar' ? permission.nameAr : permission.nameEn);

/* ----------------------------- permissions ------------------------------ */

export async function renderPermissions() {
  const data = await api.get('/api/access/matrix');
  const roles = data.roles || [];
  const permissions = data.permissions || [];
  // A working copy: the screen edits this, the server is told on save.
  const state = new Map(roles.map((role) => [role.key, new Set(role.permissions)]));
  const body = h('div', {});

  function draw() {
    const groups = [...new Set(permissions.map((permission) => groupOf(permission.key)))];
    const tableEl = h(
      'table',
      { class: 'perm-table' },
      h(
        'thead',
        {},
        h(
          'tr',
          {},
          h('th', {}, t('perm.permission', 'الصلاحية')),
          ...roles.map((role) => h('th', { class: 'num' }, roleLabel(role))),
        ),
      ),
      h(
        'tbody',
        {},
        ...groups.map((group) => [
          h('tr', { class: 'perm-group' }, h('td', { colspan: String(roles.length + 1) }, groupLabel(group))),
          ...permissions
            .filter((permission) => groupOf(permission.key) === group)
            .map((permission) =>
              h(
                'tr',
                {},
                h('td', {}, permissionLabel(permission), h('div', { class: 'hint num' }, permission.key)),
                ...roles.map((role) => {
                  const checked = state.get(role.key).has(permission.key);
                  const locked = role.key === 'super_admin';
                  const box = h('input', {
                    type: 'checkbox',
                    checked,
                    disabled: locked,
                    onchange: (event) => {
                      if (event.target.checked) state.get(role.key).add(permission.key);
                      else state.get(role.key).delete(permission.key);
                    },
                  });
                  return h('td', { class: 'num' }, box);
                }),
              ),
            ),
        ]),
      ),
    );
    clear(body).append(
      h(
        'div',
        { class: 'card' },
        h(
          'div',
          { class: 'card-body' },
          h('div', { class: 'hint', style: { marginBlockEnd: '12px' } },
            t('rolePages.hint')),
          h('div', { class: 'table-wrap' }, tableEl),
        ),
      ),
      h(
        'div',
        { class: 'card', style: { marginBlockStart: '14px' } },
        h(
          'div',
          { class: 'card-body' },
          h('div', { style: { fontWeight: '700', marginBlockEnd: '10px' } }, t('perm.saveTitle', 'حفظ التغييرات')),
          h(
            'div',
            { class: 'toolbar' },
            ...roles
              .filter((role) => role.key !== 'super_admin')
              .map((role) =>
                h(
                  'button',
                  {
                    class: 'btn ghost sm',
                    onclick: async () => {
                      try {
                        const result = await api.put(`/api/access/roles/${role.key}`, {
                          permissions: [...state.get(role.key)],
                        });
                        toast(
                          `${roleLabel(role)}: ${t('perm.saved', 'اتحفظ')} (${result.permissions.length})`,
                          'success',
                        );
                      } catch (error) {
                        toast(error.message, 'error');
                      }
                    },
                  },
                  `${t('perm.saveRole', 'حفظ')} ${roleLabel(role)}`,
                ),
              ),
          ),
          h('div', { class: 'hint', style: { marginBlockStart: '10px' } }, t('rolePages.locked')),
        ),
      ),
    );
  }

  draw();
  return h(
    'div',
    {},
    pageHead({
      title: t('nav.rolePermissions'),
      sub: t('perm.sub', 'مين يقدر يعمل إيه في النظام، لكل دور على حدة'),
    }),
    body,
  );
}

/* --------------------------- approval chains ---------------------------- */

/**
 * Who approves what. The chains of the managers are fixed; an employee's chain keeps
 * its signed seats and may be given more signatures between the manager and the end.
 * The server holds the same rule, so the screen cannot save what would not run.
 */
export async function renderApprovalChains() {
  const data = await api.get('/api/approval-policies');
  const seat = (step) => i18n.pick(step, 'name');
  const box = h('div', { class: 'grid cols-2' });

  async function save(type, roles) {
    try {
      const answer = await api.put(`/api/approval-policies/${type.key}`, { levels: roles.map((role) => ({ role })) });
      Object.assign(type, answer);
      toast(t('chains.saved'), 'success', 5000);
      draw();
    } catch (error) {
      toast(error.message, 'error', 5000);
    }
  }

  function chainCard(type) {
    const roles = type.levels.map((level) => level.role);
    const free = type.extras.filter((extra) => !roles.includes(extra.key));
    // Between the manager and the end is the only place a signature is added.
    const last = type.levels.at(-1);
    const at = last.fixed && last.role === 'owner' ? roles.length - 1 : roles.length;
    const adder = free.length
      ? select({
          value: '',
          'aria-label': t('chains.add'),
          options: [{ value: '', label: `${t('chains.add')}…` }, ...free.map((extra) => ({ value: extra.key, label: i18n.pick(extra, 'name') }))],
          onChange: (role) => role && save(type, [...roles.slice(0, at), role, ...roles.slice(at)]),
        })
      : null;
    return card({
      title: i18n.pick(type, 'name'),
      sub: t(type.isCustom ? 'chains.custom' : 'chains.signed'),
      body: [
        h(
          'ol',
          { class: 'chain' },
          type.levels.map((level, i) =>
            h(
              'li',
              {},
              h('span', { class: 'n num' }, i18n.fmtNumber(i + 1)),
              h('span', { class: 'who' }, seat(level)),
              level.fixed
                ? h('span', { class: 'badge plain gray' }, t('chains.fixed'))
                : h(
                    'span',
                    { class: 'btn-row nowrap-row' },
                    type.levels[i - 1]?.fixed
                      ? null
                      : h(
                          'button',
                          {
                            class: 'btn sm ghost',
                            onclick: () => save(type, roles.map((role, n) => (n === i - 1 ? roles[i] : n === i ? roles[i - 1] : role))),
                          },
                          t('chains.up'),
                        ),
                    h('button', { class: 'btn sm ghost', onclick: () => save(type, roles.filter((role) => role !== level.role)) }, t('chains.remove')),
                  ),
            ),
          ),
        ),
        adder,
      ],
    });
  }

  function draw() {
    clear(box).append(...data.requestTypes.map(chainCard));
  }
  draw();

  const road = (steps) => steps.map((step) => (step.role === 'substitute' ? t('chains.mate') : seat(step))).join(i18n.lang === 'ar' ? '، وبعده ' : ', then ');
  return h(
    'div',
    {},
    pageHead({ title: t('nav.approvalChains'), sub: t('chains.sub') }),
    h('div', { class: 'section-note' }, h('h2', {}, t('chains.employee')), h('p', {}, t('chains.employeeSub'))),
    box,
    h('div', { class: 'section-note' }, h('h2', {}, t('chains.managers')), h('p', {}, t('chains.managersSub'))),
    card({
      flush: true,
      body: table({
        columns: [
          { label: t('chains.whoAsks'), render: (row) => t(`chains.who.${row.who}`), strong: true },
          { label: t('chains.leave'), render: (row) => road(row.leave) },
          { label: t('chains.permit'), render: (row) => road(row.permission) },
        ],
        rows: data.managers,
      }),
    }),
    h('div', { class: 'section-note' }, h('h2', {}, t('chains.always'))),
    card({ body: h('ul', { class: 'rules' }, ['own', 'away', 'pcr', 'sub', 'hr'].map((key) => h('li', {}, t(`chains.rule.${key}`)))) }),
  );
}
