import { api } from '../api.js';
import i18n from '../i18n.js';
import { h, card, pageHead, table, emptyState, select, toast, saveBlob, statusBadge } from '../ui.js';

/**
 * قسائم الرواتب: one screen to find an employee and print his sheet.
 *
 * The owner's reason for it: someone asks for his payslip again, and the answer
 * should not be "print the whole month and look for him". Pick the month, type
 * a name or a code, and the row's button prints that one sheet.
 *
 * Only the accounts that may print anyone's payslip see this list; the server
 * refuses the PDF itself for everyone else, whatever the screen shows.
 */
const t = (key, fallback) => i18n.t(key, fallback);

const MONTHS = [
  'يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو',
  'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر',
];

function period(row) {
  const month = i18n.lang === 'ar' ? MONTHS[Number(row.periodMonth) - 1] : row.periodMonth;
  return `${month} ${row.periodYear}`;
}

function download(blob, filename, doneMessage) {
  saveBlob(blob, filename);
  toast(doneMessage, 'success');
}

export async function renderPayslipSearch(ctx) {
  const runs = await api.get('/api/payroll/runs');
  const head = pageHead({
    title: t('nav.payslips', 'قسائم الرواتب'),
    sub: t('pay.payslipsSub', 'اختار الشهر، وابحث باسم الموظف أو كوده، ونزّل قسيمته لوحدها'),
  });

  if (!runs.canPrintPayslips) {
    return h(
      'div',
      {},
      head,
      emptyState(
        t('pay.payslipsNoAccess', 'القسايم متاحة لصاحب العمل ومديري الرواتب'),
        t('pay.payslipsNoAccessHint', 'لو محتاج تطبع قسيمتك، هي في صفحة «قسيمتي».'),
        'lock',
      ),
    );
  }

  const printable = (runs.items || []).filter((run) => ['approved', 'paid'].includes(run.status));
  if (!printable.length) {
    return h(
      'div',
      {},
      head,
      emptyState(
        t('pay.payslipsNoRuns', 'مفيش كشف مرتب معتمد بعد'),
        t('pay.payslipsNoRunsHint', 'اعتمد كشف الشهر الأول، وبعدها القسايم تبقى جاهزة هنا.'),
        'file',
      ),
    );
  }

  const body = h('div', {});
  const monthButton = h(
    'button',
    {
      class: 'btn ghost sm',
      type: 'button',
      title: t('pay.monthPayslipsHint', 'ملف واحد فيه قسيمة كل موظف، كل واحد في صفحة'),
      onclick: async () => {
        try {
          const { blob, filename } = await api.runPayslipsPdf(picker.value);
          download(blob, filename, t('pay.monthPayslipsSaved', 'ملف القسايم نزل على جهازك'));
        } catch (error) {
          toast(error.message || t('err.generic'), 'error', 5000);
        }
      },
    },
    t('pay.monthPayslipsPdf', 'قسايم الشهر PDF'),
  );

  const picker = select({
    options: printable.map((run) => ({
      value: run.id,
      label: `${period(run)} · ${run.lines} ${t('rep.employees', 'موظف')}`,
    })),
    value: printable[0].id,
    onChange: (value) => load(value),
  });

  const controls = h(
    'div',
    { class: 'toolbar', style: { display: 'flex', gap: '10px', alignItems: 'center', flexWrap: 'wrap', marginBlockEnd: '12px' } },
    h('div', { class: 'field', style: { minWidth: '260px' } }, picker),
    monthButton,
  );

  async function load(runId) {
    body.replaceChildren(h('div', { class: 'muted' }, t('common.loading', 'جارٍ التحميل…')));
    try {
      const detail = await api.get(`/api/payroll/runs/${runId}`);
      const lines = detail.lines || [];
      body.replaceChildren(
        card({
          title: t('pay.payslipsList', 'قسايم الموظفين'),
          sub: t('pay.payslipsListHint', 'اضغط «قسيمة PDF» جنب أي موظف عشان تنزّل ورقته لوحده'),
          body: table({
            columns: [
              { label: t('common.code'), sticky: true, render: (row) => row.employeeCode },
              { label: t('common.employee'), sticky: true, render: (row) => i18n.pick(row, 'name') },
              // The department is on the row because it is also a search key.
              { label: t('common.department'), render: (row) => i18n.pick(row, 'department') || '—' },
              { label: t('pay.basis'), render: (row) => t(`pay.basis.${row.payByPercent ? 'percent' : row.payBasis || 'per_shift'}`) },
              {
                label: t('pay.net'),
                align: 'end',
                render: (row) => i18n.fmtNumber(row.netAmount ?? 0),
              },
              {
                label: '',
                render: (row) =>
                  h(
                    'button',
                    {
                      class: 'btn primary sm no-print',
                      type: 'button',
                      onclick: async () => {
                        try {
                          const { blob, filename } = await api.payslipPdf(row.id);
                          download(blob, filename, t('pay.payslipSaved', 'القسيمة نزلت على جهازك'));
                        } catch (error) {
                          toast(error.message || t('err.generic'), 'error', 5000);
                        }
                      },
                    },
                    t('pay.payslipPdf', 'قسيمة PDF'),
                  ),
              },
            ],
            rows: lines,
            empty: emptyState(t('common.noData'), ''),
            // One box, three keys: a name, a code, or a department.
            search: t('pay.searchPayslip', 'ابحث بالاسم أو الكود أو القسم'),
          }),
        }),
      );
    } catch (error) {
      body.replaceChildren(
        emptyState(error.message || t('err.generic'), '', 'alert'),
      );
    }
  }

  await load(printable[0].id);

  return h('div', {}, head, controls, body);
}
