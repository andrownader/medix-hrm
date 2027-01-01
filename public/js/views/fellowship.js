/**
 * صندوق الزمالة.
 *
 * Anybody asks the fund here, with a reason, an amount and photos of the paper, and
 * follows what he asked for. The holders of `fellowship.view_all` read every request, and
 * the accounts manager records the cash he handed over and prints the receipt. Signing is
 * on the approvals page, like every other request.
 */
import { api } from '../api.js';
import i18n from '../i18n.js';
import { can } from '../app.js';
import { photoField, photoStrip } from '../photo-field.js';
import { ownRequest, stepsButton } from '../request-steps.js';
import { card, confirmDialog, emptyState, field, h, input, modal, pageHead, select, statusBadge, table, textarea, toast, toneBadge } from '../ui.js';
import { egp, fill, printReceipt, todayText } from './loan-page.js';

const t = (key, fallback) => i18n.t(key, fallback);
const REASONS = ['marriage', 'engagement', 'newborn', 'death'];
const reasonText = (row) => t(`fund.reason.${row.reason}`);
/** What he gets, or what he asked for while nobody has answered. */
const sumOf = (row) => row.approvedAmount ?? row.amount;
const changed = (row) => row.approvedAmount != null && row.approvedAmount !== row.amount;
const receipt = (row) =>
  row.paidOn
    ? h('button', { class: 'btn sm ghost', type: 'button', onclick: () => printReceipt(`/api/fellowship/${row.id}/receipt.pdf`) }, t('loan.receipt'))
    : null;

function askForm(ctx) {
  const reason = select({ options: [{ value: '', label: t('fund.pickReason') }, ...REASONS.map((key) => ({ value: key, label: t(`fund.reason.${key}`) }))], value: '' });
  const amount = input({ type: 'number', min: 1, step: '0.01', inputmode: 'decimal' });
  const note = textarea({ rows: 2 });
  const photos = photoField({ max: 3 });
  const send = h(
    'button',
    {
      class: 'btn primary',
      type: 'button',
      onclick: async () => {
        const [problem, control] = !reason.value ? ['fund.needReason', reason] : !(Number(amount.value) > 0) ? ['fund.needAmount', amount] : [];
        if (problem) {
          toast(t(problem), 'error', 5000);
          control.focus();
          return;
        }
        send.disabled = true;
        try {
          // A photo may still be on its way to being small.
          await photos.ready?.();
          await api.post('/api/fellowship', { reason: reason.value, amount: Number(amount.value), note: note.value.trim() || null, photos: photos.value() });
          toast(t('fund.sent'), 'success');
          ctx.refresh();
        } catch (error) {
          toast(error.message || t('err.generic'), 'error', 5000);
          send.disabled = false;
        }
      },
    },
    t('fund.send'),
  );
  return card({
    title: t('fund.newTitle'),
    sub: t('fund.newSub'),
    body: [
      field(t('fund.reason'), reason),
      field(t('fund.amount'), amount),
      field(t('fund.note'), note),
      field(t('fund.photos'), photos.el),
      h('div', { class: 'btn-row' }, send),
    ],
  });
}

function myRow(ctx, row) {
  const cancel = row.canCancel
    ? h('button', {
        class: 'btn sm ghost', type: 'button',
        onclick: async () => {
          const sure = await confirmDialog({ title: t('fund.cancelAsk'), text: `${reasonText(row)} · ${egp(row.amount)}`, confirmLabel: t('fund.cancel'), cancelLabel: t('common.back'), danger: true });
          if (!sure) return;
          try {
            await api.post(`/api/fellowship/${row.id}/cancel`);
            toast(t('common.cancelled'), 'info');
            ctx.refresh();
          } catch (error) {
            toast(error.message || t('err.generic'), 'error', 5000);
          }
        },
      }, t('fund.cancel'))
    : null;
  return ownRequest({
    title: `${reasonText(row)} · ${egp(sumOf(row))}`,
    details: [
      i18n.fmtDate(String(row.requestedAt).slice(0, 10)),
      changed(row) && row.status === 'approved' ? fill('fund.youAsked', { amount: egp(row.amount) }) : null,
      row.paidOn ? fill('fund.paidOn', { date: i18n.fmtDate(row.paidOn) }) : row.status === 'approved' ? t('fund.toPay') : null,
      row.decisionNote ? fill('fund.refusedWhy', { reason: row.decisionNote }) : null,
      row.note,
      row.photos.length ? photoStrip(row.photos) : null,
    ],
    status: row.status,
    approvalId: row.approvalRequestId,
    actions: [receipt(row), cancel].filter(Boolean),
  });
}

