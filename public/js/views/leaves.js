import { api } from '../api.js';
import i18n from '../i18n.js';
import { h, card, pageHead, table, statusBadge, toneBadge, emptyState, field, input, select, textarea, toast, modal, icon, employeePicker, confirmDialog } from '../ui.js';
import { can } from '../app.js';
import { chargesText, daysText } from '../leave-days.js';
import { ownRequest, seatText, stepsButton, turnText } from '../request-steps.js';
import { photoField, reportView } from '../photo-field.js';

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
  // An account with no employee file has no leave of its own: it reads the others'.
  const own = Boolean(ctx.user.employeeId);
  const seesTeam = can(['leaves.view_all', 'leaves.view_department']);
  const [balances, leaves, myShifts] = await Promise.all([
    own ? api.balances().catch(() => ({ balances: [] })) : { balances: [] },
    api.leaves({}),
    own ? api.leaveShifts().catch(() => ({ items: [] })) : { items: [] },
  ]);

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

  /* -------------------------------- lists -------------------------------- */
  const daysCell = (row) => {
    const cost = chargesText(row.charges);
    return h('div', {}, daysText(row.days), cost ? h('div', { class: 'cell-sub' }, cost) : null);
  };
  const statusCell = (row) => h('div', {}, statusBadge(row.status), row.turn ? h('div', { class: 'cell-sub' }, turnText(row.turn)) : null);

  async function cancel(row) {
    const sure = await confirmDialog({
      title: t('leaveAsk.cancelTitle'),
      text: `${i18n.pick(row, 'leaveType')} · ${range(row)}. ${t('leaveAsk.cancelText')}`,
      confirmLabel: t('leave.cancel'),
      cancelLabel: t('leaveAsk.keep'),
      danger: true,
    });
    if (!sure) return;
    try {
      await api.cancelLeave(row.id);
      toast(t('common.cancelled'), 'info');
      ctx.refresh();
    } catch (error) {
      toast(error.message, 'error', 5000);
    }
  }

  /** The report came after the request: its photos are added while it waits. */
  function addPhotos(row) {
    const photos = photoField({ max: row.photosLeft, label: t('report.add'), hint: t('report.hint') });
    const send = h('button', { class: 'btn primary', type: 'button' }, t('report.send'));
    const dialog = modal({
      title: t('report.addLater'),
      sub: `${i18n.pick(row, 'leaveType')} · ${range(row)}`,
      content: photos.el,
      footer: [h('button', { class: 'btn ghost', type: 'button', onclick: () => dialog.close() }, t('common.cancel')), send],
    });
    send.addEventListener('click', async () => {
      send.disabled = true;
      try {
        await photos.ready();
        await api.post(`/api/leaves/${row.id}/photos`, { photos: photos.value() });
        dialog.close();
        toast(t('report.added'), 'success');
        ctx.refresh();
      } catch (error) {
        toast(error.message, 'error', 5000);
        send.disabled = false;
      }
    });
  }
  const openReport = (row) => modal({ title: t('report.report'), sub: `${i18n.pick(row.employee, 'name')} · ${range(row)}`, content: reportView(row.report) });

  const range = (row) => (row.startDate === row.endDate ? i18n.fmtDate(row.startDate) : `${i18n.fmtDate(row.startDate)} — ${i18n.fmtDate(row.endDate)}`);
  const mine = leaves.items.filter((r) => r.employee.id === ctx.user.employeeId);
  const myList = card({
    title: t('leave.myRequests'),
    flush: true,
    body: mine.length
      ? mine.map((row) =>
          ownRequest({
            title: `${i18n.pick(row, 'leaveType')} · ${range(row)}`,
            details: [
              [daysText(row.days), chargesText(row.charges)].filter(Boolean).join(': '),
              row.substitute ? `${t('leave.substitute')}: ${i18n.pick(row.substitute, 'name')}` : '',
              row.report ? reportView(row.report) : '',
            ],
            status: row.status,
            turn: row.turn,
            approvalId: row.approvalRequestId,
            actions: [
              row.photosLeft ? h('button', { class: 'btn sm ghost', type: 'button', onclick: () => addPhotos(row) }, icon('plus'), t('report.addLater')) : null,
              ['pending', 'approved'].includes(row.status) ? h('button', { class: 'btn sm ghost', onclick: () => cancel(row) }, t('leave.cancel')) : null,
            ],
          }),
        )
      : emptyState(t('leaveAsk.none'), t('leaveAsk.noneHint'), 'calendar'),
  });

  const teamTable = seesTeam
    ? card({
        title: t('leave.allRequests'),
        flush: true,
        body: table({
          columns: [
            { label: t('common.employee'), render: (r) => i18n.pick(r.employee, 'name') },
            { label: t('common.department'), render: (r) => i18n.pick(r.employee, 'department') },
            {
              label: t('leave.type'),
              render: (r) =>
                r.report
                  ? h('div', {}, i18n.pick(r, 'leaveType'), h('div', { class: 'cell-sub' }, h('button', { class: 'btn sm ghost', type: 'button', onclick: () => openReport(r) }, t('report.open'))))
                  : i18n.pick(r, 'leaveType'),
            },
            { label: t('leave.start'), render: (r) => i18n.fmtDate(r.startDate) },
            { label: t('leave.end'), render: (r) => i18n.fmtDate(r.endDate) },
            { label: t('leave.days'), render: daysCell },
            { label: t('leave.substituteCol'), render: (r) => (r.substitute ? i18n.pick(r.substitute, 'name') : '—') },
            { label: t('common.status'), render: statusCell },
            { label: '', render: (r) => stepsButton(r.approvalRequestId) || '—' },
          ],
          rows: leaves.items,
          empty: emptyState(t('leaveAsk.noTeam'), '', 'calendar'),
          search: t('common.searchByName'),
        }),
      })
    : null;

  return h(
    'div',
    {},
    pageHead({ title: t('leave.title'), sub: t('leave.sub') }),
    own ? balanceCards : null,
    own ? h('div', { class: 'grid split-1-2', style: { marginBlockStart: '16px' } }, requestCard(ctx, myShifts.items || []), myList) : null,
    teamTable ? h('div', { style: { marginBlockStart: own ? '16px' : '0' } }, teamTable) : null,
    can('leave_days.manage') ? balanceCheckCard() : null,
  );
}

