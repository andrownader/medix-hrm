/**
 * Deductions a manager asks for and the owner decides, and the ones finance makes itself,
 * which count at once and which finance can take back until the month is approved.
 *
 * The manager asks for «شفت» or «نص شفت» and never reads its price, before or after.
 * HR reads who, what kind and why. The amounts are on the screen only for whoever the
 * server sends them to: the owner, the system manager and finance.
 */
import { api } from '../api.js';
import i18n from '../i18n.js';
import { h, card, pageHead, table, field, input, select, textarea, toast, toneBadge, emptyState, employeePicker, statusBadge, modal, confirmDialog } from '../ui.js';

const t = (key, fallback) => i18n.t(key, fallback);
const KIND_WORDS = { shift: 'ded.shift', half_shift: 'ded.half', fixed: 'ded.fixed' };

// The month on the screen, kept while the site is open: a decision reloads the list
// and must not throw the person back to this month.
let shown = null;

/** The last twelve months and the next one, newest first. */
function monthOptions() {
  const now = new Date();
  return Array.from({ length: 13 }, (_, index) => {
    const date = new Date(now.getFullYear(), now.getMonth() + 1 - index, 1);
    const value = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
    return { value, label: new Intl.DateTimeFormat(i18n.lang === 'ar' ? 'ar-EG-u-nu-latn' : 'en-GB', { month: 'long', year: 'numeric' }).format(date) };
  });
}

function requestForm(ctx, { people, penalties, months, value, direct }) {
  const byId = new Map(people.map((person) => [String(person.id), person]));
  const picker = employeePicker({
    options: [
      { value: '', label: t('ded.pickEmployee') },
      ...people.map((person) => ({ value: String(person.id), label: `${person.code} · ${i18n.pick(person, 'name')}` })),
    ],
    value: '',
    searchPlaceholder: t('common.searchEmployee', 'ابحث بالاسم أو الكود'),
  });
  const penalty = select({
    options: [{ value: '', label: t('ded.noPenalty') }, ...penalties.map((item) => ({ value: String(item.id), label: i18n.pick(item, 'name') }))],
    value: '',
  });
  const kind = select({ options: Object.entries(KIND_WORDS).map(([key, word]) => ({ value: key, label: t(word) })), value: 'shift' });
  const amount = input({ type: 'number', min: 1, step: '1', inputmode: 'decimal' });
  const month = select({ options: months, value });
  const reason = input({ placeholder: t('ded.reasonPlaceholder') });
  const amountField = field(t('ded.amount'), amount, t('ded.kindFixedHint'));
  const kindField = field(t('ded.pickKind'), kind, t(direct ? 'ded.directShiftHint' : 'ded.shiftHint'));
  const shiftBox = h('div', {});
  let shift = null;

  const chosen = () => penalties.find((item) => String(item.id) === penalty.value);
  function paint() {
    const fixed = kind.value === 'fixed';
    kind.disabled = Boolean(chosen());
    kindField.querySelector('.hint').hidden = fixed;
    amountField.hidden = !fixed;
    amount.disabled = Boolean(chosen()?.amount);
    // Somebody with several shifts: each has its own price, so the shift is chosen.
    const shifts = byId.get(picker.value())?.shifts || [];
    shift = !fixed && shifts.length > 1 ? select({ options: shifts.map((item) => ({ value: String(item.id), label: i18n.pick(item, 'name') })), value: String(shifts[0].id) }) : null;
    shiftBox.replaceChildren(...(shift ? [field(t('ded.whichShift'), shift)] : []));
  }
  penalty.addEventListener('change', () => {
    const item = chosen();
    if (item) {
      kind.value = item.kind;
      amount.value = item.amount ? String(item.amount) : '';
      if (!reason.value) reason.value = item.nameAr;
    }
    paint();
  });
  kind.addEventListener('change', paint);
  picker.select.addEventListener('change', paint);
  picker.search.addEventListener('input', paint);
  paint();

  const submit = h(
    'button',
    {
      class: 'btn primary',
      type: 'button',
      onclick: async () => {
        const problem = !picker.value() ? 'ded.needEmployee' : reason.value.trim().length < 5 ? 'ded.needReason' : null;
        if (problem) {
          toast(t(problem), 'error', 5000);
          (problem === 'ded.needEmployee' ? picker.select : reason).focus();
          return;
        }
        const [year, monthNumber] = month.value.split('-').map(Number);
        // This one waits for nobody, so it is asked about once.
        if (direct) {
          const person = i18n.pick(byId.get(picker.value()), 'name');
          const what = kind.value === 'fixed' && amount.value ? `${i18n.fmtNumber(amount.value, Number.isInteger(Number(amount.value)) ? 0 : 2)} ${t('common.egp')}` : t(KIND_WORDS[kind.value]);
          const sure = await confirmDialog({
            title: t('ded.directAsk'),
            text: `${person} · ${what}. ${t('ded.directAskText').replace('{month}', months.find((item) => item.value === month.value)?.label || '')}`,
            confirmLabel: t('ded.directSend'),
            cancelLabel: t('common.back'),
          });
          if (!sure) return;
        }
        submit.disabled = true;
        try {
          await (direct ? (payload) => api.post('/api/deductions/direct', payload) : api.createDeduction)({
            penalty_id: penalty.value ? Number(penalty.value) : undefined,
            employee_id: Number(picker.value()),
            kind: kind.value,
            shift_id: shift ? Number(shift.value) : undefined,
            amount: kind.value === 'fixed' && amount.value ? Number(amount.value) : undefined,
            reason_ar: reason.value.trim(),
            year,
            month: monthNumber,
          });
          toast(t(direct ? 'ded.directDone' : 'ded.sentOk'), 'success');
          shown = month.value;
          ctx.refresh();
        } catch (error) {
          toast(error.message || t('err.generic'), 'error', 5000);
          submit.disabled = false;
        }
      },
    },
    t(direct ? 'ded.directSend' : 'ded.send'),
  );

  return card({
    title: t(direct ? 'ded.directTitle' : 'ded.newTitle'),
    sub: t(direct ? 'ded.directSub' : 'ded.newSub'),
    body: [
      h('div', { class: 'field-row' }, field(t('ded.employee'), picker.wrap), field(t('ded.penalty'), penalty)),
      h('div', { class: 'field-row' }, kindField, field(t('ded.monthOf'), month)),
      amountField,
      shiftBox,
      field(t('ded.reason'), reason),
      h('div', { class: 'btn-row' }, submit),
    ],
  });
}

