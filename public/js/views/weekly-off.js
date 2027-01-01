/**
 * The fixed weekly day off, as the form, the card and the log show it. Days are kept
 * as numbers, 0 for Sunday; none means his shift and the company decide.
 */
import i18n from '../i18n.js';
import { h } from '../ui.js';

const t = (key) => i18n.t(key);

// The week as the lab counts it, from Saturday. 1 January 2023 was a Sunday.
const WEEK = [6, 0, 1, 2, 3, 4, 5];
const dayName = (day) => i18n.weekday(`2023-01-0${day + 1}`);

/** «الجمعة، السبت», or «حسب الشفت والشركة». */
export function weeklyOffText(days) {
  const names = WEEK.filter((day) => (days || []).includes(day)).map(dayName);
  return names.length ? names.join(i18n.lang === 'ar' ? '، ' : ', ') : t('weeklyOff.none');
}

/** The seven days as boxes, with a line under them that says what is chosen now. */
export function weeklyOffPicker(days) {
  const chosen = new Set(days || []);
  const says = h('div', { class: 'weekly-off-now', 'aria-live': 'polite' });
  const paint = () => {
    says.textContent = weeklyOffText([...chosen]);
    says.classList.toggle('none', !chosen.size);
  };
  const boxes = WEEK.map((day) =>
    h(
      'label',
      { class: 'type-chip' },
      h('input', {
        type: 'checkbox',
        value: String(day),
        checked: chosen.has(day),
        onchange: (event) => {
          if (event.target.checked) chosen.add(day);
          else chosen.delete(day);
          paint();
        },
      }),
      h('span', {}, dayName(day)),
    ),
  );
  paint();
  return {
    node: h(
      'div',
      { class: 'weekly-off' },
      h('div', { class: 'type-chips', role: 'group', 'aria-label': t('weeklyOff.title') }, boxes),
      says,
      h('div', { class: 'hint' }, t('weeklyOff.hint')),
      h('div', { class: 'hint' }, t('weeklyOff.apart')),
    ),
    value: () => [...chosen].sort((a, b) => a - b),
    tooMany: () => chosen.size === 7,
  };
}
