import { api } from '../api.js';
import i18n from '../i18n.js';
import {
  h,
  card,
  pageHead,
  table,
  statusBadge,
  avatar,
  emptyState,
  pagination,
  select,
  icon,
  toast,
  input,
  field,
  printLetterhead,
  printFootline,
  confirmDialog,
  tabbed,
  foldFilters,
} from '../ui.js';

import { payCard, shiftWithHours, waitingCard } from './employee-pay-card.js';
import { positionCard } from './employee-position.js';
import { weeklyOffPicker, weeklyOffText } from './weekly-off.js';
import { freeDaysText, freeLeavePicker } from './free-leave.js';

const t = (key, fallback) => i18n.t(key, fallback);

/** He was added and finance has not written his pay yet. */
const waitingBadge = () => h('span', { class: 'badge orange' }, t('payPart.badge'));

export async function renderEmployees(ctx) {
  const state = { search: '', department_id: '', branch_id: '', role: '', status: '', page: 1 };
  const container = h('div', {});

  async function load() {
    const params = { page: String(state.page), pageSize: '15' };
    for (const key of ['search', 'department_id', 'branch_id', 'role', 'status']) {
      if (state[key]) params[key] = state[key];
    }
    const [data, waiting] = await Promise.all([
      api.employees(params),
      writesPay ? api.get('/api/employees/pay-waiting').catch(() => ({ items: [] })) : { items: [] },
    ]);
    draw(data, waiting.items);
  }

  // How somebody is paid is part of his pay: the column is there for whoever sees
  // pay, and can be changed by whoever writes it.
  const seesPay = (ctx.user?.permissions || []).includes('employees.view_sensitive');
  const writesPay = (ctx.user?.permissions || []).includes('employees.pay_manage');

  function draw(data, waiting) {
    const toolbar = h(
      'div',
      { class: 'toolbar', style: { marginBlockEnd: '14px' } },
      h(
        'div',
        { class: 'search-wrap' },
        icon('search'),
        h('input', {
          class: 'input',
          placeholder: t('emp.searchPlaceholder'),
          value: state.search,
          oninput: (event) => {
            state.search = event.target.value;
            state.page = 1;
            clearTimeout(toolbar._timer);
            toolbar._timer = setTimeout(load, 320);
          },
        }),
      ),
      select({
        value: state.department_id,
        options: [
          { value: '', label: `${t('common.department')}: ${t('common.all')}` },
          ...ctx.meta.departments.map((d) => ({ value: d.id, label: i18n.pick(d, 'name') })),
        ],
        onChange: (value) => {
          state.department_id = value;
          state.page = 1;
          load();
        },
      }),
      select({
        value: state.branch_id,
        options: [
          { value: '', label: `${t('common.branch')}: ${t('common.all')}` },
          ...ctx.meta.branches.map((b) => ({ value: b.id, label: i18n.pick(b, 'name') })),
        ],
        onChange: (value) => {
          state.branch_id = value;
          state.page = 1;
          load();
        },
      }),
      select({
        value: state.role,
        options: [
          { value: '', label: `${t('common.role')}: ${t('common.all')}` },
          ...(ctx.meta.roles || []).map((role) => ({ value: role.key, label: i18n.pick(role, 'name') })),
          { value: 'none', label: t('emp.roleNone') },
        ],
        onChange: (value) => {
          state.role = value;
          state.page = 1;
          load();
        },
      }),
      select({
        value: state.status,
        options: [
          { value: '', label: `${t('common.status')}: ${t('common.all')}` },
          ...['active', 'probation', 'on_leave', 'suspended'].map((s) => ({
            value: s,
            label: t(`emp.employmentStatus.${s}`),
          })),
        ],
        onChange: (value) => {
          state.status = value;
          state.page = 1;
          load();
        },
      }),
    );

    const rows = data.items.map((employee) =>
      h(
        'tr',
        {
          style: { cursor: 'pointer' },
          onclick: () => ctx.navigate(`#/employees/${employee.id}`),
        },
        h(
          'td',
          {},
          h(
            'div',
            { class: 'cell-user' },
            avatar(i18n.pick(employee, 'name'), 'sm'),
            h(
              'div',
              {},
              h('div', { class: 'name' }, i18n.pick(employee, 'name')),
              h('div', { class: 'sub' }, employee.phone || employee.email || ''),
            ),
          ),
        ),
        h('td', { class: 'num' }, employee.code),
        h('td', {}, i18n.pick(employee, 'department')),
        h('td', {}, i18n.pick(employee, 'branch')),
        h('td', {}, i18n.pick(employee, 'jobTitle')),
        // The basis the dashboard and the payroll both read, on the list itself so
        // it can be seen and changed without opening a record or a pay run.
        seesPay && h(
          'td',
          {},
          // A representative is never paid by the shift or the hour: his pay is on his card.
          writesPay && !employee.payByPercent && !employee.isRepresentative
            ? h(
                'select',
                {
                  class: 'input sm',
                  style: { minWidth: '110px' },
                  onclick: (event) => event.stopPropagation(),
                  onchange: async (event) => {
                    event.stopPropagation();
                    const value = event.target.value;
                    const previous = employee.payBasis || 'per_shift';
                    if (value === previous) return;
                    try {
                      await api.updateEmployee(employee.id, { pay_basis: value });
                      employee.payBasis = value;
                      toast(`${i18n.pick(employee, 'name')} · ${t('pay.basis')}: ${t(`pay.basis.${value}`)}`, 'success');
                    } catch (error) {
                      event.target.value = previous;
                      toast(error.message || t('err.generic'), 'error', 5000);
                    }
                  },
                },
                ['per_shift', 'monthly', 'hourly'].map((key) =>
                  h(
                    'option',
                    { value: key, selected: (employee.payBasis || 'per_shift') === key },
                    t(`pay.basis.${key}`),
                  ),
                ),
              )
            : t(`pay.basis.${employee.payByPercent ? 'percent' : employee.payBasis || 'per_shift'}`),
        ),
        h('td', {}, i18n.fmtDate(employee.hireDate)),
        h('td', {}, h('div', { class: 'chip-row' }, statusBadge(employee.employmentStatus), employee.isRepresentative ? h('span', { class: 'badge plain navy' }, t('role.representative')) : null, employee.payPending ? waitingBadge() : null)),
      ),
    );

    const tableEl = rows.length
      ? h(
          'div',
          { class: 'table-wrap' },
          h(
            'table',
            { class: 'table' },
            h(
              'thead',
              {},
              h(
                'tr',
                {},
                [
                  t('common.employee'),
                  t('common.code'),
                  t('common.department'),
                  t('common.branch'),
                  t('emp.jobTitle'),
                  seesPay && t('pay.basis'),
                  t('emp.hireDate'),
                  t('common.status'),
                ].filter(Boolean).map((label) => h('th', {}, label)),
              ),
            ),
            h('tbody', {}, rows),
          ),
        )
      : emptyState(t('common.noData'), '');

    const pager = pagination({
      page: data.page,
      pageSize: data.pageSize,
      total: data.total,
      onChange: (page) => {
        state.page = page;
        load();
      },
    });

    const wrap = h('div', { class: 'card' }, h('div', { class: 'card-body' }, foldFilters(toolbar, 'employees'), tableEl), pager);
    while (container.firstChild) container.firstChild.remove();
    const list = waitingCard(ctx, waiting);
    if (list) container.append(h('div', { style: { marginBlockEnd: '16px' } }, list));
    container.append(wrap);
  }

  await load();
  return h(
    'div',
    {},
    pageHead({
      title: t('emp.title'),
      sub: t('emp.sub'),
      actions: h(
        'div',
        { class: 'btn-row' },
        (ctx.user?.permissions || []).includes('employees.manage')
          ? h(
              'button',
              { class: 'btn primary sm', onclick: () => ctx.navigate('#/employees/new') },
              icon('plus', { size: 15 }),
              t('emp.new'),
            )
          : null,
        h('button', { class: 'btn ghost sm', onclick: () => load() }, t('common.refresh')),
      ),
    }),
    container,
  );
}