/**
 * Asking for leave. Before it is sent the form says how many of the days cost
 * nothing, what the rest come off, and who signs, all as the server answers it.
 */
function requestCard(ctx, shifts) {
  const typeSelect = select({
    options: ctx.meta.leaveTypes.map((lt) => ({ value: lt.id, label: i18n.pick(lt, 'name') })),
  });
  const startInput = input({ type: 'date' });
  const endInput = input({ type: 'date' });
  const reasonInput = textarea({ placeholder: t('leave.reason'), rows: 3 });
  const contactInput = input({ placeholder: t('leave.contact') });
  const attachmentInput = input({ placeholder: t('leave.attachmentNote') });
  const photos = photoField({ label: t('report.add'), hint: t('report.hint') });
  const attachmentField = h('div', {}, field(t('report.photos'), photos.el), field(t('leave.attachmentNote'), attachmentInput));
  const pickedType = () => ctx.meta.leaveTypes.find((lt) => Number(lt.id) === Number(typeSelect.value));

  // A request names the shifts it takes the employee away from. With one shift
  // there is nothing to choose.
  const shiftBoxes = shifts.map((shift) => h('input', { type: 'checkbox', value: shift.id, checked: true }));
  const shiftsField = field(
    t('leave.shifts'),
    h(
      'div',
      {},
      shifts.map((shift, i) =>
        h('label', { class: 'pick-row' }, shiftBoxes[i], h('span', {}, `${i18n.pick(shift, 'name')} · ${shift.startTime}–${shift.endTime}`)),
      ),
    ),
    t('leaveAsk.shiftsHint'),
  );
  const shiftIds = () => shiftBoxes.filter((box) => box.checked).map((box) => Number(box.value));

  const substituteBox = h('div', {});
  let substitute = { value: () => '' };
  let mustName = false;
  async function drawSubstitute() {
    const chosen = substitute.value();
    const answer = await api.get(`/api/leaves/substitutes?shift_ids=${shiftIds().join(',')}`).catch((error) => {
      toast(error.message, 'error', 5000);
      return null;
    });
    if (!answer) return;
    mustName = answer.items.length > 0;
    const team = answer.kind === 'team_manager';
    if (!mustName) {
      substitute = { value: () => '' };
      const why = team ? 'leaveAsk.nobodyTeam' : answer.kind === 'employee' ? 'leaveAsk.nobody' : null;
      substituteBox.replaceChildren(...(why ? [field(t('leave.substitute'), h('div', { class: 'hint' }, t(why)))] : []));
      return;
    }
    substitute = employeePicker({
      value: answer.items.some((person) => String(person.id) === chosen) ? chosen : '',
      searchPlaceholder: t('common.searchEmployee', 'ابحث بالاسم أو الكود'),
      options: [{ value: '', label: '—' }].concat(
        answer.items.map((person) => ({
          value: person.id,
          label: [
            i18n.pick(person, 'name'),
            i18n.pick(person, 'jobTitle'),
            person.partly ? t('leaveAsk.partly') : '',
            person.hasAccount ? '' : t('leave.noAccount'),
          ].filter(Boolean).join(' · '),
        })),
      ),
      onChange: () => preview(),
    });
    const hint = [
      t(team ? 'leaveAsk.subManagerHint' : 'leaveAsk.subColleague'),
      answer.items.some((person) => !person.hasAccount) ? t('leave.noAccountHint') : '',
    ].filter(Boolean).join('. ');
    substituteBox.replaceChildren(field(t(team ? 'leaveAsk.subManager' : 'leave.substitute'), substitute.wrap, hint));
  }

  const previewBox = h('div', { class: 'leave-count', 'aria-live': 'polite' });
  const say = (text) => previewBox.replaceChildren(h('div', { class: 'hint' }, text));
  let asked = 0;
  async function preview() {
    const turn = (asked += 1);
    if (!startInput.value || !shiftIds().length) {
      say(t(startInput.value ? 'leave.pickShifts' : 'leaveAsk.pickDates'));
      return;
    }
    if (!previewBox.querySelector('.leave-total')) say(t('leaveAsk.counting'));
    const query = new URLSearchParams({
      leave_type_id: typeSelect.value,
      start_date: startInput.value,
      end_date: endInput.value || startInput.value,
      shift_ids: shiftIds().join(','),
      ...(substitute.value() ? { substitute_employee_id: substitute.value() } : {}),
    });
    try {
      const answer = await api.get(`/api/leaves/preview?${query}`);
      if (turn === asked) previewBox.replaceChildren(...countLines(answer, mustName && !substitute.value()).filter(Boolean));
    } catch (error) {
      if (turn === asked) previewBox.replaceChildren(h('div', { class: 'error-text' }, error.message));
    }
  }

  function syncType() {
    attachmentField.style.display = pickedType()?.requiresAttachment ? '' : 'none';
    preview();
  }
  typeSelect.addEventListener('change', syncType);
  for (const box of [startInput, endInput]) box.addEventListener('change', preview);
  for (const box of shiftBoxes) {
    box.addEventListener('change', async () => {
      if (shiftIds().length) await drawSubstitute();
      preview();
    });
  }

  async function send() {
    await photos.ready();
    const missing =
      (!startInput.value && 'err.required') ||
      (!shiftIds().length && 'leave.pickShifts') ||
      (mustName && !substitute.value() && 'leaveAsk.pickSub') ||
      (pickedType()?.requiresAttachment && !attachmentInput.value.trim() && !photos.value().length && 'report.needed');
    if (missing) {
      toast(t(missing), 'error', 5000);
      return;
    }
    try {
      const result = await api.requestLeave({
        leave_type_id: Number(typeSelect.value),
        start_date: startInput.value,
        end_date: endInput.value || startInput.value,
        reason: reasonInput.value,
        contact_during_leave: contactInput.value,
        substitute_employee_id: Number(substitute.value()) || undefined,
        shift_ids: shiftIds(),
        // Typed or chosen for a sick leave, then the type was changed: it is not this leave's.
        ...(pickedType()?.requiresAttachment ? { attachment_note: attachmentInput.value.trim() || undefined, photos: photos.value() } : {}),
      });
      toast(`${t('leaveAsk.sent')} · ${chargesText(result)}`, 'success', 5000);
      ctx.refresh();
    } catch (error) {
      toast(error.message, 'error', 5000);
    }
  }

  syncType();
  drawSubstitute().then(preview);
  return card({
    title: t('leave.request'),
    sub: t('leaveAsk.sub'),
    body: [
      h('div', { class: 'field-row' }, field(t('leave.type'), typeSelect), field(t('leave.contact'), contactInput)),
      h('div', { class: 'field-row' }, field(t('leave.start'), startInput), field(t('leave.end'), endInput)),
      shifts.length > 1 ? shiftsField : null,
      substituteBox,
      attachmentField,
      field(t('leave.reason'), reasonInput),
      previewBox,
      h('div', { class: 'btn-row' }, h('button', { class: 'btn primary', onclick: send }, t('common.submit'))),
    ],
  });
}

