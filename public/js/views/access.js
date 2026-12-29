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
  { key: 'attendance', nameAr: 'الحضور', nameEn: 'Attendance' },
  { key: 'leaves', nameAr: 'الإجازات', nameEn: 'Leaves' },
  { key: 'permissions', nameAr: 'الأذونات', nameEn: 'Permissions' },
  { key: 'reports', nameAr: 'التقارير', nameEn: 'Reports' },
  { key: 'payroll', nameAr: 'الرواتب', nameEn: 'Payroll' },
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
  const ownerRole = roles.find((role) => role.key === 'super_admin');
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
            t('perm.hint', 'الشيخ هنا هو اللي بيقرر مين يشوف إيه. صاحب العمل دايمًا معاه كل حاجة.')),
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
          ownerRole
            ? h(
                'div',
                { class: 'hint', style: { marginBlockStart: '10px' } },
                t('perm.ownerLocked', 'صلاحيات صاحب العمل ثابتة ومش بتتغير من هنا.'),
              )
            : null,
        ),
      ),
    );
  }

  draw();
  return h(
    'div',
    {},
    pageHead({
      title: t('nav.permissions', 'الصلاحيات'),
      sub: t('perm.sub', 'مين يقدر يعمل إيه في النظام، لكل دور على حدة'),
    }),
    body,
  );
}

/* --------------------------- approval chains ---------------------------- */

export async function renderApprovalChains() {
  const data = await api.get('/api/approval-policies');
  const roles = data.roles || [];
  const state = new Map(
    (data.requestTypes || []).map((type) => [type.key, type.levels.map((level) => level.role)]),
  );
  const body = h('div', {});
  // A chain the install shipped may not end with the owner's step yet. The
  // screen says so, and the first save from here adds it.
  const endsWithOwner = new Map((data.requestTypes || []).map((type) => [type.key, type.endsWithOwner]));

  const roleOptions = () =>
    roles.map((role) => ({ value: role.key, label: roleLabel(role) }));

  function draw() {
    const types = data.requestTypes || [];
    clear(body).append(
      h(
        'div',
        { class: 'grid', style: { gap: '14px' } },
        ...types.map((type) => {
          const chain = state.get(type.key);
          const preOwner = chain.filter((role) => role !== 'owner');
          const rows = preOwner.map((role, index) =>
            h(
              'div',
              { style: { display: 'flex', alignItems: 'center', gap: '8px', marginBlockEnd: '8px' } },
              h('span', { class: 'bar-label', style: { width: '18px' } }, `${index + 1}.`),
              h('div', { style: { flex: '0 1 320px', minWidth: '180px' } }, select({
                value: role,
                options: roleOptions().filter((option) => option.value !== 'owner'),
                onChange: (value) => {
                  const next = state.get(type.key).filter((r) => r !== 'owner');
                  next[index] = value;
                  state.set(type.key, [...next, 'owner']);
                  draw();
                },
              })),
              h(
                'button',
                {
                  class: 'btn ghost sm',
                  title: t('common.delete', 'حذف'),
                  onclick: () => {
                    const next = state.get(type.key).filter((r) => r !== 'owner');
                    next.splice(index, 1);
                    state.set(type.key, [...next, 'owner']);
                    draw();
                  },
                },
                '✕',
              ),
              h(
                'button',
                {
                  class: 'btn ghost sm',
                  title: t('perm.moveUp', 'اطلع لفوق'),
                  disabled: index === 0,
                  onclick: () => {
                    const next = state.get(type.key).filter((r) => r !== 'owner');
                    [next[index - 1], next[index]] = [next[index], next[index - 1]];
                    state.set(type.key, [...next, 'owner']);
                    draw();
                  },
                },
                '↑',
              ),
            ),
          );

          return card({
            title: i18n.lang === 'ar' ? type.nameAr : type.nameEn,
            sub: type.isCustom
              ? t('perm.custom', 'سلسلة مخصصة')
              : t('perm.default', 'السلسلة الافتراضية'),
            actions: h(
              'button',
              {
                class: 'btn ghost sm',
                onclick: () => {
                  const next = state.get(type.key).filter((r) => r !== 'owner');
                  state.set(type.key, [...next, 'hr_manager', 'owner']);
                  draw();
                },
              },
              t('perm.addStep', '+ خطوة'),
            ),
            body: h(
              'div',
              {},
              ...rows,
              // The fixed last step: shown, never editable, never removable.
              endsWithOwner.get(type.key)
                ? h(
                    'div',
                    {
                      style: { display: 'flex', alignItems: 'center', gap: '8px', marginBlockStart: '6px' },
                    },
                    h('span', { class: 'bar-label' }, `${preOwner.length + 1}.`),
                    h(
                      'span',
                      { class: 'pill', title: t('perm.ownerFixed', 'صاحب العمل هو المعتمد الأخير دايمًا') },
                      `${t('perm.owner', 'صاحب العمل')} · ${t('perm.fixed', 'ثابت')}`,
                    ),
                    h('span', { class: 'hint' }, t('perm.ownerNote', 'المعتمد الأخير، مش بيتشال ولا بيتحرك')),
                  )
                : type.key === 'permission'
                  ? h(
                      'div',
                      { class: 'hint', style: { marginBlockStart: '6px' } },
                      t('perm.permissionNoOwner', 'الأذونات بيقررها مدير الشفت لوحده، من غير خطوة صاحب العمل.'),
                    )
                  : h(
                      'div',
                      { class: 'hint', style: { marginBlockStart: '6px' } },
                      t('perm.ownerMissing', 'السلسلة الحالية من غير خطوة صاحب العمل. أول ما تحفظ من هنا، خطوة صاحب العمل بتتضاف في الآخر ومش بتتشال تاني.'),
                    ),
              h(
                'div',
                { style: { marginBlockStart: '12px' } },
                h(
                  'button',
                  {
                    class: 'btn primary sm',
                    onclick: async () => {
                      try {
                        const result = await api.put(`/api/approval-policies/${type.key}`, {
                          levels: state.get(type.key).map((role) => ({ role })),
                        });
                        state.set(type.key, result.levels.map((level) => level.role));
                        endsWithOwner.set(type.key, result.levels[result.levels.length - 1]?.role === 'owner');
                        toast(t('perm.chainSaved', 'السلسلة اتحفظت'), 'success');
                        draw();
                      } catch (error) {
                        toast(error.message, 'error');
                      }
                    },
                  },
                  t('common.save', 'حفظ'),
                ),
              ),
            ),
          });
        }),
      ),
    );
  }

  draw();
  return h(
    'div',
    {},
    pageHead({
      title: t('nav.approvalChains', 'سلاسل الموافقات'),
      sub: t('perm.chainSub', 'مين يوافق على إيه، وبأي ترتيب. صاحب العمل هو المعتمد الأخير دايمًا'),
    }),
    body,
  );
}
