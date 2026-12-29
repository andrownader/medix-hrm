import { api } from '../api.js';
import i18n from '../i18n.js';
import { h, card, pageHead, table, toneBadge, field, input, select, textarea, toast, emptyState, clear, employeePicker } from '../ui.js';

const t = (key, fallback) => i18n.t(key, fallback);

/**
 * الأذونات — permission requests.
 *
 * An employee asks for an إذن here for himself. HR and the owner use the same
 * form with an employee picker, so a permission taken over the phone is recorded
 * with who raised it. The request lands in الموافقات like any other, and once
 * approved it clears the lateness it covers — including on a payroll month that
 * was already prepared.
 */

const KINDS = [
  { key: 'late_arrival', nameAr: 'تأخير صباحي', nameEn: 'Late arrival' },
  { key: 'early_departure', nameAr: 'انصراف مبكر', nameEn: 'Early departure' },
  { key: 'hourly', nameAr: 'إذن ساعات', nameEn: 'Hours' },
  { key: 'work_from_home', nameAr: 'عمل من البيت', nameEn: 'Work from home' },
  { key: 'business_mission', nameAr: 'مهمة عمل', nameEn: 'Business mission' },
  { key: 'external_work', nameAr: 'عمل خارجي', nameEn: 'External work' },
];

const STATUS_LABEL = {
  pending: ['قيد الموافقة', 'Pending', ''],
  approved: ['معتمد', 'Approved', 'ok'],
  rejected: ['مرفوض', 'Rejected', 'danger'],
  cancelled: ['ملغي', 'Cancelled', ''],
};

const kindLabel = (key) => {
  const found = KINDS.find((kind) => kind.key === key);
  return found ? (i18n.lang === 'ar' ? found.nameAr : found.nameEn) : key;
};

const todayString = () => {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Cairo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
  return parts;
};

