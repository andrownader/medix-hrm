import { api } from '../api.js';
import i18n from '../i18n.js';
import { h, card, pageHead, field, input, select, toast, icon, printLetterhead, printFootline } from '../ui.js';

import { shiftWithHours } from './employee-pay-card.js';
import { weeklyOffPicker } from './weekly-off.js';
import { freeLeavePicker } from './free-leave.js';

const t = (key, fallback) => i18n.t(key, fallback);

/**
 * Adding an employee, and editing the details that used to be frozen after the
 * Excel import: name, phone, email, department, branch, job title, hire date and
 * contract.
 *
 * Pay is the finance manager's: somebody who may not write it finds no field for it
 * here, only a line saying finance is told once the file is saved. Whoever may
 * write it can fill it in on the way, or leave it to finance.
 */

const GENDERS = ['male', 'female'];
// Which religious holidays are this person's. Empty keeps the national ones only.
const RELIGIONS = ['muslim', 'christian'];
const CONTRACTS = ['full_time', 'part_time', 'contract', 'intern'];
const STATUSES = ['active', 'probation', 'on_leave', 'suspended'];

function optionsFor(list, base) {
  return list.map((value) => ({ value, label: t(`${base}.${value}`, value) }));
}

export async function renderEmployeeForm(ctx) {
  const id = ctx.params && ctx.params[0] ? Number(ctx.params[0]) : null;
  const isNew = !id;
  const permissions = ctx.user?.permissions || [];

  if (!permissions.includes('employees.manage')) {
    return h(
      'div',
      {},
      pageHead({ title: isNew ? t('emp.new') : t('emp.editTitle') }),
      card({
        title: t('err.noAccess', 'مالكش صلاحية للشاشة دي'),
        body: h('p', { class: 'muted' }, t('err.noAccessHint', 'اطلب من مدير النظام يفتحها لحسابك لو محتاجها.')),
      }),
    );
  }

  const writesPay = permissions.includes('employees.pay_manage');
  let employee = null;
  // National ID and the like are only sent back by somebody who was shown them.
  let seesPersonal = true;
  if (!isNew) {
    try {
      const data = await api.employee(id);
      employee = data.employee;
      seesPersonal = data.parts.personal;
    } catch (error) {
      return h(
        'div',
        {},
        pageHead({ title: t('emp.editTitle') }),
        card({
          title: t('err.screenFailed', 'الشاشة دي حصل فيها خطأ'),
          body: h('p', { class: 'muted' }, error.message || t('err.generic')),
        }),
      );
    }
  }

  const v = employee || {};
  const departments = ctx.meta?.departments || [];
  const branches = ctx.meta?.branches || [];
  const shifts = ctx.meta?.shifts || [];

  /* ------------------------------- fields -------------------------------- */

  const firstAr = input({ value: v.firstNameAr || '', required: true });
  const lastAr = input({ value: v.lastNameAr || '', required: true });
  const firstEn = input({ value: v.firstNameEn || '', required: true });
  const lastEn = input({ value: v.lastNameEn || '', required: true });
  // Not required: the login is the username, and not everyone has an address.
  const email = input({ type: 'email', value: v.email || '' });
  const phone = input({ type: 'tel', value: v.phone || '' });
  const nationalId = input({ value: v.nationalId || '', placeholder: t('emp.nationalIdHint', '١٤ رقم') });
  const birthDate = input({ type: 'date', value: v.birthDate || '' });
  const religion = select({
    options: [{ value: '', label: t('emp.religionNone', 'فاضية') }, ...optionsFor(RELIGIONS, 'emp.religion')],
    value: v.religion || '',
  });
  const gender = select({
    options: [{ value: '', label: t('emp.notSet') }, ...optionsFor(GENDERS, 'emp.gender')],
    value: v.gender || '',
  });
  const address = input({ value: v.address || '' });
  const emergencyName = input({ value: v.emergencyContactName || '' });
  const emergencyPhone = input({ type: 'tel', value: v.emergencyContactPhone || '' });

  const department = select({
    options: [
      { value: '', label: `— ${t('common.department')} —` },
      ...departments.map((d) => ({ value: String(d.id), label: i18n.pick(d, 'name') })),
    ],
    value: v.departmentId ? String(v.departmentId) : '',
  });
  const branch = select({
    options: [
      { value: '', label: `— ${t('common.branch')} —` },
      ...branches.map((b) => ({ value: String(b.id), label: i18n.pick(b, 'name') })),
    ],
    value: v.branchId ? String(v.branchId) : '',
  });
  const jobTitleAr = input({ value: v.jobTitleAr || '' });
  const jobTitleEn = input({ value: v.jobTitleEn || '' });
  const hireDate = input({ type: 'date', value: v.hireDate || '' });
  const contract = select({ options: optionsFor(CONTRACTS, 'emp.contract'), value: v.contractType || 'full_time' });
  const status = select({ options: optionsFor(STATUSES, 'emp.employmentStatus'), value: v.employmentStatus || 'active' });

  // An employee or a representative. Every other position is chosen on the card.
  const roleBoxes = ['employee', 'representative'].map((key) =>
    h('input', { type: 'radio', name: 'new-role', value: key, checked: key === 'employee', onchange: () => paintRole() }));
  const isOutside = () => (isNew ? roleBoxes[1].checked : Boolean(v.isRepresentative));
  const weeklyOff = weeklyOffPicker(v.weeklyOffDays);
  // His own number of leave days without a deduction, for whoever may set it. Empty follows
  // the general number, which is the chemists' or everybody else's by his department.
  const leaveRules = permissions.includes('leave_days.manage') ? await api.get('/api/leave-rules').catch(() => null) : null;
  const generalDays = () => (!department.value ? null : leaveRules.chemistDepartments.includes(Number(department.value)) ? leaveRules.rules.chemistDays : leaveRules.rules.otherDays);
  const freeLeave = leaveRules && freeLeavePicker({ own: v.freeLeave?.own ?? null, general: generalDays(), period: leaveRules.rules.period });
  if (freeLeave) department.addEventListener('change', () => freeLeave.setGeneral(generalDays()));

  // The shifts he works are chosen on the way in; after that the card owns them.
  const shiftRows = shifts.map((shift) => {
    const box = h('input', { type: 'checkbox', onchange: () => paintPay() });
    const price = input({ type: 'number', min: 0, step: '0.01', inputmode: 'decimal' });
    const priceField = field(i18n.pick(shift, 'name'), price, t('payPart.perShiftUnit'));
    return {
      shift,
      box,
      price,
      priceField,
      wrap: h('label', { class: 'type-chip' }, box, shiftWithHours(shift)),
    };
  });

  // Pay, for whoever writes it. All of it may be left empty: finance is told.
  const basis = select({ options: ['per_shift', 'monthly', 'hourly'].map((value) => ({ value, label: t(`pay.basis.${value}`) })), value: 'per_shift', onChange: () => paintPay() });
  const payMethod = select({ options: ['bank', 'manual'].map((value) => ({ value, label: t(`emp.payMethod.${value}`) })), value: 'bank', onChange: () => paintPay() });
  const bankAccount = input({ inputmode: 'numeric', dir: 'ltr' });
  const bankField = field(t('emp.bankAccount'), bankAccount);
  const monthlySalary = input({ type: 'number', min: 0, step: '0.01', inputmode: 'decimal' });
  const monthlyField = field(t('emp.monthlySalary'), monthlySalary);
  const hourlyRate = input({ type: 'number', min: 0, step: '0.01', inputmode: 'decimal' });
  const hourlyField = field(t('emp.hourlyRate'), hourlyRate);
  const noShiftHint = h('div', { class: 'hint' }, t('payPart.pickShiftFirst'));
  function paintPay() {
    for (const row of shiftRows) row.priceField.hidden = basis.value !== 'per_shift' || !row.box.checked;
    noShiftHint.hidden = basis.value !== 'per_shift' || shiftRows.some((row) => row.box.checked);
    monthlyField.hidden = basis.value !== 'monthly';
    hourlyField.hidden = basis.value !== 'hourly';
    bankField.hidden = payMethod.value !== 'bank';
  }
  paintPay();
  const payPayload = () => {
    const prices = Object.fromEntries(shiftRows.filter((row) => row.box.checked && row.price.value !== '').map((row) => [Number(row.shift.id), Number(row.price.value)]));
    return {
      pay_basis: basis.value,
      pay_method: payMethod.value,
      ...(payMethod.value === 'bank' ? { bank_account: bankAccount.value.trim() } : {}),
      ...(basis.value === 'per_shift' ? { shift_rates: prices } : {}),
      ...(basis.value === 'monthly' && monthlySalary.value !== '' ? { monthly_salary: Number(monthlySalary.value) } : {}),
      ...(basis.value === 'hourly' && hourlyRate.value !== '' ? { hourly_rate: Number(hourlyRate.value) } : {}),
    };
  };

  /* ------------------------------- saving -------------------------------- */

  const saveButton = h('button', { class: 'btn primary' }, isNew ? t('emp.new') : t('common.save'));
  // The slip only exists once there is a PIN to print, so no empty dashed box
  // sits on the form before anything is saved.
  const slipHolder = h('div', {});

  saveButton.addEventListener('click', async () => {
    saveButton.disabled = true;
    try {
      const payload = {
        first_name_ar: firstAr.value.trim(),
        last_name_ar: lastAr.value.trim(),
        first_name_en: firstEn.value.trim(),
        last_name_en: lastEn.value.trim(),
        email: email.value.trim(),
        phone: phone.value.trim(),
        gender: gender.value,
        ...(seesPersonal
          ? { national_id: nationalId.value.trim(), birth_date: birthDate.value, religion: religion.value || null, address: address.value.trim() }
          : {}),
        emergency_contact_name: emergencyName.value.trim(),
        emergency_contact_phone: emergencyPhone.value.trim(),
        department_id: department.value ? Number(department.value) : null,
        branch_id: branch.value ? Number(branch.value) : null,
        job_title_ar: jobTitleAr.value.trim(),
        job_title_en: jobTitleEn.value.trim(),
        hire_date: hireDate.value,
        contract_type: contract.value,
        employment_status: status.value,
        ...(isOutside() ? {} : { weekly_off_days: weeklyOff.value(), ...(freeLeave ? { free_leave_days: freeLeave.value() } : {}) }),
      };

      const missing = [];
      if (!payload.first_name_ar) missing.push(t('emp.firstAr'));
      if (!payload.last_name_ar) missing.push(t('emp.lastAr'));
      if (!payload.first_name_en) missing.push(t('emp.firstEn'));
      if (!payload.last_name_en) missing.push(t('emp.lastEn'));
      if (!payload.department_id) missing.push(t('common.department'));
      if (!payload.branch_id) missing.push(t('common.branch'));
      if (!payload.hire_date) missing.push(t('emp.hireDate'));
      if (missing.length) {
        toast(`${t('emp.needFields', 'ناقص')}: ${missing.join(' · ')}`, 'error', 5000);
        return;
      }

      if (!isOutside() && weeklyOff.tooMany()) {
        toast(t('weeklyOff.tooMany'), 'error', 5000);
        return;
      }

      if (!isNew) {
        await api.updateEmployee(id, payload);
        toast(t('emp.savedData', 'اتحفظت البيانات'), 'success');
        ctx.navigate(`#/employees/${id}`);
        return;
      }

      const ticked = shiftRows.filter((row) => row.box.checked).map((row) => Number(row.shift.id));
      if (!isOutside() && !ticked.length) {
        toast(t('emp.needShift'), 'error', 5000);
        return;
      }
      const created = await api.createEmployee(
        isOutside() ? { ...payload, role: 'representative' } : { ...payload, shift_ids: ticked, ...(writesPay ? payPayload() : {}) },
      );

      toast(`${t('emp.created', 'اتضاف الموظف')}: ${created.code}`, 'success', 4000);
      if (created.account?.pin) {
        const slip = h(
          'div',
          { class: 'print-slip' },
          printLetterhead({ title: t('emp.account'), user: ctx.user, company: ctx.meta?.company }),
          h('div', { class: 'slip-title' }, i18n.pick(ctx.meta?.company || {}, 'name')),
          h('div', { class: 'slip-name' }, `${payload.first_name_ar} ${payload.last_name_ar}`),
          h('div', { class: 'slip-row' }, h('span', {}, t('login.code')), h('b', {}, created.code)),
          h('div', { class: 'slip-row' }, h('span', {}, t('login.pin')), h('b', { class: 'slip-pin' }, created.account.pin)),
          h('div', { class: 'slip-note' }, t('emp.account.once')),
          h('div', { class: 'slip-note' }, t('pin.rules')),
          created.payPending && created.financeTold ? h('div', { class: 'people-note no-print' }, icon('check', { size: 18 }), h('span', {}, t('payPart.financeTold'))) : null,
          printFootline({ user: ctx.user }),
          h('div', { class: 'btn-row no-print' }, [
            h('button', { class: 'btn ghost sm', onclick: () => window.print() }, t('emp.account.print')),
            h('button', { class: 'btn primary sm', onclick: () => ctx.navigate(`#/employees/${created.id}`) }, t('emp.goToCard', 'افتح كارت الموظف')),
          ]),
        );
        slipHolder.replaceChildren(slip);
        slip.scrollIntoView({ behavior: 'smooth', block: 'center' });
      } else {
        ctx.navigate(`#/employees/${created.id}`);
      }
    } catch (error) {
      toast(error.message || t('err.generic'), 'error', 6000);
    } finally {
      saveButton.disabled = false;
    }
  });

  /* -------------------------------- layout ------------------------------- */

  const identityCard = card({
    title: t('emp.personal'),
    body: h(
      'div',
      { class: 'grid', style: { gap: '12px' } },
      h(
        'div',
        { class: 'grid cols-2', style: { gap: '12px' } },
        field(`${t('emp.firstAr', 'الاسم الأول (عربي)')} *`, firstAr),
        field(`${t('emp.lastAr', 'اسم العائلة (عربي)')} *`, lastAr),
        field(`${t('emp.firstEn', 'الاسم الأول (إنجليزي)')} *`, firstEn),
        field(`${t('emp.lastEn', 'اسم العائلة (إنجليزي)')} *`, lastEn),
        field(`${t('common.email')} (${t('common.optional', 'اختياري')})`, email),
        field(t('common.phone'), phone),
        field(t('emp.gender'), gender),
        seesPersonal && field(t('emp.nationalId'), nationalId),
        seesPersonal && field(t('emp.birthDate'), birthDate),
        seesPersonal && field(t('emp.religion'), religion),
        seesPersonal && field(t('emp.address'), address),
      ),
      h(
        'div',
        { class: 'grid cols-2', style: { gap: '12px' } },
        field(t('emp.emergencyName'), emergencyName),
        field(t('emp.emergencyPhone'), emergencyPhone),
      ),
    ),
  });

  const shiftsField = isNew ? field(`${t('emp.worksShifts')} *`, h('div', { class: 'type-chips' }, shiftRows.map((row) => row.wrap)), t('emp.worksShiftsHint')) : null;
  const weeklyOffField = field(t('weeklyOff.title'), weeklyOff.node);
  const freeLeaveField = freeLeave ? field(t('freeLeave.title'), freeLeave.node, t('freeLeave.formHint')) : null;
  const outsideNote = h('div', { class: 'people-note' }, icon('user', { size: 18 }), h('span', {}, t('position.representativeNote')));
  const jobCard = card({
    title: t('emp.employment'),
    body: h(
      'div',
      { class: 'grid', style: { gap: '14px' } },
      isNew
        ? field(
            t('emp.newRole'),
            h('div', { class: 'type-chips' }, roleBoxes.map((box) => h('label', { class: 'type-chip' }, box, h('span', {}, t(`position.${box.value}`))))),
            t('emp.newRoleHint'),
          )
        : null,
      outsideNote,
      h('div', { class: 'grid cols-2', style: { gap: '12px' } },
      field(`${t('common.department')} *`, department),
      field(`${t('common.branch')} *`, branch),
      field(t('emp.jobTitle', 'المسمى الوظيفي'), jobTitleAr),
      field(t('emp.jobTitleEn', 'المسمى الوظيفي (إنجليزي)'), jobTitleEn),
      field(`${t('emp.hireDate')} *`, hireDate),
      field(t('emp.contract'), contract),
      field(t('common.status'), status)),
      shiftsField,
      weeklyOffField,
      freeLeaveField,
    ),
  });

  // The same switch that sits on the employee card, here too: whoever edits a
  // record looks for it on this screen. Only a holder of
  // attendance.exempt_location can flip it; everyone else sees the state.
  const canExempt = permissions.includes('attendance.exempt_location');
  const anyLocationBox = input({ type: 'checkbox' });
  anyLocationBox.checked = Boolean(v.allowAnyLocation);
  anyLocationBox.disabled = !canExempt;
  anyLocationBox.addEventListener('change', async () => {
    const wanted = anyLocationBox.checked;
    anyLocationBox.disabled = true;
    try {
      await api.updateEmployee(id, { allow_any_location: wanted });
      toast(wanted ? t('emp.anyLocationOn') : t('emp.anyLocationOff'), 'success');
    } catch (error) {
      anyLocationBox.checked = !wanted;
      toast(error.message || t('err.generic'), 'error', 5000);
    } finally {
      anyLocationBox.disabled = !canExempt;
    }
  });
  const locationCard = isNew
    ? null
    : card({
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

  const payCard = !isNew
    ? null
    : writesPay
      ? card({
          title: t('payPart.title'),
          sub: t('payPart.optional'),
          body: h(
            'div',
            { class: 'grid', style: { gap: '12px' } },
            h('div', { class: 'grid cols-2', style: { gap: '12px' } }, field(t('pay.basis'), basis), field(t('emp.payMethod'), payMethod), monthlyField, hourlyField, shiftRows.map((row) => row.priceField), bankField),
            noShiftHint,
          ),
        })
      : h('div', { class: 'people-note' }, icon('wallet', { size: 18 }), h('span', {}, t('payPart.formNote')));
  const outsidePay = isNew ? h('div', { class: 'people-note' }, icon('wallet', { size: 18 }), h('span', {}, t('emp.newRepresentativePay'))) : null;

  /** A representative is not asked for a shift or a day off, and where he punches from means nothing. */
  function paintRole() {
    const outside = isOutside();
    outsideNote.hidden = !outside;
    weeklyOffField.hidden = outside;
    if (freeLeaveField) freeLeaveField.hidden = outside;
    if (shiftsField) shiftsField.hidden = outside;
    if (locationCard) locationCard.hidden = outside;
    if (payCard) payCard.hidden = outside;
    if (outsidePay) outsidePay.hidden = !outside;
  }
  paintRole();

  return h(
    'div',
    {},
    pageHead({
      title: isNew ? t('emp.newTitle') : t('emp.editTitle'),
      sub: isNew ? t('emp.newSub') : `${i18n.pick(v, 'name')} · ${v.code || ''}`,
      actions: h(
        'div',
        { class: 'btn-row' },
        h(
          'button',
          { class: 'btn ghost sm', onclick: () => ctx.navigate(isNew ? '#/employees' : `#/employees/${id}`) },
          icon('arrowLeft', { size: 15 }),
          t('common.back'),
        ),
      ),
    }),
    h('div', { class: 'grid', style: { gap: '16px' } }, identityCard, jobCard, locationCard, payCard, outsidePay, h('div', { class: 'btn-row' }, saveButton), slipHolder),
  );
}
