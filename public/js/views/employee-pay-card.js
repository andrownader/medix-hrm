import { api } from '../api.js';
import i18n from '../i18n.js';
import { h, card, field, icon, input, select, toast } from '../ui.js';

const t = (key, fallback) => i18n.t(key, fallback);
const BASES = ['per_shift', 'monthly', 'hourly', 'percent'];

/** «شفت A · 07:00–15:00»: each piece on its own, or the letter and the hours swap places in Arabic. */
export function shiftWithHours(shift) {
  return h('span', {}, h('bdi', {}, i18n.pick(shift, 'name')), ' · ', h('bdi', { dir: 'ltr' }, `${shift.startTime}–${shift.endTime}`));
}

/**
 * The pay part of an employee's card: how he is paid, the amount, and where the
 * money goes. The owner, the system manager and the finance manager see it; the
 * server sends nobody else a number to put here.
 */
export function payCard(ctx, { employee, parts, waiting }) {
  const canEdit = parts.editPay;
  const works = new Set((employee.shifts || []).map((shift) => Number(shift.id)));
  const prices = (employee.shiftRates || []).filter((row) => (works.size ? works.has(Number(row.shiftId)) : Number(row.shiftId) === Number(employee.shiftId)));
  // A representative has no attendance, so neither a shift nor an hour can pay him.
  const outside = employee.position?.role === 'representative';
  const bases = outside ? ['percent', 'monthly'] : BASES;
  let basis = employee.payByPercent ? 'percent' : employee.payBasis || 'per_shift';
  if (!bases.includes(basis)) basis = 'percent';

  const amount = (value, extra = {}) => input({ type: 'number', min: 0, step: '0.01', inputmode: 'decimal', value: value ?? '', disabled: !canEdit, ...extra });
  // Kept beside the price: the department a shift is worked in, for the few who work
  // one shift in their own department and another somewhere else.
  const priceInputs = prices.map((row) => ({
    row,
    control: amount(row.rate, { 'aria-label': i18n.pick(row, 'name') }),
    department: prices.length < 2 ? null : select({
      disabled: !canEdit,
      'aria-label': t('emp.shiftDepartment'),
      options: [{ value: '', label: t('emp.deptSame') }].concat((ctx.meta?.departments || []).map((unit) => ({ value: unit.id, label: i18n.pick(unit, 'name') }))),
      value: row.departmentId || '',
    }),
  }));
  const monthly = amount(employee.monthlySalary);
  const hourly = amount(employee.hourlyRate);
  const fixed = amount(employee.monthlySalary);
  const percent = amount(employee.workPercent, { max: 100 });
  const method = select({
    disabled: !canEdit,
    options: ['bank', 'manual'].map((value) => ({ value, label: t(`emp.payMethod.${value}`) })),
    value: employee.payMethod,
    onChange: () => paint(),
  });
  const bankName = input({ value: employee.bankName || '', disabled: !canEdit });
  const account = input({ value: employee.bankAccount || '', inputmode: 'numeric', dir: 'ltr', disabled: !canEdit });

  const chips = h(
    'div',
    { class: 'type-chips', role: 'radiogroup', 'aria-label': t('pay.basis') },
    bases.map((key) =>
      h(
        'label',
        { class: 'type-chip' },
        h('input', { type: 'radio', name: `pay-basis-${employee.id}`, value: key, checked: key === basis, disabled: !canEdit, onchange: () => { basis = key; paint(); } }),
        h('span', {}, t(`pay.basis.${key}`)),
      ),
    ),
  );

  // Only the amount this way of paying needs is on the screen.
  const amounts = {
    per_shift: priceInputs.length
      ? h(
          'div',
          { class: 'grid cols-2', style: { gap: '12px' } },
          priceInputs.map(({ row, control, department }) =>
            h('div', {}, field(shiftWithHours(row), control, t('payPart.perShiftUnit')), department ? field(t('emp.shiftDepartment'), department) : null),
          ),
        )
      : h('div', { class: 'hint' }, t('payPart.noShift')),
    monthly: field(t('emp.monthlySalary'), monthly, t('emp.monthlySalaryHint')),
    hourly: field(t('emp.hourlyRate'), hourly, t('emp.hourlyRateHint')),
    percent: h(
      'div',
      { class: 'grid cols-2', style: { gap: '12px' } },
      field(t('pay.percentPart'), percent, t('pay.percentPartHint')),
      field(t('pay.fixedPart'), fixed, t('pay.fixedPartHint')),
    ),
  };
  const bankFields = h('div', { class: 'grid cols-2', style: { gap: '12px' } }, field(t('emp.bankName'), bankName), field(t('emp.bankAccount'), account));
  function paint() {
    for (const key of BASES) amounts[key].hidden = key !== basis;
    bankFields.hidden = method.value !== 'bank';
  }
  paint();

  const nextWaiting = (waiting || []).find((row) => row.id !== employee.id);
  const save = h('button', { class: 'btn primary', type: 'button' }, t('payPart.save'));
  save.onclick = async () => {
    const number = (control) => (control.value === '' ? null : Number(control.value));
    const problem = {
      per_shift: () => (priceInputs.some(({ control }) => !(Number(control.value) > 0)) ? 'payPart.needEach' : null),
      monthly: () => (Number(monthly.value) > 0 ? null : 'payPart.needAmount'),
      hourly: () => (Number(hourly.value) > 0 ? null : 'payPart.needAmount'),
      percent: () =>
        percent.value !== '' && !(Number(percent.value) > 0 && Number(percent.value) <= 100)
          ? 'pay.badPercent'
          : Number(percent.value) > 0 || Number(fixed.value) > 0 ? null : 'pay.needFixedOrPercent',
    }[basis]();
    if (problem) {
      toast(t(problem), 'error', 5000);
      return;
    }
    save.disabled = true;
    try {
      const result = await api.updateEmployee(employee.id, {
        pay_basis: basis === 'percent' ? 'monthly' : basis,
        pay_by_percent: basis === 'percent',
        ...(basis === 'percent' ? { monthly_salary: number(fixed), work_percent: number(percent) } : {}),
        ...(basis === 'per_shift' ? { shift_rates: Object.fromEntries(priceInputs.map(({ row, control }) => [row.shiftId, number(control)])) } : {}),
        ...(basis === 'per_shift' && priceInputs.length > 1
          ? { shift_departments: Object.fromEntries(priceInputs.map(({ row, department }) => [row.shiftId, department.value ? Number(department.value) : null])) }
          : {}),
        ...(basis === 'monthly' ? { monthly_salary: number(monthly) } : {}),
        ...(basis === 'hourly' ? { hourly_rate: number(hourly) } : {}),
        pay_method: method.value,
        // Cash hides the account and leaves it as it was: an approved month may still need it.
        ...(method.value === 'bank' ? { bank_name: bankName.value.trim(), bank_account: account.value.trim() } : {}),
      });
      toast(employee.payPending && !result.employee.payPending ? t('payPart.doneFirst') : t('payPart.saved'), 'success');
      ctx.refresh();
    } catch (error) {
      toast(error.message || t('err.generic'), 'error', 6000);
      save.disabled = false;
    }
  };

  return card({
    title: t('payPart.title'),
    sub: t('payPart.sub'),
    body: h(
      'div',
      { class: 'grid', style: { gap: '16px' } },
      employee.payPending
        ? h('div', { class: 'people-note warning' }, icon('hourglass', { size: 18 }), h('span', {}, t(canEdit ? 'payPart.waitingWrite' : 'payPart.waiting')))
        : null,
      field(t('pay.basis'), chips),
      BASES.map((key) => amounts[key]),
      h('div', { class: 'grid cols-2', style: { gap: '12px' } }, field(t('emp.payMethod'), method, t('payPart.methodHint'))),
      bankFields,
      canEdit
        ? h(
            'div',
            { class: 'btn-row' },
            save,
            nextWaiting
              ? h('button', { class: 'btn ghost', type: 'button', onclick: () => ctx.navigate(`#/employees/${nextWaiting.id}/pay`) }, `${t('payPart.next')}: ${i18n.pick(nextWaiting, 'name')}`)
              : null,
          )
        : null,
    ),
  });
}

/** Everybody whose pay is still to be written, one tap from the pay part of each card. */
export function waitingCard(ctx, items) {
  if (!items.length) return null;
  const SHOWN = 6;
  const line = (row) =>
    h(
      'div',
      { class: 'approval-item' },
      h(
        'div',
        { class: 'body' },
        h('div', { class: 'title' }, i18n.pick(row, 'name')),
        h('div', { class: 'meta' }, `${row.code} · ${i18n.pick(row, 'department')}`),
      ),
      h('button', { class: 'btn primary sm', type: 'button', onclick: () => ctx.navigate(`#/employees/${row.id}/pay`) }, t('payPart.write')),
    );
  const list = h('div', {}, items.slice(0, SHOWN).map(line));
  const more = items.length > SHOWN
    ? h('button', { class: 'btn ghost sm', type: 'button', onclick: () => { list.append(...items.slice(SHOWN).map(line)); more.remove(); } }, `${t('payPart.showAll')} (${i18n.fmtNumber(items.length)})`)
    : null;
  return card({
    title: `${t('payPart.listTitle')} · ${i18n.fmtNumber(items.length)}`,
    sub: t('payPart.listSub'),
    body: [list, more],
  });
}
