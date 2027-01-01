import { api } from '../api.js';
import i18n from '../i18n.js';
import { h, card, pageHead, table, statusBadge, emptyState, field, icon, input, select, toast, modal, confirmDialog, employeePicker } from '../ui.js';

import { shiftWithHours } from './employee-pay-card.js';

const t = (key, fallback) => i18n.t(key, fallback);
const list = (names) => names.join(i18n.lang === 'ar' ? '، ' : ', ');

/**
 * Departments and who manages each of them.
 *
 * A department says how it is managed, in the lab's own words: by the manager of
 * the shift (the chemists), by one manager, by a manager for each shift, or by
 * several who stand in for each other (PCR). The chemists' managers are named once
 * on their shift, above the list, and every chemists' department shows them.
 *
 * HR edits the departments; the owner and the system manager choose the managers.
 */
const SCOPES = ['shift', 'department', 'department_shift', 'team'];

export async function renderDepartments(ctx) {
  const showArchived = location.hash.includes('archived');
  const [data, employees, suggestions, shifts] = await Promise.all([
    api.departments(showArchived ? { include_archived: '1' } : {}),
    api.employees({ pageSize: 200 }).catch(() => ({ items: [] })),
    (ctx.user.permissions || []).includes('org.manage') ? api.departmentSuggestions().catch(() => ({ items: [] })) : { items: [] },
    api.shifts().catch(() => ({ items: [] })),
  ]);
  const people = employees.items || [];
  const shiftList = shifts.items || [];
  const { canChooseManagers, canEdit } = data;
  const canEditShifts = (ctx.user.permissions || []).includes('shifts.manage');

  const personOptions = (none) => [{ value: '', label: none }].concat(people.map((person) => ({ value: person.id, label: `${i18n.pick(person, 'name')} · ${person.code}` })));
  const picker = (value, onChange, none = t('dept.noManager')) => employeePicker({ value: value || '', searchPlaceholder: t('common.searchEmployee'), options: personOptions(none), onChange });

  /* --------------------------- who is still missing ------------------------ */

  const gapText = (gap) => {
    const where = gap.shiftId ? i18n.pick(gap, 'shift') : gap.why === 'no_shift' ? t('deptGap.noShift') : '';
    return [where, `${i18n.fmtNumber(gap.people)} ${t('deptGap.people')}`, gap.why === 'no_account' ? t('deptGap.noAccount') : null].filter(Boolean).join(' · ');
  };
  const withGaps = data.items.filter((unit) => unit.gaps.length);
  const gapsCard = withGaps.length
    ? card({
        title: t('deptGap.title'),
        sub: t('deptGap.sub'),
        body: withGaps.map((unit) =>
          h(
            'div',
            { class: 'approval-item' },
            h('span', { class: 'gap-mark' }, icon('alert', { size: 18 })),
            h(
              'div',
              { class: 'body' },
              h('div', { class: 'title' }, i18n.pick(unit, 'name')),
              unit.gaps.map((gap) => h('div', { class: 'meta' }, gapText(gap))),
            ),
            // The chemists' manager is on the shift card, right below.
            canChooseManagers && unit.managerScope !== 'shift'
              ? h('button', { class: 'btn ghost sm', type: 'button', onclick: () => openUnitForm(unit) }, t('dept.choose'))
              : null,
          ),
        ),
      })
    : null;

  /* ------------------------------- unit form ------------------------------ */

  function openUnitForm(existing) {
    const nameAr = input({ value: existing?.nameAr || '' });
    const nameEn = input({ value: existing?.nameEn || '', dir: 'ltr' });
    const code = input({ value: existing?.code || '', placeholder: 'D-001', dir: 'ltr' });
    const branch = select({
      value: existing?.branchId || '',
      options: [{ value: '', label: t('dept.noBranch') }].concat((data.branches || []).map((row) => ({ value: row.id, label: i18n.pick(row, 'name') }))),
    });
    const chemists = h('input', { type: 'checkbox', checked: Boolean(existing?.isChemists) });

    // How it is managed goes with who manages it: the same people choose both.
    const mayChooseWay = canChooseManagers || !existing;
    let scope = existing?.managerScope || 'department';
    const scopeList = h(
      'div',
      { class: 'scope-list', role: 'radiogroup', 'aria-label': t('dept.how') },
      SCOPES.map((key) =>
        h(
          'label',
          { class: 'scope-option' },
          h('input', { type: 'radio', name: 'dept-scope', value: key, checked: key === scope, disabled: !mayChooseWay, onchange: () => { scope = key; paintScope(); } }),
          h('span', {}, h('b', {}, t(`deptScope.${key}`)), h('small', {}, t(`deptScope.${key}.hint`))),
        ),
      ),
    );

    const single = picker(existing?.manager?.id);
    const rows = new Map((existing?.shiftRows || []).map((row) => [Number(row.shiftId), row]));
    const perShift = shiftList.map((shift) => ({ shift, ...picker(existing?.managerScope === 'department_shift' ? rows.get(Number(shift.id))?.manager?.id : '') }));
    const team = (existing?.team || []).map((seat) => ({ id: seat.id, shiftId: seat.shiftId || null, person: seat }));
    const teamBox = h('div', { class: 'grid', style: { gap: '10px' } });
    function paintTeam() {
      const adder = picker('', undefined, t('common.selectEmployee'));
      const shiftSelect = (value, onChange) =>
        select({ value: value || '', 'aria-label': t('common.shift'), options: [{ value: '', label: t('position.everyShift') }].concat(shiftList.map((shift) => ({ value: shift.id, label: i18n.pick(shift, 'name') }))), onChange });
      const newShift = shiftSelect('');
      teamBox.replaceChildren(
        ...team.map((row, i) =>
          h(
            'div',
            { class: 'team-row' },
            h('b', {}, i18n.pick(row.person, 'name')),
            shiftSelect(row.shiftId, (value) => { row.shiftId = value ? Number(value) : null; }),
            h('button', { class: 'btn ghost sm', type: 'button', onclick: () => { team.splice(i, 1); paintTeam(); } }, t('common.delete')),
          ),
        ),
        h(
          'div',
          { class: 'team-add' },
          adder.wrap,
          newShift,
          h(
            'button',
            {
              class: 'btn soft sm',
              type: 'button',
              onclick: () => {
                const person = people.find((row) => String(row.id) === String(adder.value()));
                if (!person) {
                  toast(t('dept.pickPerson'), 'error');
                  return;
                }
                const shiftId = newShift.value ? Number(newShift.value) : null;
                if (!team.some((row) => row.id === person.id && row.shiftId === shiftId)) team.push({ id: person.id, shiftId, person });
                paintTeam();
              },
            },
            icon('plus', { size: 15 }),
            t('dept.addManager'),
          ),
        ),
      );
    }
    paintTeam();

    const chemistNames = () =>
      h(
        'div',
        { class: 'kv' },
        shiftList.flatMap((shift) => [h('span', { class: 'k' }, i18n.pick(shift, 'name')), h('span', { class: 'v' }, shift.manager ? i18n.pick(shift.manager, 'name') : t('dept.noManager'))]),
      );
    const readOnly = () => h('div', { class: 'hint' }, existing ? `${t('dept.managersNow')}: ${managersText(existing) || t('dept.noManager')}. ${t('dept.managersByOwner')}` : t('dept.managersByOwner'));
    const blocks = {
      shift: () => field(t('dept.chemistManagers'), chemistNames(), t('dept.chemistManagersHint')),
      department: () => field(t('dept.oneManager'), single.wrap),
      department_shift: () => field(t('dept.shiftManagers'), h('div', { class: 'grid', style: { gap: '12px' } }, perShift.map((row) => h('div', { class: 'seat-row' }, h('b', { class: 'seat-name' }, i18n.pick(row.shift, 'name')), row.wrap)))),
      team: () => field(t('dept.teamManagers'), teamBox, t('dept.teamHint')),
    };
    const scopeBody = h('div', {});
    function paintScope() {
      scopeBody.replaceChildren(scope !== 'shift' && !canChooseManagers ? readOnly() : blocks[scope]());
    }
    paintScope();

    // Whether the department works on a shift at all: a closed shift takes no attendance.
    const open = shiftList.map((shift) => ({ shift, box: h('input', { type: 'checkbox', checked: rows.get(Number(shift.id))?.isOpen ?? true }) }));

    const save = h('button', { class: 'btn primary', type: 'button' }, t('common.save'));
    save.onclick = async () => {
      if (canEdit && !nameAr.value.trim()) {
        toast(t('err.required'), 'error');
        return;
      }
      const payload = {
        ...(canEdit
          ? {
              name_ar: nameAr.value.trim(),
              name_en: nameEn.value.trim(),
              code: code.value.trim() || undefined,
              branch_id: branch.value ? Number(branch.value) : null,
              is_chemists: chemists.checked,
            }
          : {}),
        ...(mayChooseWay ? { manager_scope: scope } : {}),
        ...(canChooseManagers && scope === 'department' ? { manager_employee_id: single.value() ? Number(single.value()) : null } : {}),
        ...(canChooseManagers && scope === 'team' ? { team: team.map((row) => ({ employee_id: row.id, shift_id: row.shiftId })) } : {}),
      };
      const shiftRows = shiftList.map((shift, i) => ({
        shift_id: shift.id,
        ...(canEdit ? { is_open: open[i].box.checked } : {}),
        ...(canChooseManagers && scope === 'department_shift' ? { manager_employee_id: perShift[i].value() ? Number(perShift[i].value()) : null } : {}),
      }));
      if (canEdit || (canChooseManagers && scope === 'department_shift')) payload.shifts = shiftRows;
      save.disabled = true;
      try {
        if (existing) await api.updateDepartment(existing.id, payload);
        else await api.createDepartment(payload);
        toast(existing ? t('dept.updated') : t('dept.created'), 'success');
        dialog.close();
        ctx.refresh();
      } catch (error) {
        toast(error.message, 'error', 6000);
        save.disabled = false;
      }
    };

    const dialog = modal({
      title: existing ? `${canEdit ? t('dept.edit') : t('dept.choose')} · ${i18n.pick(existing, 'name')}` : t('dept.add'),
      wide: true,
      content: h(
        'div',
        { class: 'grid', style: { gap: '16px' } },
        // Whoever only chooses managers sees only that.
        canEdit && h('div', { class: 'grid cols-2', style: { gap: '12px' } }, field(`${t('dept.nameAr')} *`, nameAr), field(t('dept.nameEn'), nameEn), field(t('dept.code'), code), field(t('dept.branch'), branch)),
        canEdit && h('label', { class: 'tick-line' }, chemists, h('span', {}, h('b', {}, t('dept.isChemists')), h('small', {}, t('dept.isChemistsHint')))),
        field(t('dept.how'), scopeList),
        scopeBody,
        canEdit && field(t('dept.openShifts'), h('div', { class: 'type-chips' }, open.map(({ shift, box }) => h('label', { class: 'type-chip' }, box, h('span', {}, i18n.pick(shift, 'name'))))), t('dept.openShiftsHint')),
      ),
      footer: [h('button', { class: 'btn ghost', type: 'button', onclick: () => dialog.close() }, t('common.cancel')), save],
    });
  }

  /* ----------------------- the chemists' managers ------------------------- */

  function openShiftForm() {
    const nameAr = input({});
    const nameEn = input({ dir: 'ltr' });
    const start = input({ type: 'time', value: '07:00' });
    const end = input({ type: 'time', value: '15:00' });
    const save = h('button', { class: 'btn primary', type: 'button' }, t('common.save'));
    save.onclick = async () => {
      if (!nameAr.value.trim()) {
        toast(t('err.required'), 'error');
        return;
      }
      save.disabled = true;
      try {
        await api.createShift({ name_ar: nameAr.value.trim(), name_en: nameEn.value.trim(), start_time: start.value, end_time: end.value });
        toast(t('shift.created'), 'success');
        dialog.close();
        ctx.refresh();
      } catch (error) {
        toast(error.message, 'error', 5000);
        save.disabled = false;
      }
    };
    const dialog = modal({
      title: t('shift.add'),
      content: h('div', { class: 'grid cols-2', style: { gap: '12px' } }, field(`${t('shift.nameAr')} *`, nameAr), field(t('shift.nameEn'), nameEn), field(t('shift.start'), start), field(t('shift.end'), end)),
      footer: [h('button', { class: 'btn ghost', type: 'button', onclick: () => dialog.close() }, t('common.cancel')), save],
    });
  }

  /** Takes effect when it is confirmed: two accounts change with it. */
  async function nameShiftManager(shift, control) {
    const next = control.value() ? Number(control.value()) : null;
    if (next === (shift.managerEmployeeId || null)) return;
    const person = people.find((row) => row.id === next);
    const ok = await confirmDialog({
      title: `${t('dept.chemistManager')} · ${i18n.pick(shift, 'name')}`,
      text: person
        ? `${i18n.pick(person, 'name')} ${t('dept.takesShift')}${shift.manager ? ` ${t('dept.insteadOf')} ${i18n.pick(shift.manager, 'name')}` : ''}. ${t('position.effect')}`
        : t('dept.emptyShift'),
    });
    if (!ok) return;
    try {
      await api.updateShift(shift.id, { manager_employee_id: next });
      toast(t('shift.saved'), 'success');
    } catch (error) {
      toast(error.message, 'error', 6000);
    }
    ctx.refresh();
  }

  const shiftsCard = card({
    title: t('dept.chemistManagers'),
    sub: t('dept.chemistManagersSub'),
    actions: canEditShifts ? h('button', { class: 'btn ghost sm', type: 'button', onclick: () => openShiftForm() }, t('shift.add')) : null,
    body: shiftList.length
      ? h(
          'div',
          { class: 'grid cols-3 shift-managers' },
          shiftList.map((shift) => {
            const control = canChooseManagers ? picker(shift.managerEmployeeId) : null;
            // Searching also moves the choice, so nothing is saved until this is pressed.
            const save = h('button', { class: 'btn primary sm', type: 'button', hidden: true, style: { justifySelf: 'start' }, onclick: () => nameShiftManager(shift, control) }, t('common.save'));
            const changed = () => { save.hidden = String(control.value() || '') === String(shift.managerEmployeeId || ''); };
            control?.wrap.addEventListener('input', changed);
            control?.wrap.addEventListener('change', changed);
            return h(
              'div',
              { class: 'shift-manager' },
              h('b', {}, shiftWithHours(shift)),
              h('div', { class: 'hint' }, `${i18n.fmtNumber(shift.chemistCount)} ${t('dept.chemistsOn')}`),
              control ? [control.wrap, save] : h('div', {}, shift.manager ? i18n.pick(shift.manager, 'name') : t('dept.noManager')),
            );
          }),
        )
      : emptyState(t('shift.empty'), t('shift.add')),
  });

  /* ------------------------------- units list ----------------------------- */

  /** Who manages a department, in one line, read from the same place his requests go by. */
  function managersText(unit) {
    if (unit.managerScope === 'department') return unit.manager ? i18n.pick(unit.manager, 'name') : '';
    if (unit.managerScope === 'team') {
      return list(unit.team.map((seat) => `${i18n.pick(seat, 'name')}${seat.shiftId ? ` (${i18n.pick(shiftList.find((shift) => shift.id === seat.shiftId) || {}, 'name')})` : ''}`));
    }
    const on = new Map();
    for (const row of unit.shiftRows) if (row.manager) on.set(row.manager.id, [...(on.get(row.manager.id) || []), row]);
    return list([...on.values()].map((held) => `${i18n.pick(held[0].manager, 'name')} (${list(held.map((row) => i18n.pick(row, 'name')))})`));
  }

  async function archive(department) {
    const confirmed = await confirmDialog({
      title: t('dept.archiveConfirm'),
      text: `${i18n.pick(department, 'name')} — ${t('dept.archiveHint')}`,
      confirmLabel: t('dept.archive'),
      danger: true,
    });
    if (!confirmed) return;
    try {
      await api.archiveDepartment(department.id);
      toast(t('dept.archivedMsg'), 'success');
      ctx.refresh();
    } catch (error) {
      toast(error.message, 'error', 6000);
    }
  }

  async function restore(department) {
    try {
      await api.restoreDepartment(department.id);
      toast(t('dept.updated'), 'success');
      ctx.refresh();
    } catch (error) {
      toast(error.message, 'error');
    }
  }

  const pending = (suggestions.items || []).filter((unit) => !unit.exists);
  // Only while something is missing: a lab that has them all needs no list of ideas.
  const suggestionsCard = canEdit && pending.length
    ? card({
        title: t('dept.suggestTitle'),
        sub: t('dept.suggestHint'),
        body: h(
          'div',
          { class: 'btn-row', style: { gap: '8px' } },
          pending.map((unit) =>
            h(
              'button',
              {
                class: 'btn sm ghost',
                type: 'button',
                onclick: async () => {
                  try {
                    await api.createDepartment({ name_ar: unit.nameAr, name_en: unit.nameEn });
                    toast(t('dept.suggestAddedMsg'), 'success');
                    ctx.refresh();
                  } catch (error) {
                    toast(error.message, 'error', 5000);
                  }
                },
              },
              `${i18n.pick(unit, 'name')} +`,
            ),
          ),
        ),
      })
    : null;

  const listCard = card({
    title: t('dept.listTitle'),
    sub: `${i18n.fmtNumber(data.items.length)} ${t('common.results')}`,
    flush: true,
    actions: [
      h('button', { class: 'btn ghost sm', type: 'button', onclick: () => ctx.navigate(showArchived ? '#/departments' : '#/departments?archived') }, showArchived ? t('dept.active') : t('dept.showArchived')),
      canEdit ? h('button', { class: 'btn primary sm', type: 'button', onclick: () => openUnitForm(null) }, t('dept.add')) : null,
    ],
    body: table({
      pageSize: 0,
      columns: [
        {
          label: t('dept.unit'),
          render: (row) => h('div', {}, h('b', {}, i18n.pick(row, 'name')), h('div', { class: 'hint' }, `${row.code}${row.isChemists ? ` · ${t('dept.chemistsTag')}` : ''}`)),
        },
        {
          label: t('dept.managers'),
          render: (row) =>
            h(
              'div',
              {},
              managersText(row) || h('span', { class: 'muted' }, t('dept.noManager')),
              row.gaps.map((gap) => h('div', { class: 'gap-line' }, `${t('deptGap.short')}: ${gapText(gap)}`)),
            ),
        },
        { label: t('dept.how'), render: (row) => t(`deptScope.${row.managerScope}`) },
        { label: t('dept.employees'), align: 'end', render: (row) => i18n.fmtNumber(row.employeeCount) },
        ...(showArchived ? [{ label: t('common.status'), render: (row) => statusBadge(row.isActive ? 'active' : 'archived') }] : []),
        {
          label: t('common.actions'),
          render: (row) =>
            h(
              'div',
              { class: 'btn-row', style: { flexWrap: 'nowrap' } },
              h('button', { class: 'btn sm ghost', type: 'button', onclick: () => openUnitForm(row) }, canEdit ? t('dept.edit') : t('dept.choose')),
              canEdit ? h('button', { class: 'btn sm ghost', type: 'button', onclick: () => (row.isActive ? archive(row) : restore(row)) }, row.isActive ? t('dept.archive') : t('dept.restore')) : null,
            ),
        },
      ],
      rows: data.items,
      empty: emptyState(t('dept.empty'), t('dept.add')),
    }),
  });

  return h('div', {}, pageHead({ title: t('dept.title'), sub: t('dept.pageSub') }), h('div', { class: 'grid', style: { gap: '16px' } }, gapsCard, shiftsCard, listCard, suggestionsCard));
}
