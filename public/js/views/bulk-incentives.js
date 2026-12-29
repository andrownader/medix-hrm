import { api } from '../api.js';
import i18n from '../i18n.js';
import { h, card, pageHead, table, field, input, select, toast, emptyState } from '../ui.js';

const t = (key, fallback) => i18n.t(key, fallback);

const MONTHS = [
  'يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو',
  'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر',
];

const money = (value) => i18n.fmtNumber(Math.round(Number(value || 0) * 100) / 100);

/**
 * حوافز جماعية: a percentage of the month's gross as a bonus for everybody.
 *
 * Same shape as the advance screen: pick the month and the percentage, look at
 * the list and the totals, save, and change one person on his own line. Each
 * person gets a real bonus row, so the run picks it up and the payslip prints it.
 */
export async function renderBulkIncentives(ctx) {
  const now = new Date();
  const state = {
    year: now.getFullYear(),
    month: now.getMonth() + 1,
    percent: 10,
    data: null,
    loading: true,
  };

  const root = h('div', {});

  async function load() {
    state.loading = true;
    paint();
    try {
      state.data = await api.payrollBulkIncentives({ year: state.year, month: state.month, percent: state.percent });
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
    return select({
      options: [current - 1, current, current + 1].map((year) => ({ value: String(year), label: String(year) })),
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

    const saveAll = h(
      'button',
      {
        class: 'btn primary',
        disabled: locked,
        onclick: async (event) => {
          event.target.disabled = true;
          try {
            const percent = Number(percentInput.value);
            const result = await api.savePayrollBulkIncentives({ year: state.year, month: state.month, percent });
            state.percent = percent;
            toast(
              t('bin.saved', 'اتسجل حافز جماعي بنسبة {p}% لـ {n} موظف، بإجمالي {total} جنيه')
                .replace('{p}', String(percent))
                .replace('{n}', i18n.fmtNumber(result.employees))
                .replace('{total}', money(result.total)),
              'success',
              6000,
            );
            await load();
          } catch (error) {
            toast(error.message, 'error', 6000);
          } finally {
            event.target.disabled = false;
          }
        },
      },
      t('bin.saveAll', 'سجّل الحافز لكل الموظفين'),
    );

    const settings = card({
      title: t('bin.title', 'حوافز جماعية بنسبة'),
      sub: t(
        'bin.sub',
        'نسبة من إجمالي مرتب كل موظف، بتتضاف قبل الخصومات وبتظهر في القسيمة كسطر باسمها.',
      ),
      body: h(
        'div',
        { class: 'grid', style: { gap: '12px' } },
        h(
          'div',
          { class: 'grid', style: { gridTemplateColumns: '1fr 1fr 1fr', gap: '12px' } },
          field(t('common.month', 'الشهر'), monthSelect()),
          field(t('common.year', 'السنة'), yearSelect()),
          field(t('bin.percent', 'النسبة %'), percentInput),
        ),
        locked
          ? h('div', { class: 'hint' }, t('bin.locked', 'الشهر ده معتمد أو مدفوع، فما ينفعش تتضاف فيه حوافز. اختار شهر تاني.'))
          : null,
        h(
          'div',
          { class: 'btn-row' },
          h(
            'button',
            {
              class: 'btn ghost',
              onclick: () => {
                state.percent = Number(percentInput.value) || 0;
                load();
              },
            },
            t('bin.preview', 'معاينة'),
          ),
          saveAll,
        ),
      ),
    });

    const totals = data?.totals || { count: 0, gross: 0, bonus: 0 };
    const summary = card({
      title: t('bin.summary', 'الملخص قبل الحفظ'),
      body: h(
        'div',
        { class: 'kv' },
        [
          [t('bin.count', 'عدد الموظفين'), i18n.fmtNumber(totals.count || 0)],
          [t('bin.totalGross', 'إجمالي المرتبات'), `${money(totals.gross)} ${t('common.egp', 'جنيه')}`],
          [t('bin.totalBonus', 'إجمالي الحوافز'), `${money(totals.bonus)} ${t('common.egp', 'جنيه')}`],
          [t('bin.totalAfter', 'إجمالي الصافي بعد الحافز'), `${money((totals.gross || 0) + (totals.bonus || 0))} ${t('common.egp', 'جنيه')}`],
        ].flatMap(([key, value]) => [h('span', { class: 'k' }, key), h('span', { class: 'v' }, value)]),
      ),
    });

    const list = card({
      title: t('bin.perPerson', 'التفصيل لكل موظف'),
      sub: t('bin.perPersonSub', 'تقدر تعدّل نسبة موظف واحد لوحده من سطره، والباقي بيفضل على نسبة الكل.'),
      flush: true,
      body: table({
        columns: [
          { label: t('common.code', 'الكود'), render: (row) => row.code },
          { label: t('common.name', 'الاسم'), render: (row) => row.nameAr },
          { label: t('bin.gross', 'إجمالي المرتب'), align: 'end', render: (row) => money(row.gross) },
          { label: t('bin.percent', 'النسبة %'), align: 'end', render: (row) => i18n.fmtNumber(row.percent) },
          { label: t('bin.bonus', 'الحافز'), align: 'end', render: (row) => money(row.amount) },
          { label: t('bin.after', 'الصافي بعده'), align: 'end', render: (row) => money(row.netAfter) },
          {
            label: '',
            render: (row) => {
              const own = input({ type: 'number', min: 0, max: 100, value: String(row.percent), style: { width: '72px' } });
              return h(
                'div',
                { class: 'btn-row' },
                own,
                h(
                  'button',
                  {
                    class: 'btn ghost sm',
                    disabled: locked,
                    onclick: async (event) => {
                      event.target.disabled = true;
                      try {
                        await api.updatePayrollBulkIncentive(row.employeeId, {
                          year: state.year,
                          month: state.month,
                          percent: Number(own.value),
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
                  t('bin.saveOne', 'حفظ'),
                ),
              );
            },
          },
        ],
        rows: data?.items || [],
        empty: emptyState(t('bin.noEmployees', 'مفيش موظفين في الشهر ده'), ''),
      }),
    });

    root.replaceChildren(
      pageHead({
        title: t('bin.pageTitle', 'الحوافز الجماعية'),
        sub: t('bin.pageSub', 'حافز بنسبة من مرتب كل الموظفين، بيتضاف قبل الخصومات وبيظهر في القسيمة.'),
      }),
      h(
        'div',
        { class: 'grid', style: { gap: '16px' } },
        settings,
        summary,
        state.loading ? h('div', { class: 'hint' }, t('common.loading', 'بيتحمّل...')) : list,
      ),
    );
  }

  paint();
  await load();
  return root;
}
