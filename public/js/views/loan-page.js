/**
 * One loan: what was lent, the table month by month, and the money paid back by hand.
 *
 * The employee reads it. Finance postpones a month, changes what one month takes or
 * changes the rest from here, and finance and accounts record a payment and print its
 * receipt. Every figure comes from the server, the table a change would make included, so
 * what is shown before saving is what is saved.
 */
import { api } from '../api.js';
import i18n from '../i18n.js';
import { stepsButton } from '../request-steps.js';
import { card, clear, emptyState, field, h, input, modal, pageHead, saveBlob, select, statusBadge, table, textarea, toast, toneBadge } from '../ui.js';

const t = (key, fallback) => i18n.t(key, fallback);
// Piastres show when there are any: a third of a thousand is not a round number. The
// figure and its currency never part on two lines.
export const egp = (value) => `${i18n.fmtNumber(value, Number.isInteger(Number(value)) ? 0 : 2)}\u00a0${t('common.egp')}`;
export const fill = (key, values) => Object.entries(values).reduce((text, [name, value]) => text.replace(`{${name}}`, value), t(key));
/** 2027-03 as «مارس 2027». */
export const monthText = (period) => (period ? i18n.fmtDate(`${period}-01`, { day: undefined, month: 'long', timeZone: 'UTC' }) : '—');
/** «القسط 2,000، اتخصم منه 1,000، والباقي اترحّل», for a month whose pay did not cover the instalment. */
export function shortText(row) {
  if (row?.due == null) return '';
  const figure = (value) => i18n.fmtNumber(value, Number.isInteger(Number(value)) ? 0 : 2);
  return fill(row.amount > 0 ? 'loan.shortPart' : 'loan.shortNone', { due: figure(row.due), taken: figure(row.amount) });
}
/** Today in the lab, whatever clock the computer keeps. */
export const todayText = () =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());

/** The numbers of a loan. Before it is approved nothing is paid, so the rest of them wait. */
export function loanFigures(loan) {
  const running = ['approved', 'settled'].includes(loan.status);
  const figures = [
    ['loan.total', egp(loan.amount)],
    ['loan.count', i18n.fmtNumber(running ? loan.totalInstallments : loan.months)],
    ['loan.oneInstallment', egp(loan.installment)],
    ...(running
      ? [
          // An instalment that was not taken in full is not counted as if it was.
          ['loan.paidOf', [
            fill('loan.paidOfValue', { k: i18n.fmtNumber(loan.paidInstallments), n: i18n.fmtNumber(loan.totalInstallments) }),
            loan.partialInstallments ? h('div', { class: 'hint' }, fill('loan.partOf', { n: i18n.fmtNumber(loan.partialInstallments) })) : null,
          ]],
          ...(loan.paidByHand ? [['loan.byHand', egp(loan.paidByHand)]] : []),
          ['loan.left', egp(loan.remainingAmount)],
        ]
      : []),
  ];
  return h('dl', { class: 'loan-figures' }, figures.map(([key, value]) => h('div', {}, h('dt', {}, t(key)), h('dd', {}, value))));
}

/** Downloads a receipt, and says so either way. */
export async function printReceipt(path) {
  try {
    const { blob, filename } = await api.file(path);
    saveBlob(blob, filename);
    toast(t('loan.receiptSaved'), 'success');
  } catch (error) {
    toast(error.message || t('err.generic'), 'error', 5000);
  }
}

/** The months to come in few lines: equal months in a row are one. */
function planLines(rows) {
  const next = (period) => {
    const [year, month] = period.split('-').map(Number);
    return month === 12 ? `${year + 1}-01` : `${year}-${String(month + 1).padStart(2, '0')}`;
  };
  const groups = [];
  for (const row of rows.filter((item) => !item.past)) {
    const last = groups.at(-1);
    if (last && !last.due && !row.due && last.amount === row.amount && next(last.to) === row.period) last.to = row.period;
    else groups.push({ from: row.period, to: row.period, amount: row.amount, due: row.due });
  }
  return groups.map(({ from, to, amount, due }) =>
    h(
      'li',
      { class: amount ? '' : 'is-off' },
      h('span', {}, from === to ? monthText(from) : fill('loan.fromTo', { from: monthText(from), to: monthText(to) })),
      h('b', { class: 'num' }, due ? shortText({ due, amount }) : amount ? `${egp(amount)}${from === to ? '' : ` ${t('loan.eachMonth')}`}` : t('loan.noInstalment')),
    ),
  );
}

