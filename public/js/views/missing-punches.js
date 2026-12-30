import { api } from '../api.js';
import i18n from '../i18n.js';
import { h, card, icon, pageHead, table, emptyState, field, input, textarea, modal, toast, statusBadge } from '../ui.js';
import { openAddDay } from './attendance.js';

const t = (key, fallback) => i18n.t(key, fallback);

/**
 * Days that cannot be paid as they stand: a check-in with no check-out, or a
 * day with neither. The admin either writes the missing time or cancels the day.
 */
export async function renderMissingPunches(ctx) {
  const now = new Date();
  const monthStart = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-01`;
  const today = now.toISOString().slice(0, 10);
  const state = { from: monthStart, to: today };
  const container = h('div', {});

  function timeValue(iso) {
    if (!iso) return '';
    const date = new Date(iso);
    return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
  }

  function openFix(row) {
    const inInput = input({ type: 'time', value: timeValue(row.checkInAt) });
    const outInput = input({ type: 'time', value: timeValue(row.checkOutAt) });
    const reason = textarea({ placeholder: t('att.reasonRequired') });
    const dialog = modal({
      title: t('att.fixTitle'),
      sub: `${i18n.pick(row, 'name')} · ${i18n.fmtDate(row.workDate)}`,
      content: [
        h('div', { class: 'hint' }, row.missing === 'in' ? t('att.missingIn') : t('att.missingOut')),
        h('div', { class: 'field-row' }, field(t('att.checkInTime'), inInput), field(t('att.checkOutTime'), outInput)),
        field(t('common.reason'), reason, t('att.correctSub')),
      ],
      footer: [
        h('button', { class: 'btn ghost', onclick: () => dialog.close() }, t('common.cancel')),
        h(
          'button',
          {
            class: 'btn primary',
            onclick: async () => {
              if (reason.value.trim().length < 5) {
                toast(t('att.reasonRequired'), 'error');
                return;
              }
              try {
                await api.correctAttendance(row.id, {
                  check_in_time: inInput.value || null,
                  check_out_time: outInput.value || null,
                  reason: reason.value.trim(),
                });
                toast(t('att.corrected'), 'success');
                dialog.close();
                load();
              } catch (error) {
                toast(error.message, 'error', 5000);
              }
            },
          },
          t('common.save'),
        ),
      ],
    });
  }

  function openCancel(row) {
    const reason = textarea({ placeholder: t('att.cancelWhy') });
    const dialog = modal({
      title: t('att.cancelDay'),
      sub: `${i18n.pick(row, 'name')} · ${i18n.fmtDate(row.workDate)}`,
      content: [h('div', { class: 'hint' }, t('att.cancelHint')), field(t('common.reason'), reason)],
      footer: [
        h('button', { class: 'btn ghost', onclick: () => dialog.close() }, t('common.cancel')),
        h(
          'button',
          {
            class: 'btn primary',
            onclick: async () => {
              if (reason.value.trim().length < 5) {
                toast(t('att.reasonRequired'), 'error');
                return;
              }
              try {
                await api.cancelAttendanceDay(row.id, reason.value.trim());
                toast(t('att.cancelled'), 'success');
                dialog.close();
                load();
              } catch (error) {
                toast(error.message, 'error', 5000);
              }
            },
          },
          t('att.cancelDay'),
        ),
      ],
    });
  }

  async function load() {
    let rows;
    try {
      rows = (await api.missingPunches({ from: state.from, to: state.to })).items || [];
    } catch (error) {
      container.replaceChildren(card({ title: t('att.missingTitle'), body: emptyState(t('err.generic'), error.message, 'alert') }));
      return;
    }
    container.replaceChildren(
      card({
        title: t('att.missingTitle'),
        sub: `${i18n.fmtNumber(rows.length)} ${t('att.missingCount')}`,
        flush: true,
        body: table({
          columns: [
            { label: t('common.employee'), render: (row) => `${row.employeeCode} · ${i18n.pick(row, 'name')}` },
            { label: t('common.department'), render: (row) => i18n.pick(row, 'department') },
            { label: t('att.date'), render: (row) => i18n.fmtDate(row.workDate) },
            { label: t('att.missingWhat'), render: (row) => (row.missing === 'in' ? t('att.missingIn') : t('att.missingOut')) },
            { label: t('common.status'), render: (row) => statusBadge(row.status) },
            {
              label: '',
              render: (row) =>
                h(
                  'div',
                  { class: 'btn-row' },
                  h('button', { class: 'btn soft sm', onclick: () => openFix(row) }, t('att.fixTitle')),
                  h('button', { class: 'btn ghost sm', onclick: () => openCancel(row) }, t('att.cancelDay')),
                ),
            },
          ],
          rows,
          empty: emptyState(t('att.missingNone'), t('att.missingNoneHint'), 'checkCircle'),
        }),
      }),
    );
  }

  const fromInput = input({
    type: 'date',
    value: state.from,
    onchange: (event) => {
      state.from = event.target.value;
      load();
    },
  });
  const toInput = input({
    type: 'date',
    value: state.to,
    onchange: (event) => {
      state.to = event.target.value;
      load();
    },
  });

  await load();

  return h(
    'div',
    {},
    pageHead({
      title: t('att.missingTitle'),
      sub: t('att.missingSub'),
      actions: h('button', { class: 'btn primary sm', onclick: () => openAddDay(ctx, load) }, icon('plus'), t('dayAdd.open')),
    }),
    h('div', { class: 'toolbar', style: { marginBlockEnd: '14px' } }, fromInput, toInput),
    container,
  );
}