function decisionButtons(ctx, row) {
  const act = async (work, done) => {
    try {
      await work();
      toast(t(done), 'success');
      ctx.refresh();
    } catch (error) {
      toast(error.message || t('err.generic'), 'error', 5000);
    }
  };
  const approve = async () => {
    const what = `${i18n.pick(row, 'name')} · ${t(KIND_WORDS[row.kind])}${row.amount ? ` · ${i18n.fmtNumber(row.amount)} ${t('common.egp')}` : ''}. ${t('ded.approveText')}`;
    const ok = await confirmDialog({ title: t('ded.approveAsk'), text: what, confirmLabel: t('common.approve'), cancelLabel: t('common.back') });
    if (ok) await act(() => api.approveDeduction(row.id), 'ded.approved');
  };
  const reject = () => {
    const note = textarea({ rows: 3 });
    const dialog = modal({
      title: t('ded.rejectAsk'),
      sub: `${i18n.pick(row, 'name')} · ${row.reasonAr}`,
      content: field(t('ded.rejectWhy'), note),
      footer: [
        h('button', { class: 'btn ghost', type: 'button', onclick: () => dialog.close() }, t('common.back')),
        h('button', {
          class: 'btn danger', type: 'button',
          onclick: () => {
            if (!note.value.trim()) {
              toast(t('ded.needNote'), 'error', 5000);
              note.focus();
              return;
            }
            dialog.close();
            act(() => api.rejectDeduction(row.id, note.value.trim()), 'ded.rejected');
          },
        }, t('common.reject', 'رفض')),
      ],
    });
  };
  return h(
    'div',
    { class: 'btn-row' },
    h('button', { class: 'btn sm primary', type: 'button', onclick: approve }, t('common.approve')),
    h('button', { class: 'btn sm ghost', type: 'button', onclick: reject }, t('common.reject', 'رفض')),
  );
}

/** Finance takes its own back, with the reason the employee and the owner will read. */
function takeBack(ctx, row) {
  const reason = textarea({ rows: 3 });
  const dialog = modal({
    title: t('ded.takeBackTitle'),
    sub: `${i18n.pick(row, 'name')} · ${row.reasonAr}`,
    content: field(t('ded.takeBackWhy'), reason),
    footer: [
      h('button', { class: 'btn ghost', type: 'button', onclick: () => dialog.close() }, t('common.back')),
      h('button', {
        class: 'btn danger', type: 'button',
        onclick: async () => {
          if (reason.value.trim().length < 3) {
            toast(t('ded.needBackWhy'), 'error', 5000);
            reason.focus();
            return;
          }
          try {
            await api.post(`/api/deductions/${row.id}/take-back`, { reason: reason.value.trim() });
            dialog.close();
            toast(t('ded.takenBackOk'), 'success');
            ctx.refresh();
          } catch (error) {
            toast(error.message || t('err.generic'), 'error', 5000);
          }
        },
      }, t('ded.takeBack')),
    ],
  });
  reason.focus();
}

