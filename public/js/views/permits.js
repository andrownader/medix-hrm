import { api } from '../api.js';
import i18n from '../i18n.js';
import { h, card, pageHead, table, statusBadge, field, input, select, textarea, toast, emptyState, clear, employeePicker, modal } from '../ui.js';
import { can } from '../app.js';
import { ownRequest, stepsButton, turnText } from '../request-steps.js';

const t = (key, fallback) => i18n.t(key, fallback);

/**
 * الأذونات — permits.
 *
 * An employee asks here for himself, and his direct manager approves. HR and the
 * system manager also write a permit down for somebody else, already agreed or to
 * be approved, and put one right: its kind, day, times or status, with the reason.
 * Either way the lateness of the day follows.
 */

const KINDS = [
  { key: 'late_arrival', nameAr: 'تأخير صباحي', nameEn: 'Late arrival' },
  { key: 'early_departure', nameAr: 'انصراف مبكر', nameEn: 'Early departure' },
  { key: 'hourly', nameAr: 'إذن ساعات', nameEn: 'Hours' },
  { key: 'work_from_home', nameAr: 'عمل من البيت', nameEn: 'Work from home' },
  { key: 'business_mission', nameAr: 'مهمة عمل', nameEn: 'Business mission' },
  { key: 'external_work', nameAr: 'عمل خارجي', nameEn: 'External work' },
];
/** Part of a day: with no time written they would cover nothing. */
const TIMED = ['late_arrival', 'early_departure', 'hourly'];

export const kindLabel = (key) => i18n.pick(KINDS.find((kind) => kind.key === key) || {}, 'name') || key;

/** How long a permit is: its hours of the day, its minutes, or neither. */
export function windowText(permit) {
  const times = permit.startTime && permit.endTime ? `${permit.startTime}–${permit.endTime}` : '';
  const minutes = permit.minutes ? `${i18n.fmtNumber(permit.minutes)} ${t('common.minutes')}` : '';
  return [times, minutes].filter(Boolean).join(' · ') || '—';
}

const todayString = () =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());

const nameOf = (row) =>
  i18n.pick({ nameAr: `${row.first_name_ar} ${row.last_name_ar}`, nameEn: `${row.first_name_en} ${row.last_name_en}` }, 'name');

/**
 * The fields a permit is written with, for asking and for correcting. `values()`
 * answers what to send, or null after saying what is missing.
 */
function permitFields(permit, shifts) {
  const kind = select({ value: permit.kind, options: KINDS.map((item) => ({ value: item.key, label: i18n.pick(item, 'name') })) });
  const date = input({ type: 'date', value: permit.date });
  const shift = select({
    value: String(permit.shiftId || ''),
    options: shifts.map((item) => ({ value: String(item.id), label: `${i18n.pick(item, 'name')}${item.startTime ? ` · ${item.startTime}–${item.endTime}` : ''}` })),
  });
  const from = input({ type: 'time', value: permit.startTime || '' });
  const to = input({ type: 'time', value: permit.endTime || '' });
  const minutes = input({ type: 'number', min: 0, max: 1440, value: permit.minutes || '', placeholder: '30' });
  return {
    nodes: [
      h('div', { class: 'field-row' }, field(t('prm.kind'), kind), field(t('prm.date'), date)),
      field(t('prm.shift'), shift, t('prm.shiftHint')),
      h('div', { class: 'field-row' }, field(t('prm.from'), from), field(t('prm.to'), to)),
      field(t('prm.minutes'), minutes, t('prm.minutesHint')),
    ],
    values() {
      if (!date.value) {
        toast(t('prm.needDate'), 'error');
        return null;
      }
      if (TIMED.includes(kind.value) && !Number(minutes.value) && !(from.value && to.value)) {
        toast(t('permitFix.needTime'), 'error', 5000);
        return null;
      }
      return {
        kind: kind.value,
        request_date: date.value,
        shift_id: Number(shift.value) || null,
        start_time: from.value || null,
        end_time: to.value || null,
        minutes: Number(minutes.value) || null,
      };
    },
  };
}

