import { api } from '../api.js';
import i18n from '../i18n.js';
import { h, card, pageHead, table, statusBadge, emptyState, field, input, select, toast, modal, confirmDialog, employeePicker } from '../ui.js';

const t = (key, fallback) => i18n.t(key, fallback);

/**
 * Units and shifts.
 *
 * Units (departments) sit inside a shift, and each shift has its own general
 * manager, who is the approver for everyone working that shift. There is no
 * unit-head level.
 *
 * A unit stands alone otherwise: the branch picker is optional, so the screen
 * keeps working whether units sit under branches or not.
 */
export async function renderDepartments(ctx) {
  const showArchived = location.hash.includes('archived');
  const [data, employees, suggestions, shifts] = await Promise.all([
    api.departments(showArchived ? { include_archived: '1' } : {}),
    api.employees({ pageSize: 200 }).catch(() => ({ items: [] })),
    api.departmentSuggestions().catch(() => ({ items: [], note: '' })),
    api.shifts().catch(() => ({ items: [] })),
  ]);

  const people = employees.items || [];
  const branches = data.branches || [];
  const shiftList = shifts.items || [];

  function employeeOptions(selected, placeholder) {
    return select({
      value: selected || '',
      options: [{ value: '', label: placeholder || t('dept.noManager') }].concat(
        people.map((person) => ({
          value: person.id,
          label: `${i18n.pick(person, 'name')}${person.employeeCode ? ` · ${person.employeeCode}` : ''}`,
        })),
      ),
    });
  }

  function shiftOptions(selected) {
    return select({
      value: selected || '',
      options: [{ value: '', label: t('dept.noShift') }].concat(
        shiftList.map((shift) => ({
          value: shift.id,
          label: `${i18n.pick(shift, 'name')} · ${shift.startTime}–${shift.endTime}`,
        })),
      ),
    });
  }

  function branchOptions(selected) {
    return select({
      value: selected || '',
      options: [{ value: '', label: t('dept.noBranch') }].concat(
        branches.map((branch) => ({ value: branch.id, label: i18n.pick(branch, 'name') })),
      ),
    });
  }

  /* ------------------------------- unit form ------------------------------ */
  /**
   * Two shapes of responsibility, both asked for by the owner:
   *   per shift  the unit's manager is the manager of whichever shift it sits
   *              on - the chemists, with a manager on each of the three shifts
   *   single     one manager covers the unit on every shift - administration,
   *              accounts and sample collection
   */
  function openUnitForm(existing) {
    const nameAr = input({ value: existing?.nameAr || '', placeholder: 'مثال: مزارع' });
    const nameEn = input({ value: existing?.nameEn || '', placeholder: 'Culture' });
    const code = input({ value: existing?.code || '', placeholder: 'D-001' });
    const shift = shiftOptions(existing?.shiftId);
    const branch = branchOptions(existing?.branchId);

    let scope = existing?.managerScope === 'department' ? 'department' : 'shift';

    // single manager: stored on the unit itself
    const singleManager = employeeOptions(existing?.departmentManager?.id || '', t('dept.noManager'));

    // One row per shift, for THIS department: its manager here, and whether it is
    // open here. These are the owner's own switches, kept per department.
    const existingRows = new Map((existing?.shiftRows || []).map((row) => [Number(row.shiftId), row]));
    const shiftPickers = shiftList.map((item) => {
      const current = existingRows.get(Number(item.id));
      const openButton = h(
        'button',
        {
          type: 'button',
          class: `btn sm ${current ? (current.isOpen ? 'soft' : 'ghost') : 'soft'}`,
          onclick: () => {
            const next = openButton.dataset.open !== '1';
            openButton.dataset.open = next ? '1' : '0';
            paintOpen(openButton, next);
          },
        },
        '',
      );
      openButton.dataset.open = current ? (current.isOpen ? '1' : '0') : '1';
      paintOpen(openButton, openButton.dataset.open === '1');
      return {
        shift: item,
        select: employeeOptions(current?.manager?.id || '', t('dept.noManager')),
        openButton,
      };
    });

    function paintOpen(button, isOpen) {
      button.textContent = isOpen ? t('dept.shiftOpen') : t('dept.shiftClosed');
      button.className = `btn sm ${isOpen ? 'soft' : 'ghost'}`;
      button.style.minWidth = '96px';
    }

    const singleHint = h('div', { class: 'hint' }, t('dept.scopeHintSingle'));
    const paintSingleHint = () => {
      singleHint.textContent = singleManager.value
        ? t('dept.scopeHintSingle')
        : t('dept.singleNoManagerHint');
    };
    singleManager.addEventListener('change', paintSingleHint);
    paintSingleHint();

    const singleBlock = h(
      'div',
      { class: 'field' },
      h('label', {}, t('dept.singleManager')),
      singleManager,
      singleHint,
    );

    const perShiftBlock = h(
      'div',
      { class: 'field' },
      h('label', {}, t('dept.shiftManagers')),
      h(
        'div',
        { class: 'grid', style: { gap: '8px' } },
        shiftPickers.map((picker) =>
          h(
            'div',
            { style: { display: 'flex', alignItems: 'center', gap: '10px' } },
            h('span', { style: { minWidth: '150px', fontSize: '13px' } }, i18n.pick(picker.shift, 'name')),
            h('div', { style: { flex: '1' } }, picker.select),
            picker.openButton,
          ),
        ),
      ),
      h('div', { class: 'hint' }, t('dept.scopeHintPerShift')),
    );

    const scopeButton = (value, label) =>
      h(
        'button',
        {
          class: `btn sm ${scope === value ? 'soft' : 'ghost'}`,
          onclick: (event) => {
            scope = value;
            for (const button of event.currentTarget.parentElement.querySelectorAll('button')) {
              button.className = 'btn sm ghost';
            }
            event.currentTarget.className = 'btn sm soft';
            paintScope();
          },
        },
        label,
      );

    const scopeButtons = h(
      'div',
      { class: 'btn-row', style: { marginBlockEnd: '4px' } },
      scopeButton('shift', t('dept.scopePerShift')),
      scopeButton('department', t('dept.scopeSingle')),
    );

    const scopeBody = h('div', {});
    function paintScope() {
      scopeBody.replaceChildren(scope === 'department' ? singleBlock : perShiftBlock);
    }
    paintScope();

    const save = h(
      'button',
      {
        class: 'btn primary',
        onclick: async () => {
          const payload = {
            name_ar: nameAr.value.trim(),
            name_en: nameEn.value.trim(),
            code: code.value.trim() || undefined,
            shift_id: shift.value ? Number(shift.value) : null,
            branch_id: branch.value ? Number(branch.value) : null,
            manager_scope: scope,
          };
          if (scope === 'department') {
            payload.manager_employee_id = singleManager.value ? Number(singleManager.value) : null;
          }
          if (!payload.name_ar) {
            toast(t('err.required'), 'error');
            return;
          }
          try {
            if (existing) await api.updateDepartment(existing.id, payload);
            else await api.createDepartment(payload);
            // Each shift's manager and open/closed state is written on THIS
            // department, so two departments on the same shift no longer share a
            // manager by accident.
            if (existing) {
              await api.updateDepartment(existing.id, {
                shifts: shiftPickers.map((picker) => ({
                  shift_id: picker.shift.id,
                  manager_employee_id: picker.select.value ? Number(picker.select.value) : null,
                  is_open: picker.openButton.dataset.open === '1',
                })),
              });
            }
            toast(existing ? t('dept.updated') : t('dept.created'), 'success');
            dialog.close();
            ctx.refresh();
          } catch (error) {
            toast(error.message, 'error', 5000);
          }
        },
      },
      t('common.save'),
    );

    const dialog = modal({
      title: existing ? `${t('dept.edit')} · ${i18n.pick(existing, 'name')}` : t('dept.add'),
      sub: t('dept.sub'),
      content: [
        h('div', { class: 'field-row' }, field(t('dept.nameAr'), nameAr), field(t('dept.nameEn'), nameEn)),
        h('div', { class: 'field-row' }, field(t('dept.code'), code), field(t('dept.shift'), shift)),
        h('div', { class: 'field' }, h('label', {}, t('dept.scope')), scopeButtons),
        scopeBody,
        field(t('dept.branch'), branch),
      ],
      footer: [h('button', { class: 'btn ghost', onclick: () => dialog.close() }, t('common.cancel')), save],
    });
  }

  /* ------------------------------ shift form ------------------------------ */
  function openShiftForm() {
    const nameAr = input({ placeholder: 'مثال: الوردية الصباحية' });
    const nameEn = input({ placeholder: 'Morning shift' });
    const start = input({ type: 'time', value: '07:00' });
    const end = input({ type: 'time', value: '15:00' });
    const manager = employeeOptions('', t('dept.noManager'));

    const save = h(
      'button',
      {
        class: 'btn primary',
        onclick: async () => {
          if (!nameAr.value.trim()) {
            toast(t('err.required'), 'error');
            return;
          }
          try {
            await api.createShift({
              name_ar: nameAr.value.trim(),
              name_en: nameEn.value.trim(),
              start_time: start.value,
              end_time: end.value,
              manager_employee_id: manager.value ? Number(manager.value) : null,
            });
            toast(t('shift.created'), 'success');
            dialog.close();
            ctx.refresh();
          } catch (error) {
            toast(error.message, 'error', 5000);
          }
        },
      },
      t('common.save'),
    );

    const dialog = modal({
      title: t('shift.add'),
      sub: t('shift.hint'),
      content: [
        h('div', { class: 'field-row' }, field(t('shift.nameAr'), nameAr), field(t('shift.nameEn'), nameEn)),
        h('div', { class: 'field-row' }, field(t('shift.start'), start), field(t('shift.end'), end)),
        field(t('shift.manager'), manager, t('shift.managerHint')),
      ],
      footer: [h('button', { class: 'btn ghost', onclick: () => dialog.close() }, t('common.cancel')), save],
    });
  }

  async function saveShiftManager(shift, employeeId) {
    try {
      await api.updateShift(shift.id, { manager_employee_id: employeeId ? Number(employeeId) : null });
      toast(t('shift.saved'), 'success');
      ctx.refresh();
    } catch (error) {
      toast(error.message, 'error', 5000);
    }
  }

  const shiftsCard = card({
    title: t('shift.title'),
    sub: t('shift.sub'),
    actions: [h('button', { class: 'btn primary sm', onclick: () => openShiftForm() }, t('shift.add'))],
    body: [
      h(
        'div',
        { class: 'grid', style: { gap: '12px' } },
        shiftList.length
          ? shiftList.map((shift) =>
              h(
                'div',
                { class: 'approval-item', style: { alignItems: 'center', gap: '12px' } },
                h(
                  'div',
                  { class: 'body' },
                  h('div', { class: 'title' }, `${i18n.pick(shift, 'name')} · ${shift.startTime}–${shift.endTime}`),
                  h(
                    'div',
                    { class: 'meta' },
                    `${i18n.fmtNumber(shift.unitCount)} ${t('shift.units')} · ${i18n.fmtNumber(shift.employeeCount)} ${t('shift.employees')}`,
                  ),
                ),
                h(
                  'div',
                  { style: { minWidth: '240px' } },
                  h('div', { class: 'hint', style: { marginBlockEnd: '4px' } }, t('dept.shiftManager')),
                  employeePicker({
                    value: shift.managerEmployeeId || '',
                    searchPlaceholder: t('common.searchEmployee', 'ابحث بالاسم أو الكود'),
                    options: [{ value: '', label: t('shift.noManager') }].concat(
                      people.map((person) => ({
                        value: person.id,
                        label: `${i18n.pick(person, 'name')}${person.employeeCode ? ` · ${person.employeeCode}` : ''}`,
                      })),
                    ),
                    onChange: (value) => saveShiftManager(shift, value),
                  }).wrap,
                ),
              ),
            )
          : emptyState(t('shift.empty'), t('shift.add')),
      ),
    ],
  });

  /* ------------------------------- units list ----------------------------- */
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

  async function addSuggestion(unit) {
    try {
      await api.createDepartment({ name_ar: unit.nameAr, name_en: unit.nameEn });
      toast(t('dept.suggestAddedMsg'), 'success');
      ctx.refresh();
    } catch (error) {
      toast(error.message, 'error', 5000);
    }
  }

  const allSuggestions = suggestions.items || [];
  const pending = allSuggestions.filter((unit) => !unit.exists);
  // A suggestion whose department already exists stays visible, marked as added,
  // so nobody adds a second «الإدارة» or a second «حسابات» by mistake.
  const suggestionsCard = allSuggestions.length
    ? card({
        title: t('dept.suggestTitle'),
        sub: t('dept.suggestHint'),
        body: [
          h(
            'div',
            { class: 'btn-row', style: { flexWrap: 'wrap', gap: '8px' } },
            allSuggestions.map((unit) =>
              unit.exists
                ? h(
                    'span',
                    { class: 'badge gray plain', title: t('dept.suggestExistsHint') },
                    `${i18n.pick(unit, 'name')} · ${t('dept.suggestExists')}`,
                  )
                : h(
                    'button',
                    { class: 'btn sm ghost', onclick: () => addSuggestion(unit) },
                    `${i18n.pick(unit, 'name')} +`,
                  ),
            ),
            pending.length
              ? h(
                  'button',
                  {
                    class: 'btn sm primary',
                    onclick: async () => {
                      for (const unit of pending) {
                        await api.createDepartment({ name_ar: unit.nameAr, name_en: unit.nameEn }).catch(() => {});
                      }
                      toast(t('dept.suggestAddedMsg'), 'success');
                      ctx.refresh();
                    },
                  },
                  t('dept.suggestAddAll'),
                )
              : null,
          ),
        ],
      })
    : null;

  const rows = data.items.map((department) => ({
    ...department,
    _shift: department.shift ? i18n.pick(department.shift, 'name') : t('dept.noShift'),
    _manager: department.manager ? i18n.pick(department.manager, 'name') : t('dept.noManager'),
    _scope:
      department.managerScope === 'department'
        ? t('dept.scopeTagSingle')
        : t('dept.scopeTagPerShift'),
  }));

  const listCard = card({
    title: t('dept.title'),
    sub: `${i18n.fmtNumber(rows.length)} ${t('common.results')}`,
    flush: true,
    actions: [
      h(
        'button',
        {
          class: 'btn ghost sm',
          onclick: () => ctx.navigate(showArchived ? '#/departments' : '#/departments?archived'),
        },
        showArchived ? t('dept.active') : t('dept.showArchived'),
      ),
      h('button', { class: 'btn primary sm', onclick: () => openUnitForm(null) }, t('dept.add')),
    ],
    body: table({
      columns: [
        { label: t('dept.code'), render: (row) => row.code },
        { label: t('dept.unit'), render: (row) => i18n.pick(row, 'name') },
        { label: t('dept.shift'), render: (row) => row._shift },
        {
          label: t('dept.shiftsState', 'الشفتات'),
          render: (row) =>
            h(
              'div',
              { class: 'btn-row', style: { gap: '4px' } },
              ...(row.shiftRows || []).map((shiftRow) =>
                h(
                  'span',
                  {
                    class: 'pill',
                    style: shiftRow.isOpen
                      ? { background: 'var(--bg-soft)', fontSize: '11px' }
                      : { background: 'var(--danger-soft, #fde8e8)', color: 'var(--danger, #b42318)', fontSize: '11px' },
                    title: `${i18n.pick(shiftRow, 'name')} — ${shiftRow.isOpen ? t('dept.shiftOpen') : t('dept.shiftClosed')}`,
                  },
                  `${i18n.pick(shiftRow, 'name')} ${shiftRow.isOpen ? '·' : '✕'}`,
                ),
              ),
            ),
        },
        { label: t('dept.shiftManager'), render: (row) => h('div', {}, h('div', {}, row._manager), h('div', { class: 'hint' }, row._scope)) },
        { label: t('dept.employees'), align: 'end', render: (row) => i18n.fmtNumber(row.employeeCount) },
        { label: t('common.status'), render: (row) => statusBadge(row.isActive ? 'active' : 'archived') },
        {
          label: t('common.actions'),
          render: (row) =>
            h(
              'div',
              { class: 'btn-row' },
              h('button', { class: 'btn sm ghost', onclick: () => openUnitForm(row) }, t('dept.edit')),
              row.isActive
                ? h('button', { class: 'btn sm ghost', onclick: () => archive(row) }, t('dept.archive'))
                : h(
                    'button',
                    {
                      class: 'btn sm ghost',
                      onclick: async () => {
                        try {
                          await api.restoreDepartment(row.id);
                          toast(t('dept.updated'), 'success');
                          ctx.refresh();
                        } catch (error) {
                          toast(error.message, 'error');
                        }
                      },
                    },
                    t('dept.restore'),
                  ),
            ),
        },
      ],
      rows,
      empty: emptyState(t('dept.empty'), t('dept.add')),
    }),
  });

  return h(
    'div',
    {},
    pageHead({ title: t('dept.title'), sub: t('dept.sub') }),
    h('div', { style: { marginBlockEnd: '16px' } }, shiftsCard),
    suggestionsCard ? h('div', { style: { marginBlockEnd: '16px' } }, suggestionsCard) : null,
    listCard,
  );
}
