import { api } from '../api.js';
import i18n from '../i18n.js';
import { h, card, icon, pageHead, table, emptyState, input, select, field, toast, toneBadge } from '../ui.js';
import { percentText } from '../month-picker.js';
import { completeDays } from '../open-days.js';

const t = (key, fallback) => i18n.t(key, fallback);

/**
 * جاهزية المرتبات — what would stop a correct run, per employee.
 *
 * The run refuses to be approved when a day that needs a price has none. Before
 * the month has attendance there is nothing to price, so the same problem has to
 * be read from the setup: the basis, a price for every shift the person is on,
 * the shift, the department, the hire date and the bank account. Every gap can be
 * filled from the row it belongs to, so the owner fixes the month in one sitting
 * instead of opening 33 employee files.
 */
export async function renderPayrollReadiness(ctx) {
  const state = { data: null, filter: null, search: '', blockedOnly: false, openId: null };
  const container = h('div', {});

  async function load() {
    container.replaceChildren(h('div', { class: 'muted' }, t('common.loading', 'بيحمّل…')));
    try {
      state.data = await api.payrollReadiness();
    } catch (error) {
      container.replaceChildren(
        card({
          title: t('err.noAccess', 'مالكش صلاحية للشاشة دي'),
          body: h('p', { class: 'muted' }, error.message || ''),
        }),
      );
      return;
    }
    draw();
  }

  const issueLabel = (issue) => (i18n.lang === 'ar' ? issue.labelAr : issue.labelEn);

  function chip(issue) {
    const active = state.filter === issue.code;
    return h(
      'button',
      {
        class: `btn sm ${active ? 'primary' : 'ghost'}`,
        onclick: () => {
          state.filter = active ? null : issue.code;
          draw();
        },
      },
      `${issueLabel(issue)} · ${i18n.fmtNumber(issue.count)}`,
    );
  }

  /** Pay is finance's to fill, the rest of the file HR's: each sees only his own boxes. */
  const PAY_ISSUES = new Set(['no_basis', 'no_shift_price', 'no_monthly', 'no_hourly_rate', 'no_outside_pay', 'no_bank']);
  const FILE_ISSUES = new Set(['no_shift', 'no_primary_shift', 'no_department', 'placeholder_department', 'no_hire_date']);
  const canFix = (code) => (PAY_ISSUES.has(code) && state.data.canFixPay) || (FILE_ISSUES.has(code) && state.data.canFixFile);

  /** The fields this employee needs, and nothing else. */
  function editor(item) {
    const { canFixPay, canFixFile } = state.data;
    const codes = new Set(item.issues.filter((row) => canFix(row.code)).map((row) => row.code));
    const payload = {};
    const rows = [];

    const numberBox = (key, label, value, step) => {
      const box = input({ type: 'number', value: value == null ? '' : String(value), step: step || '1', min: '0' });
      box.addEventListener('input', () => {
        payload[key] = box.value === '' ? '' : Number(box.value);
      });
      rows.push(field(label, box));
    };

    if (canFixPay && codes.has('no_shift_price')) {
      for (const shift of item.shifts) {
        const box = input({
          type: 'number',
          value: shift.rate == null ? '' : String(shift.rate),
          step: '0.01',
          min: '0',
        });
        box.addEventListener('input', () => {
          payload.shift_rates = payload.shift_rates || {};
          payload.shift_rates[shift.id] = box.value === '' ? '' : Number(box.value);
        });
        rows.push(field(`${t('payroll.price', 'سعر الشفت')} · ${i18n.pick(shift, 'name')}`, box));
      }
    }
    if (canFixFile && (codes.has('no_shift') || codes.has('no_primary_shift'))) {
      const options = (ctx.meta?.shifts || []).map((shift) => ({
        value: String(shift.id),
        label: i18n.pick(shift, 'name'),
      }));
      const pick = select({ options, value: item.shiftId ? String(item.shiftId) : '' });
      pick.addEventListener('change', () => {
        payload.shift_id = pick.value ? Number(pick.value) : '';
      });
      rows.push(field(t('common.shift', 'الشفت'), pick));
    }
    if (codes.has('no_monthly')) {
      numberBox('monthly_salary', t('payroll.monthlySalary', 'الراتب الشهري'), item.monthlySalary, '0.01');
    }
    // Somebody paid for his work: either part is enough, and the card says more.
    if (codes.has('no_outside_pay')) {
      const fixed = input({ type: 'number', value: item.monthlySalary ?? '', step: '0.01', min: '0' });
      const percent = input({ type: 'number', value: item.workPercent ?? '', step: '0.01', min: '0', max: '100' });
      const both = () => {
        payload.pay_basis = 'monthly';
        payload.pay_by_percent = percent.value !== '';
        payload.monthly_salary = fixed.value === '' ? null : Number(fixed.value);
        if (percent.value !== '') payload.work_percent = Number(percent.value);
      };
      fixed.addEventListener('input', both);
      percent.addEventListener('input', both);
      rows.push(field(t('pay.fixedPart'), fixed), field(t('pay.percentPart'), percent));
    }
    if (codes.has('no_hourly_rate')) {
      numberBox('hourly_rate', t('payroll.hourlyRate', 'سعر الساعة'), item.hourlyRate, '0.01');
    }
    if (codes.has('no_department') || codes.has('placeholder_department')) {
      const options = (ctx.meta?.departments || []).map((unit) => ({
        value: String(unit.id),
        label: i18n.pick(unit, 'name'),
      }));
      const pick = select({ options, value: item.departmentId ? String(item.departmentId) : '' });
      pick.addEventListener('change', () => {
        payload.department_id = pick.value ? Number(pick.value) : '';
      });
      rows.push(field(t('common.department', 'القسم'), pick));
    }
    if (codes.has('no_hire_date')) {
      const box = input({ type: 'date', value: item.hireDate || '' });
      box.addEventListener('change', () => {
        payload.hire_date = box.value;
      });
      rows.push(field(t('emp.hireDate', 'تاريخ التعيين'), box));
    }
    if (codes.has('no_bank')) {
      const name = input({ value: item.bankName || '', placeholder: 'Alex Bank' });
      name.addEventListener('input', () => {
        payload.bank_name = name.value;
      });
      const account = input({ value: '', placeholder: '152007…', inputmode: 'numeric' });
      account.addEventListener('input', () => {
        payload.bank_account = account.value;
      });
      rows.push(field(t('emp.bankName', 'البنك'), name));
      rows.push(field(t('emp.bankAccount', 'رقم الحساب'), account));
    }

    const save = h(
      'button',
      {
        class: 'btn primary sm',
        onclick: async () => {
          if (!Object.keys(payload).length) {
            toast(t('payroll.nothingChanged', 'مفيش حاجة اتغيرت'), 'info');
            return;
          }
          save.disabled = true;
          try {
            await api.updateEmployee(item.employeeId, payload);
            toast(t('common.saved', 'اتحفظ'), 'success');
            state.openId = null;
            await load();
          } catch (error) {
            toast(error.message, 'error');
          } finally {
            save.disabled = false;
          }
        },
      },
      t('common.save', 'حفظ'),
    );

    return card({
      title: `${t('payroll.fixFor', 'اللي ناقص')} · ${i18n.pick(item, 'name')}`,
      sub: item.code,
      body: h(
        'div',
        {},
        h(
          'div',
          { class: 'grid', style: { gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))' } },
          rows,
        ),
        h(
          'div',
          { style: { display: 'flex', gap: '8px', marginBlockStart: '12px', flexWrap: 'wrap' } },
          save,
          h(
            'button',
            { class: 'btn ghost sm', onclick: () => ctx.navigate(`#/employees/${item.employeeId}`) },
            t('payroll.openRecord', 'افتح ملف الموظف'),
          ),
        ),
      ),
    });
  }

  /** Entered or missing, for whoever may not read the price itself. */
  function priceState(item) {
    const missing = item.issues.some((row) => ['no_shift_price', 'no_monthly', 'no_hourly_rate', 'no_outside_pay', 'no_basis'].includes(row.code));
    return toneBadge(t(missing ? 'payroll.notPriced' : 'payroll.priced'), missing ? 'red' : 'green');
  }

  function priceText(item) {
    if (item.payByPercent) return [item.monthlySalary ? i18n.fmtNumber(item.monthlySalary) : null, item.workPercent != null ? percentText(item.workPercent) : null].filter(Boolean).join(' + ') || '—';
    if (item.payBasis === 'monthly') return item.monthlySalary != null ? i18n.fmtNumber(item.monthlySalary) : '—';
    if (item.payBasis === 'hourly') return item.hourlyRate != null ? i18n.fmtNumber(item.hourlyRate) : '—';
    const parts = item.shifts.map(
      (shift) => `${i18n.pick(shift, 'name')}: ${shift.rate != null ? i18n.fmtNumber(shift.rate) : '—'}`,
    );
    return parts.length ? parts.join(' · ') : '—';
  }

  function draw() {
    const data = state.data;
    if (!data) return;
    const blocked = data.items.filter((item) => item.blocked).length;
    const withPrice = data.issues.find((row) => row.code === 'no_shift_price');

    const rows = data.items.filter((item) => {
      if (state.blockedOnly && !item.blocked) return false;
      if (state.filter && !item.issues.some((row) => row.code === state.filter)) return false;
      if (state.search) {
        const hay = `${item.code} ${item.nameAr} ${item.nameEn}`.toLowerCase();
        if (!hay.includes(state.search.toLowerCase())) return false;
      }
      return true;
    });

    const openItem = data.items.find((item) => item.employeeId === state.openId);

    container.replaceChildren(
      pageHead({
        title: t('payroll.readinessTitle', 'جاهزية المرتبات'),
        sub: data.seesPay ? t('payroll.readinessSub', 'اللي ناقص في بيانات الموظفين عشان مسير الشهر يطلع صح') : t('payroll.subHr'),
        actions: h('button', { class: 'btn ghost sm', onclick: () => load() }, t('common.refresh', 'تحديث')),
      }),
      h(
        'div',
        { class: 'grid kpi', style: { marginBlockEnd: '14px' } },
        h('div', { class: 'stat' }, h('div', { class: 'stat-top' }, h('div', { class: 'stat-label' }, t('payroll.totalEmployees', 'موظفين')), h('div', { class: 'stat-value num' }, i18n.fmtNumber(data.total)))),
        h('div', { class: 'stat' }, h('div', { class: 'stat-top' }, h('div', { class: 'stat-label' }, t('payroll.readyCount', 'جاهزين')), h('div', { class: 'stat-value num' }, i18n.fmtNumber(data.ready)))),
        h('div', { class: 'stat' }, h('div', { class: 'stat-top' }, h('div', { class: 'stat-label' }, t('payroll.blockedCount', 'هيمنعوا المسير')), h('div', { class: 'stat-value num' }, i18n.fmtNumber(blocked)))),
        h('div', { class: 'stat' }, h('div', { class: 'stat-top' }, h('div', { class: 'stat-label' }, t('payroll.warnCount', 'عندهم تنبيهات')), h('div', { class: 'stat-value num' }, i18n.fmtNumber(data.warned)))),
      ),
      // Not a gap in anybody's file, and it holds nothing back: days whose pay waits for a time.
      data.openDays?.days
        ? h(
            'div',
            { class: 'people-note warning open-days-ready', role: 'status' },
            icon('alert', { size: 18 }),
            h('div', {}, t('openDays.ready').replace('{n}', i18n.fmtNumber(data.openDays.days)).replace('{p}', i18n.fmtNumber(data.openDays.people)), ' '),
            completeDays(ctx, { canComplete: data.openDays.canComplete }),
          )
        : null,
      withPrice
        ? h(
            'div',
            { class: 'badge warning', style: { marginBlockEnd: '10px' } },
            `${i18n.fmtNumber(withPrice.count)} ${t('payroll.ofTotal', 'من')} ${i18n.fmtNumber(data.total)} ${t('payroll.missingShiftPrice', 'ناقصهم سعر الشفت')}`,
          )
        : h('div', { class: 'badge success', style: { marginBlockEnd: '10px' } }, t('payroll.allPriced', 'كل الموظفين مسعّرين')),
      h(
        'div',
        { style: { display: 'flex', gap: '8px', flexWrap: 'wrap', marginBlockEnd: '12px' } },
        data.issues.map((row) => chip(row)),
        data.issues.length
          ? h(
              'button',
              {
                class: 'btn sm ghost',
                onclick: () => {
                  state.filter = null;
                  state.blockedOnly = false;
                  draw();
                },
              },
              t('common.clear', 'مسح الفلتر'),
            )
          : null,
      ),
      h(
        'div',
        { style: { display: 'flex', gap: '8px', marginBlockEnd: '10px', flexWrap: 'wrap' } },
        h(
          'div',
          { style: { flex: '1', minWidth: '220px' } },
          input({
            type: 'search',
            placeholder: t('common.searchByName', 'ابحث بالاسم أو الكود'),
            value: state.search,
            oninput: (event) => {
              state.search = event.target.value;
              draw();
            },
          }),
        ),
        h(
          'button',
          {
            class: `btn sm ${state.blockedOnly ? 'primary' : 'ghost'}`,
            onclick: () => {
              state.blockedOnly = !state.blockedOnly;
              draw();
            },
          },
          t('payroll.onlyBlocked', 'اللي هيمنع المسير بس'),
        ),
      ),
      card({
        flush: true,
        body: table({
          columns: [
            { label: t('emp.code', 'الكود'), render: (row) => row.code },
            {
              label: t('common.employee', 'الموظف'),
              render: (row) => h('a', { href: `#/employees/${row.employeeId}` }, i18n.pick(row, 'name')),
            },
            { label: t('common.department', 'القسم'), render: (row) => row.departmentAr || row.departmentEn || '—' },
            { label: t('common.shift', 'الشفت'), render: (row) => row.shiftAr || row.shiftEn || '—' },
            ...(data.seesPay ? [{ label: t('payroll.basis', 'الأساس'), render: (row) => (i18n.lang === 'ar' ? row.payBasisAr : row.payBasisEn) }] : []),
            data.seesPay
              ? { label: t('payroll.price', 'السعر'), align: 'end', render: (row) => priceText(row) }
              : { label: t('payroll.price', 'السعر'), render: (row) => priceState(row) },
            ...(data.seesPay ? [{ label: t('emp.bankAccount', 'رقم الحساب'), render: (row) => row.bankAccount || '—' }] : []),
            {
              label: t('payroll.missing', 'اللي ناقص'),
              render: (row) =>
                h(
                  'div',
                  { style: { display: 'flex', gap: '6px', flexWrap: 'wrap' } },
                  row.issues.length
                    ? row.issues.map((issue) =>
                        toneBadge(issueLabel(issue), issue.severity === 'block' ? 'danger' : 'warning'),
                      )
                    : toneBadge(t('payroll.ready', 'جاهز'), 'success'),
                ),
            },
            {
              label: '',
              render: (row) =>
                row.issues.some((issue) => canFix(issue.code))
                  ? h(
                      'button',
                      {
                        class: 'btn sm ghost',
                        onclick: () => {
                          state.openId = state.openId === row.employeeId ? null : row.employeeId;
                          draw();
                          // The boxes open under the list, which can be a screen away.
                          if (state.openId) container.lastElementChild.scrollIntoView({ block: 'center' });
                        },
                      },
                      state.openId === row.employeeId ? t('common.close', 'قفل') : t('common.fix', 'صلّح'),
                    )
                  : h('a', { class: 'btn sm ghost', href: `#/employees/${row.employeeId}` }, t('common.open', 'افتح')),
            },
          ],
          rows,
          empty: emptyState(t('common.noData'), ''),
        }),
      }),
      openItem ? h('div', { style: { marginBlockStart: '14px' } }, editor(openItem)) : '',
    );
  }

  await load();
  return container;
}