/**
 * A change of the table: the fields it needs, the table it would make, and the reason.
 * `read` answers what to send, or null while something is missing.
 */
function scheduleDialog(ctx, loan, { title, sub, fields = [], read, watch = [] }) {
  const reason = textarea({ rows: 2 });
  const plan = h('div', { class: 'loan-plan', 'aria-live': 'polite' });
  let turn = 0;
  let waiting = null;
  async function preview() {
    const mine = (turn += 1);
    const change = read();
    if (!change) {
      plan.hidden = true;
      return;
    }
    try {
      const answer = await api.post(`/api/loans/${loan.id}/schedule`, { ...change, preview: true });
      if (mine !== turn) return;
      clear(plan).append(
        h('div', { class: 'hint' }, `${t('loan.newTable')} · ${fill('loan.endsIn', { month: monthText(answer.endsMonth) })}`),
        h('ul', {}, planLines(answer.table)),
      );
      if (answer.next) plan.append(h('div', { class: 'hint' }, fill('loan.nextLoanMoves', { amount: egp(answer.next.amount), month: monthText(answer.next.starts) })));
    } catch (error) {
      if (mine !== turn) return;
      clear(plan).append(h('div', { class: 'error-text' }, error.message));
    }
    plan.hidden = false;
  }
  for (const control of watch) {
    for (const name of ['input', 'change']) {
      control.addEventListener(name, () => {
        clearTimeout(waiting);
        waiting = setTimeout(preview, 250);
      });
    }
  }
  const save = h(
    'button',
    {
      class: 'btn primary',
      type: 'button',
      onclick: async () => {
        const change = read();
        if (!change) {
          toast(t('loan.needNumber'), 'error', 5000);
          watch.find((control) => control.isConnected)?.focus();
          return;
        }
        if (reason.value.trim().length < 3) {
          toast(t('loan.needWhy'), 'error', 5000);
          reason.focus();
          return;
        }
        save.disabled = true;
        try {
          await api.post(`/api/loans/${loan.id}/schedule`, { ...change, reason: reason.value.trim() });
          dialog.close();
          toast(t('loan.scheduleSaved'), 'success');
          ctx.refresh();
        } catch (error) {
          toast(error.message || t('err.generic'), 'error', 5000);
          save.disabled = false;
        }
      },
    },
    t('common.save'),
  );
  const dialog = modal({
    title,
    sub,
    content: [...fields, plan, field(t('loan.why'), reason, t('loan.whyHint'))],
    footer: [h('button', { class: 'btn ghost', type: 'button', onclick: () => dialog.close() }, t('common.back')), save],
  });
  plan.hidden = true;
  preview();
  (watch[0] || reason).focus();
}

function changeMonth(ctx, loan, row) {
  const amount = input({ type: 'number', min: 0, step: '0.01', inputmode: 'decimal', value: row.amount || loan.installment });
  scheduleDialog(ctx, loan, {
    title: fill('loan.changeMonthTitle', { month: monthText(row.period) }),
    sub: t('loan.changeMonthSub'),
    fields: [field(t('loan.sum'), amount)],
    watch: [amount],
    read: () => (amount.value === '' ? null : { period: row.period, amount: Number(amount.value) }),
  });
}

function changeRest(ctx, loan) {
  const by = select({
    value: 'installment',
    options: [{ value: 'installment', label: t('loan.restByAmount') }, { value: 'months', label: t('loan.restByMonths') }],
  });
  const installment = input({ type: 'number', min: 1, step: '0.01', inputmode: 'decimal', value: loan.installment });
  const months = input({ type: 'number', min: 1, max: 120, step: '1', inputmode: 'numeric', value: Math.max(1, loan.totalInstallments - loan.paidInstallments) });
  const installmentField = field(t('loan.newInstallment'), installment);
  const monthsField = field(t('loan.newMonths'), months);
  const paint = () => {
    installmentField.hidden = by.value !== 'installment';
    monthsField.hidden = by.value === 'installment';
  };
  by.addEventListener('change', paint);
  paint();
  scheduleDialog(ctx, loan, {
    title: t('loan.restTitle'),
    sub: t('loan.restSub'),
    fields: [field(t('loan.restBy'), by), installmentField, monthsField],
    watch: [installment, months, by],
    read: () => {
      const control = by.value === 'installment' ? installment : months;
      if (!Number(control.value)) return null;
      return by.value === 'installment' ? { installment: Number(control.value) } : { rest_months: Number(control.value) };
    },
  });
}