export async function renderPermits(ctx) {
  const canRaiseForOthers = ['super_admin', 'hr_manager'].includes(ctx.user.role);
  const listUrl = '/api/permission-requests';
  const state = {
    employees: [],
    employeeId: ctx.user.employeeId || null,
    shifts: [],
    shiftId: null,
    kind: 'late_arrival',
    date: todayString(),
    startTime: '',
    endTime: '',
    minutes: '',
    reason: '',
  };

  const formBox = h('div', {});
  const listBox = h('div', {});

  if (canRaiseForOthers) {
    const data = await api.employees({ pageSize: '500', status: 'active' }).catch(() => ({ items: [] }));
    state.employees = data.items || [];
  }

  async function loadShifts() {
    if (canRaiseForOthers && state.employeeId && Number(state.employeeId) !== Number(ctx.user.employeeId)) {
      const data = await api.employee(state.employeeId).catch(() => null);
      state.shifts = data?.employee?.shifts || [];
    } else {
      const data = await api.leaveShifts().catch(() => ({ items: [] }));
      state.shifts = data.items || [];
    }
    if (!state.shifts.some((shift) => Number(shift.id) === Number(state.shiftId))) {
      state.shiftId = state.shifts[0]?.id ?? null;
    }
  }

  function drawForm() {
    const needsTimes = ['hourly'].includes(state.kind);
    // Search by name or code, so the shift manager can find the person instead
    // of scrolling through fifty names.
    const targetPicker = canRaiseForOthers
      ? employeePicker({
          value: String(state.employeeId || ''),
          options: state.employees.map((employee) => ({
            value: String(employee.id),
            label: `${employee.code} · ${i18n.pick(employee, 'name')}`,
          })),
          searchPlaceholder: t('common.searchEmployee', 'ابحث بالاسم أو الكود'),
          onChange: async (value) => {
            state.employeeId = Number(value) || null;
            await loadShifts();
            drawForm();
          },
        })
      : null;
    const targetSelect = targetPicker
      ? field(
          t('prm.employee', 'الموظف'),
          targetPicker.wrap,
          t('prm.employeeHint', 'لو بتعمل الإذن لواحد تاني، اسمه بيتسجل إنك أنت اللي رفعته'),
        )
      : null;

    const shiftField = field(
      t('prm.shift', 'الشيفت'),
      select({
        value: String(state.shiftId || ''),
        options: (state.shifts || []).map((shift) => ({
          value: String(shift.id),
          label: `${i18n.pick(shift, 'name')}${shift.startTime ? ` · ${shift.startTime}–${shift.endTime}` : ''}`,
        })),
        onChange: (value) => {
          state.shiftId = Number(value) || null;
        },
      }),
      t('prm.shiftHint', 'الإذن بيغطي اليوم والشيفت اللي هنا بس'),
    );

    const dateField = field(
      t('prm.date', 'التاريخ'),
      input({ type: 'date', value: state.date }),
      null,
    );
    dateField.querySelector('input').addEventListener('change', (event) => {
      state.date = event.target.value;
    });

    const kindField = field(
      t('prm.kind', 'نوع الإذن'),
      select({
        value: state.kind,
        options: KINDS.map((kind) => ({ value: kind.key, label: i18n.lang === 'ar' ? kind.nameAr : kind.nameEn })),
        onChange: (value) => {
          state.kind = value;
          drawForm();
        },
      }),
    );

    const minutesField = field(
      t('prm.minutes', 'عدد الدقائق'),
      input({ type: 'number', value: state.minutes, placeholder: '30' }),
      t('prm.minutesHint', 'الدقائق اللي الإذن بيغطيها. سيبها فاضية لو هتكتب وقت'),
    );
    const startField = field(t('prm.from', 'من'), input({ type: 'time', value: state.startTime }));
    const endField = field(t('prm.to', 'إلى'), input({ type: 'time', value: state.endTime }));
    const reasonField = field(t('common.reason', 'السبب'), textarea({ value: state.reason }));

    clear(formBox).append(
      card({
        title: t('prm.new', 'طلب إذن جديد'),
        sub: t('prm.newSub', 'الإذن بيروح للموافقات، ولما يتعمد بيشيل التأخير بتاع اليوم ده بس'),
        body: h(
          'div',
          {},
          h('div', { class: 'grid', style: { gap: '12px' } }, targetSelect, kindField, dateField, shiftField),
          h('div', { class: 'grid', style: { gap: '12px', gridTemplateColumns: '1fr 1fr' } }, startField, endField),
          h('div', { class: 'grid', style: { gap: '12px' } }, minutesField, reasonField),
          h(
            'div',
            { class: 'toolbar', style: { marginBlockStart: '10px' } },
            h(
              'button',
              {
                class: 'btn primary',
                onclick: async (event) => {
                  const button = event.target;
                  const payload = {
                    kind: state.kind,
                    request_date: state.date,
                    shift_id: state.shiftId,
                    start_time: startField.querySelector('input').value || null,
                    end_time: endField.querySelector('input').value || null,
                    minutes: minutesField.querySelector('input').value
                      ? Number(minutesField.querySelector('input').value)
                      : null,
                    reason: reasonField.querySelector('textarea').value.trim() || null,
                  };
                  if (canRaiseForOthers && state.employeeId) payload.employee_id = state.employeeId;
                  if (!payload.request_date) {
                    toast(t('prm.needDate', 'اختار التاريخ'), 'error');
                    return;
                  }
                  if (needsTimes && !(payload.start_time && payload.end_time)) {
                    toast(t('prm.needTimes', 'إذن الساعات محتاج وقت من وإلى'), 'error');
                    return;
                  }
                  button.disabled = true;
                  try {
                    await api.post(listUrl, payload);
                    toast(t('prm.saved', 'الإذن اترفع وراح للموافقات'), 'success');
                    await loadList();
                  } catch (error) {
                    toast(error.message, 'error', 5000);
                  } finally {
                    button.disabled = false;
                  }
                },
              },
              t('prm.submit', 'ارفع الإذن'),
            ),
          ),
        ),
      }),
    );
  }

  async function loadList() {
    const data = await api.get(listUrl).catch(() => ({ items: [] }));
    if (typeof paintBalance === 'function') await paintBalance();
    const items = data.items || [];
    clear(listBox).append(
      card({
        title: canRaiseForOthers ? t('prm.all', 'كل الأذونات') : t('prm.mine', 'أذوناتي'),
        sub: `${i18n.fmtNumber(items.length)} ${t('common.results', 'نتيجة')}`,
        flush: true,
        body: items.length
          ? table({
              columns: [
                {
                  label: t('common.employee', 'الموظف'),
                  render: (row) =>
                    `${i18n.lang === 'ar' ? `${row.first_name_ar} ${row.last_name_ar}` : `${row.first_name_en} ${row.last_name_en}`}`,
                },
                { label: t('prm.kind', 'نوع الإذن'), render: (row) => kindLabel(row.kind) },
                { label: t('prm.date', 'التاريخ'), render: (row) => i18n.fmtDate(row.request_date) },
                {
                  label: t('prm.window', 'المدة'),
                  render: (row) =>
                    row.minutes
                      ? `${i18n.fmtNumber(row.minutes)} ${t('common.minutes', 'دقيقة')}`
                      : row.start_time && row.end_time
                        ? `${row.start_time}–${row.end_time}`
                        : '—',
                },
                // Who raised it only matters when it can be somebody other than
                // the employee himself.
                ...(canRaiseForOthers
                  ? [
                      {
                        label: t('prm.raisedBy', 'رفعه'),
                        render: (row) => row.raised_by_username || '—',
                      },
                    ]
                  : []),
                {
                  label: t('common.status', 'الحالة'),
                  render: (row) => {
                    const [ar, en, tone] = STATUS_LABEL[row.status] || [row.status, row.status, ''];
                    return toneBadge(i18n.lang === 'ar' ? ar : en, tone);
                  },
                },
              ],
              rows: items,
              empty: emptyState(t('common.noData', 'لا توجد بيانات'), ''),
      search: t('common.searchByName')
    })
          : emptyState(t('prm.none', 'مفيش أذونات لسه'), t('prm.noneHint', 'أول إذن ترفعه هيبان هنا وفي الموافقات'), 'check'),
      }),
    );
  }

  // Four hours a month, and the number comes from the server so the screen can
  // never show a balance the server would refuse.
  const balanceChip = h('div', { class: 'chip' }, t('prm.balanceLoading', 'جارٍ حساب رصيد الشهر…'));
  const paintBalance = async () => {
    const data = await api.permits().catch(() => null);
    const balance = data?.balance;
    if (!balance) {
      balanceChip.textContent = t('prm.balanceUnknown', 'رصيد الشهر بيتحسب من الطلبات');
      return;
    }
    const hours = (value) => i18n.fmtNumber(Math.round((Number(value || 0) / 60) * 10) / 10);
    balanceChip.textContent = `${t('prm.balance', 'المتبقي من أذونات الشهر')}: ${hours(balance.remainingMinutes)} / ${hours(
      balance.limitMinutes,
    )} ${t('prm.hours', 'ساعة')}`;
    balanceChip.className = `chip ${Number(balance.remainingMinutes) <= 0 ? 'danger' : ''}`.trim();
  };

  await loadShifts();
  drawForm();
  await loadList();

  return h(
    'div',
    {},
    pageHead({
      title: t('nav.permits', 'الأذونات'),
      sub: t('prm.sub', 'إذن تأخير أو انصراف أو ساعات، بيتقدم هنا وبيتعمد من الموافقات'),
      actions: balanceChip,
    }),
    h('div', { class: 'grid', style: { gap: '16px' } }, formBox, listBox),
  );
}
