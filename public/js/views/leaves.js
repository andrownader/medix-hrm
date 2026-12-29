import { api } from '../api.js';
import i18n from '../i18n.js';
import { h, card, pageHead, table, statusBadge, toneBadge, emptyState, field, input, select, textarea, toast, modal, employeePicker } from '../ui.js';

const t = (key, fallback) => i18n.t(key, fallback);

/**
 * A balance with nothing granted and nothing taken says nothing, and a person on
 * one shift had one for every other shift. Each leave type keeps at least a card.
 */
function worthShowing(list) {
  const kind = (b) => b.key || b.leave_type_id;
  const used = list.filter((b) => Number(b.entitled_days) > 0 || Number(b.used_days) > 0);
  const kinds = new Set(used.map(kind));
  for (const b of list) {
    if (kinds.has(kind(b))) continue;
    kinds.add(kind(b));
    used.push(b);
  }
  return used;
}

export async function renderLeaves(ctx) {
  const [balances, mine, all, colleagues, myShifts] = await Promise.all([
    api.balances().catch(() => ({ balances: [] })),
    api.leaves({}).catch(() => ({ items: [] })),
    canSeeTeam(ctx) ? api.leaves({}).catch(() => ({ items: [] })) : Promise.resolve(null),
    api.substitutes().catch(() => ({ items: [] })),
    api.leaveShifts().catch(() => ({ items: [] })),
  ]);

  const isManagerView = canSeeTeam(ctx);

  const balanceCards = h(
    'div',
    { class: 'grid kpi' },
    worthShowing(balances.balances).map((b) =>
      h(
        'div',
        { class: 'stat' },
        h(
          'div',
          { class: 'stat-top' },
          h(
            'div',
            { class: 'stat-label' },
            `${i18n.pick(b, 'name')}${b.shiftAr || b.shiftEn ? ` · ${i18n.pick({ shiftAr: b.shiftAr, shiftEn: b.shiftEn }, 'shift')}` : ''}`,
          ),
        ),
        h(
          'div',
          { class: 'stat-value num' },
          b.unlimited
            ? i18n.fmtNumber(b.used_days)
            : i18n.fmtNumber(Math.max(0, Number(b.entitled_days) + Number(b.carried_over) - Number(b.used_days))),
        ),
        h(
          'div',
          { class: 'stat-foot' },
          b.unlimited
            ? `${t('leave.daysTaken')} · ${t('leave.unlimited')}`
            : `${t('leave.used')}: ${i18n.fmtNumber(b.used_days)} · ${t('leave.entitled')}: ${i18n.fmtNumber(b.entitled_days)}`,
        ),
        h(
          'div',
          { class: 'progress', style: { marginBlockStart: '10px' } },
          h('span', {
            style: {
              width: b.unlimited
                ? '0%'
                : `${Math.min(100, (Number(b.used_days) / Math.max(1, Number(b.entitled_days))) * 100)}%`,
            },
          }),
        ),
      ),
    ),
  );

  /* ------------------------------ request form --------------------------- */
  const typeSelect = select({
    options: ctx.meta.leaveTypes.map((lt) => ({ value: lt.id, label: i18n.pick(lt, 'name') })),
  });
  const startInput = input({ type: 'date' });
  const endInput = input({ type: 'date' });
  const reasonInput = textarea({ placeholder: t('leave.reason'), rows: 3 });
  const contactInput = input({ placeholder: t('leave.contact') });
  const attachmentInput = input({ placeholder: t('leave.attachmentNote') });
  const attachmentField = field(t('leave.attachmentNote'), attachmentInput);

  // The substitute is required: a colleague from the employee's own department.
  // Colleagues without a login are marked, because they cannot sign the
  // substitute step themselves; the chain skips their step instead of freezing.
  const noAccountCount = colleagues.items.filter((person) => person.hasAccount === false).length;
  const substitutePicker = employeePicker({
    value: '',
    searchPlaceholder: t('common.searchEmployee', 'ابحث بالاسم أو الكود'),
    options: [{ value: '', label: '—' }].concat(
      colleagues.items.map((person) => ({
        value: person.id,
        label: `${i18n.pick(person, 'name')}${
          person.jobTitleAr || person.jobTitleEn ? ` · ${i18n.pick(person, 'jobTitle')}` : ''
        }${person.hasAccount === false ? ` · ${t('leave.noAccount')}` : ''}`,
      })),
    ),
  });
  const substituteSelect = substitutePicker;
  const substituteField = field(
    t('leave.substitute'),
    substitutePicker.wrap,
    noAccountCount
      ? `${t('leave.substituteHint')} ${t('leave.noAccountHint')}`
      : t('leave.substituteHint'),
  );

  // A request names the shifts it takes the employee away from: each one's
  // general manager approves their own part.
  const shiftChecks = (myShifts.items || []).map((shift) => {
    const box = h('input', { type: 'checkbox', value: shift.id, checked: true });
    return h(
      'label',
      { style: { display: 'flex', gap: '8px', alignItems: 'center', marginBlockEnd: '6px' } },
      box,
      h('span', {}, `${i18n.pick(shift, 'name')} · ${shift.startTime}–${shift.endTime}`),
    );
  });
  const shiftsField = field(t('leave.shifts'), h('div', {}, shiftChecks), t('leave.shiftsHint'));

  function selectedShiftIds() {
    return shiftChecks
      .map((node) => node.querySelector('input'))
      .filter((box) => box.checked)
      .map((box) => Number(box.value));
  }

  function syncAttachmentField() {
    const type = ctx.meta.leaveTypes.find((lt) => Number(lt.id) === Number(typeSelect.value));
    const needs = Boolean(type?.requiresAttachment);
    attachmentField.style.display = needs ? '' : 'none';
  }
  typeSelect.addEventListener('change', syncAttachmentField);

  const requestCard = card({
    title: t('leave.request'),
    sub: `${t('leave.hint')} · ${t('leave.chainHint')}`,
    body: [
      h('div', { class: 'field-row' }, field(t('leave.type'), typeSelect), field(t('leave.contact'), contactInput)),
      h('div', { class: 'field-row' }, field(t('leave.start'), startInput), field(t('leave.end'), endInput)),
      substituteField,
      shiftsField,
      attachmentField,
      field(t('leave.reason'), reasonInput),
      h('div', { class: 'hint' }, t('leave.rejectionStops')),
      h(
        'div',
        { class: 'btn-row' },
        h(
          'button',
          {
            class: 'btn primary',
            onclick: async () => {
              if (!startInput.value) {
                toast(t('err.required'), 'error');
                return;
              }
              if (!selectedShiftIds().length) {
                toast(t('leave.pickShifts'), 'error', 5000);
                return;
              }
              if (!substituteSelect.value()) {
                toast(t('leave.substituteRequired'), 'error', 5000);
                return;
              }
              const selectedType = ctx.meta.leaveTypes.find((lt) => Number(lt.id) === Number(typeSelect.value));
              if (selectedType?.requiresAttachment && !attachmentInput.value.trim()) {
                toast(t('leave.attachmentRequired'), 'error', 5000);
                return;
              }
              try {
                const result = await api.requestLeave({
                  leave_type_id: Number(typeSelect.value),
                  start_date: startInput.value,
                  end_date: endInput.value || startInput.value,
                  reason: reasonInput.value,
                  contact_during_leave: contactInput.value,
                  substitute_employee_id: Number(substituteSelect.value()),
                  shift_ids: selectedShiftIds(),
                  attachment_note: attachmentInput.value.trim() || undefined,
                });
                toast(`${t('leave.submitted')} · ${i18n.fmtNumber(result.days)} ${t('common.days')}`, 'success', 5000);
                ctx.refresh();
              } catch (error) {
                toast(error.message, 'error', 5000);
              }
            },
          },
          t('common.submit'),
        ),
      ),
    ],
  });

  /* -------------------------------- tables ------------------------------- */
  const myTable = card({
    title: t('leave.myRequests'),
    flush: true,
    body: table({
      columns: [
        { label: t('leave.type'), render: (r) => i18n.pick(r, 'leaveType') },
        { label: t('leave.start'), render: (r) => i18n.fmtDate(r.startDate) },
        { label: t('leave.end'), render: (r) => i18n.fmtDate(r.endDate) },
        { label: t('leave.days'), align: 'end', render: (r) => i18n.fmtNumber(r.days) },
        { label: t('leave.substituteCol'), render: (r) => (r.substitute ? i18n.pick(r.substitute, 'name') : '—') },
        { label: t('common.status'), render: (r) => statusBadge(r.status) },
        {
          label: t('common.actions'),
          render: (r) =>
            ['pending', 'approved'].includes(r.status)
              ? h(
                  'button',
                  {
                    class: 'btn sm ghost',
                    onclick: async () => {
                      try {
                        await api.cancelLeave(r.id);
                        toast(t('common.cancelled'), 'info');
                        ctx.refresh();
                      } catch (error) {
                        toast(error.message, 'error');
                      }
                    },
                  },
                  t('leave.cancel'),
                )
              : '—',
        },
      ],
      rows: mine.items.filter((r) => r.employee.id === ctx.user.employeeId),
      empty: emptyState(t('common.noData'), t('leave.newRequest')),
      search: t('common.searchByName')
    }),
  });

  const teamTable = isManagerView
    ? card({
        title: t('leave.allRequests'),
        flush: true,
        body: table({
          columns: [
            { label: t('common.employee'), render: (r) => i18n.pick(r.employee, 'name') },
            { label: t('common.department'), render: (r) => i18n.pick(r.employee, 'department') },
            { label: t('leave.type'), render: (r) => i18n.pick(r, 'leaveType') },
            { label: t('leave.start'), render: (r) => i18n.fmtDate(r.startDate) },
            { label: t('leave.end'), render: (r) => i18n.fmtDate(r.endDate) },
            { label: t('leave.days'), align: 'end', render: (r) => i18n.fmtNumber(r.days) },
            { label: t('leave.substituteCol'), render: (r) => (r.substitute ? i18n.pick(r.substitute, 'name') : '—') },
            { label: t('common.status'), render: (r) => statusBadge(r.status) },
            {
              label: '',
              render: (r) =>
                r.status === 'pending' && r.approvalRequestId
                  ? h(
                      'button',
                      { class: 'btn sm primary', onclick: () => ctx.navigate(`#/approvals/${r.approvalRequestId}`) },
                      t('common.view'),
                    )
                  : '—',
            },
          ],
          rows: all?.items || [],
          empty: emptyState(t('common.noData'), ''),
      search: t('common.searchByName')
    }),
      })
    : null;

  syncAttachmentField();

  return h(
    'div',
    {},
    pageHead({ title: t('leave.title'), sub: t('leave.sub') }),
    balanceCards,
    h('div', { class: 'grid split-1-2', style: { marginBlockStart: '16px' } }, requestCard, myTable),
    teamTable ? h('div', { style: { marginBlockStart: '16px' } }, teamTable) : null,
    canSeeTeam(ctx) ? balanceCheckCard() : null,
  );
}