/** What he is, and what he manages: «مدير: مخازن · شفت A، مخازن · شفت B». */
function positionText(position) {
  const seats = position.seats.map((seat) => i18n.pick(seat, 'label')).join(i18n.lang === 'ar' ? '، ' : ', ');
  const role = position.role === 'department_manager' && seats ? t('position.managerOf') : i18n.pick(position, 'role');
  return [role, seats].filter(Boolean).join(': ');
}

/** The managers his requests really go to, from the same place they are sent by. */
function managersText(employee) {
  const shifts = new Map((employee.shifts || []).map((shift) => [Number(shift.id), i18n.pick(shift, 'name')]));
  if (!employee.managers.length) return ['owner', 'super_admin'].includes(employee.position.role) ? '—' : t('emp.managerIsSystem');
  return employee.managers
    .map((manager) => {
      const on = employee.managers.length > 1 ? manager.shiftIds.map((id) => shifts.get(Number(id))).filter(Boolean).join('، ') : '';
      return `${i18n.pick(manager, 'name')}${on ? ` (${on})` : ''}`;
    })
    .join(i18n.lang === 'ar' ? '، ' : ', ');
}

/** His leave days without a deduction: HR chooses, and it is saved. Anybody else reads the number. */
function freeLeaveCard(ctx, employee, parts) {
  const free = employee.freeLeave;
  const now = h('div', { class: 'free-leave' }, h('b', {}, freeDaysText(free.days, free.period)), h('span', { class: `badge plain ${free.source === 'own' ? 'navy' : 'gray'}` }, t(`freeLeave.source.${free.source}`)));
  const picker = freeLeavePicker({
    ...free,
    onChange: async (days) => {
      picker.node.disabled = true;
      try {
        await api.updateEmployee(employee.id, { free_leave_days: days });
        toast(t('common.saved'), 'success');
        ctx.refresh();
      } catch (error) {
        toast(error.message || t('err.generic'), 'error', 5000);
        picker.node.disabled = false;
        picker.node.value = free.own ?? '';
      }
    },
  });
  return card({
    title: t('freeLeave.title'),
    sub: t('freeLeave.sub'),
    body: h(
      'div',
      { class: 'grid', style: { gap: '14px' } },
      now,
      parts.editLeaveDays ? field(t('freeLeave.own'), picker.node, t('freeLeave.saves')) : null,
      h('div', { class: 'hint' }, t('freeLeave.apart')),
    ),
  });
}