export async function renderDeductions(ctx) {
  const months = monthOptions();
  const value = months.some((item) => item.value === shown) ? shown : months[1].value;
  const [year, month] = value.split('-').map(Number);
  const [data, penalties] = await Promise.all([
    api.deductions(year, month),
    api.penalties().then((answer) => answer.items || []).catch(() => []),
  ]);
  const onlyTold = !data.canRequest && !data.canApprove && !data.showsMoney;
  const waiting = data.items.filter((row) => row.canDecide);

  const banner = waiting.length
    ? h(
        'div',
        { class: 'card card-pad turn-note mine', role: 'status' },
        h('div', {}, h('b', {}, `${t('ded.waiting')}: ${i18n.fmtNumber(waiting.length)}`), h('span', { class: 'hint' }, t('ded.waitingHint'))),
      )
    : null;

  const list = card({
    title: t('ded.title'),
    flush: true,
    actions: select({
      options: months,
      value,
      'aria-label': t('ded.month'),
      style: { width: 'auto', minWidth: '170px' },
      onChange: (next) => {
        shown = next;
        ctx.refresh();
      },
    }),
    body: table({
      columns: [
        { label: t('common.employee'), strong: true, render: (row) => `${row.employeeCode} · ${i18n.pick(row, 'name')}` },
        {
          label: t('ded.pickKind'),
          render: (row) => h('div', {}, t(KIND_WORDS[row.kind]), row.shiftAr ? h('div', { class: 'hint' }, i18n.pick(row, 'shift')) : null),
        },
        // Whoever may not see a price has no column for it; the amount a manager
        // typed himself is his own words and stays on his row.
        ...(data.showsMoney || data.items.some((row) => row.amount != null)
          ? [{ label: t('ded.amount'), align: 'end', render: (row) => (row.amount == null ? '—' : i18n.fmtNumber(row.amount, Number.isInteger(row.amount) ? 0 : 2)) }]
          : []),
        { label: t('ded.reason'), render: (row) => row.reasonAr },
        {
          label: t('ded.requestedBy'),
          render: (row) =>
            h('div', {}, i18n.pick(row, 'requestedBy') || '—',
              row.direct ? h('div', {}, toneBadge(t('ded.directBy').replace('{role}', t(`seat.${row.directBy}`)), 'blue')) : null),
        },
        { label: t('common.status'), render: (row) => (row.takenBack ? toneBadge(t('ded.takenBack'), 'gray') : statusBadge(row.status)) },
        {
          label: t('ded.decision'),
          render: (row) =>
            row.canDecide
              ? decisionButtons(ctx, row)
              : row.canTakeBack
                ? h('button', { class: 'btn sm ghost', type: 'button', onclick: () => takeBack(ctx, row) }, t('ded.takeBack'))
              : row.status === 'pending' || (row.direct && !row.takenBack)
                ? '—'
                : h('div', {}, i18n.pick(row, 'decidedBy') || '—',
                    h('div', { class: 'hint' }, [i18n.fmtDate(row.decidedAt), row.standIn && t('ded.standIn'), row.decisionNote].filter(Boolean).join(' · '))),
        },
      ],
      rows: data.items,
      empty: emptyState(t(data.canRequest && !data.canApprove ? 'ded.emptyMine' : 'ded.emptyAll'), t('ded.emptyHint')),
      search: t('common.searchByName'),
    }),
  });

  const holdsRequest = (ctx.user?.permissions || []).includes('deductions.request');
  const form = data.canRequest
    ? requestForm(ctx, { people: data.people, penalties, months, value, direct: data.direct })
    : holdsRequest && !data.canApprove
      ? emptyState(t('ded.noTeam'), '', 'users')
      : null;

  return h(
    'div',
    {},
    pageHead({ title: t('ded.title'), sub: t(data.direct ? 'ded.subDirect' : onlyTold ? 'ded.subHr' : 'ded.subNew') }),
    banner,
    form,
    h('div', { style: { marginBlockStart: form ? '16px' : '0' } }, list),
  );
}