function recordPayment(ctx, loan) {
  const amount = input({ type: 'number', min: 0.01, max: loan.remainingAmount, step: '0.01', inputmode: 'decimal' });
  const date = input({ type: 'date', value: todayText(), max: todayText() });
  const note = input({});
  const save = h(
    'button',
    {
      class: 'btn primary',
      type: 'button',
      onclick: async () => {
        if (!(Number(amount.value) > 0)) {
          toast(t('loan.needNumber'), 'error', 5000);
          amount.focus();
          return;
        }
        save.disabled = true;
        try {
          await api.post(`/api/loans/${loan.id}/payments`, { amount: Number(amount.value), paid_on: date.value, note: note.value.trim() || null });
          dialog.close();
          toast(t('loan.paySaved'), 'success', 5000);
          ctx.refresh();
        } catch (error) {
          toast(error.message || t('err.generic'), 'error', 5000);
          save.disabled = false;
        }
      },
    },
    t('loan.pay'),
  );
  const dialog = modal({
    title: t('loan.payTitle'),
    sub: fill('loan.payLeft', { left: egp(loan.remainingAmount) }),
    content: [
      field(t('loan.payAmount'), amount),
      h('button', { class: 'btn ghost sm loan-pay-all', type: 'button', onclick: () => { amount.value = String(loan.remainingAmount); amount.focus(); } }, `${t('loan.payAll')} (${egp(loan.remainingAmount)})`),
      field(t('loan.payDate'), date),
      field(t('fund.note'), note),
    ],
    footer: [h('button', { class: 'btn ghost', type: 'button', onclick: () => dialog.close() }, t('common.back')), save],
  });
  amount.focus();
}

function voidPayment(ctx, loan, payment) {
  const reason = textarea({ rows: 2 });
  const dialog = modal({
    title: fill('loan.voidTitle', { amount: egp(payment.amount) }),
    sub: t('loan.voidSub'),
    content: field(t('loan.why'), reason),
    footer: [
      h('button', { class: 'btn ghost', type: 'button', onclick: () => dialog.close() }, t('common.back')),
      h('button', {
        class: 'btn danger', type: 'button',
        onclick: async () => {
          if (reason.value.trim().length < 3) {
            toast(t('loan.needWhy'), 'error', 5000);
            reason.focus();
            return;
          }
          try {
            await api.post(`/api/loans/${loan.id}/payments/${payment.id}/void`, { reason: reason.value.trim() });
            dialog.close();
            toast(t('loan.voided'), 'success');
            ctx.refresh();
          } catch (error) {
            toast(error.message || t('err.generic'), 'error', 5000);
          }
        },
      }, t('loan.void')),
    ],
  });
  reason.focus();
}

const TONE = { taken: 'green', partial: 'orange', none: 'red', draft: 'blue', due: 'gray', postponed: 'orange', passed: 'orange' };

function monthsCard(ctx, loan) {
  const open = (row) => loan.canReschedule && !row.past;
  const monthActions = (row) =>
    h(
      'div',
      { class: 'btn-row nowrap-row' },
      row.state === 'postponed'
        ? null
        : h('button', {
            class: 'btn sm ghost', type: 'button',
            onclick: () =>
              scheduleDialog(ctx, loan, {
                title: fill('loan.postponeTitle', { month: monthText(row.period) }),
                sub: t('loan.postponeSub'),
                read: () => ({ period: row.period, amount: 0 }),
              }),
          }, t('loan.postpone')),
      h('button', { class: 'btn sm ghost', type: 'button', onclick: () => changeMonth(ctx, loan, row) }, t('loan.changeMonth')),
      row.changed
        ? h('button', {
            class: 'btn sm ghost', type: 'button',
            onclick: () => scheduleDialog(ctx, loan, { title: fill('loan.undoTitle', { month: monthText(row.period) }), read: () => ({ period: row.period, amount: null }) }),
          }, t('loan.undoMonth'))
        : null,
    );
  return card({
    title: t('loan.tableTitle'),
    sub: loan.endsMonth ? `${fill('loan.endsIn', { month: monthText(loan.endsMonth) })} · ${t('loan.tableSub')}` : t('loan.tableSub'),
    actions: loan.canReschedule ? h('button', { class: 'btn sm soft', type: 'button', onclick: () => changeRest(ctx, loan) }, t('loan.changeRest')) : null,
    flush: true,
    body: table({
      columns: [
        {
          label: t('loan.month'),
          strong: true,
          render: (row) =>
            h('div', {}, h('span', { class: 'nowrap' }, monthText(row.period)),
              row.number ? h('div', { class: 'hint nowrap' }, fill('loan.numberOf', { k: i18n.fmtNumber(row.number), n: i18n.fmtNumber(loan.totalInstallments) })) : null),
        },
        { label: t('loan.sum'), align: 'end', render: (row) => (row.amount ? egp(row.amount) : '—') },
        {
          label: t('common.status'),
          render: (row) =>
            h('div', {}, toneBadge(t(`loan.state.${row.state}`), TONE[row.state]),
              row.due ? h('div', { class: 'hint' }, shortText(row)) : null,
              row.changed ? h('div', { class: 'hint' }, [row.amount ? t('loan.changedMonth') : null, row.reason].filter(Boolean).join(' · ')) : null),
        },
        ...(loan.table.some(open) ? [{ label: t('common.actions'), render: (row) => (open(row) ? monthActions(row) : '') }] : []),
      ],
      rows: loan.table,
      empty: emptyState(t('loan.tableLater'), ''),
    }),
  });
}

