import { api } from '../api.js';
import i18n from '../i18n.js';
import {
  h,
  card,
  pageHead,
  avatar,
  statusBadge,
  emptyState,
  modal,
  toast,
  field,
  input,
  textarea,
  clear,
  confirmDialog,
} from '../ui.js';

const t = (key, fallback) => i18n.t(key, fallback);

export async function renderApprovals(ctx) {
  // Three lists, one screen: what is waiting for this person, what is moving at
  // somebody else's step (so the owner can see a request in flight instead of
  // hunting for its address), and what has already been decided.
  const [inbox, allPending, approved, rejected] = await Promise.all([
    api.inbox(),
    api.get('/api/approvals?status=pending').catch(() => ({ items: [] })),
    api.get('/api/approvals?status=approved').catch(() => ({ items: [] })),
    api.get('/api/approvals?status=rejected').catch(() => ({ items: [] })),
  ]);
  const mine = inbox.items || [];
  const mineIds = new Set(mine.map((item) => item.id));
  const inProgress = (allPending.items || []).filter((item) => !mineIds.has(item.id));
  const decided = [...(approved.items || []), ...(rejected.items || [])].sort((a, b) =>
    String(b.decidedAt || b.createdAt).localeCompare(String(a.decidedAt || a.createdAt)),
  );
  const counts = { inbox: mine.length, progress: inProgress.length, done: decided.length };
  const state = { tab: 'inbox' };
  const selected = new Set();

  const countLabel = h('span', { class: 'bulk-count' }, '');
  const bulkBar = h(
    'div',
    { class: 'bulk-bar', hidden: true },
    countLabel,
    h(
      'div',
      { class: 'btn-row', style: { gap: '8px' } },
      h(
        'button',
        {
          class: 'btn sm primary',
          onclick: () => runBulk([...selected], t('appr.bulk.selectedType')),
        },
        t('appr.bulk.approveSelected'),
      ),
      h(
        'button',
        {
          class: 'btn sm ghost',
          onclick: () => {
            selected.clear();
            paintSelection();
          },
        },
        t('appr.bulk.clear'),
      ),
    ),
  );

  const rowBoxes = [];
  let selectAll = null;

  function paintSelection() {
    const count = selected.size;
    bulkBar.hidden = count === 0;
    countLabel.textContent = `${i18n.fmtNumber(count)} ${t('appr.bulk.countSuffix')}`;
    for (const box of rowBoxes) box.checked = selected.has(Number(box.value));
    if (selectAll) {
      selectAll.checked = mine.length > 0 && selected.size === mine.length;
      selectAll.indeterminate = selected.size > 0 && selected.size < mine.length;
    }
  }

  /** Asks first, names the count and the type, then commits. */
  async function runBulk(ids, typeLabel) {
    if (!ids.length) return;
    const confirmed = await confirmDialog({
      title: t('appr.bulk.confirmTitle'),
      text: `${typeLabel} · ${i18n.fmtNumber(ids.length)} — ${t('appr.bulk.confirmNote')}`,
      confirmLabel: t('appr.bulk.confirm'),
      cancelLabel: t('common.cancel'),
    });
    if (!confirmed) return;
    try {
      const result = await api.bulkDecideApprovals({ ids, decision: 'approve' });
      selected.clear();
      showResult(result, typeLabel);
      ctx.refresh();
    } catch (error) {
      toast(error.message, 'error', 6000);
    }
  }

  function showResult(result, typeLabel) {
    const skipped = (result.results || []).filter((item) => !item.ok);
    if (!skipped.length) {
      toast(`${typeLabel} · ${i18n.fmtNumber(result.approved)}`, 'success', 3500);
      return;
    }
    const reasonLabel = (item) => {
      if (item.reason === 'not_your_level') return t('appr.bulk.reason.notYourLevel');
      if (item.reason === 'already_decided') return t('appr.bulk.reason.alreadyDecided');
      if (item.reason === 'not_found') return t('appr.bulk.reason.notFound');
      return item.message || t('appr.bulk.reason.failed');
    };
    modal({
      title: t('appr.bulk.resultTitle'),
      content: h(
        'div',
        { class: 'grid', style: { gap: '10px' } },
        h(
          'div',
          { class: 'hint' },
          `${i18n.fmtNumber(result.approved)} ${t('appr.bulk.approvedSuffix')} · ${i18n.fmtNumber(skipped.length)} ${t('appr.bulk.skippedSuffix')}`,
        ),
        ...skipped.map((item) =>
          h(
            'div',
            { class: 'bar-row' },
            h('span', { class: 'bar-label' }, i18n.lang === 'ar' ? item.titleAr : item.titleEn),
            h('span', { class: 'badge orange' }, t(`appr.type.${item.requestType}`)),
            h('span', { class: 'hint' }, reasonLabel(item)),
          ),
        ),
      ),
    });
  }

  /** One row, in any of the three lists. */
  function row(item, { checkable = false, badge = null } = {}) {
    let box = null;
    if (checkable) {
      box = h('input', {
        type: 'checkbox',
        class: 'appr-check',
        value: String(item.id),
        onchange: () => {
          if (box.checked) selected.add(Number(item.id));
          else selected.delete(Number(item.id));
          paintSelection();
        },
      });
      rowBoxes.push(box);
    }
    const meta = [
      i18n.pick(item.requester, 'name'),
      i18n.pick(item.requester, 'department'),
      t(`appr.type.${item.requestType}`),
      item.status === 'pending'
        ? `${t('common.step')} ${item.currentLevel}/${item.totalLevels}`
        : i18n.fmtDateTime(item.decidedAt || item.createdAt),
    ]
      .filter(Boolean)
      .join(' · ');
    return h(
      'div',
      { class: 'approval-item' },
      box,
      avatar(`${i18n.pick(item.requester, 'name')}`, 'sm'),
      h(
        'div',
        { class: 'body' },
        h('div', { class: 'title' }, i18n.pick(item, 'title')),
        h('div', { class: 'meta' }, meta),
      ),
      badge,
      h(
        'button',
        { class: 'btn sm primary', onclick: () => ctx.navigate(`#/approvals/${item.id}`) },
        t('common.view'),
      ),
    );
  }

  const tabs = h(
    'div',
    { class: 'tabs', style: { marginBlockEnd: '14px' } },
    ['inbox', 'progress', 'done'].map((key) =>
      h(
        'button',
        {
          class: `tab${state.tab === key ? ' active' : ''}`,
          'data-tab': key,
          onclick: (event) => {
            state.tab = key;
            [...event.currentTarget.parentElement.children].forEach((el) => el.classList.remove('active'));
            event.currentTarget.classList.add('active');
            draw();
          },
        },
        `${t(`appr.tab.${key}`)} (${i18n.fmtNumber(counts[key])})`,
      ),
    ),
  );

  const listBox = h('div', {});

  function draw() {
    rowBoxes.length = 0;
    selectAll = null;
    if (state.tab === 'inbox') {
      // One quick action per type, counted from what is actually waiting.
      const typeCounts = {};
      for (const item of mine) typeCounts[item.requestType] = (typeCounts[item.requestType] || 0) + 1;
      const quickActions = ['permission', 'leave', 'loan']
        .filter((type) => typeCounts[type])
        .map((type) =>
          h(
            'button',
            {
              class: 'btn sm ghost',
              onclick: () =>
                runBulk(
                  mine.filter((item) => item.requestType === type).map((item) => item.id),
                  t(`appr.type.${type}`),
                ),
            },
            `${t(`appr.bulk.allOf.${type}`)} (${i18n.fmtNumber(typeCounts[type])})`,
          ),
        );
      selectAll = mine.length
        ? h('input', {
            type: 'checkbox',
            class: 'appr-check',
            onchange: () => {
              selected.clear();
              if (selectAll.checked) for (const item of mine) selected.add(Number(item.id));
              paintSelection();
            },
          })
        : null;
      clear(listBox).append(
        card({
          title: t('appr.tab.inbox'),
          sub: `${i18n.fmtNumber(mine.length)} ${t('common.results')}`,
          flush: true,
          body: mine.length
            ? [
                h(
                  'div',
                  { class: 'appr-toolbar' },
                  selectAll
                    ? h('label', { class: 'appr-select-all' }, selectAll, h('span', {}, t('appr.bulk.selectAll')))
                    : null,
                  h('div', { class: 'btn-row', style: { gap: '8px', flexWrap: 'wrap' } }, quickActions),
                ),
                bulkBar,
                ...mine.map((item) =>
                  row(item, { checkable: true, badge: h('span', { class: 'badge orange' }, t('common.pending')) }),
                ),
              ]
            : emptyState(t('appr.empty'), t('appr.emptyHint'), 'checkCircle'),
        }),
      );
      paintSelection();
      return;
    }

    if (state.tab === 'progress') {
      clear(listBox).append(
        card({
          title: t('appr.tab.progress'),
          sub: t('appr.progressHint'),
          flush: true,
          body: inProgress.length
            ? inProgress.map((item) =>
                row(item, { badge: h('span', { class: 'badge blue' }, t('appr.inProgress')) }),
              )
            : emptyState(t('appr.noProgress'), t('appr.noProgressHint'), 'inbox'),
        }),
      );
      return;
    }

    clear(listBox).append(
      card({
        title: t('appr.tab.done'),
        sub: t('appr.doneHint'),
        flush: true,
        body: decided.length
          ? decided.map((item) => row(item, { badge: statusBadge(item.status) }))
          : emptyState(t('appr.noDone'), t('appr.noDoneHint'), 'checkCircle'),
      }),
    );
  }

  draw();

  return h(
    'div',
    {},
    pageHead({
      title: t('appr.title'),
      sub: t('appr.sub'),
      actions: h('button', { class: 'btn ghost sm', onclick: () => ctx.refresh() }, t('common.refresh')),
    }),
    tabs,
    listBox,
  );
}

