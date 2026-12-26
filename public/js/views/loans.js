import { api } from '../api.js';
import i18n from '../i18n.js';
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
const egp = (value) => `${i18n.fmtNumber(value)} ${t('common.egp')}`;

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
    sub: t('loan.chainHint'),
    body: mine.blocked
      ? h('div', { class: 'notice' }, t('loan.blockedHint'))
      : [
          h(
            'div',
            { class: 'grid', style: { gap: '10px', gridTemplateColumns: '1fr 1fr' } },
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
      { class: 'bar-row', style: { alignItems: 'center', gap: '10px', flexWrap: 'wrap' } },
      h('span', { class: 'bar-label' }, egp(loan.amount)),
      h('span', { class: 'hint' }, `${i18n.fmtNumber(loan.months)} ${t('loan.monthUnit')} · ${egp(loan.installment)} ${t('loan.installment')}`),
      h('span', { class: 'hint' }, `${t('loan.remaining')}: ${egp(loan.remainingAmount)}`),
      statusBadge(loan.status),
      loan.status === 'pending'
        ? h(
            'button',
            {
              class: 'btn ghost sm',
              onclick: async () => {
                const ok = await confirmDialog({
                  title: t('loan.cancel'),
                  text: t('loan.cancel') + '؟',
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
      loan.status === 'approved' && loan.schedule?.length
        ? h(
            'div',
            { class: 'hint', style: { width: '100%' } },
            `${t('loan.paidInstallments')}: ${i18n.fmtNumber(loan.paidInstallments)} / ${i18n.fmtNumber(loan.months)}`,
          )
        : null,
    ),
  );

  const myCard = card({
    title: t('loan.myLoans'),
    flush: false,
    body: myRows.length
      ? h('div', { class: 'grid', style: { gap: '8px' } }, myRows)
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
              { label: t('loan.amount'), align: 'end', render: (row) => egp(row.amount) },
              { label: t('loan.months'), align: 'end', render: (row) => i18n.fmtNumber(row.months) },
              { label: t('loan.installment'), align: 'end', render: (row) => egp(row.installment) },
              { label: t('loan.remaining'), align: 'end', render: (row) => egp(row.remainingAmount) },
              { label: t('common.status'), render: (row) => statusBadge(row.status) },
              {
                label: t('common.actions'),
                render: (row) =>
                  row.approvalRequestId
                    ? h(
                        'button',
                        { class: 'btn ghost sm', onclick: () => ctx.navigate(`#/approvals/${row.approvalRequestId}`) },
                        t('common.view'),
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
