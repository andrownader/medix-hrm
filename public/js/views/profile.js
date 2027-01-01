import { api } from '../api.js';
import i18n from '../i18n.js';
import { h, card, pageHead, avatar, statusBadge, table, emptyState, field, input, toast } from '../ui.js';

import { freeDaysText } from './free-leave.js';
import { weeklyOffText } from './weekly-off.js';

const t = (key, fallback) => i18n.t(key, fallback);

export async function renderProfile(ctx) {
  if (!ctx.user.employeeId) {
    return h(
      'div',
      {},
      pageHead({ title: t('nav.profile') }),
      card({ title: t('noEmployee.title'), body: h('p', { class: 'muted' }, t('noEmployee.body')) }),
    );
  }
  const data = await api.employee(ctx.user.employeeId);
  const employee = data.employee;
  const outside = employee.isRepresentative;

  const currentPassword = input({ type: 'password' });
  const newPassword = input({ type: 'password' });

  const passwordCard = card({
    title: i18n.lang === 'ar' ? 'تغيير كلمة المرور' : 'Change password',
    body: [
      field(i18n.lang === 'ar' ? 'كلمة المرور الحالية' : 'Current password', currentPassword),
      field(i18n.lang === 'ar' ? 'كلمة المرور الجديدة' : 'New password', newPassword),
      h(
        'button',
        {
          class: 'btn primary',
          onclick: async () => {
            try {
              await api.post('/api/auth/change-password', {
                currentPassword: currentPassword.value,
                newPassword: newPassword.value,
              });
              toast(t('common.saved'), 'success');
              currentPassword.value = '';
              newPassword.value = '';
            } catch (error) {
              toast(error.message, 'error');
            }
          },
        },
        t('common.save'),
      ),
    ],
  });

  return h(
    'div',
    {},
    pageHead({ title: t('nav.profile'), sub: i18n.pick(employee, 'jobTitle') }),
    h(
      'div',
      { class: 'card card-pad', style: { display: 'flex', gap: '16px', alignItems: 'center', flexWrap: 'wrap' } },
      avatar(i18n.pick(employee, 'name'), 'lg'),
      h(
        'div',
        { style: { flex: '1', minWidth: '200px' } },
        h('h2', {}, i18n.pick(employee, 'name')),
        h('div', { class: 'muted' }, `${employee.code} · ${i18n.pick(employee, 'department')} · ${i18n.pick(employee, 'branch')}`),
        h('div', { class: 'chip-row', style: { marginBlockStart: '8px' } }, h('span', { class: 'chip' }, statusBadge(employee.employmentStatus))),
      ),
    ),
    h(
      'div',
      { class: 'grid split-2-1', style: { marginBlockStart: '16px' } },
      card({
        title: t('emp.personal'),
        body: h(
          'div',
          { class: 'kv' },
          [
            [t('common.email'), employee.email || '—'],
            [t('emp.loginName', 'اسم الدخول'), data.account?.login || '—'],
            [t('emp.code', 'كود الموظف'), employee.code || '—'],
            [t('common.phone'), employee.phone || '—'],
            [t('emp.hireDate'), i18n.fmtDate(employee.hireDate)],
            !outside && [t('common.shift'), employee.shifts.map((shift) => i18n.pick(shift, 'name')).join(' · ') || i18n.pick(employee, 'shift') || '—'],
            [t('emp.manager'), i18n.pick(employee, 'manager') || '—'],
            !outside && [t('weeklyOff.title'), weeklyOffText(employee.weeklyOffDays)],
            !outside && [t('freeLeave.title'), freeDaysText(employee.freeLeave.days, employee.freeLeave.period)],
            [t('common.department'), i18n.pick(employee, 'department')],
            [t('common.branch'), i18n.pick(employee, 'branch')],
          ].filter(Boolean).flatMap(([key, value]) => [h('span', { class: 'k' }, key), h('span', { class: 'v' }, value)]),
        ),
      }),
      passwordCard,
    ),
    outside ? null : h(
      'div',
      { style: { marginBlockStart: '16px' } },
      card({
        title: t('emp.balances'),
        body: data.balances.length
          ? data.balances.map((b) =>
              h(
                'div',
                { class: 'bar-row' },
                h(
                'span',
                { class: 'bar-label' },
                i18n.pick(b, 'shift') ? `${i18n.pick(b, 'name')} · ${i18n.pick(b, 'shift')}` : i18n.pick(b, 'name'),
              ),
                h(
                  'span',
                  { class: 'bar-value num' },
                  `${i18n.fmtNumber(Number(b.entitled_days) - Number(b.used_days))} / ${i18n.fmtNumber(b.entitled_days)}`,
                ),
                h(
                  'div',
                  { class: 'bar-track' },
                  h('div', {
                    class: 'bar-fill',
                    style: { width: `${Math.min(100, (Number(b.used_days) / Math.max(1, Number(b.entitled_days))) * 100)}%` },
                  }),
                ),
              ),
            )
          : emptyState(t('common.noData'), ''),
      }),
    ),
  );
}
