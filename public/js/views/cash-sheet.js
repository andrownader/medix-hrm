import { api } from '../api.js';
import i18n from '../i18n.js';
import { monthName, monthPicker } from '../month-picker.js';
import { pdfLink } from '../pdf-link.js';
import { h, card, emptyState, employeePicker, icon, pageHead, printFootline, printLetterhead, table, toast } from '../ui.js';

const t = (key, fallback) => i18n.t(key, fallback);
const fill = (key, values) => Object.entries(values).reduce((text, [name, value]) => text.replace(`{${name}}`, value), t(key));
const money = (value) => i18n.fmtNumber(value, Number.isInteger(Number(value)) ? 0 : 2);

/**
 * كشف الكاش: who is handed his salary, how much, and a place to sign. It opens on the
 * newest month there is, and says what to do when a month has nobody to show.
 */
export async function renderCashSheet(ctx) {
  const now = new Date();
  let period = { year: Number(ctx.params?.[0]) || 0, month: Number(ctx.params?.[1]) || 0 };
  if (!period.year) {
    const newest = (await api.payrollRuns()).items?.[0];
    period = newest ? { year: newest.periodYear, month: newest.periodMonth } : { year: now.getFullYear(), month: now.getMonth() + 1 };
  }
  const root = h('div', {});

  async function load() {
    let data;
    try {
      data = await api.get(`/api/payroll/cash?year=${period.year}&month=${period.month}`);
    } catch (error) {
      toast(error.message || t('err.generic'), 'error', 5000);
      root.replaceChildren(emptyState(error.message || t('err.generic'), '', 'alert'));
      return;
    }
    const [letterhead, head, month, ...parts] = paint(data);
    root.replaceChildren(letterhead, head, month, h('div', { class: 'grid', style: { gap: '16px' } }, parts));
  }

  function paint(data) {
    const title = monthName(data.year, data.month);
    const query = `year=${data.year}&month=${data.month}`;
    const ready = data.state === 'ready';
    return [
      printLetterhead({ title: t('cash.title'), meta: [title], user: ctx.user, company: ctx.meta?.company }),
      pageHead({
        title: t('cash.title'),
        sub: t('cash.sub'),
        actions: [
          ready && data.can.print ? pdfLink(`/api/payroll/cash/sheet.pdf?${query}`, { className: 'btn primary sm' }) : null,
          ready && data.can.print ? h('a', { class: 'btn ghost sm', href: `/api/payroll/cash/export.xlsx?${query}`, download: '' }, icon('download', { size: 15 }), 'Excel') : null,
          data.runId ? h('button', { class: 'btn ghost sm', type: 'button', onclick: () => ctx.navigate(`#/payroll/${data.runId}`) }, t('cash.openSheet')) : null,
        ],
      }),
      h('div', { class: 'no-print' }, monthPicker({ ...period, onChange: (next) => { period = next; load(); } })),
      ready && data.status === 'draft' ? h('div', { class: 'people-note warning', role: 'status' }, icon('clock', { size: 18 }), h('span', {}, t('cash.draft'))) : null,
      card({ title, flush: ready, body: ready ? sheet(data) : whyEmpty(data, title), className: 'report-sheet cash-sheet' }),
      data.nothing.length ? h('p', { class: 'hint' }, fill('cash.nothing', { names: data.nothing.map((person) => i18n.pick(person, 'name')).join(i18n.lang === 'ar' ? '، ' : ', ') })) : null,
      data.can.changeMethod ? changeMethod() : null,
      ready ? printFootline({ total: { label: t('cash.total'), value: `${money(data.total)} ${t('common.egp')} · ${i18n.fmtNumber(data.people)} ${t('rep.employees')}` }, user: ctx.user }) : null,
    ];
  }

  function sheet(data) {
    return [
      h(
        'dl',
        { class: 'loan-figures cash-figures' },
        h('div', {}, h('dt', {}, t('cash.total')), h('dd', {}, `${money(data.total)} ${t('common.egp')}`)),
        h('div', {}, h('dt', {}, t('cash.people')), h('dd', {}, i18n.fmtNumber(data.people))),
      ),
      table({
        columns: [
          { label: '#', render: (row, index) => i18n.fmtNumber(index + 1) },
          { label: t('common.employee'), strong: true, render: (row) => i18n.pick(row, 'name') },
          { label: t('common.code'), render: (row) => row.code },
          { label: t('common.department'), render: (row) => i18n.pick(row, 'department') || '—' },
          {
            label: t('cash.amount'),
            align: 'end',
            render: (row) => [h('b', {}, money(row.amount)), row.advance ? h('div', { class: 'cell-sub' }, fill('cash.afterAdvance', { n: money(row.advance) })) : null],
          },
          { label: t('cash.signature'), render: () => h('span', { class: 'sign-here' }) },
        ],
        rows: data.items,
        footer: ['', t('rep.totals'), '', '', money(data.total), ''],
        search: true,
        pageSize: 50,
      }),
    ];
  }

  function whyEmpty(data, month) {
    if (data.state === 'no-month') {
      return [
        emptyState(fill('cash.noMonth', { month }), t(data.can.prepare ? 'cash.noMonthHint' : 'cash.noMonthOwner'), 'calendar'),
        h('div', { class: 'btn-row empty-actions' }, h('button', { class: 'btn primary sm', type: 'button', onclick: () => ctx.navigate('#/payroll') }, t('cash.goPrepare'))),
      ];
    }
    return emptyState(fill('cash.none', { month }), t('cash.noneHint'), 'wallet');
  }

  /** The way from «why is he not here» to his own card. */
  function changeMethod() {
    const box = h('div', { class: 'cash-change' });
    api.employees({ pageSize: '200' }).then(({ items }) => {
      const picker = employeePicker({
        options: (items || []).map((item) => ({ value: item.id, label: `${item.code} · ${i18n.pick(item, 'name')}` })),
        searchPlaceholder: t('common.searchEmployee', 'ابحث بالاسم أو الكود'),
      });
      box.replaceChildren(
        picker.wrap,
        h('button', { class: 'btn ghost', type: 'button', onclick: () => picker.value() && ctx.navigate(`#/employees/${picker.value()}/pay`) }, t('cash.openCard')),
      );
    }).catch(() => box.replaceChildren());
    return h('div', { class: 'no-print' }, card({ title: t('cash.change'), sub: t('cash.changeHint'), body: box }));
  }

  await load();
  return root;
}