function paymentsCard(ctx, loan) {
  const line = (payment) =>
    h(
      'div',
      { class: `loan-payment${payment.voidedAt ? ' is-void' : ''}` },
      h('div', { class: 'loan-payment-head' }, h('b', { class: 'num' }, egp(payment.amount)), h('span', { class: 'hint' }, i18n.fmtDate(payment.paidOn))),
      h('div', { class: 'hint' }, [fill('loan.recordedBy', { name: i18n.pick(payment, 'by') || '—' }), payment.note].filter(Boolean).join(' · ')),
      payment.voidedAt
        ? h('div', { class: 'hint void-why' }, fill('loan.voidedBy', { reason: payment.voidReason, name: i18n.pick(payment, 'voidedBy') || '—' }))
        : h(
            'div',
            { class: 'btn-row' },
            h('button', { class: 'btn sm ghost', type: 'button', onclick: () => printReceipt(`/api/loans/${loan.id}/payments/${payment.id}/receipt.pdf`) }, t('loan.receipt')),
            loan.canVoidPayment ? h('button', { class: 'btn sm ghost', type: 'button', onclick: () => voidPayment(ctx, loan, payment) }, t('loan.void')) : null,
          ),
    );
  return card({
    title: t('loan.payments'),
    sub: t('loan.paymentsSub'),
    actions: loan.canRecordPayment ? h('button', { class: 'btn sm primary', type: 'button', onclick: () => recordPayment(ctx, loan) }, t('loan.pay')) : null,
    body: loan.payments.length ? [...loan.payments].reverse().map(line) : h('p', { class: 'muted' }, t('loan.noPayments')),
  });
}

export async function renderLoan(ctx) {
  const back = h('button', { class: 'btn ghost sm', type: 'button', onclick: () => ctx.navigate('#/loans') }, t('common.back'));
  let loan;
  try {
    ({ loan } = await api.loan(Number(ctx.params[0])));
  } catch (error) {
    if (error.status !== 404) throw error;
    return h('div', {}, pageHead({ title: t('loan.page'), actions: back }), card({ body: emptyState(t('loan.notFound'), '') }));
  }
  const mine = Number(loan.employeeId) === Number(ctx.user?.employeeId);
  return h(
    'div',
    {},
    pageHead({
      title: mine ? t('loan.mineOne') : fill('loan.of', { name: i18n.pick(loan, 'name') }),
      sub: [mine ? null : loan.employeeCode, mine ? null : i18n.pick(loan, 'department'), `${t('loan.requestedAt')}: ${i18n.fmtDate(String(loan.requestedAt || '').slice(0, 10))}`].filter(Boolean).join(' · '),
      actions: [stepsButton(loan.approvalRequestId), back],
    }),
    h(
      'div',
      { class: 'grid split-2-1' },
      monthsCard(ctx, loan),
      h(
        'div',
        { class: 'grid' },
        card({
          title: t('loan.page'),
          actions: statusBadge(loan.status),
          body: [
            loanFigures(loan),
            loan.waitsFor ? h('div', { class: 'hint' }, fill('loan.startsAfter', { month: monthText(loan.startsMonth) })) : null,
            loan.reason ? h('div', { class: 'hint' }, `${t('loan.reason')}: ${loan.reason}`) : null,
          ],
        }),
        ['approved', 'settled'].includes(loan.status) ? paymentsCard(ctx, loan) : null,
      ),
    ),
  );
}
