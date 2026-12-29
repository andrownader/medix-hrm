import { api } from '../api.js';
import i18n from '../i18n.js';
import { h, card, pageHead, field, input, select, toast, icon, printLetterhead, printFootline } from '../ui.js';

const t = (key, fallback) => i18n.t(key, fallback);

/**
 * Adding an employee, and editing the details that used to be frozen after the
 * Excel import: name, phone, email, department, branch, job title, hire date and
 * contract.
 *
 * Pay, shift prices, bank details and the PIN live on the employee card, which
 * already validates them; this screen only sends the identity fields the server
 * accepts on the same endpoints (POST /api/employees, PATCH /api/employees/:id).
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

  let employee = null;
  if (!isNew) {
    try {
      employee = (await api.employee(id)).employee;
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
  const colleagues = (await api.employees({ pageSize: '500', status: 'active' }).catch(() => ({ items: [] }))).items || [];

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
  const manager = select({
    options: [
      { value: '', label: t('emp.managerNone', 'بدون مدير مباشر') },
      ...colleagues
        .filter((row) => Number(row.id) !== Number(id || 0))
        .map((row) => ({ value: String(row.id), label: `${row.code} · ${i18n.pick(row, 'name')}` })),
    ],
    value: v.managerId ? String(v.managerId) : '',
  });
  const hireDate = input({ type: 'date', value: v.hireDate || '' });
  const contract = select({ options: optionsFor(CONTRACTS, 'emp.contract'), value: v.contractType || 'full_time' });
  const status = select({ options: optionsFor(STATUSES, 'emp.employmentStatus'), value: v.employmentStatus || 'active' });

  // Shifts and pay only exist on the way in: after that the card owns them, with
  // the price-per-shift rules it already enforces.
  const basis = select({
    options: [
      { value: 'per_shift', label: t('pay.basis.per_shift') },
      { value: 'monthly', label: t('pay.basis.monthly') },
    ],
    value: 'per_shift',
  });
  // How the treasury pays this person. Bank opens the account field; manual
  // means cash, and keeps him out of the transfer file.
  const payMethod = select({
    options: [
      { value: 'bank', label: t('emp.payMethod.bank', 'بنك') },
      { value: 'manual', label: t('emp.payMethod.manual', 'مانيوال (كاش)') },
    ],
    value: v.payMethod === 'manual' ? 'manual' : 'bank',
  });
  // The account number only: the owner asked for no bank name and no branch.
  const bankAccount = input({
    value: v.bankAccount || '',
    inputmode: 'numeric',
    placeholder: t('emp.bankAccount', 'رقم الحساب / IBAN'),
  });
  const bankFields = h(
    'div',
    { class: 'grid', style: { gap: '12px' } },
    field(t('emp.bankAccount', 'رقم الحساب / IBAN'), bankAccount),
  );
  const syncPayMethod = () => {
    bankFields.style.display = payMethod.value === 'bank' ? '' : 'none';
  };
  payMethod.addEventListener('change', syncPayMethod);
  syncPayMethod();
  const monthlySalary = input({ type: 'number', min: 0, step: '0.01' });
  const monthlyWrap = field(t('emp.monthlySalary'), monthlySalary, t('emp.monthlySalaryHint'));
  const shiftRows = shifts.map((shift) => {
    const box = h('input', { type: 'checkbox' });
    const price = input({ type: 'number', min: 0, step: '0.01', placeholder: t('emp.shiftRate') });
    // The department this shift is worked in. A person can work shift A in one
    // department and shift B in another, so it is chosen per shift; leaving it
    // empty means his own department, which is what every screen already reads.
    const department = select({
      options: [
        { value: '', label: t('emp.deptSame', 'قسم الموظف') },
        ...(ctx.meta?.departments || []).map((row) => ({ value: String(row.id), label: i18n.pick(row, 'name') })),
      ],
      value: '',
    });
    price.disabled = true;
    department.disabled = true;
    const sync = () => {
      const open = box.checked && basis.value !== 'monthly';
      price.disabled = !open;
      department.disabled = !open;
    };
    box.addEventListener('change', sync);
    return {
      shift,
      box,
      price,
      department,
      sync,
      wrap: h(
        'div',
        { class: 'grid', style: { gridTemplateColumns: '1fr 130px 170px', gap: '8px', alignItems: 'center' } },
        h(
          'label',
          { style: { display: 'flex', alignItems: 'center', gap: '8px', fontSize: '13px' } },
          box,
          h('span', {}, `${i18n.pick(shift, 'name')} · ${shift.startTime}–${shift.endTime}`),
        ),
        price,
        department,
      ),
    };
  });

  function paintPay() {
    const monthly = basis.value === 'monthly';
    monthlyWrap.hidden = !monthly;
    for (const row of shiftRows) row.sync();
  }
  basis.addEventListener('change', paintPay);
  paintPay();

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
        national_id: nationalId.value.trim(),
        birth_date: birthDate.value,
        gender: gender.value,
        religion: religion.value || null,
        pay_method: payMethod.value,
        // Cash hides the account and leaves it as it was: an approved month may still need it.
        ...(payMethod.value === 'bank' ? { bank_account: bankAccount.value.trim() } : {}),
        address: address.value.trim(),
        emergency_contact_name: emergencyName.value.trim(),
        emergency_contact_phone: emergencyPhone.value.trim(),
        department_id: department.value ? Number(department.value) : null,
        branch_id: branch.value ? Number(branch.value) : null,
        job_title_ar: jobTitleAr.value.trim(),
        job_title_en: jobTitleEn.value.trim(),
        manager_id: manager.value ? Number(manager.value) : null,
        hire_date: hireDate.value,
        contract_type: contract.value,
        employment_status: status.value,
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

      if (!isNew) {
        await api.updateEmployee(id, payload);
        toast(t('emp.savedData', 'اتحفظت البيانات'), 'success');
        ctx.navigate(`#/employees/${id}`);
        return;
      }

      const ticked = shiftRows.filter((row) => row.box.checked).map((row) => Number(row.shift.id));
      const created = await api.createEmployee({
        ...payload,
        shift_ids: ticked,
        pay_basis: basis.value,
        ...(basis.value === 'monthly' && monthlySalary.value !== ''
          ? { monthly_salary: Number(monthlySalary.value) }
          : {}),
      });

      // Prices need the shift memberships to exist first, so they go in one
      // follow-up call through the same validated path the card uses.
      const rates = {};
      const shiftDepartments = {};
      if (basis.value !== 'monthly') {
        for (const row of shiftRows) {
          if (!row.box.checked) continue;
          if (row.price.value !== '') rates[Number(row.shift.id)] = Number(row.price.value);
          if (row.department.value !== '') shiftDepartments[Number(row.shift.id)] = Number(row.department.value);
        }
      }
      if (Object.keys(rates).length || Object.keys(shiftDepartments).length) {
        try {
          await api.updateEmployee(created.id, {
            shift_ids: ticked,
            ...(Object.keys(rates).length ? { shift_rates: rates } : {}),
            ...(Object.keys(shiftDepartments).length ? { shift_departments: shiftDepartments } : {}),
          });
        } catch (error) {
          toast(error.message, 'error', 6000);
        }
      }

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
        { class: 'grid', style: { gridTemplateColumns: '1fr 1fr', gap: '12px' } },
        field(`${t('emp.firstAr', 'الاسم الأول (عربي)')} *`, firstAr),
        field(`${t('emp.lastAr', 'اسم العائلة (عربي)')} *`, lastAr),
        field(`${t('emp.firstEn', 'الاسم الأول (إنجليزي)')} *`, firstEn),
        field(`${t('emp.lastEn', 'اسم العائلة (إنجليزي)')} *`, lastEn),
        field(`${t('common.email')} (${t('common.optional', 'اختياري')})`, email),
        field(t('common.phone'), phone),
        field(t('emp.nationalId'), nationalId),
        field(t('emp.birthDate'), birthDate),
        field(t('emp.gender'), gender),
        field(t('emp.religion'), religion),
        field(t('emp.address'), address),
      ),
      h(
        'div',
        { class: 'grid', style: { gridTemplateColumns: '1fr 1fr', gap: '12px' } },
        field(t('emp.emergencyName'), emergencyName),
        field(t('emp.emergencyPhone'), emergencyPhone),
      ),
    ),
  });

  const jobCard = card({
    title: t('emp.employment'),
    body: h(
      'div',
      { class: 'grid', style: { gridTemplateColumns: '1fr 1fr', gap: '12px' } },
      field(`${t('common.department')} *`, department),
      field(`${t('common.branch')} *`, branch),
      field(t('emp.jobTitle', 'المسمى الوظيفي'), jobTitleAr),
      field(t('emp.jobTitleEn', 'المسمى الوظيفي (إنجليزي)'), jobTitleEn),
      field(`${t('emp.hireDate')} *`, hireDate),
      field(t('emp.contract'), contract),
      field(t('common.status'), status),
      field(t('emp.manager'), manager),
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

  const payCard = isNew
    ? card({
        title: t('emp.pay'),
        sub: t('emp.formSub', 'الأجر والبنك والرقم السري من كارت الموظف بعد الحفظ.'),
        body: h(
          'div',
          { class: 'grid', style: { gap: '10px' } },
          h('div', { class: 'grid', style: { gridTemplateColumns: '1fr 1fr', gap: '12px' } }, field(t('pay.basis'), basis), monthlyWrap),
          h('div', { class: 'hint' }, t('emp.shiftHint')),
          h('div', { class: 'grid', style: { gap: '6px' } }, shiftRows.map((row) => row.wrap)),
          h('div', { class: 'hint' }, t('emp.rateHint', 'سعر الشفت مطلوب عشان المرتب يتحسب')),
          h('div', { class: 'grid', style: { gridTemplateColumns: '1fr 1fr', gap: '12px' } },
            field(t('emp.payMethod', 'طريقة القبض'), payMethod)),
          h('div', { class: 'hint' }, t('emp.payMethodHint', '')),
          bankFields,
        ),
      })
    : card({
        title: t('emp.pay'),
        sub: t('emp.formSub', 'الأجر والبنك والرقم السري من كارت الموظف بعد الحفظ.'),
        body: h(
          'div',
          { class: 'btn-row' },
          h(
            'button',
            { class: 'btn ghost sm', onclick: () => ctx.navigate(`#/employees/${id}`) },
            t('emp.goToCard', 'افتح كارت الموظف'),
          ),
        ),
      });

  return h(
    'div',
    {},
    pageHead({
      title: isNew ? t('emp.newTitle', 'موظف جديد') : t('emp.editTitle'),
      sub: isNew ? t('emp.newSub', 'اكتب البيانات الأساسية، والباقي على كارت الموظف.') : `${i18n.pick(v, 'name')} · ${v.code || ''}`,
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
    h('div', { class: 'grid', style: { gap: '16px' } }, identityCard, jobCard, locationCard, payCard, h('div', { class: 'btn-row' }, saveButton), slipHolder),
  );
}