/** His fixed day off: everybody who opens the card reads it, HR changes it here. */
function weeklyOffCard(ctx, employee, parts) {
  const picker = weeklyOffPicker(employee.weeklyOffDays);
  return card({
    title: t('weeklyOff.title'),
    body: h(
      'div',
      { class: 'grid', style: { gap: '14px' } },
      parts.editFile ? picker.node : [h('div', { class: 'weekly-off-now' }, weeklyOffText(employee.weeklyOffDays)), h('div', { class: 'hint' }, t('weeklyOff.apart'))],
      parts.editFile
        ? h('div', { class: 'btn-row' }, h('button', {
            class: 'btn primary sm',
            type: 'button',
            onclick: async (event) => {
              const button = event.currentTarget;
              if (picker.tooMany()) {
                toast(t('weeklyOff.tooMany'), 'error', 5000);
                return;
              }
              button.disabled = true;
              try {
                await api.updateEmployee(employee.id, { weekly_off_days: picker.value() });
                toast(t('common.saved'), 'success');
                ctx.refresh();
              } catch (error) {
                toast(error.message || t('err.generic'), 'error', 5000);
                button.disabled = false;
              }
            },
          }, t('common.save')))
        : null,
    ),
  });
}

export async function renderEmployeeProfile(ctx) {
  const id = Number(ctx.params[0]);
  const data = await api.employee(id);
  const { employee, parts } = data;
  // A representative has no shift, no day off and no leave. What he did before stays readable.
  const outside = employee.isRepresentative;
  // A link from the bell opens the part it is about.
  if (location.hash.endsWith('/pay')) sessionStorage.setItem('hrm.tab.employee', 'pay');

  const header = h(
    'div',
    { class: 'card card-pad', style: { display: 'flex', gap: '16px', alignItems: 'center', flexWrap: 'wrap' } },
    avatar(i18n.pick(employee, 'name'), 'lg'),
    h(
      'div',
      { style: { flex: '1', minWidth: '200px' } },
      h('h2', {}, i18n.pick(employee, 'name')),
      h(
        'div',
        { class: 'muted', style: { fontSize: '13.5px' } },
        ['jobTitle', 'department', 'branch'].map((part) => i18n.pick(employee, part)).filter(Boolean).join(' · '),
      ),
      h(
        'div',
        { class: 'chip-row', style: { marginBlockStart: '10px' } },
        h('span', { class: 'chip' }, employee.code),
        h('span', { class: 'chip' }, statusBadge(employee.employmentStatus)),
        employee.position.role === 'employee' ? null : h('span', { class: 'chip' }, positionText(employee.position)),
        employee.payPending ? waitingBadge() : null,
      ),
    ),
    h(
      'div',
      { class: 'btn-row' },
      parts.editFile
        ? h(
            'button',
            { class: 'btn primary sm', onclick: () => ctx.navigate(`#/employees/${employee.id}/edit`) },
            icon('edit', { size: 15 }),
            t('emp.editData'),
          )
        : null,
      h('button', { class: 'btn ghost sm', onclick: () => history.back() }, t('common.back')),
    ),
  );

  const personal = card({
    title: t('emp.personal'),
    body: h(
      'div',
      { class: 'kv' },
      [
        [t('common.email'), employee.email || '—'],
        [t('common.phone'), employee.phone || '—'],
        ...(parts.personal
          ? [
              [t('emp.address'), employee.address || '—'],
              [t('emp.nationalId'), employee.nationalId || '—'],
              [t('emp.birthDate'), employee.birthDate ? i18n.fmtDate(employee.birthDate) : '—'],
              [t('emp.religion'), employee.religion ? t(`emp.religion.${employee.religion}`) : '—'],
            ]
          : []),
        [i18n.lang === 'ar' ? 'جهة الاتصال للطوارئ' : 'Emergency contact', employee.emergencyContactName || '—'],
        [i18n.lang === 'ar' ? 'هاتف الطوارئ' : 'Emergency phone', employee.emergencyContactPhone || '—'],
      ].flatMap(([key, value]) => [h('span', { class: 'k' }, key), h('span', { class: 'v' }, value)]),
    ),
  });

  const permissions = ctx.user.permissions || [];

  // The shift is what an employee's attendance, leave balances and pay all hang
  // from, so it is set here on the card, not only when the record is created. A
  // person can work more than one shift, and each one carries its own balance.
  const shiftCell = (() => {
    const canEdit = parts.editFile;
    const allShifts = ctx.meta?.shifts || [];
    const current = (employee.shifts || []).map((shift) => Number(shift.id));
    if (!canEdit || !allShifts.length) {
      return (employee.shifts || []).length
        ? employee.shifts.map((shift) => i18n.pick(shift, 'name')).join(' · ')
        : i18n.pick(employee, 'shift') || '—';
    }
    const boxes = allShifts.map((shift) => {
      const box = h('input', { type: 'checkbox', checked: current.includes(Number(shift.id)) });
      const worked = (employee.shifts || []).find((row) => Number(row.id) === Number(shift.id));
      // The same shift at other hours, for this person only. Optional: with the
      // tick off, the shift's own times apply.
      const own = worked?.ownTimes || null;
      const ownBox = h('input', { type: 'checkbox', checked: Boolean(own) });
      const start = input({ type: 'time', value: own?.startTime || shift.startTime, 'aria-label': t('emp.ownStart', 'من') });
      const end = input({ type: 'time', value: own?.endTime || shift.endTime, 'aria-label': t('emp.ownEnd', 'إلى') });
      const times = h(
        'div',
        // Side by side where there is room, one under the other on a phone.
        { style: { display: 'flex', flexWrap: 'wrap', gap: '6px 14px', fontSize: '13px' } },
        [[t('emp.ownStart', 'من'), start], [t('emp.ownEnd', 'إلى'), end]].map(([label, control]) => {
          control.style.width = '140px';
          return h('div', { style: { display: 'flex', alignItems: 'center', gap: '6px' } }, h('span', { style: { minWidth: '24px' } }, label), control);
        }),
      );
      const ownRow = h(
        'div',
        { style: { display: 'grid', gap: '6px', marginInlineStart: '24px' } },
        h(
          'label',
          { style: { display: 'flex', alignItems: 'center', gap: '8px', fontSize: '13px' } },
          ownBox,
          h('span', {}, t('emp.ownTimes', 'مواعيد مختلفة للموظف ده')),
        ),
        times,
      );
      const syncOwn = () => {
        ownRow.style.display = box.checked ? 'grid' : 'none';
        times.style.display = ownBox.checked ? 'flex' : 'none';
      };
      ownBox.addEventListener('change', syncOwn);
      box.addEventListener('change', syncOwn);
      syncOwn();
      return { shift, box, ownBox, start, end, ownRow };
    });
    const save = h(
      'button',
      {
        class: 'btn primary sm',
        style: { justifySelf: 'start' },
        onclick: async (event) => {
          const button = event.currentTarget;
          button.disabled = true;
          try {
            const ticked = boxes.filter((entry) => entry.box.checked);
            if (ticked.some((entry) => entry.ownBox.checked && (!entry.start.value || !entry.end.value))) {
              toast(t('emp.ownTimesMissing', 'اكتب ميعاد البداية والنهاية'), 'error', 5000);
              return;
            }
            const result = await api.updateEmployee(employee.id, {
              shift_ids: ticked.map((entry) => Number(entry.shift.id)),
              shift_times: Object.fromEntries(ticked.map((entry) => [
                Number(entry.shift.id),
                entry.ownBox.checked ? { start: entry.start.value, end: entry.end.value } : null,
              ])),
            });
            toast(!employee.payPending && result.employee.payPending ? t('payPart.askedAgain') : t('common.saved'), 'success', 4500);
            ctx.refresh();
          } catch (error) {
            toast(error.message, 'error', 5000);
          } finally {
            button.disabled = false;
          }
        },
      },
      t('common.save'),
    );
    return h(
      'div',
      { class: 'grid', style: { gap: '6px' } },
      boxes.map((entry) =>
        h(
          'div',
          { style: { display: 'grid', gap: '6px' } },
          h(
            'label',
            { style: { display: 'flex', alignItems: 'center', gap: '8px', fontSize: '13px' } },
            entry.box,
            shiftWithHours(entry.shift),
          ),
          entry.ownRow,
        ),
      ),
      h('div', { class: 'hint' }, t('emp.shiftsHint')),
      h('div', { class: 'hint' }, t('emp.ownTimesHint', 'التأخير والإضافي بيتحسبوا على مواعيده هو. التغيير بيمشي على الأيام الجاية بس.')),
      save,
    );
  })();

  // Punching from anywhere is the owner's decision, so the switch is his alone.
  // HR sees the state; only a holder of attendance.exempt_location flips it.
  const canExempt = permissions.includes('attendance.exempt_location');
  const anyLocationBox = h('input', {
    type: 'checkbox',
    checked: Boolean(employee.allowAnyLocation),
    disabled: !canExempt,
  });
  anyLocationBox.addEventListener('change', async () => {
    const wanted = anyLocationBox.checked;
    anyLocationBox.disabled = true;
    try {
      await api.updateEmployee(employee.id, { allow_any_location: wanted });
      employee.allowAnyLocation = wanted;
      toast(wanted ? t('emp.anyLocationOn') : t('emp.anyLocationOff'), 'success');
    } catch (error) {
      anyLocationBox.checked = !wanted;
      toast(error.message || t('err.generic'), 'error', 5000);
    } finally {
      anyLocationBox.disabled = !canExempt;
    }
  });
  const locationCard = card({
    title: t('emp.anyLocation', 'يسجل حضور من أي مكان'),
    sub: t(
      'emp.anyLocationSub',
      'لما تتشغّل، الموظف ده بس يقدر يسجل حضوره وانصرافه من بره نطاق الفرع، والتسجيل بيتعلّم في سجله.',
    ),
    body: h(
      'div',
      { class: 'grid', style: { gap: '8px' } },
      h(
        'label',
        { style: { display: 'flex', alignItems: 'center', gap: '8px', fontSize: '13px' } },
        anyLocationBox,
        h('span', {}, t('emp.anyLocationBox', 'يسجل حضور وانصراف من أي مكان')),
      ),
      canExempt
        ? null
        : h('div', { class: 'hint' }, t('emp.anyLocationLocked', 'التغيير متاح لصاحب العمل أو الأدمن بس.')),
    ),
  });

  const employment = card({
    title: t('emp.employment'),
    body: h(
      'div',
      { class: 'kv' },
      [
        [t('position.title'), positionText(employee.position)],
        [t('emp.manager'), managersText(employee)],
        [t('emp.hireDate'), i18n.fmtDate(employee.hireDate)],
        [t('emp.contract'), t(`emp.contract.${employee.contractType}`)],
        outside ? null : [t('common.shift'), shiftCell],
        outside ? null : [t('weeklyOff.title'), weeklyOffText(employee.weeklyOffDays)],
        outside || !(parts.work || parts.editLeaveDays) ? null : [t('freeLeave.title'), `${freeDaysText(employee.freeLeave.days, employee.freeLeave.period)} (${t(`freeLeave.source.${employee.freeLeave.source}`)})`],
        [t('common.status'), statusBadge(employee.employmentStatus)],
      ]
        .filter(Boolean)
        .flatMap(([key, value]) => [h('span', { class: 'k' }, key), h('span', { class: 'v' }, value)]),
    ),
  });


  const accountCard = card({
    title: t('emp.account'),
    body: h('div', { class: 'grid', style: { gap: '10px' } }, h('div', { class: 'hint' }, t('common.loading'))),
  });

  async function paintAccount() {
    const box = accountCard.querySelector('.grid');
    try {
      const data = await api.employeeAccount(employee.id);
      const account = data.account;
      // One slip per card, kept across repaints: the repaint that follows issuing
      // a PIN must not wipe the slip the owner is about to hand over.
      const slip = accountCard._pinSlip || (accountCard._pinSlip = h('div', { class: 'print-slip', hidden: true }));
      const rows = [
        [t('login.code'), data.employeeCode],
        [t('emp.account'), account ? (account.hasPin ? t('emp.account.hasPin') : t('emp.account.noPin')) : t('emp.account.none')],
        account?.email ? [t('login.email'), account.email] : null,
        account?.lastLoginAt ? [t('att.date'), i18n.fmtDateTime(account.lastLoginAt)] : null,
      ].filter(Boolean);

      const actions = h('div', { class: 'btn-row', style: { flexWrap: 'wrap' } });
      actions.append(
        h(
          'button',
          {
            class: 'btn primary sm',
            onclick: async (event) => {
              const button = event.currentTarget;
              button.disabled = true;
              try {
                const issued = await api.issueEmployeePin(employee.id);
                slip.hidden = false;
                slip.replaceChildren(
                  printLetterhead({ title: t('emp.account'), user: ctx.user, company: ctx.meta?.company }),
                  h('div', { class: 'slip-title' }, i18n.pick({ nameAr: ctx.meta?.company?.nameAr, nameEn: ctx.meta?.company?.nameEn }, 'name') || ''),
                  h('div', { class: 'slip-name' }, `${issued.nameAr}`),
                  h('div', { class: 'slip-row' }, h('span', {}, t('login.code')), h('b', {}, issued.employeeCode)),
                  h('div', { class: 'slip-row' }, h('span', {}, t('login.pin')), h('b', { class: 'slip-pin' }, issued.pin)),
                  h('div', { class: 'slip-note' }, t('emp.account.once')),
                  h('div', { class: 'slip-note' }, t('pin.rules')),
                  printFootline({ user: ctx.user }),
                  h(
                    'button',
                    { class: 'btn ghost sm no-print', onclick: () => window.print() },
                    t('emp.account.print'),
                  ),
                );
                toast(t('emp.account.issue'), 'success', 2500);
                await paintAccount();
              } catch (error) {
                toast(error.message || t('err.generic'), 'error', 3000);
              } finally {
                button.disabled = false;
              }
            },
          },
          t('emp.account.issue'),
        ),
        account
          ? h(
              'button',
              {
                class: 'btn ghost sm',
                onclick: async () => {
                  try {
                    await api.setEmployeeAccountActive(employee.id, !account.isActive);
                    await paintAccount();
                  } catch (error) {
                    toast(error.message || t('err.generic'), 'error', 3000);
                  }
                },
              },
              account.isActive ? t('emp.account.disable') : t('emp.account.enable'),
            )
          : null,
      );

      box.replaceChildren(
        h(
          'div',
          { class: 'kv' },
          rows.flatMap(([key, value]) => [h('span', { class: 'k' }, key), h('span', { class: 'v' }, value)]),
        ),
        actions,
        slip,
      );
    } catch (error) {
      box.replaceChildren(h('div', { class: 'hint' }, error.message || t('err.generic')));
    }
  }

  const balances = card({
    title: t('emp.balances'),
    body: data.balances.length
      ? data.balances.map((b) =>
          h(
            'div',
            { class: 'bar-row' },
            h(
                'span',
                { class: 'bar-label' },
                i18n.pick(b, 'shift') ? `${i18n.pick(b, 'name')} · ${i18n.pick(b, 'shift')}` : i18n.pick(b, 'name'),
              ),
            h(
              'span',
              { class: 'bar-value num' },
              `${i18n.fmtNumber(Number(b.entitled_days) - Number(b.used_days))} / ${i18n.fmtNumber(b.entitled_days)}`,
            ),
            h(
              'div',
              { class: 'bar-track' },
              h('div', {
                class: 'bar-fill',
                style: { width: `${Math.min(100, (Number(b.used_days) / Math.max(1, Number(b.entitled_days))) * 100)}%` },
              }),
            ),
          ),
        )
      : emptyState(t('common.noData'), ''),
  });

  /**
   * A balance correction for this one person.
   *
   * The shift sets the entitlement for everybody on it; this is the exception
   * agreed with one employee, added on top and never replacing it. Owner and HR
   * only, always with a reason, and every change is in the audit log.
   */
  const adjustmentCard = parts.editFile && !outside
    ? (() => {
        const holder = h('div', { class: 'grid', style: { gap: '8px' } });
        const typeSelect = select({
          options: (data.balances || [])
            .filter((row) => row.key !== 'sick')
            .filter((row, index, list) => list.findIndex((other) => other.leave_type_id === row.leave_type_id) === index)
            .map((row) => ({ value: String(row.leave_type_id), label: i18n.pick(row, 'name') })),
        });
        const shiftSelect = select({
          options: [{ value: '', label: t('emp.adjustAllShifts', 'كل الشفتات') }].concat(
            (data.balances || [])
              .filter((row) => row.shiftId)
              .filter((row, index, list) => list.findIndex((other) => other.shiftId === row.shiftId) === index)
              .map((row) => ({ value: String(row.shiftId), label: i18n.pick(row, 'shift') })),
          ),
        });
        const yearInput = input({ type: 'number', value: new Date().getFullYear(), min: 2000, max: 2100 });
        const daysInput = input({ type: 'number', step: '0.5', placeholder: t('emp.adjustDays', 'أيام (+) أو (-)') });
        const reasonInput = input({ placeholder: t('emp.adjustReason', 'سبب التعديل') });
        const list = h('div', { class: 'grid', style: { gap: '6px' } });

        async function loadAdjustments() {
          const result = await api.leaveAdjustments(employee.id, Number(yearInput.value) || undefined).catch(() => ({ items: [] }));
          const items = result.items || [];
          list.replaceChildren(
            ...(items.length
              ? items.map((row) =>
                  h(
                    'div',
                    { class: 'bar-row', style: { alignItems: 'center' } },
                    h('span', { class: 'bar-label' }, `${i18n.pick(row, 'name')}${row.shift_ar ? ` · ${i18n.lang === 'ar' ? row.shift_ar : row.shift_en}` : ''}`),
                    h(
                      'span',
                      { class: 'bar-value num', style: { color: Number(row.days) < 0 ? 'var(--danger, #b42318)' : '' } },
                      `${Number(row.days) > 0 ? '+' : ''}${i18n.fmtNumber(row.days)}`,
                    ),
                    h('span', { class: 'hint', style: { flex: '1 1 auto' } }, row.reason || ''),
                    h(
                      'button',
                      {
                        class: 'btn sm ghost',
                        onclick: async () => {
                          try {
                            await api.removeLeaveAdjustment(employee.id, row.id);
                            toast(t('common.saved'), 'success', 2000);
                            await loadAdjustments();
                            ctx.refresh?.();
                          } catch (error) {
                            toast(error.message || t('err.generic'), 'error', 4000);
                          }
                        },
                      },
                      t('common.delete', 'حذف'),
                    ),
                  ),
                )
              : [h('div', { class: 'hint' }, t('emp.adjustNone', 'مفيش تعديلات على رصيده'))]),
          );
        }

        const save = h('button', { class: 'btn primary sm' }, t('emp.adjustSave', 'حفظ التعديل'));
        save.onclick = async () => {
          save.disabled = true;
          try {
            await api.addLeaveAdjustment(employee.id, {
              leaveTypeId: Number(typeSelect.value),
              shiftId: shiftSelect.value ? Number(shiftSelect.value) : null,
              year: Number(yearInput.value) || new Date().getFullYear(),
              days: Number(daysInput.value),
              reason: reasonInput.value.trim(),
            });
            toast(t('emp.adjustSaved', 'التعديل اتحفظ واتسجل في سجل العمليات'), 'success', 3000);
            daysInput.value = '';
            reasonInput.value = '';
            await loadAdjustments();
            ctx.refresh?.();
          } catch (error) {
            toast(error.message || t('err.generic'), 'error', 5000);
          } finally {
            save.disabled = false;
          }
        };

        loadAdjustments();

        return card({
          title: t('emp.adjustTitle', 'تعديل رصيد الإجازات'),
          sub: t('emp.adjustSub', 'زيادة أو نقص لموظف واحد، فوق استحقاق الشفت، بالسبب. بيتسجل في سجل العمليات.'),
          body: h(
            'div',
            { class: 'grid', style: { gap: '10px' } },
            h('div', { class: 'grid cols-2', style: { gap: '10px' } },
              field(t('emp.adjustType', 'نوع الإجازة'), typeSelect),
              field(t('emp.adjustShift', 'الشفت'), shiftSelect),
            ),
            h('div', { class: 'grid cols-2', style: { gap: '10px' } },
              field(t('emp.adjustYear', 'السنة'), yearInput),
              field(t('emp.adjustDays', 'أيام (+) أو (-)'), daysInput),
            ),
            field(t('emp.adjustReason', 'سبب التعديل'), reasonInput),
            h('div', { class: 'btn-row' }, save),
            list,
          ),
        });
      })()
    : null;

  const attendance = outside && !data.attendance.length ? null : card({
    title: t('emp.recentAttendance'),
    sub: outside ? t('emp.history') : undefined,
    flush: true,
    body: table({
      columns: [
        { label: t('common.date'), render: (r) => i18n.fmtDate(r.work_date) },
        { label: t('att.checkIn'), render: (r) => i18n.fmtTime(r.check_in_at) },
        { label: t('att.checkOut'), render: (r) => i18n.fmtTime(r.check_out_at) },
        { label: t('att.late'), align: 'end', render: (r) => i18n.fmtNumber(r.late_minutes) },
        { label: t('att.worked'), align: 'end', render: (r) => i18n.fmtDuration(r.worked_minutes) },
        { label: t('common.status'), render: (r) => statusBadge(r.status) },
      ],
      rows: data.attendance,
      empty: emptyState(t('common.noData'), ''),
    }),
  });

  // Documents: the contract, the national ID, certificates. HR uploads them and
  // anyone who can open the record can download them.
  const canManageDocuments = parts.editFile;
  const documentsCard = card({
    title: t('doc.title'),
    body: h('div', { class: 'grid', style: { gap: '10px' } }),
  });

  const fmtSize = (bytes) => {
    const size = Number(bytes || 0);
    if (size >= 1024 * 1024) return `${(size / (1024 * 1024)).toFixed(1)} ${t('doc.mb')}`;
    if (size >= 1024) return `${Math.round(size / 1024)} ${t('doc.kb')}`;
    return `${size} ${t('doc.b')}`;
  };

  async function loadDocuments() {
    const fresh = await api.employee(employee.id);
    paintDocuments(fresh.documents || []);
  }

  function buildUpload() {
    // A native file input speaks the browser's language, not the app's, so it is
    // hidden behind an Arabic button that shows the chosen file's name.
    const fileInput = h('input', { type: 'file', hidden: true, accept: '.pdf,.jpg,.jpeg,.png,.doc,.docx,.xls,.xlsx' });
    const fileLabel = h('span', { class: 'muted' }, '');
    const pickButton = h(
      'button',
      { class: 'btn ghost sm', type: 'button', onclick: () => fileInput.click() },
      icon('upload', { size: 15 }),
      t('doc.choose'),
    );
    fileInput.onchange = () => {
      const chosen = fileInput.files && fileInput.files[0];
      fileLabel.textContent = chosen ? chosen.name : t('doc.choose');
    };
    // The two restricted kinds are visible as chips rather than hidden inside a
    // dropdown, so the person uploading sees which ones are limited before they
    // choose one.
    const RESTRICTED = ['national_id', 'medical'];
    let chosenType = 'contract';
    const typeChips = h(
      'div',
      { class: 'type-chips' },
      ['contract', 'national_id', 'certificate', 'insurance', 'medical', 'other'].map((key) => {
        const limited = RESTRICTED.includes(key);
        return h(
          'label',
          { class: `type-chip${limited ? ' restricted' : ''}` },
          h('input', {
            type: 'radio',
            name: `doc-type-${employee.id}`,
            value: key,
            checked: key === 'contract',
            onchange: () => {
              chosenType = key;
            },
          }),
          h('span', {}, t(`doc.types.${key}`)),
          limited ? icon('shield', { size: 13 }) : null,
          limited ? h('span', { class: 'type-chip-note' }, t('doc.restricted')) : null,
        );
      }),
    );
    const titleInput = input({ placeholder: t('doc.name') });
    const button = h('button', { class: 'btn primary sm' }, t('doc.upload'));
    button.onclick = async () => {
      const file = fileInput.files && fileInput.files[0];
      if (!file) {
        toast(t('doc.chooseFirst'), 'error', 3000);
        return;
      }
      if (file.size > 7 * 1024 * 1024) {
        toast(t('doc.tooBig'), 'error', 4000);
        return;
      }
      button.disabled = true;
      try {
        const data = await new Promise((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result || ''));
          reader.onerror = () => reject(new Error(t('doc.readFailed')));
          reader.readAsDataURL(file);
        });
        await api.uploadEmployeeDocument(employee.id, {
          docType: chosenType,
          title: titleInput.value,
          filename: file.name,
          mimeType: file.type,
          data,
        });
        toast(t('doc.uploaded'), 'success', 2500);
        fileInput.value = '';
        fileLabel.textContent = '';
        titleInput.value = '';
        await loadDocuments();
      } catch (error) {
        toast(error.message || t('err.generic'), 'error', 4000);
      } finally {
        button.disabled = false;
      }
    };
    return h(
      'div',
      { class: 'grid', style: { gap: '8px', marginBlockStart: '6px' } },
      field(t('doc.type'), typeChips),
      h('div', { class: 'hint' }, t('doc.restrictedHint')),
      field(t('doc.name'), titleInput),
      field(t('doc.file'), h('div', { class: 'btn-row', style: { alignItems: 'center' } }, pickButton, fileLabel, fileInput)),
      h('div', { class: 'btn-row' }, button),
    );
  }

  function paintDocuments(items) {
    const box = documentsCard.querySelector('.grid');
    const rows = items.map((doc) =>
      h(
        'div',
        { class: 'bar-row', style: { alignItems: 'center', gap: '8px' } },
        h('span', { class: 'bar-label' }, doc.title),
        h(
          'span',
          { class: 'muted' },
          `${t(`doc.types.${doc.docType}`)}${['national_id', 'medical'].includes(doc.docType) ? ` · ${t('doc.restricted')}` : ''} · ${fmtSize(doc.byteSize)}`,
        ),
        h(
          'a',
          { class: 'btn ghost sm', href: api.employeeDocumentUrl(employee.id, doc.id), download: '' },
          icon('download', { size: 15 }),
          t('doc.download'),
        ),
        canManageDocuments
          ? h(
              'button',
              {
                class: 'btn ghost sm',
                onclick: async () => {
                  const ok = await confirmDialog({
                    title: t('doc.delete'),
                    text: t('doc.deleteConfirm'),
                    confirmLabel: t('doc.delete'),
                    cancelLabel: t('common.back'),
                    danger: true,
                  });
                  if (!ok) return;
                  try {
                    await api.deleteEmployeeDocument(employee.id, doc.id);
                    toast(t('doc.deleted'), 'success', 2500);
                    await loadDocuments();
                  } catch (error) {
                    toast(error.message || t('err.generic'), 'error', 4000);
                  }
                },
              },
              t('doc.delete'),
            )
          : null,
      ),
    );
    box.replaceChildren(
      ...(rows.length ? rows : [emptyState(t('doc.empty'), t('doc.emptyHint'), 'file')]),
      ...(canManageDocuments ? [buildUpload()] : []),
    );
  }

  paintDocuments(data.documents || []);

  if (parts.account) paintAccount();
  const [waiting, position] = await Promise.all([
    parts.editPay ? api.get('/api/employees/pay-waiting').then((result) => result.items).catch(() => []) : [],
    parts.editPosition ? positionCard(ctx, employee) : null,
  ]);

  // The employee card prints with the same letterhead as every other document.
  const letterhead = printLetterhead({
    title: t('emp.profile'),
    meta: [`${i18n.pick(employee, 'name')} · ${employee.code}`, i18n.pick(employee, 'department')],
    user: ctx.user,
    company: ctx.meta?.company,
  });

  return h(
    'div',
    {},
    letterhead,
    pageHead({ title: t('emp.profile'), sub: `${i18n.pick(employee, 'name')} · ${employee.code}` }),
    header,
    h(
      'div',
      { style: { marginBlockStart: '16px' } },
      tabbed({
        key: 'employee',
        tabs: [
          { id: 'personal', label: t('emp.tab.personal'), body: [personal] },
          { id: 'work', label: t(outside ? 'emp.employment' : 'emp.tab.shifts'), body: [employment, !outside && weeklyOffCard(ctx, employee, parts)] },
          { id: 'pay', label: t('payPart.tab'), body: [parts.pay && payCard(ctx, { employee, parts, waiting })] },
          { id: 'position', label: t('position.title'), body: [position] },
          { id: 'attendance', label: t('nav.attendanceShort'), body: [parts.work && attendance, !outside && (parts.work || canExempt) && locationCard] },
          { id: 'leave', label: t('nav.leaves'), body: outside ? [] : [(parts.work || parts.editLeaveDays) && freeLeaveCard(ctx, employee, parts), parts.work && balances, adjustmentCard] },
          { id: 'documents', label: t('emp.tab.documents'), body: [parts.documents && documentsCard] },
          { id: 'account', label: t('emp.tab.account'), body: [parts.account && accountCard] },
        ],
      }),
    ),
    printFootline({ user: ctx.user }),
  );
}