/** «اتصرفت كاش»: on which day, and then the receipt to sign. */
function payDialog(ctx, row) {
  const date = input({ type: 'date', value: todayText(), max: todayText() });
  const save = h(
    'button',
    {
      class: 'btn primary',
      type: 'button',
      onclick: async () => {
        save.disabled = true;
        try {
          await api.post(`/api/fellowship/${row.id}/pay`, { paid_on: date.value });
          dialog.close();
          toast(t('fund.paySaved'), 'success', 5000);
          ctx.refresh();
        } catch (error) {
          toast(error.message || t('err.generic'), 'error', 5000);
          save.disabled = false;
        }
      },
    },
    t('fund.pay'),
  );
  const dialog = modal({
    title: fill('fund.payTitle', { amount: egp(sumOf(row)) }),
    sub: `${i18n.pick(row, 'name')} · ${reasonText(row)}`,
    content: field(t('fund.payDate'), date, t('fund.payHint')),
    footer: [h('button', { class: 'btn ghost', type: 'button', onclick: () => dialog.close() }, t('common.back')), save],
  });
}

function allCard(ctx, items) {
  return card({
    title: t('fund.all'),
    flush: true,
    body: table({
      columns: [
        { label: t('common.employee'), strong: true, render: (row) => `${row.employeeCode} · ${i18n.pick(row, 'name')}` },
        { label: t('fund.reason'), render: (row) => h('div', {}, reasonText(row), row.note ? h('div', { class: 'hint' }, row.note) : null) },
        {
          label: t('loan.sum'),
          align: 'end',
          render: (row) => h('div', {}, egp(sumOf(row)), changed(row) ? h('div', { class: 'hint' }, fill('fund.askedWas', { amount: egp(row.amount) })) : null),
        },
        {
          label: t('common.status'),
          render: (row) =>
            h('div', {},
              row.paidOn ? toneBadge(t('status.fund_paid'), 'green') : row.status === 'approved' ? toneBadge(t('fund.toPay'), 'blue') : statusBadge(row.status),
              row.paidOn ? h('div', { class: 'hint' }, [i18n.fmtDate(row.paidOn), i18n.pick(row, 'paidBy')].filter(Boolean).join(' · ')) : null,
              row.decisionNote ? h('div', { class: 'hint' }, row.decisionNote) : null),
        },
        {
          label: t('common.actions'),
          render: (row) =>
            h(
              'div',
              { class: 'btn-row nowrap-row' },
              row.canPay ? h('button', { class: 'btn sm primary', type: 'button', onclick: () => payDialog(ctx, row) }, t('fund.pay')) : null,
              receipt(row),
              row.approvalRequestId ? h('button', { class: 'btn sm ghost', type: 'button', onclick: () => ctx.navigate(`#/approvals/${row.approvalRequestId}`) }, t('common.view')) : null,
              stepsButton(row.approvalRequestId),
            ),
        },
      ],
      rows: items,
      empty: emptyState(t('fund.noneAll'), ''),
      search: t('common.searchByName'),
    }),
  });
}

export async function renderFellowship(ctx) {
  const [mine, all] = await Promise.all([api.get('/api/fellowship/mine'), can('fellowship.view_all') ? api.get('/api/fellowship') : null]);
  const toPay = (all?.items || []).filter((row) => row.canPay);
  return h(
    'div',
    {},
    pageHead({ title: t('fund.title'), sub: t('fund.sub') }),
    toPay.length
      ? h(
          'div',
          { class: 'card card-pad turn-note mine', role: 'status' },
          h('div', {}, h('b', {}, `${t('fund.waitingCash')}: ${i18n.fmtNumber(toPay.length)}`), h('span', { class: 'hint' }, t('fund.waitingCashHint'))),
        )
      : null,
    all ? h('div', { style: { marginBlockEnd: '16px' } }, allCard(ctx, all.items)) : null,
    mine.canRequest
      ? h(
          'div',
          { class: 'grid split-2-1' },
          card({
            title: t('fund.mine'),
            flush: mine.items.length > 0,
            body: mine.items.length ? mine.items.map((row) => myRow(ctx, row)) : emptyState(t('fund.noneMine'), t('fund.noneMineHint')),
          }),
          askForm(ctx),
        )
      : null,
  );
}
