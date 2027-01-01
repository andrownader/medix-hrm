/**
 * The leave days a person may take without a deduction, as the card and the form show
 * them: one list to choose from, the period beside every number, and the general number
 * first, for whoever has none of his own. It is leave he asks for; the fixed weekly day
 * off (`weekly-off.js`) is another thing.
 */
import i18n from '../i18n.js';
import { daysText } from '../leave-days.js';
import { select } from '../ui.js';

const t = (key) => i18n.t(key);

/** «يومين في الأسبوع». */
export const freeDaysText = (days, period) => `${daysText(days)} ${t(`freeLeave.per.${period}`)}`;

/**
 * The list. `general` is what he follows when nothing is chosen, null while his department
 * is not known, and `setGeneral` changes it when his department does. `value()` is his own number, or null for the general one.
 */
export function freeLeavePicker({ own = null, general, period, onChange }) {
  const most = Math.max(period === 'month' ? 31 : 7, own ?? 0);
  const followed = (days) => `${t('freeLeave.general')}: ${days == null ? t('freeLeave.byDepartment') : freeDaysText(days, period)}`;
  const list = select({
    options: [
      { value: '', label: followed(general) },
      ...Array.from({ length: most + 1 }, (_, days) => ({ value: days, label: freeDaysText(days, period) })),
    ],
    value: own ?? '',
    'aria-label': t('freeLeave.title'),
  });
  const value = () => (list.value === '' ? null : Number(list.value));
  if (onChange) list.addEventListener('change', () => onChange(value()));
  return { node: list, value, setGeneral: (days) => { list.options[0].textContent = followed(days); } };
}
