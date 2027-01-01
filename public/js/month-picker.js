import i18n from './i18n.js';
import { field, h, select } from './ui.js';

const monthOnly = (month) =>
  new Intl.DateTimeFormat(i18n.lang === 'ar' ? 'ar-EG' : 'en-GB', { month: 'long', timeZone: 'UTC' }).format(new Date(Date.UTC(2026, month - 1, 1)));

/** «ديسمبر 2026» */
export const monthName = (year, month) => `${monthOnly(month)} ${year}`;

/** «7.5%», kept in one piece so Arabic around it does not turn the sign round. */
export const percentText = (value) => `\u2066${new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 }).format(value)}%\u2069`;

/** The month and the year of a pay page, side by side. */
export function monthPicker({ year, month, onChange, label = i18n.t('common.month') }) {
  const now = new Date().getFullYear();
  const years = [...new Set([now - 1, now, now + 1, year])].sort();
  const chosen = { year, month };
  const change = (key) => (value) => {
    chosen[key] = Number(value);
    onChange({ ...chosen });
  };
  return h(
    'div',
    { class: 'month-picker' },
    field(
      label,
      select({
        'aria-label': label,
        options: Array.from({ length: 12 }, (_, i) => ({ value: i + 1, label: monthOnly(i + 1) })),
        value: month,
        onChange: change('month'),
      }),
    ),
    field(i18n.t('pay.year'), select({ 'aria-label': i18n.t('pay.year'), options: years.map((each) => ({ value: each, label: String(each) })), value: year, onChange: change('year') })),
  );
}