export async function renderApprovalDetail(ctx) {
  const id = Number(ctx.params[0]);
  const data = await api.approval(id);
  const approval = data.approval;
  const requester = data.requester;

  const chain = h(
    'div',
    { class: 'timeline' },
    approval.steps.map((step) =>
      h(
        'div',
        {
          class: `timeline-item ${step.status === 'approved' ? 'ok' : step.status === 'rejected' ? 'warn' : ''}`,
        },
        h(
          'div',
          { class: 't' },
          `${t('common.level')} ${step.level} · ${roleLabel(step.approverRole)}${
            step.shift ? ` · ${i18n.pick(step.shift, 'name')}` : ''
          }${
            step.approverAccounts?.length
              ? ` · ${step.approverAccounts.join(' / ')}`
              : step.approver
                ? ` · ${i18n.pick(step.approver, 'name')}`
                : ''
          }`,
        ),
        h(
          'div',
          { class: 'd' },
          step.status === 'pending'
            ? t('common.pending')
            : `${t(`status.${step.status}`)} · ${i18n.fmtDateTime(step.decidedAt)}${step.comment ? ` · ${step.comment}` : ''}`,
        ),
      ),
    ),
  );

  const detailRows = [];
  if (data.detail?.kind === 'leave') {
    detailRows.push(
      [t('leave.type'), i18n.lang === 'ar' ? data.detail.leaveTypeAr : data.detail.leaveTypeEn],
      [t('leave.start'), i18n.fmtDate(data.detail.startDate)],
      [t('leave.end'), i18n.fmtDate(data.detail.endDate)],
      [t('leave.days'), `${i18n.fmtNumber(data.detail.days)} ${t('common.days')}`],
      [t('leave.substitute'), data.detail.substitute ? i18n.pick(data.detail.substitute, 'name') : '—'],
      [
        t('leave.shifts'),
        (data.detail.shifts || []).map((shift) => i18n.pick(shift, 'name')).join(' · ') || '—',
      ],
      [t('leave.reason'), data.detail.reason || '—'],
    );
  } else if (data.detail?.kind === 'loan') {
    const loan = data.detail;
    // When the owner changed the numbers at his step, the employee's own request
    // stays on the page: the finance and accounts steps sign the corrected
    // figure, and they can see what was asked for.
    if (loan.adjusted) {
      detailRows.push([
        t('loan.originalValue'),
        `${i18n.fmtNumber(loan.originalAmount)} ${t('common.egp')} · ${i18n.fmtNumber(loan.originalMonths)} ${t('loan.monthUnit')}`,
      ]);
    }
    detailRows.push(
      [t('loan.amount'), `${i18n.fmtNumber(loan.amount)} ${t('common.egp')}`],
      [t('loan.months'), `${i18n.fmtNumber(loan.months)} ${t('loan.monthUnit')}`],
      [t('loan.installment'), `${i18n.fmtNumber(loan.installment)} ${t('common.egp')}`],
      [
        t('loan.firstDeduction'),
        loan.firstDeductionMonth
          ? monthLabel(loan.firstDeductionMonth)
          : `${monthLabel(loan.expectedFirstDeductionMonth)} (${t('loan.afterRelease')})`,
      ],
      [t('leave.reason'), loan.reason || '—'],
      [t('common.status'), statusBadge(loan.status)],
    );
    if (loan.adjusted) {
      const last = loan.corrections?.[loan.corrections.length - 1];
      if (last) detailRows.push([t('loan.adjustedBy'), `${last.by || '—'} · ${String(last.at || '').slice(0, 10)}`]);
    }
  } else if (data.detail?.kind === 'attendance') {
    const record = data.detail.record;
    detailRows.push(
      [t('common.date'), i18n.fmtDate(record.workDate)],
      [t('att.checkIn'), i18n.fmtTime(record.checkInAt)],
      [t('att.checkOut'), i18n.fmtTime(record.checkOutAt)],
      [t('att.late'), `${i18n.fmtNumber(record.lateMinutes)} ${t('common.minutes')}`],
      [t('att.early'), `${i18n.fmtNumber(record.earlyDepartureMinutes)} ${t('common.minutes')}`],
      [t('att.overtime'), `${i18n.fmtNumber(record.overtimeMinutes)} ${t('common.minutes')}`],
      [t('att.recordedVia'), t(`method.${record.checkInMethod || 'web'}`)],
      [t('att.distance'), record.distanceMeters != null ? `${i18n.fmtNumber(record.distanceMeters)} م` : '—'],
      [t('common.status'), statusBadge(record.status)],
    );
  }

  // The lab owner may change the amount or the months before he approves.
  let adjustBlock = null;
  if (data.detail?.kind === 'loan' && data.detail.canAdjust) {
    const amount = input({ type: 'number', value: data.detail.amount, min: 1 });
    const months = input({ type: 'number', value: data.detail.months, min: 1, max: 120 });
    const preview = h(
      'div',
      { class: 'hint' },
      `${t('loan.installment')}: ${i18n.fmtNumber((Number(amount.value || 0) || 0) / Math.max(1, Number(months.value || 1)))} ${t('common.egp')}`,
    );
    const paint = () => {
      const value = Number(amount.value || 0);
      const count = Math.max(1, Number(months.value || 1));
      preview.textContent = `${t('loan.installment')}: ${i18n.fmtNumber(value / count)} ${t('common.egp')} · ${t('loan.months')}: ${count}`;
    };
    amount.addEventListener('input', paint);
    months.addEventListener('input', paint);
    paint();
    adjustBlock = h(
      'div',
      { style: { marginBlockStart: '14px', paddingBlockStart: '14px', borderTop: '1px solid var(--line)' } },
      h('div', { class: 'hint', style: { marginBlockEnd: '8px' } }, t('loan.adjustHint')),
      h(
        'div',
        { class: 'grid', style: { gap: '10px', gridTemplateColumns: '1fr 1fr' } },
        field(t('loan.amount'), amount),
        field(t('loan.months'), months),
      ),
      preview,
      h(
        'button',
        {
          class: 'btn ghost sm',
          style: { marginBlockStart: '8px' },
          onclick: async () => {
            try {
              await api.adjustLoan(data.detail.id, {
                amount: Number(amount.value),
                months: Number(months.value),
              });
              toast(t('common.saved'), 'success');
              ctx.refresh();
            } catch (error) {
              toast(error.message, 'error');
            }
          },
        },
        t('loan.saveAdjust'),
      ),
    );
  }

  const comment = textarea({ placeholder: t('appr.commentOptional'), rows: 2 });

  async function decide(decision) {
    try {
      const result = await api.decide(id, { decision, comment: comment.value.trim() || null });
      toast(
        decision === 'approve'
          ? result.status === 'approved'
            ? t('common.approved')
            : `${t('common.approved')} · ${t('common.step')} ${result.nextLevel}`
          : t('common.rejected'),
        decision === 'approve' ? 'success' : 'info',
      );
      ctx.navigate('#/approvals');
    } catch (error) {
      toast(error.message, 'error');
    }
  }

  const actions = data.canDecide
    ? h(
        'div',
        { style: { marginBlockStart: '16px' } },
        field(t('appr.commentOptional'), comment),
        h(
          'div',
          { class: 'btn-row' },
          h('button', { class: 'btn success', onclick: () => decide('approve') }, t('common.approve')),
          h('button', { class: 'btn danger', onclick: () => decide('reject') }, t('common.reject')),
          h('button', { class: 'btn ghost', onclick: () => ctx.navigate('#/approvals') }, t('common.back')),
        ),
      )
    : h(
        'div',
        { style: { marginBlockStart: '14px' } },
        h(
          'div',
          { class: 'hint' },
          approval.status === 'pending' ? t('appr.notYours') : t(`status.${approval.status}`),
        ),
        // A step whose person has no login can never be signed by anyone. The
        // owner gets the one action that unsticks it.
        data.canMoveStep
          ? h(
              'div',
              { style: { marginBlockStart: '10px' } },
              h('div', { class: 'hint' }, t('appr.stuckHint')),
              h(
                'button',
                {
                  class: 'btn primary sm',
                  onclick: async () => {
                    const ok = await confirmDialog({
                      title: t('appr.moveStep'),
                      text: t('appr.moveStepConfirm'),
                      confirmLabel: t('appr.moveStep'),
                      cancelLabel: t('common.back'),
                    });
                    if (!ok) return;
                    try {
                      await api.moveApprovalStep(id);
                      toast(t('common.saved'), 'success');
                      ctx.refresh();
                    } catch (error) {
                      toast(error.message, 'error', 5000);
                    }
                  },
                },
                t('appr.moveStep'),
              ),
            )
          : null,
      );

  return h(
    'div',
    {},
    pageHead({
      title: i18n.pick(approval, 'title'),
      sub: `${i18n.pick(requester, 'name')} · ${i18n.pick(requester, 'department')} · ${i18n.fmtDateTime(approval.createdAt)}`,
      actions: h('button', { class: 'btn ghost sm', onclick: () => ctx.navigate('#/approvals') }, t('common.back')),
    }),
    h(
      'div',
      { class: 'grid split-2-1' },
      card({
        title: t('appr.details'),
        body: [
          h(
            'div',
            { class: 'kv' },
            detailRows.flatMap(([key, value]) => [h('span', { class: 'k' }, key), h('span', { class: 'v' }, value)]),
          ),
          adjustBlock,
          actions,
        ],
      }),
      card({
        title: t('appr.chain'),
        body: [chain, h('div', { style: { marginBlockStart: '12px' } }, statusBadge(approval.status))],
      }),
    ),
  );
}

/** 2027-01 reads as "يناير 2027" in Arabic and "January 2027" in English. */
function monthLabel(value) {
  if (!value) return '—';
  const [year, month] = String(value).split('-').map(Number);
  if (!year || !month) return String(value);
  const date = new Date(Date.UTC(year, month - 1, 1));
  return new Intl.DateTimeFormat(i18n.lang === 'ar' ? 'ar-EG' : 'en-GB', {
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(date);
}

function roleLabel(roleKey) {
  // The leave chain reads: the substitute, then the direct manager, then the
  // owner of the factory (صاحب المعمل).
  const map = {
    substitute: t('appr.role.substitute'),
    department_manager: t('appr.role.department_manager'),
    owner: t('appr.role.owner'),
    hr_manager: t('appr.role.hr_manager'),
    finance_manager: t('appr.role.finance_manager'),
    accountant: t('appr.role.accountant'),
    super_admin: t('appr.role.super_admin'),
  };
  return map[roleKey] || roleKey;
}

export { modal, clear };
