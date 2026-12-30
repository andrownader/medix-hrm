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

const t = (key, fallback) => i18n.t(key, fallback);

export async function renderEmployees(ctx) {
  const state = { search: '', department_id: '', branch_id: '', role: '', status: '', page: 1 };
  const container = h('div', {});

  async function load() {
    const params = { page: String(state.page), pageSize: '15' };
    for (const key of ['search', 'department_id', 'branch_id', 'role', 'status']) {
      if (state[key]) params[key] = state[key];
    }
    const data = await api.employees(params);
    draw(data);
  }

  const canManageBasis = (ctx.user?.permissions || []).includes('employees.manage');

  function draw(data) {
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
              h('div', { class: 'sub' }, employee.email || ''),
            ),
          ),
        ),
        h('td', { class: 'num' }, employee.code),
        h('td', {}, i18n.pick(employee, 'department')),
        h('td', {}, i18n.pick(employee, 'branch')),
        h('td', {}, i18n.pick(employee, 'jobTitle')),
        // The basis the dashboard and the payroll both read, on the list itself so
        // it can be seen and changed without opening a record or a pay run.
        h(
          'td',
          {},
          canManageBasis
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
            : t(`pay.basis.${employee.payBasis || 'per_shift'}`),
        ),
        h('td', {}, i18n.fmtDate(employee.hireDate)),
        h('td', {}, statusBadge(employee.employmentStatus)),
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
                  i18n.lang === 'ar' ? 'المسمى الوظيفي' : 'Job title',
                  t('pay.basis'),
                  t('emp.hireDate'),
                  t('common.status'),
                ].map((label) => h('th', {}, label)),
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

