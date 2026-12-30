import { api } from '../api.js';
import i18n from '../i18n.js';
import { stepsButton } from '../request-steps.js';
import {
  h,
  card,
  pageHead,
  table,
  statusBadge,
  emptyState,
  field,
  input,
  textarea,
  toast,
  confirmDialog,
} from '../ui.js';

const t = (key, fallback) => i18n.t(key, fallback);
// Piastres show when there are any: a third of a thousand is not a round number.
const egp = (value) => `${i18n.fmtNumber(value, Number.isInteger(Number(value)) ? 0 : 2)} ${t('common.egp')}`;
const fill = (key, values) => Object.entries(values).reduce((text, [name, value]) => text.replace(`{${name}}`, value), t(key));

/** What was asked for, when the owner changed it. */
const changedNote = (loan, key) =>
  loan.adjusted
    ? h('div', { class: 'hint' }, fill(key, { amount: egp(loan.requestedAmount), months: i18n.fmtNumber(loan.requestedMonths) }))
    : null;

/** The five numbers of a loan. Before it is approved nothing is paid, so two of them wait. */
function loanFigures(loan) {
  const running = ['approved', 'settled'].includes(loan.status);
  const figures = [
    ['loan.total', egp(loan.amount)],
    ['loan.count', i18n.fmtNumber(loan.months)],
    ['loan.oneInstallment', egp(loan.installment)],
    ...(running
      ? [
          ['loan.paidOf', fill('loan.paidOfValue', { k: i18n.fmtNumber(loan.paidInstallments), n: i18n.fmtNumber(Math.max(loan.months, loan.paidInstallments)) })],
          ['loan.left', egp(loan.remainingAmount)],
        ]
      : []),
  ];
  return h('dl', { class: 'loan-figures' }, figures.map(([key, value]) => h('div', {}, h('dt', {}, t(key)), h('dd', {}, value))));
}

/**
 * Loans (سلف).
 *
 * The employee asks for an amount over a number of months and follows it through
 * the owner, the finance manager and the accounts manager. Once released, one
 * installment leaves the pay each month until the balance is zero.
 */
