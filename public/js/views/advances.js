import { api } from '../api.js';
import i18n from '../i18n.js';
import { h, card, pageHead, table, field, input, select, toast, emptyState } from '../ui.js';

const t = (key, fallback) => i18n.t(key, fallback);

const MONTHS = [
  'يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو',
  'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر',
];

const today = () => new Date().toISOString().slice(0, 10);
const money = (value) => i18n.fmtNumber(Math.round(Number(value || 0) * 100) / 100);

/**
 * الدفعة المقدمة: a share of the month's pay handed over in cash before the
 * holiday, with the rest paid at the usual time.
 *
 * One percentage for everybody, and a person can be changed on his own line.
 * The month's deductions come out of what is left after the advance, so the
 * payslip reads: the month's net, the advance and its date, then what is due.
 */
export async function renderAdvances(ctx) {
  const now = new Date();
  const state = {
    year: now.getFullYear(),
    month: now.getMonth() + 1,
    percent: 50,
    paidOn: today(),
    data: null,
    loading: true,
  };

  const root = h('div', {});

  async function load() {
    state.loading = true;
    paint();
    try {
      state.data = await api.payrollAdvances({ year: state.year, month: state.month, percent: state.percent });
    } catch (error) {
      toast(error.message, 'error', 5000);
      state.data = null;
    } finally {
      state.loading = false;
      paint();
    }
  }

  function monthSelect() {
    return select({
      options: MONTHS.map((name, index) => ({ value: String(index + 1), label: name })),
      value: String(state.month),
      onchange: (event) => {
        state.month = Number(event.target.value);
        load();
      },
    });
  }

  function yearSelect() {
    const current = now.getFullYear();
    const years = [current - 1, current, current + 1];
    return select({
      options: years.map((year) => ({ value: String(year), label: String(year) })),
      value: String(state.year),
      onchange: (event) => {
        state.year = Number(event.target.value);
        load();
      },
    });
  }

  function paint() {
    const data = state.data;
    const locked = Boolean(data?.locked);
    const percentInput = input({ type: 'number', min: 1, max: 100, value: String(state.percent) });
    const dateInput = input({ type: 'date', value: state.paidOn });

    const saveAll = h(
      'button',
      {
        class: 'btn primary',
        disabled: locked,
        onclick: async (event) => {
          event.target.disabled = true;
          try {
            const percent = Number(percentInput.value);
            const result = await api.savePayrollAdvance({
              year: state.year,
              month: state.month,
              percent,
              paid_on: dateInput.value,
            });
            state.percent = percent;
            state.paidOn = dateInput.value;
            toast(
              t('adv.saved', 'اتسجلت دفعة مقدمة بنسبة {p}% لـ {n} موظف، بإجمالي {total} جنيه')
                .replace('{p}', String(percent))
                .replace('{n}', i18n.fmtNumber(result.employees))
                .replace('{total}', money(result.total)),
              'success',
              6000,
            );
            if (result.kept) {
              toast(t('adv.kept', '{n} موظف مسجل لهم دفعة قبل كده، فضلت زي ما هي').replace('{n}', i18n.fmtNumber(result.kept)), 'success', 6000);
            }
            await load();
          } catch (error) {
            toast(error.message, 'error', 6000);
          } finally {
            event.target.disabled = false;
          }
        },
      },
      t('adv.saveAll', 'سجّل الدفعة لكل الموظفين'),
    );

    const preview = h(
      'button',
      {
        class: 'btn ghost',
        onclick: () => {
          state.percent = Number(percentInput.value) || 0;
          load();
        },
      },
      t('adv.preview', 'معاينة'),
    );

    const settings = card({
      title: t('adv.title', 'دفعة مقدمة من المرتب'),
      sub: t(
        'adv.sub',
        'نسبة من إجمالي مرتب الشهر بتتصرف كاش قبل العيد، والباقي بيتصرف في معاد القبض بعد خصم الخصومات.',
      ),
      body: h(
        'div',
        { class: 'grid', style: { gap: '12px' } },
        h(
          'div',
          { class: 'grid', style: { gridTemplateColumns: '1fr 1fr 1fr 1fr', gap: '12px' } },
          field(t('common.month', 'الشهر'), monthSelect()),
          field(t('common.year', 'السنة'), yearSelect()),
          field(t('adv.percent', 'النسبة %'), percentInput),
          field(t('adv.paidOn', 'تاريخ الصرف'), dateInput),
        ),
        locked
          ? h(
              'div',
              { class: 'hint' },
              t('adv.locked', 'الشهر ده معتمد أو مدفوع، فما ينفعش تتسجل فيه دفعة مقدمة. اختار شهر تاني.'),
            )
          : null,
        h('div', { class: 'btn-row' }, preview, saveAll),
      ),
    });

    const totals = data?.totals || { count: 0, gross: 0, advance: 0 };
    const summary = card({
      title: t('adv.summary', 'الملخص قبل الحفظ'),
      body: h(
        'div',
        { class: 'kv' },
        [
          [t('adv.count', 'عدد الموظفين'), i18n.fmtNumber(totals.count || 0)],
          [t('adv.totalGross', 'إجمالي المرتبات'), `${money(totals.gross)} ${t('common.egp', 'جنيه')}`],
          [t('adv.totalAdvance', 'إجمالي الدفعة المقدمة'), `${money(totals.advance)} ${t('common.egp', 'جنيه')}`],
          [t('adv.totalRest', 'إجمالي الباقي في معاد القبض'), `${money((totals.gross || 0) - (totals.advance || 0))} ${t('common.egp', 'جنيه')}`],
        ].flatMap(([key, value]) => [h('span', { class: 'k' }, key), h('span', { class: 'v' }, value)]),
      ),
    });

    const rows = data?.items || [];
    const list = card({
      title: t('adv.perPerson', 'التفصيل لكل موظف'),
      sub: t('adv.perPersonSub', 'تقدر تعدّل نسبة موظف واحد لوحده من سطره، والباقي بيفضل على نسبة الكل.'),
      flush: true,
      body: table({
        columns: [
          { label: t('common.code', 'الكود'), render: (row) => row.code },
          { label: t('common.name', 'الاسم'), render: (row) => row.nameAr },
          { label: t('adv.gross', 'إجمالي المرتب'), align: 'end', render: (row) => money(row.gross) },
          { label: t('adv.percent', 'النسبة %'), align: 'end', render: (row) => i18n.fmtNumber(row.percent) },
          { label: t('adv.advance', 'الدفعة المقدمة'), align: 'end', render: (row) => money(row.amount) },
          { label: t('adv.rest', 'الباقي'), align: 'end', render: (row) => money(row.payableAfterAdvance) },
          {
            label: t('adv.paidOn', 'تاريخ الصرف'),
            render: (row) => (row.paidOn ? i18n.fmtDate(row.paidOn) : '—'),
          },
          {
            label: '',
            render: (row) => {
              const own = input({ type: 'number', min: 0, max: 100, value: String(row.percent), style: { width: '72px' } });
              const save = h(
                'button',
                {
                  class: 'btn ghost sm',
                  disabled: locked,
                  onclick: async (event) => {
                    event.target.disabled = true;
                    try {
                      await api.updatePayrollAdvance(row.employeeId, {
                        year: state.year,
                        month: state.month,
                        percent: Number(own.value),
                        paid_on: dateInput.value,
                      });
                      toast(t('common.saved', 'اتحفظ'), 'success');
                      await load();
                    } catch (error) {
                      toast(error.message, 'error', 5000);
                    } finally {
                      event.target.disabled = false;
                    }
                  },
                },
                t('adv.saveOne', 'حفظ'),
              );
              const drop = row.saved
                ? h(
                    'button',
                    {
                      class: 'btn ghost sm',
                      disabled: locked,
                      onclick: async () => {
                        try {
                          await api.removePayrollAdvance(row.employeeId, state.year, state.month);
                          toast(t('adv.removed', 'اتشالت الدفعة'), 'success');
                          await load();
                        } catch (error) {
                          toast(error.message, 'error', 5000);
                        }
                      },
                    },
                    t('adv.remove', 'شيل'),
                  )
                : null;
              return h('div', { class: 'btn-row' }, own, save, drop);
            },
          },
        ],
        rows,
        empty: emptyState(t('adv.noEmployees', 'مفيش موظفين في الشهر ده'), ''),
      }),
    });

    root.replaceChildren(
      pageHead({
        title: t('adv.pageTitle', 'الدفعة المقدمة'),
        sub: t('adv.pageSub', 'صرف جزء من مرتب الشهر كاش قبل العيد، والباقي في معاد القبض.'),
      }),
      h('div', { class: 'grid', style: { gap: '16px' } }, settings, summary, state.loading ? h('div', { class: 'hint' }, t('common.loading', 'بيتحمّل...')) : list),
    );
  }

  paint();
  await load();
  return root;
}