/**
 * Balance check.
 *
 * Every balance is a running number: an approval adds, a cancellation takes back.
 * One missed refund and the person quietly holds days nobody granted. This asks
 * the server to recompute every balance from the approved requests themselves and
 * shows the rows that disagree, so the drift is visible instead of silent.
 */
function balanceCheckCard() {
  const out = h('div', {});
  const run = h(
    'button',
    {
      class: 'btn ghost sm',
      onclick: async () => {
        out.replaceChildren(h('div', { class: 'muted' }, t('common.loading')));
        try {
          const result = await api.balanceCheck();
          if (result.ok) {
            out.replaceChildren(
              h(
                'div',
                { class: 'badge ok' },
                `${t('leave.balancesMatch')} (${i18n.fmtNumber(result.checked)} ${t('leave.balancesChecked')})`,
              ),
            );
            return;
          }
          out.replaceChildren(
            table({
              columns: [
                { label: t('common.employee'), render: (r) => `${i18n.pick(r, 'name')} · ${r.employeeCode || ''}` },
                { label: t('leave.type'), render: (r) => i18n.pick(r, 'type') },
                { label: t('common.shift'), render: (r) => (r.shiftId ? i18n.pick(r, 'shift') : '—') },
                { label: t('leave.yearCol'), align: 'end', render: (r) => i18n.fmtNumber(r.year) },
                { label: t('leave.storedUsed'), align: 'end', render: (r) => i18n.fmtNumber(r.storedUsedDays) },
                { label: t('leave.approvedUsed'), align: 'end', render: (r) => i18n.fmtNumber(r.approvedUsedDays) },
                { label: t('leave.difference'), align: 'end', render: (r) => i18n.fmtNumber(r.difference) },
                {
                  label: t('common.status'),
                  render: (r) =>
                    toneBadge(
                      r.kind === 'missing_balance'
                        ? t('leave.driftMissing')
                        : r.kind === 'over_used'
                          ? t('leave.driftOver')
                          : t('leave.driftUnder'),
                      r.kind === 'missing_balance' ? 'warning' : 'danger',
                    ),
                },
              ],
              rows: result.rows,
              empty: emptyState(t('common.noData'), ''),
            }),
          );
        } catch (error) {
          out.replaceChildren(h('div', { class: 'badge danger' }, error.message));
        }
      },
    },
    t('leave.runBalanceCheck'),
  );
  return h(
    'div',
    { style: { marginBlockStart: '16px' } },
    card({
      title: t('leave.balanceCheck'),
      sub: t('leave.balanceCheckSub'),
      actions: run,
      body: out,
    }),
  );
}

function canSeeTeam(ctx) {
  return (
    ctx.user.role === 'super_admin' ||
    ctx.user.role === 'hr_manager' ||
    ctx.user.role === 'department_manager'
  );
}

export { modal };
