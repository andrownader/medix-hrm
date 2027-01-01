/** Days of leave in words, the same on every screen. */
import i18n from './i18n.js';

const t = (key) => i18n.t(key);

/** «يوم», «يومين», «3 أيام», «12 يوم»: Arabic counts days in its own ways. */
export function daysText(count) {
  const n = Number(count || 0);
  if (i18n.lang !== 'ar') return `${i18n.fmtNumber(n)} ${n === 1 ? 'day' : 'days'}`;
  if (n === 0) return 'ولا يوم';
  if (n === 1) return 'يوم';
  if (n === 2) return 'يومين';
  return `${i18n.fmtNumber(n)} ${n >= 3 && n <= 10 ? 'أيام' : 'يوم'}`;
}

/** What the days of a leave cost: «يوم من غير خصم، يومين من الرصيد». Empty when nothing is written down. */
export function chargesText(charges) {
  return ['free', 'balance', 'pay']
    .filter((kind) => Number(charges?.[kind]) > 0)
    .map((kind) => `${daysText(charges[kind])} ${t(`leaveDays.${kind}`)}`)
    .join(i18n.lang === 'ar' ? '، ' : ', ');
}
