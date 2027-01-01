import { api } from '../api.js';
import i18n from '../i18n.js';
import { monthName, monthPicker, percentText } from '../month-picker.js';
import { h, card, icon, input, toast } from '../ui.js';

const t = (key, fallback) => i18n.t(key, fallback);
const fill = (key, values) => Object.entries(values).reduce((text, [name, value]) => text.replace(`{${name}}`, value), t(key));
const money = (value) => i18n.fmtNumber(value, Number.isInteger(Number(value)) ? 0 : 2);

/**
 * What the work of each person paid a share came to, typed by finance for one month.
 * Null when nobody is paid that way, so the pages of a lab without one stay as they are.
 *
 * @param {{year: number, month: number, picker?: boolean, onSaved?: () => void}} options
 */
export async function monthWorkCard({ year, month, picker = false, onSaved }) {
  const read = (period) => api.get(`/api/payroll/work?year=${period.year}&month=${period.month}`);
  const root = h('div', {});
  const first = await read({ year, month }).catch(() => null);
  if (!first?.items.length) return null;

  function paint(data) {
    const waiting = data.items.filter((item) => item.workAmount == null);
    const boxes = new Map();
    const share = (item, value) => (value === '' || !(Number(value) >= 0) ? '—' : `${money((Number(value) * item.percent) / 100)} ${t('common.egp')}`);
    const rows = data.items.map((item) => {
      const his = h('b', { class: 'num' }, share(item, item.workAmount ?? ''));
      const box = input({
        type: 'number', min: 0, step: '0.01', inputmode: 'decimal', value: item.workAmount ?? '', disabled: !data.canWrite,
        'aria-label': `${t('work.value')}: ${i18n.pick(item, 'name')}`, placeholder: t('work.value'),
        oninput: () => { his.textContent = share(item, box.value); },
      });
      boxes.set(item.employeeId, box);
      return h(
        'div',
        { class: 'give-row work-row' },
        h('div', { class: 'body' },
          h('div', { class: 'title' }, i18n.pick(item, 'name')),
          h('div', { class: 'meta' }, [item.code, `${t('work.percent')} ${percentText(item.percent)}`, item.fixed ? `${t('pay.fixedPartShort')} ${money(item.fixed)}` : null].filter(Boolean).join(' · '))),
        box,
        h('div', { class: 'work-share' }, h('span', { class: 'hint' }, t('work.share')), his),
      );
    });
    const save = h('button', { class: 'btn primary', type: 'button' }, t('work.save'));
    save.onclick = async () => {
      const values = [...boxes].map(([id, box]) => [id, box.value]);
      if ([...boxes.values()].some((box) => box.validity.badInput) || values.some(([, value]) => value !== '' && !(Number(value) >= 0))) {
        toast(t('work.bad'), 'error', 5000);
        return;
      }
      save.disabled = true;
      try {
        const saved = await api.post('/api/payroll/work', { year: data.year, month: data.month, items: values.map(([id, value]) => ({ employee_id: id, work_amount: value === '' ? null : Number(value) })) });
        toast(t(saved.runId ? 'work.savedAndPriced' : 'work.saved'), 'success');
        paint(saved);
        onSaved?.();
      } catch (error) {
        toast(error.message || t('err.generic'), 'error', 6000);
        save.disabled = false;
      }
    };
    root.replaceChildren(
      card({
        title: `${t('work.title')} · ${monthName(data.year, data.month)}`,
        sub: t('work.sub'),
        body: h(
          'div',
          { class: 'grid', style: { gap: '12px' } },
          picker ? monthPicker({ year: data.year, month: data.month, onChange: (next) => read(next).then(paint).catch((error) => toast(error.message, 'error', 5000)) }) : null,
          waiting.length
            ? h('div', { class: 'people-note warning', role: 'status' }, icon('alert', { size: 18 }),
                h('span', {}, fill('work.missing', { n: i18n.fmtNumber(waiting.length), names: waiting.map((item) => i18n.pick(item, 'name')).join(i18n.lang === 'ar' ? '، ' : ', ') }), data.canWrite ? ` · ${t('work.zeroHint')}` : ''))
            : h('div', { class: 'hint' }, t('work.done')),
          h('div', {}, rows),
          data.canWrite ? h('div', { class: 'btn-row' }, save) : h('div', { class: 'hint' }, t(data.closed ? 'work.closed' : 'work.finance')),
        ),
      }),
    );
  }

  paint(first);
  return root;
}