export async function renderLoans(ctx) {
  const [mine, all] = await Promise.all([
    api.loansMine().catch(() => ({ items: [], blocked: false })),
    canSeeAll(ctx) ? api.loans().catch(() => ({ items: [] })) : Promise.resolve(null),
  ]);

  const amount = input({ type: 'number', min: 1, placeholder: '5000' });
  const months = input({ type: 'number', min: 1, max: 120, value: 6 });
  const reason = textarea({ rows: 2, placeholder: t('loan.reason') });
  const preview = h('div', { class: 'hint' }, '');
  const paint = () => {
    const value = Number(amount.value || 0);
    const count = Math.max(1, Number(months.value || 1));
    preview.textContent = value > 0
      ? `${t('loan.installment')}: ${egp(value / count)} · ${count} ${t('loan.monthUnit')}`
      : '';
  };
  amount.addEventListener('input', paint);
  months.addEventListener('input', paint);

  const submit = h(
    'button',
    {
      class: 'btn primary',
      disabled: Boolean(mine.blocked),
      onclick: async () => {
        try {
          await api.requestLoan({
            amount: Number(amount.value),
            months: Number(months.value),
            reason: reason.value.trim() || null,
          });
          toast(t('loan.created'), 'success');
          ctx.refresh();
        } catch (error) {
          toast(error.message, 'error', 5000);
        }
      },
    },
    t('loan.request'),
  );

  const requestCard = card({
    title: t('loan.requestTitle'),
    sub: t('loan.steps'),
    body: mine.blocked
      ? h('p', { class: 'muted' }, t('loan.blockedHint'))
      : [
          h(
            'div',
            { class: 'grid cols-2', style: { gap: '10px' } },
            field(t('loan.amount'), amount),
            field(t('loan.months'), months),
          ),
          preview,
          field(t('loan.reason'), reason),
          submit,
        ],
  });

  const myRows = (mine.items || []).map((loan) =>
    h(
      'div',
      { class: 'loan-item' },
      h(
        'div',
        { class: 'loan-item-head' },
        statusBadge(loan.status),
        h('span', { class: 'hint' }, `${t('loan.requestedAt')}: ${i18n.fmtDate(String(loan.requestedAt || '').slice(0, 10))}`),
        loan.status === 'approved' && !loan.paidInstallments && loan.firstDeductionMonth
          ? h('span', { class: 'hint' }, fill('loan.firstMonth', { month: loan.firstDeductionMonth }))
          : null,
        h('div', { class: 'spacer' }),
      loan.approvalRequestId ? stepsButton(loan.approvalRequestId) : null,
      loan.status === 'pending'
        ? h(
            'button',
            {
              class: 'btn ghost sm',
              onclick: async () => {
                const ok = await confirmDialog({
                  title: t('loan.cancel'),
                  text: `${egp(loan.amount)} · ${i18n.fmtNumber(loan.months)} ${t('loan.monthUnit')}`,
                  confirmLabel: t('common.confirm'),
                  cancelLabel: t('common.back'),
                  danger: true,
                });
                if (!ok) return;
                try {
                  await api.cancelLoan(loan.id);
                  toast(t('common.cancelled'), 'info');
                  ctx.refresh();
                } catch (error) {
                  toast(error.message, 'error', 5000);
                }
              },
            },
            t('loan.cancel'),
          )
        : null,
      ),
      loanFigures(loan),
      changedNote(loan, 'loan.changed'),
      loan.decisionNote ? h('div', { class: 'hint' }, `${t('loan.decisionNote')}: ${loan.decisionNote}`) : null,
    ),
  );

  const myCard = card({
    title: t('loan.myLoans'),
    flush: false,
    body: myRows.length
      ? myRows
      : emptyState(t('loan.noLoans'), t('loan.sub')),
  });

  const allCard =
    all && all.items?.length
      ? card({
          title: t('loan.allTitle'),
          flush: true,
          body: table({
            columns: [
              { label: t('common.employee'), render: (row) => `${row.employeeCode} · ${i18n.pick(row, 'name')}` },
              { label: t('common.department'), render: (row) => i18n.pick(row, 'department') },
              { label: t('loan.amount'), align: 'end', render: (row) => h('div', {}, egp(row.amount), changedNote(row, 'loan.changedAll')) },
              { label: t('loan.months'), align: 'end', render: (row) => i18n.fmtNumber(row.months) },
              { label: t('loan.installment'), align: 'end', render: (row) => egp(row.installment) },
              {
                label: t('loan.paidInstallments'),
                align: 'end',
                render: (row) => (['approved', 'settled'].includes(row.status)
                  ? fill('loan.paidOfValue', { k: i18n.fmtNumber(row.paidInstallments), n: i18n.fmtNumber(Math.max(row.months, row.paidInstallments)) })
                  : '—'),
              },
              { label: t('loan.remaining'), align: 'end', render: (row) => egp(row.remainingAmount) },
              { label: t('common.status'), render: (row) => statusBadge(row.status) },
              {
                label: t('common.actions'),
                render: (row) =>
                  row.approvalRequestId
                    ? h(
                        'div',
                        { class: 'btn-row nowrap-row' },
                        h('button', { class: 'btn ghost sm', onclick: () => ctx.navigate(`#/approvals/${row.approvalRequestId}`) }, t('common.view')),
                        stepsButton(row.approvalRequestId),
                      )
                    : '—',
              },
            ],
            rows: all.items,
      search: t('common.searchByName')
    }),
        })
      : null;

  return h(
    'div',
    {},
    pageHead({ title: t('loan.title'), sub: t('loan.sub') }),
    h(
      'div',
      { class: 'grid split-2-1' },
      myCard,
      requestCard,
    ),
    allCard ? h('div', { style: { marginBlockStart: '16px' } }, allCard) : null,
  );
}

function canSeeAll(ctx) {
  const perms = ctx.user?.permissions || [];
  return perms.includes('loans.view_all');
}
