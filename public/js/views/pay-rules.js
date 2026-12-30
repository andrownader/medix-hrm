import { api } from '../api.js';
import i18n from '../i18n.js';
import { h, card, pageHead, table, input, toneBadge, toast, confirmDialog, emptyState } from '../ui.js';

const t = (key, fallback) => i18n.t(key, fallback);
const fill = (key, values) => Object.entries(values).reduce((text, [name, value]) => text.replace(`{${name}}`, value), t(key));
const plain = (value) => new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 }).format(value);

/** «٣ ساعات» but «ساعة» for one and for halves; in English only one is singular. */
const unitWord = (unit, value) => {
  const many = i18n.lang === 'ar' ? Number.isInteger(value) && value >= 3 && value <= 10 : value !== 1;
  return t(`payRules.unit.${unit}${many ? 's' : ''}`);
};

/** What one unit is worth in the examples: a hundred an hour, eight hours a shift. */
const EXAMPLE = { hour: 100, shift: 800 };

/**
 * أرقام الخصم والإضافي: four numbers with plus, minus and typing, what each means,
 * and who changed what. A change counts from today and never moves an approved month.
 */
export async function renderPayRules() {
  let data = await api.get('/api/pay-rules');
  const typed = {};
  const root = h('div', {});

  const valid = (value) => value !== '' && Number(value) >= 0 && Number(value) <= data.max && Number(value) % data.step === 0;
  const changes = () => data.rules.filter((rule) => rule.key in typed && Number(typed[rule.key]) !== rule.value);

  function ruleRow(rule, repaintSave) {
    const example = h('div', { class: 'hint' });
    const unit = h('span', { class: 'muted rule-unit' });
    const problem = h('div', { class: 'hint rule-problem', role: 'alert', hidden: true }, fill('payRules.badValue', { max: data.max }));
    const box = input({
      type: 'number', inputmode: 'decimal', min: 0, max: data.max, step: data.step, value: String(rule.value),
      'aria-label': t(`payRules.${rule.key}`),
      oninput: () => set(box.value),
    });
    const step = (by, label, sign) =>
      h('button', {
        class: 'btn ghost rule-step', type: 'button', 'aria-label': `${label}: ${t(`payRules.${rule.key}`)}`,
        onclick: () => {
          const from = Number.isFinite(Number(box.value)) ? Number(box.value) : rule.value;
          box.value = String(Math.min(data.max, Math.max(0, from + by)));
          set(box.value);
        },
      }, sign);
    const more = step(data.step, t('payRules.more'), '+');
    const less = step(-data.step, t('payRules.less'), '−');
    function set(value) {
      typed[rule.key] = value;
      const ok = valid(value);
      box.setAttribute('aria-invalid', String(!ok));
      problem.hidden = ok;
      example.textContent = fill(`payRules.example.${rule.key}`, { n: ok ? plain(Number(value) * EXAMPLE[rule.unit]) : '—' });
      unit.textContent = unitWord(rule.unit, Number(value));
      more.disabled = Number(value) >= data.max;
      less.disabled = Number(value) <= 0;
      repaintSave();
    }
    set(String(rule.value));
    return h(
      'div',
      { class: 'rule-row' },
      h(
        'div',
        {},
        h('div', { class: 'rule-name' }, t(`payRules.${rule.key}`), ' ', toneBadge(t(`payRules.${rule.effect}`), rule.effect === 'add' ? 'green' : 'red')),
        example,
        problem,
        rule.since ? h('div', { class: 'hint' }, fill('payRules.since', { date: i18n.fmtDate(rule.since) })) : null,
      ),
      h('div', { class: 'rule-stepper' }, i18n.lang === 'ar' ? [more, box, less] : [less, box, more], unit),
    );
  }

  async function save(button) {
    const list = changes();
    const ok = await confirmDialog({
      title: t('payRules.confirm'),
      text: [
        ...list.map((rule) =>
          h('span', { class: 'rule-change' }, fill('payRules.change', { name: t(`payRules.${rule.key}`), from: plain(rule.value), to: plain(typed[rule.key]) })),
        ),
        fill('payRules.fromToday', { date: i18n.fmtDate(data.today) }),
      ],
      confirmLabel: t('common.save'),
      cancelLabel: t('common.back'),
    });
    if (!ok) return;
    button.disabled = true;
    try {
      data = await api.post('/api/pay-rules', { values: Object.fromEntries(list.map((rule) => [rule.key, Number(typed[rule.key])])) });
      for (const key of Object.keys(typed)) delete typed[key];
      toast(t('payRules.saved'), 'success');
      paint();
    } catch (error) {
      toast(error.message || t('err.generic'), 'error', 5000);
      button.disabled = false;
    }
  }

  function paint() {
    const saveButton = h('button', { class: 'btn primary', type: 'button', onclick: () => save(saveButton) }, t('common.save'));
    const saveHint = h('div', { class: 'hint' });
    const repaintSave = () => {
      const list = changes();
      saveButton.disabled = !list.length || !data.rules.every((rule) => !(rule.key in typed) || valid(typed[rule.key]));
      saveHint.textContent = list.length ? fill('payRules.fromToday', { date: i18n.fmtDate(data.today) }) : t('payRules.noChange');
    };
    root.replaceChildren(
      pageHead({ title: t('payRules.title'), sub: t('payRules.sub') }),
      card({
        title: t('payRules.numbers'),
        sub: `${t('payRules.numbersSub')} · ${t('payRules.permit')}`,
        body: [
          ...data.rules.map((rule) => ruleRow(rule, repaintSave)),
          h('div', { class: 'rule-save' }, saveButton, saveHint),
        ],
      }),
      h('div', { style: { marginBlockStart: '16px' } }, card({
        title: t('payRules.history'),
        sub: t('payRules.historySub'),
        flush: data.history.length > 0,
        body: table({
          columns: [
            { label: t('payRules.when'), render: (row) => `${i18n.fmtDate(row.effectiveFrom)} · ${i18n.fmtTime(`${row.at.replace(' ', 'T')}Z`)}` },
            { label: t('payRules.what'), strong: true, render: (row) => t(`payRules.${row.key}`) },
            { label: t('payRules.was'), align: 'end', render: (row) => plain(row.from) },
            { label: t('payRules.became'), align: 'end', render: (row) => plain(row.to) },
            { label: t('payRules.who'), render: (row) => [...new Set([i18n.pick(row, 'by'), i18n.pick(row, 'role')])].filter(Boolean).join(' · ') || '—' },
          ],
          rows: data.history,
          empty: emptyState(t('payRules.historyEmpty'), t('payRules.historyEmptyHint'), 'clock'),
        }),
      })),
    );
  }

  paint();
  return root;
}
