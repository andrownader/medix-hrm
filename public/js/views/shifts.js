import { api } from '../api.js';
import i18n from '../i18n.js';
import { h, card, pageHead, input, field, toast } from '../ui.js';

const t = (key, fallback) => i18n.t(key, fallback);

/**
 * The shift times, edited by the owner himself. A shift's name, its start and
 * end, its grace and its break all live here. Changing them never rewrites a
 * day that was already recorded, and never touches a payslip already prepared:
 * those carry their own stored minutes and figures.
 */
export async function renderShifts(ctx) {
  const data = await api.shifts();
  const shifts = data.items || [];
  const canManage = (ctx.user.permissions || []).includes('shifts.manage');

  const cards = shifts.map((shift) => {
    const nameAr = input({ value: shift.nameAr, placeholder: t('shifts.nameAr') });
    const nameEn = input({ value: shift.nameEn, placeholder: t('shifts.nameEn') });
    const start = input({ type: 'time', value: shift.startTime });
    const end = input({ type: 'time', value: shift.endTime });
    const grace = input({ type: 'number', min: 0, max: 120, step: '1', value: shift.graceMinutes });
    const brk = input({ type: 'number', min: 0, max: 180, step: '1', value: shift.breakMinutes });

    const save = h(
      'button',
      {
        class: 'btn primary sm',
        disabled: !canManage,
        onclick: async () => {
          try {
            await api.updateShift(shift.id, {
              name_ar: nameAr.value.trim(),
              name_en: nameEn.value.trim() || nameAr.value.trim(),
              start_time: start.value,
              end_time: end.value,
              grace_minutes: Number(grace.value || 0),
              break_minutes: Number(brk.value || 0),
            });
            toast(t('common.saved'), 'success', 2000);
            ctx.refresh();
          } catch (error) {
            toast(error.message, 'error', 5000);
          }
        },
      },
      t('common.save'),
    );

    return card({
      title: i18n.pick(shift, 'name'),
      sub: `${shift.code} · ${i18n.fmtNumber(shift.employeeCount)} ${t('shifts.employees')}`,
      body: h(
        'div',
        { class: 'grid', style: { gap: '12px' } },
        h(
          'div',
          { class: 'grid cols-2', style: { gap: '12px' } },
          field(t('shifts.nameAr'), nameAr),
          field(t('shifts.nameEn'), nameEn),
        ),
        h(
          'div',
          { class: 'grid', style: { gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))', gap: '12px' } },
          field(t('shifts.start'), start),
          field(t('shifts.end'), end),
          field(t('shifts.grace'), grace, t('shifts.graceHint')),
          field(t('shifts.break'), brk, t('shifts.breakHint')),
        ),
        // Shown, not chosen, here: the departments page is where he is named.
        h(
          'div',
          { class: 'kv' },
          h('span', { class: 'k' }, t('dept.chemistManager')),
          h('span', { class: 'v' }, shift.manager ? i18n.pick(shift.manager, 'name') : t('dept.noManager'), ' ', h('a', { class: 'link', href: '#/departments' }, t('shifts.managerWhere'))),
        ),
        h('div', { class: 'btn-row', style: { justifyContent: 'flex-end' } }, save),
      ),
    });
  });

  return h(
    'div',
    {},
    pageHead({ title: t('shifts.title'), sub: t('shifts.sub') }),
    h('div', { class: 'hint', style: { marginBlockEnd: '14px' } }, t('shifts.note')),
    h('div', { class: 'grid', style: { gap: '14px' } }, cards.length ? cards : h('div', { class: 'hint' }, t('shifts.empty'))),
  );
}
