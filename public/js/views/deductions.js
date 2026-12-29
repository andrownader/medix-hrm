/**
 * Deductions a manager raises and the owner approves.
 *
 * The manager sees only what they raised, and only against people under them.
 * The owner sees everything waiting, and approving it puts the amount on that
 * month's payroll and on the employee's payslip.
 */
import { api } from '../api.js';
import i18n from '../i18n.js';
import { h, card, pageHead, table, field, input, select, toast, emptyState, employeePicker } from '../ui.js';
const t = (key, fallback) => i18n.t(key, fallback);

export async function renderDeductions(ctx) {
  const now = new Date();
  let year = now.getFullYear();
  let month = now.getMonth() + 1;

  // Only someone who may raise a deduction sees the form; a decider who is not a
  // manager (رامي) sees the queue and the approve buttons, nothing to fill in.
  const canRaise = (ctx.user?.permissions || []).includes('employees.view_department');
  const penalties = (await api.penalties().catch(() => ({ items: [] }))).items || [];
  const data = await api.deductions(year, month);
  const employees = (await api.employees({ limit: 200, pageSize: 200 })).items || [];

  // Fifty people in a dropdown is a scroll; the search box narrows it by name
  // or code, the same way the employee directory does.
  const employeePickerBox = employeePicker({
    options: [
      { value: '', label: t('ded.pickEmployee', 'اختار الموظف') },
      ...employees.map((row) => ({ value: String(row.id), label: `${row.code} · ${i18n.pick(row, 'name')}` })),
    ],
    value: '',
    searchPlaceholder: t('common.searchEmployee', 'ابحث بالاسم أو الكود'),
  });
  const employeeSelect = employeePickerBox;
  const amount = input({ type: 'number', min: 1, step: '1', placeholder: '200' });
  // A penalty from the catalogue names the kind and the amount; the server
  // still enforces its ceiling, so the browser is only a convenience here.
  const penaltySelect = select({
    options: [
      { value: '', label: t('ded.pickPenalty', 'من قائمة الجزاءات (اختياري)') },
      ...penalties.map((item) => ({ value: String(item.id), label: i18n.pick({ nameAr: item.nameAr, nameEn: item.nameEn }, 'name') })),
    ],
    value: '',
    onChange: (value) => {
      const chosen = penalties.find((item) => String(item.id) === String(value));
      if (!chosen) return;
      kind.value = chosen.kind;
      paintKind();
      if (chosen.kind === 'fixed' && chosen.amount) amount.value = String(chosen.amount);
      if (!reason.value) reason.value = chosen.nameAr;
    },
  });
  // Three ways to state a deduction: a fixed amount, one shift, or half a shift.
  // A shift is priced from THIS employee's own price for that shift.
  const kind = select({
    options: [
      { value: 'fixed', label: t('ded.kindFixed', 'مبلغ ثابت بالجنيه') },
      { value: 'shift', label: t('ded.kindShift', 'شفت كامل') },
      { value: 'half_shift', label: t('ded.kindHalf', 'نصف شفت') },
    ],
    value: 'fixed',
    onChange: () => paintKind(),
  });
  const kindHint = h('div', { class: 'hint' }, '');
  function paintKind() {
    const fixed = kind.value === 'fixed';
    amount.disabled = !fixed;
    amount.style.opacity = fixed ? '1' : '0.55';
    kindHint.textContent = fixed
      ? t('ded.kindFixedHint', 'اكتب المبلغ بالجنيه.')
      : t('ded.kindShiftHint', 'المبلغ بيتحسب من سعر شفت الموظف نفسه في كارت الموظف، ويتأكد وقت الاعتماد.');
  }
  paintKind();
  const reason = input({ placeholder: t('ded.reasonPlaceholder', 'سبب الخصم') });

  const submit = h(
    'button',
    {
      class: 'btn primary',
      onclick: async () => {
        submit.disabled = true;
        try {
          await api.createDeduction({
            penalty_id: penaltySelect.value ? Number(penaltySelect.value) : undefined,
            employee_id: Number(employeeSelect.value()),
            kind: kind.value,
            amount: kind.value === 'fixed' ? Number(amount.value) : 0,
            reason_ar: reason.value,
            year,
            month,
          });
          toast(t('ded.sent', 'الخصم راح لصاحب العمل للاعتماد'), 'success');
          ctx.refresh();
        } catch (error) {
          toast(error.message, 'error', 5000);
        } finally {
          submit.disabled = false;
        }
      },
    },
    t('ded.send', 'ارسل للاعتماد'),
  );

  const form = card({
    title: t('ded.new', 'خصم جديد'),
    sub: t('ded.newSub', 'الخصم بيتحسب بعد اعتماد صاحب العمل، ويظهر في شيت القبض'),
    body: h(
      'div',
      { class: 'grid', style: { gap: '10px' } },
      field(t('ded.employee', 'الموظف'), employeePickerBox.wrap),
      field(t('ded.kind', 'نوع الخصم'), kind, kindHint),
      h('div', { class: 'field-row' }, field(t('ded.amount', 'المبلغ'), amount), field(t('ded.reason', 'السبب'), reason)),
      h('div', { class: 'toolbar' }, submit),
    ),
  });

  const rows = data.items || [];
  const pending = rows.filter((row) => row.status === 'pending');
  const banner = data.canApprove && pending.length
    ? h(
        'div',
        { class: 'card card-pad', style: { marginBlockEnd: '16px', borderInlineStart: '4px solid var(--warn, #b54708)' } },
        h('div', { style: { fontWeight: '700' } }, `${t('ded.waiting', 'مستني اعتمادك')}: ${pending.length}`),
        h('div', { class: 'hint' }, t('ded.waitingHint', 'لما توافق، المبلغ بيتخصم من مرتب الشهر ده ويظهر سطر في شيت القبض.')),
      )
    : null;

  const list = table({
    columns: [
      { label: t('common.employee'), render: (row) => `${row.employeeCode} · ${row.nameAr}` },
      {
        label: t('ded.amount', 'المبلغ'),
        align: 'end',
        render: (row) =>
          h(
            'div',
            {},
            h('div', { class: 'num' }, i18n.fmtNumber(row.amount)),
            h(
              'div',
              { class: 'hint' },
              row.kind === 'shift'
                ? t('ded.kindShift', 'شفت كامل')
                : row.kind === 'half_shift'
                  ? t('ded.kindHalf', 'نصف شفت')
                  : t('ded.kindFixed', 'مبلغ ثابت بالجنيه'),
            ),
          ),
      },
      { label: t('ded.reason', 'السبب'), render: (row) => row.reasonAr },
      { label: t('ded.period', 'الشهر'), render: (row) => `${row.periodYear}-${String(row.periodMonth).padStart(2, '0')}` },
      { label: t('ded.requestedBy', 'طلبه'), render: (row) => row.requestedByAr || '—' },
      {
        label: t('common.status'),
        render: (row) =>
          h(
            'span',
            { class: `pill ${row.status === 'approved' ? 'ok' : row.status === 'rejected' ? 'danger' : ''}` },
            t(`ded.status.${row.status}`, row.status),
          ),
      },
      {
        label: t('common.actions'),
        render: (row) =>
          data.canApprove && row.status === 'pending'
            ? h(
                'div',
                { class: 'btn-row' },
                h(
                  'button',
                  {
                    class: 'btn sm primary',
                    onclick: async () => {
                      try {
                        await api.approveDeduction(row.id);
                        toast(t('ded.approved', 'الخصم اتعتمد وهيتخصم في المرتب'), 'success');
                        ctx.refresh();
                      } catch (error) {
                        toast(error.message, 'error', 5000);
                      }
                    },
                  },
                  t('common.approve'),
                ),
                h(
                  'button',
                  {
                    class: 'btn sm ghost',
                    onclick: async () => {
                      try {
                        await api.rejectDeduction(row.id, '');
                        toast(t('ded.rejected', 'الخصم اترفض'), 'success');
                        ctx.refresh();
                      } catch (error) {
                        toast(error.message, 'error', 5000);
                      }
                    },
                  },
                  t('common.reject', 'رفض'),
                ),
              )
            : '',
      },
    ],
    rows,
    empty: emptyState(t('ded.empty', 'مفيش خصومات'), t('ded.emptyHint', 'الخصومات اللي المديرين يعملوها هتظهر هنا')),
      search: t('common.searchByName')
    });

  return h(
    'div',
    {},
    pageHead({ title: t('ded.title', 'الخصومات'), sub: t('ded.sub', 'المدير يعمل خصم لموظفينه، وصاحب العمل يعتمده، ويتخصم في المرتب') }),
    banner,
    canRaise ? form : '',
    h('div', { style: { marginBlockStart: '16px' } }, list),
  );
}