export async function renderPermits(ctx) {
  const manages = can('permissions.manage');
  const ownId = ctx.user.employeeId || null;
  const people = manages ? (await api.employees({ pageSize: '500', status: 'active' }).catch(() => ({ items: [] }))).items || [] : [];
  let personId = ownId || people[0]?.id || null;

  const formBox = h('div', {});
  const listBox = h('div', {});
  const forOther = () => Number(personId) !== Number(ownId);

  async function shiftsOf(id) {
    if (Number(id) === Number(ownId)) return (await api.leaveShifts().catch(() => ({ items: [] }))).items || [];
    return (await api.employee(id).catch(() => null))?.employee?.shifts || [];
  }

  /* --------------------------------- ask --------------------------------- */
  async function drawForm() {
    if (!personId) return;
    const shifts = await shiftsOf(personId);
    const fields = permitFields({ kind: 'late_arrival', date: todayString(), shiftId: shifts[0]?.id }, shifts);
    const picker = manages
      ? employeePicker({
          value: String(personId),
          options: people.map((person) => ({ value: String(person.id), label: `${person.code} · ${i18n.pick(person, 'name')}` })),
          searchPlaceholder: t('common.searchEmployee', 'ابحث بالاسم أو الكود'),
          onChange: (value) => {
            personId = Number(value) || null;
            drawForm();
          },
        })
      : null;
    // Somebody else's permit is either agreed already or goes to his manager.
    const how = forOther()
      ? select({ value: 'approved', options: [{ value: 'approved', label: t('permitFix.agreed') }, { value: 'pending', label: t('permitFix.send') }] })
      : null;
    const reason = textarea({});
    const send = h(
      'button',
      {
        class: 'btn primary',
        onclick: async () => {
          const values = fields.values();
          if (!values) return;
          const settled = how?.value === 'approved';
          const why = reason.value.trim();
          if (settled && why.length < 5) {
            toast(t('permitFix.needWhy'), 'error', 5000);
            return;
          }
          try {
            await api.createPermit({ ...values, reason: why || null, ...(forOther() ? { employee_id: personId } : {}), ...(settled ? { status: 'approved' } : {}) });
            toast(t(settled ? 'permitFix.saved' : 'permitFix.sent'), 'success', 5000);
            await Promise.all([drawForm(), loadList()]);
          } catch (error) {
            toast(error.message, 'error', 5000);
          }
        },
      },
      t('prm.submit'),
    );
    clear(formBox).append(
      card({
        title: t('prm.new'),
        sub: t(forOther() ? 'permitFix.forOther' : 'permitFix.newSub'),
        body: [
          picker ? field(t('prm.employee'), picker.wrap, t('prm.employeeHint')) : null,
          ...fields.nodes,
          how ? field(t('permitFix.howTitle'), how) : null,
          field(t('common.reason'), reason),
          h('div', { class: 'btn-row' }, send),
        ],
      }),
    );
  }

  /* ------------------------------- correct ------------------------------- */
  async function openFix(row) {
    const fields = permitFields(
      { kind: row.kind, date: row.request_date, shiftId: row.shift_id, startTime: row.start_time, endTime: row.end_time, minutes: row.minutes },
      await shiftsOf(row.employee_id),
    );
    const status = select({
      value: row.status,
      options: [...(row.status === 'pending' ? ['pending'] : []), 'approved', 'rejected', 'cancelled'].map((key) => ({ value: key, label: t(`status.${key}`) })),
    });
    const why = textarea({ rows: 2 });
    const dialog = modal({
      title: t('permitFix.title'),
      sub: `${nameOf(row)} · ${i18n.fmtDate(row.request_date)}`,
      content: [...fields.nodes, field(t('common.status'), status), field(t('permitFix.why'), why, t('permitFix.whyHint'))],
      footer: [
        h('button', { class: 'btn ghost', onclick: () => dialog.close() }, t('common.cancel')),
        h(
          'button',
          {
            class: 'btn primary',
            onclick: async () => {
              const values = fields.values();
              if (!values) return;
              if (why.value.trim().length < 5) {
                toast(t('permitFix.needWhy'), 'error', 5000);
                return;
              }
              try {
                await api.patch(`/api/permission-requests/${row.id}`, { ...values, status: status.value, reason: why.value.trim() });
                toast(t('permitFix.done'), 'success', 5000);
                dialog.close();
                await loadList();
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

  /* --------------------------------- list -------------------------------- */
  // Four hours a month, and the number comes from the server so the screen can
  // never show a balance the server would refuse.
  const balanceChip = h('div', { class: 'chip' }, t('prm.balanceLoading'));
  function paintBalance(balance) {
    if (!balance) {
      balanceChip.hidden = true;
      return;
    }
    const hours = (value) => i18n.fmtNumber(Math.round((Number(value || 0) / 60) * 10) / 10);
    balanceChip.textContent = `${t('prm.balance')}: ${hours(balance.remainingMinutes)} / ${hours(balance.limitMinutes)} ${t('prm.hours')}`;
    balanceChip.className = `chip ${Number(balance.remainingMinutes) <= 0 ? 'danger' : ''}`.trim();
  }

  const ownRow = (row) =>
    ownRequest({
      title: `${kindLabel(row.kind)} · ${i18n.fmtDate(row.request_date)}`,
      details: [windowText({ startTime: row.start_time, endTime: row.end_time, minutes: row.minutes }), row.reason],
      status: row.status,
      turn: row.turn,
      approvalId: row.approval_request_id,
    });

  async function loadList() {
    const data = await api.permits();
    paintBalance(data.balance);
    const items = data.items || [];
    // Whose permit it is matters where there are several people's.
    const many = can(['leaves.view_all', 'leaves.view_department']);
    clear(listBox).append(
      card({
        title: t(many ? 'prm.all' : 'prm.mine'),
        sub: `${i18n.fmtNumber(items.length)} ${t('common.results')}`,
        flush: true,
        body: !many && items.length ? items.map(ownRow) : table({
          columns: [
            { label: t('common.employee'), render: nameOf },
            { label: t('prm.kind'), render: (row) => kindLabel(row.kind) },
            { label: t('prm.date'), render: (row) => i18n.fmtDate(row.request_date) },
            { label: t('prm.window'), render: (row) => windowText({ startTime: row.start_time, endTime: row.end_time, minutes: row.minutes }) },
            ...(manages ? [{ label: t('prm.raisedBy'), render: (row) => i18n.pick(row, 'raisedBy') || '—' }] : []),
            {
              label: t('common.status'),
              render: (row) => h('div', {}, statusBadge(row.status), row.turn ? h('div', { class: 'cell-sub' }, turnText(row.turn)) : null),
            },
            {
              label: t('common.actions'),
              render: (row) =>
                h(
                  'div',
                  { class: 'btn-row nowrap-row' },
                  stepsButton(row.approval_request_id),
                  manages && Number(row.employee_id) !== Number(ownId)
                    ? h('button', { class: 'btn sm ghost', onclick: () => openFix(row) }, t('permitFix.edit'))
                    : null,
                ),
            },
          ],
          rows: items,
          empty: emptyState(t('prm.none'), t('prm.noneHint'), 'check'),
          search: t('common.searchByName'),
        }),
      }),
    );
  }

  await Promise.all([drawForm(), loadList()]);

  return h(
    'div',
    {},
    pageHead({ title: t('nav.permits'), sub: t('permitFix.sub'), actions: balanceChip }),
    h('div', { class: 'grid' }, formBox, listBox),
  );
}