/** The answer of the server about a leave nobody sent yet, in lines. `unnamed`: his substitute is still to be chosen. */
function countLines(answer, unnamed) {
  return [
    h('div', { class: 'leave-total' }, `${t('leaveAsk.total')}: ${daysText(answer.days)}`),
    h(
      'div',
      { class: 'chip-row' },
      ['free', 'balance', 'pay']
        .filter((kind) => answer[kind] > 0)
        .map((kind) => h('span', { class: `badge ${{ free: 'green', balance: 'orange', pay: 'red' }[kind]}` }, chargesText({ [kind]: answer[kind] }))),
    ),
    h(
      'div',
      { class: 'hint' },
      answer.isSick ? t('leaveAsk.sickFree') : `${t(`leaveAsk.allowed.${answer.period}`)}: ${daysText(answer.allowed)}`,
    ),
    answer.holidays.length
      ? h('div', { class: 'hint' }, `${t('cal.inLeave')}: ${answer.holidays.map((day) => `${i18n.pick(day, 'name')} (${i18n.fmtDate(day.date, { year: undefined })}${day.isExpected ? `${i18n.lang === 'ar' ? '،' : ','} ${t('cal.expected')}` : ''})`).join(i18n.lang === 'ar' ? '، ' : ', ')}`)
      : null,
    ...answer.short.map((row) =>
      h(
        'div',
        { class: 'error-text' },
        `${t('leaveAsk.short')} ${i18n.pick(row, 'name')}: ${t('leaveAsk.needs')} ${daysText(row.requested)}${i18n.lang === 'ar' ? '،' : ','} ${t('leaveAsk.has')} ${daysText(Math.max(0, row.available))}`,
      ),
    ),
    h('div', { class: 'hint' }, `${t('leaveAsk.signers')}: ${signersText(unnamed ? [{ approverRole: 'substitute', people: [] }, ...answer.steps] : answer.steps)}`),
  ];
}

/** «البديل (فلان)، ثم المدير المباشر (فلان)»: who signs, in order. */
function signersText(steps) {
  return steps
    .filter((step) => step.state !== 'skipped')
    .map((step) => {
      const who = step.waitsOnSystem ? t('seat.super_admin') : step.people.map((person) => i18n.pick(person, 'name')).join(` ${t('road.or')} `);
      return who && who !== t(`seat.${step.approverRole}`) ? `${seatText(step)} (${who})` : seatText(step);
    })
    .join(i18n.lang === 'ar' ? '، وبعده ' : ', then ');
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

export { modal };