export async function renderEmployeeProfile(ctx) {
  const id = Number(ctx.params[0]);
  const data = await api.employee(id);
  const bankNameInput = input({ value: data.employee?.bankName || '', placeholder: t('emp.bankName', 'البنك') });
  const bankAccountInput = input({ value: data.employee?.bankAccount || '', placeholder: t('emp.bankAccount', 'رقم الحساب / IBAN') });
  const employee = data.employee;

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
        `${i18n.pick(employee, 'jobTitle')} · ${i18n.pick(employee, 'department')} · ${i18n.pick(employee, 'branch')}`,
      ),
      h(
        'div',
        { class: 'chip-row', style: { marginBlockStart: '10px' } },
        h('span', { class: 'chip' }, employee.code),
        h('span', { class: 'chip' }, statusBadge(employee.employmentStatus)),
      ),
    ),
    h(
      'div',
      { class: 'btn-row' },
      (ctx.user?.permissions || []).includes('employees.manage')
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
        [i18n.lang === 'ar' ? 'العنوان' : 'Address', employee.address || '—'],
        [t('emp.nationalId'), employee.nationalId || t('common.restricted')],
        [i18n.lang === 'ar' ? 'جهة الاتصال للطوارئ' : 'Emergency contact', employee.emergencyContactName || '—'],
        [i18n.lang === 'ar' ? 'هاتف الطوارئ' : 'Emergency phone', employee.emergencyContactPhone || '—'],
      ].flatMap(([key, value]) => [h('span', { class: 'k' }, key), h('span', { class: 'v' }, value)]),
    ),
  });

  // Pay is set here, never hidden: the basis decides whether the month is paid
  // by the shifts worked or by a monthly salary paid in full, and the shift
  // price stays because absence and lateness are still priced from it.
  // A viewer who may not see pay gets no pay row at all. The server blanks the
  // amounts for them, so rendering the row would print «غير محدد» and read as
  // "nothing is set" instead of "this is not yours to see".
  const permissions = ctx.user.permissions || [];
  const canEditPay = permissions.includes('employees.manage');
  const canSeePay = canEditPay || permissions.includes('employees.view_sensitive');
  // Which shifts are ticked, shared between the shift checkboxes and the price
  // fields, so ticking a shift opens its price and unticking closes it.
  const initialTicked = (employee.shifts || []).map((shift) => Number(shift.id));
  const payState = { ticked: new Set(initialTicked) };
  let syncLocks = () => {};

  const rateCell = (() => {
    const canEdit = canEditPay;
    const basisLabel = t(`pay.basis.${employee.payBasis || 'per_shift'}`);
    if (!canEdit) {
      return h(
        'div',
        {},
        h('div', {}, basisLabel),
        employee.payBasis === 'monthly' && employee.monthlySalary != null
          ? h('div', { class: 'hint' }, `${t('emp.monthlySalary')}: ${i18n.fmtNumber(employee.monthlySalary)}`)
          : null,
        h('div', { class: 'hint' }, `${t('emp.shiftRate')}: ${employee.shiftRate != null ? i18n.fmtNumber(employee.shiftRate) : t('emp.notSet')}`),
      );
    }

    const basis = select({
      options: [
        { value: 'per_shift', label: t('pay.basis.per_shift') },
        { value: 'monthly', label: t('pay.basis.monthly') },
        { value: 'hourly', label: t('pay.basis.hourly') },
      ],
      value: employee.payBasis || 'per_shift',
      name: 'pay_basis',
      onChange: () => {
        paint();
        syncLocks();
      },
    });
    // One price per shift: a person can work more than one shift, and each one
    // is paid at its own price. The old single «قيمة الشفت» field is gone from
    // this card; the API still accepts it for an old screen or an old file.
    const priceRows = (employee.shiftRates && employee.shiftRates.length
      ? employee.shiftRates
      : (ctx.meta?.shifts || []).map((shift) => ({ shiftId: shift.id, code: shift.code, nameAr: shift.nameAr, nameEn: shift.nameEn, rate: null }))
    ).map((row) => {
      const field = input({ type: 'number', min: 0, step: '0.01', value: row.rate ?? '' });
      // The department this shift is worked in, beside its price: a person can
      // work shift A in one department and shift B in another, and an empty
      // choice means his own department.
      const department = select({
        options: [
          { value: '', label: t('emp.deptSame', 'قسم الموظف') },
          ...(ctx.meta?.departments || []).map((dept) => ({ value: String(dept.id), label: i18n.pick(dept, 'name') })),
        ],
        value: row.departmentId ? String(row.departmentId) : '',
      });
      const wrap = h(
        'label',
        { class: 'hint', style: { display: 'grid', gap: '2px' } },
        h('span', {}, i18n.pick(row, 'name') || row.code),
        h(
          'div',
          { style: { display: 'grid', gridTemplateColumns: '90px 1fr', gap: '6px' } },
          field,
          department,
        ),
      );
      return { shiftId: row.shiftId, label: i18n.pick(row, 'name') || row.code, field, department, wrap };
    });
    // Why a field cannot be typed in, in plain words, so nobody wonders.
    const monthlyLockNote = h(
      'div',
      { class: 'hint lock-note' },
      t('emp.lockedMonthly', 'خانة الراتب الشهري مقفولة لأن أساس الأجر بالشفت. غيّر أساس الأجر لشهري عشان تفتحها.'),
    );
    const hourlyLockNote = h(
      'div',
      { class: 'hint lock-note' },
      t('emp.lockedHourly', 'خانة سعر الساعة مقفولة لأن أساس الأجر مش بالساعة. غيّر أساس الأجر لبالساعة عشان تفتحها.'),
    );
    const shiftLockNote = h(
      'div',
      { class: 'hint lock-note' },
      t('emp.lockedShifts', 'أسعار الشفتات مقفولة لأن أساس الأجر شهري. غيّر أساس الأجر لبالشفت عشان تفتحها.'),
    );
    const monthly = input({ type: 'number', min: 0, step: '0.01', value: employee.monthlySalary ?? '' });
    const monthlyField = h(
      'div',
      {},
      h('label', { class: 'hint' }, t('emp.monthlySalary')),
      monthly,
      h('div', { class: 'hint' }, t('emp.monthlySalaryHint')),
    );
    // By the hour, for the doctors: the price of one hour, and the month is
    // whatever the punches add up to times this number.
    const hourly = input({ type: 'number', min: 0, step: '0.01', value: employee.hourlyRate ?? '' });
    const hourlyField = h(
      'div',
      {},
      h('label', { class: 'hint' }, t('emp.hourlyRate', 'سعر الساعة')),
      hourly,
      h('div', { class: 'hint' }, t('emp.hourlyRateDoctors', 'في حالة الأطباء')),
      h('div', { class: 'hint' }, t('emp.hourlyRateHint', 'بيتحاسب على الساعات اللي سجلها بحضوره وانصرافه × سعر الساعة.')),
    );
    function paint() {
      monthlyField.hidden = basis.value !== 'monthly';
      hourlyField.hidden = basis.value !== 'hourly';
    }
    paint();
    const save = h(
      'button',
      {
        class: 'btn ghost sm',
        onclick: async () => {
          try {
            // A ticked shift must be saved before its price, or the server would
            // refuse a price for a shift the employee is not on yet.
            const ticked = [...payState.ticked].map(Number).sort();
            const before = [...initialTicked].map(Number).sort();
            if (ticked.join(',') !== before.join(',')) {
              await api.updateEmployee(employee.id, {
                bank_name: bankNameInput.value,
                bank_account: bankAccountInput.value, shift_ids: ticked });
            }
            // A locked field is never sent: the basis decides which side of the
            // pay the record is allowed to carry, and the server refuses the rest.
            const monthlyBasis = basis.value === 'monthly';
            const hourlyBasis = basis.value === 'hourly';
            const shift_rates = {};
            if (!monthlyBasis && !hourlyBasis) {
              for (const row of priceRows) {
                if (!payState.ticked.has(Number(row.shiftId))) continue;
                shift_rates[row.shiftId] = row.field.value === '' ? null : Number(row.field.value);
              }
            }
            const shift_departments = {};
            if (!monthlyBasis && !hourlyBasis) {
              for (const row of priceRows) {
                if (!payState.ticked.has(Number(row.shiftId))) continue;
                shift_departments[row.shiftId] = row.department.value === '' ? null : Number(row.department.value);
              }
            }
            await api.updateEmployee(employee.id, {
              pay_basis: basis.value,
              ...(monthlyBasis ? { monthly_salary: monthly.value === '' ? null : Number(monthly.value) } : {}),
              ...(hourlyBasis ? { hourly_rate: hourly.value === '' ? null : Number(hourly.value) } : {}),
              ...(!monthlyBasis && !hourlyBasis ? { shift_rates, shift_departments } : {}),
            });
            toast(t('common.saved'), 'success');
            ctx.refresh();
          } catch (error) {
            toast(error.message, 'error', 5000);
          }
        },
      },
      t('common.save'),
    );
    const pricesBox = h(
      'div',
      { class: 'grid', style: { gap: '6px' } },
      ...priceRows.map((row) => row.wrap),
    );

    syncLocks = () => {
      const monthlyBasis = basis.value === 'monthly';
      const hourlyBasis = basis.value === 'hourly';
      // Each basis opens its own field and closes the other two: the shift
      // prices for بالشفت, the monthly salary for بالشهر, the hour's price for
      // بالساعة. Only a ticked shift accepts a price.
      monthly.disabled = !monthlyBasis;
      monthlyField.classList.toggle('locked', !monthlyBasis);
      monthlyLockNote.hidden = monthlyBasis;
      hourly.disabled = !hourlyBasis;
      hourlyField.classList.toggle('locked', !hourlyBasis);
      hourlyLockNote.hidden = hourlyBasis;
      const shiftPricesOpen = !monthlyBasis && !hourlyBasis;
      shiftLockNote.hidden = shiftPricesOpen;
      pricesBox.classList.toggle('locked', !shiftPricesOpen);
      for (const row of priceRows) {
        const open = shiftPricesOpen && payState.ticked.has(Number(row.shiftId));
        row.field.disabled = !open;
        row.wrap.classList.toggle('locked', !open);
      }
    };
    syncLocks();

    return h(
      'div',
      { class: 'grid', style: { gap: '8px', width: 'min(240px, 100%)' } },
      h('label', { class: 'hint' }, t('pay.basis')),
      basis,
      monthlyField,
      monthlyLockNote,
      hourlyField,
      hourlyLockNote,
      h('label', { class: 'hint' }, t('emp.shiftPrices', 'أسعار الشفتات')),
      pricesBox,
      shiftLockNote,
      h('div', { class: 'hint' }, t('emp.shiftPricesHint', 'سعر كل شفت لوحده. اليوم بيتحسب بسعر الشفت اللي اتشغله.')),
      save,
    );
  })();

  // The shift is what an employee's attendance, leave balances and pay all hang
  // from, so it is set here on the card, not only when the record is created. A
  // person can work more than one shift, and each one carries its own balance.
  const shiftCell = (() => {
    const canEdit = (ctx.user.permissions || []).includes('employees.manage');
    const allShifts = ctx.meta?.shifts || [];
    const current = (employee.shifts || []).map((shift) => Number(shift.id));
    if (!canEdit || !allShifts.length) {
      return (employee.shifts || []).length
        ? employee.shifts.map((shift) => i18n.pick(shift, 'name')).join(' · ')
        : i18n.pick(employee, 'shift') || '—';
    }
    const boxes = allShifts.map((shift) => {
      const box = h('input', {
        type: 'checkbox',
        checked: current.includes(Number(shift.id)),
        onchange: () => {
          const id = Number(shift.id);
          if (box.checked) payState.ticked.add(id);
          else payState.ticked.delete(id);
          // Ticking a shift opens its price right away; unticking locks it again.
          syncLocks();
        },
      });
      // The same shift at other hours, for this person only. Optional: with the
      // tick off, the shift's own times apply.
      const own = (employee.shifts || []).find((row) => Number(row.id) === Number(shift.id))?.ownTimes || null;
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
        class: 'btn ghost sm',
        onclick: async (event) => {
          const button = event.currentTarget;
          button.disabled = true;
          try {
            const ticked = boxes.filter((entry) => entry.box.checked);
            if (ticked.some((entry) => entry.ownBox.checked && (!entry.start.value || !entry.end.value))) {
              toast(t('emp.ownTimesMissing', 'اكتب ميعاد البداية والنهاية'), 'error', 5000);
              return;
            }
            await api.updateEmployee(employee.id, {
              shift_ids: ticked.map((entry) => Number(entry.shift.id)),
              shift_times: Object.fromEntries(ticked.map((entry) => [
                Number(entry.shift.id),
                entry.ownBox.checked ? { start: entry.start.value, end: entry.end.value } : null,
              ])),
            });
            toast(t('common.saved'), 'success');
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
            h('span', {}, `${i18n.pick(entry.shift, 'name')} · ${entry.shift.startTime}–${entry.shift.endTime}`),
          ),
          entry.ownRow,
        ),
      ),
      h('div', { class: 'hint' }, t('emp.shiftHint')),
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
        [t('emp.manager'), employee.managerAr || employee.managerEn || '—'],
        [t('emp.hireDate'), i18n.fmtDate(employee.hireDate)],
        [t('emp.contract'), t(`emp.contract.${employee.contractType}`)],
        [t('common.shift'), shiftCell],
        canSeePay ? [t('emp.pay'), rateCell] : null,
        [t('common.status'), statusBadge(employee.employmentStatus)],
      ]
        .filter(Boolean)
        .flatMap(([key, value]) => [h('span', { class: 'k' }, key), h('span', { class: 'v' }, value)]),
    ),
  });


  // Where the treasury pays this person. Hidden from anyone who cannot see pay.
  const payMethodSelect = select({
    options: [
      { value: 'bank', label: t('emp.payMethod.bank', 'بنك') },
      { value: 'manual', label: t('emp.payMethod.manual', 'مانيوال (كاش)') },
    ],
    value: employee.payMethod === 'manual' ? 'manual' : 'bank',
  });
  const bankCard = canSeePay
    ? card({
        title: t('emp.bank', 'بيانات البنك'),
        sub: t('emp.bankSub', 'الخزنة بتحوّل على الحساب ده، وملف البنك مش بيتعمل غير لما كل الموظفين يكون عندهم حساب.'),
        body: h(
          'div',
          { class: 'grid', style: { gap: '10px' } },
          field(t('emp.payMethod', 'طريقة القبض'), payMethodSelect),
          field(t('emp.bankName', 'البنك'), bankNameInput),
          field(t('emp.bankAccount', 'رقم الحساب / IBAN'), bankAccountInput),
          h('div', { class: 'hint' }, t('emp.payMethodHint', '')),
          h(
            'button',
            {
              class: 'btn primary sm',
              onclick: async (event) => {
                event.target.disabled = true;
                try {
                  await api.updateEmployee(employee.id, {
                    pay_method: payMethodSelect.value,
                    bank_name: bankNameInput.value,
                    bank_account: bankAccountInput.value,
                  });
                  toast(t('common.saved', 'اتحفظ'), 'success');
                } catch (error) {
                  toast(error.message, 'error', 5000);
                } finally {
                  event.target.disabled = false;
                }
              },
            },
            t('common.save'),
          ),
        ),
      })
    : null;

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
  const adjustmentCard = ['super_admin', 'hr_manager'].includes(ctx.user?.role)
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

  const attendance = card({
    title: t('emp.recentAttendance'),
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
  const canManageDocuments = (ctx.user.permissions || []).includes('employees.manage');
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

  paintAccount();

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
          { id: 'work', label: t('emp.tab.work'), body: [employment, bankCard] },
          { id: 'attendance', label: t('nav.attendanceShort'), body: [attendance, locationCard] },
          { id: 'leave', label: t('nav.leaves'), body: [balances, adjustmentCard] },
          { id: 'documents', label: t('emp.tab.documents'), body: [documentsCard] },
          { id: 'account', label: t('emp.tab.account'), body: [accountCard] },
        ],
      }),
    ),
    printFootline({ user: ctx.user }),
  );
}
