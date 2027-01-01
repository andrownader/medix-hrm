import { api } from '../api.js';
import i18n from '../i18n.js';
import { stepsButton } from '../request-steps.js';
import { egp, fill, loanFigures, monthText, shortText } from './loan-page.js';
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

/** What was asked for, when the owner changed it. */
const changedNote = (loan, key) =>
  loan.adjusted
    ? h('div', { class: 'hint' }, fill(key, { amount: egp(loan.requestedAmount), months: i18n.fmtNumber(loan.requestedMonths) }))
    : null;

/** The months whose pay did not cover the instalment, newest first: what was due and what was taken. */
const shortNotes = (loan) =>
  (loan.table || []).filter((row) => row.past && row.due).reverse().slice(0, 3)
    .map((row) => h('div', { class: 'hint' }, `${monthText(row.period)}: ${shortText(row)}`));

/** What he owes beside the one he asks for, and when that one would start. */
const owesNote = (loan, key = 'loan.owesOther') =>
  loan.openLeft ? h('div', { class: 'hint' }, fill(key, { left: egp(loan.openLeft), month: monthText(loan.startsMonth) })) : null;

/**
 * Loans (سلف).
 *
 * The employee asks for an amount over a number of months and follows it through
 * the owner, the finance manager and the accounts manager. Once released, one
 * installment leaves the pay each month until the balance is zero. Somebody still
 * repaying one may ask for another: they are repaid one after the other. What can be
 * done with a loan that runs is on its own page (loan-page.js).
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
      ? `${t('loan.installment')}: ${egp(value / count)} · ${count} ${t('loan.monthUnit')}${mine.startsMonth ? ` · ${fill('loan.formStarts', { month: monthText(mine.startsMonth) })}` : ''}`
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
      ? h('p', { class: 'muted' }, t('loan.oneWaiting'))
      : [
          mine.openLeft
            ? h(
                'div',
                { class: 'people-note loan-owes' },
                h('div', {}, h('b', {}, fill('loan.formOwes', { left: egp(mine.openLeft) })), h('div', {}, fill('loan.formOwesHint', { month: monthText(mine.startsMonth) }))),
              )
            : null,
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
        loan.waitsFor
          ? h('span', { class: 'hint' }, fill('loan.startsAfter', { month: monthText(loan.startsMonth) }))
          : loan.status === 'approved' && !loan.paidInstallments && loan.firstDeductionMonth
            ? h('span', { class: 'hint' }, fill('loan.firstMonth', { month: monthText(loan.firstDeductionMonth) }))
            : loan.endsMonth && loan.status === 'approved'
              ? h('span', { class: 'hint' }, fill('loan.endsIn', { month: monthText(loan.endsMonth) }))
              : null,
        h('div', { class: 'spacer' }),
      ['approved', 'settled'].includes(loan.status)
        ? h('button', { class: 'btn soft sm', type: 'button', onclick: () => ctx.navigate(`#/loans/${loan.id}`) }, t('loan.tableTitle'))
        : null,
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
      shortNotes(loan),
      owesNote(loan, 'loan.youOweOther'),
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
              { label: t('loan.installment'), align: 'end', render: (row) => egp(row.installment) },
              {
                label: t('loan.paidInstallments'),
                align: 'end',
                render: (row) => (['approved', 'settled'].includes(row.status)
                  ? h('div', {}, fill('loan.paidOfValue', { k: i18n.fmtNumber(row.paidInstallments), n: i18n.fmtNumber(row.totalInstallments) }), shortNotes(row).slice(0, 1))
                  : `${i18n.fmtNumber(row.months)} ${t('loan.monthUnit')}`),
              },
              {
                label: t('loan.remaining'),
                align: 'end',
                render: (row) =>
                  h('div', {}, row.status === 'pending' ? '—' : egp(row.remainingAmount), owesNote(row),
                    row.status === 'approved' && row.endsMonth ? h('div', { class: 'hint' }, fill('loan.endsIn', { month: monthText(row.endsMonth) })) : null),
              },
              { label: t('common.status'), render: (row) => statusBadge(row.status) },
              {
                label: t('common.actions'),
                render: (row) =>
                  h(
                    'div',
                    { class: 'btn-row nowrap-row' },
                    ['approved', 'settled'].includes(row.status)
                      ? h('button', { class: 'btn soft sm', onclick: () => ctx.navigate(`#/loans/${row.id}`) }, t('loan.open'))
                      : row.approvalRequestId
                        ? h('button', { class: 'btn ghost sm', onclick: () => ctx.navigate(`#/approvals/${row.approvalRequestId}`) }, t('common.view'))
                        : null,
                    stepsButton(row.approvalRequestId),
                  ),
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
