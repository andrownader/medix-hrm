import i18n from './i18n.js';
import { h, icon } from './ui.js';

const t = (key) => i18n.t(key);
const fill = (key, values) => Object.entries(values).reduce((text, [name, value]) => text.replace(`{${name}}`, value), t(key));
const money = (value) => i18n.fmtNumber(value, Number.isInteger(Number(value)) ? 0 : 2);

/** One sentence for the question before a month is sent or approved; empty when every day is complete. */
export function openDaysSentence(data) {
  if (!data?.count) return '';
  return data.amount
    ? fill('openDays.confirmWorth', { n: i18n.fmtNumber(data.count), amount: money(data.amount) })
    : fill('openDays.confirm', { n: i18n.fmtNumber(data.count) });
}

/** A way to the days themselves, for whoever may write their times, and who does it for the rest. */
export function completeDays(ctx, { canComplete, month = '' }) {
  return canComplete
    ? h('button', { class: 'btn ghost sm', type: 'button', onclick: () => ctx.navigate(`#/attendance/missing${month && `/${month}`}`) }, t('openDays.open'))
    : h('span', { class: 'hint' }, t('openDays.askHr'));
}

/**
 * The days of a month with one punch of their two: how many, what they come to, whose
 * and when. Shown to whoever sends or approves the month; it warns and stops nothing.
 */
export function openDaysNote(ctx, data, { month, canComplete }) {
  if (!data?.count) return null;
  const SHOWN = 6;
  const line = (day) =>
    h('li', {}, [
      `${i18n.pick(day, 'name')} (${day.employeeCode})`,
      i18n.fmtDate(day.date),
      t(day.missing === 'in' ? 'att.missingIn' : 'att.missingOut'),
      day.holiday ? t('openDays.holiday') : null,
      day.amount == null ? null : `${money(day.amount)} ${t('common.egp')}`,
    ].filter(Boolean).join(' · '));
  const list = h('ul', { class: 'hint open-day-list' }, data.items.slice(0, SHOWN).map(line));
  const more = data.items.length > SHOWN
    ? h('button', { class: 'btn ghost sm', type: 'button', onclick: () => { list.append(...data.items.slice(SHOWN).map(line)); more.remove(); } }, fill('openDays.showAll', { n: i18n.fmtNumber(data.items.length) }))
    : null;
  return h(
    'div',
    { class: 'card card-pad turn-note open-days no-print', role: 'status' },
    icon('alert', { size: 20 }),
    h(
      'div',
      { class: 'body' },
      h('b', {}, fill('openDays.title', { n: i18n.fmtNumber(data.count) })),
      h('div', { class: 'hint' }, [
        data.amount ? `${fill('openDays.worth', { amount: money(data.amount) })}.` : null,
        data.unknown ? `${fill('openDays.byHour', { n: i18n.fmtNumber(data.unknown) })}.` : null,
        t('openDays.stops'),
      ].filter(Boolean).join(' ')),
      list,
      h('div', { class: 'btn-row' }, more, completeDays(ctx, { canComplete, month })),
    ),
  );
}
