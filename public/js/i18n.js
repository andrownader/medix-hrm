/**
 * Bilingual dictionary. Arabic is the default and the source of truth for tone;
 * English mirrors it. Values are [arabic, english].
 */
import { DICT } from './dict.js';


export const i18n = {
  lang: localStorage.getItem('hrm.lang') || 'ar',

  get dir() {
    return this.lang === 'ar' ? 'rtl' : 'ltr';
  },

  setLang(lang) {
    this.lang = lang === 'en' ? 'en' : 'ar';
    localStorage.setItem('hrm.lang', this.lang);
    document.documentElement.lang = this.lang;
    document.documentElement.dir = this.dir;
  },

  t(key, fallback) {
    const entry = DICT[key];
    if (!entry) return fallback || key;
    return this.lang === 'ar' ? entry[0] : entry[1];
  },

  /** Picks the right language from a pair of fields, e.g. {nameAr, nameEn}. */
  pick(obj, base) {
    if (!obj) return '';
    // Some answers carry the database's own names (name_ar), others the shaped
    // ones (nameAr). Reading only the second left leave types, role names and
    // the bell's titles blank.
    const snake = base.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`);
    const ar = obj[`${base}Ar`] ?? obj[`${snake}_ar`];
    const en = obj[`${base}En`] ?? obj[`${snake}_en`];
    return this.lang === 'ar' ? ar || en || '' : en || ar || '';
  },

  fmtNumber(value, digits = 0) {
    const locale = this.lang === 'ar' ? 'ar-EG-u-nu-latn' : 'en-GB';
    return new Intl.NumberFormat(locale, {
      minimumFractionDigits: digits,
      maximumFractionDigits: digits,
    }).format(Number(value || 0));
  },

  /** Written with no-break spaces: a date never falls onto three lines. */
  fmtDate(dateString, opts = {}) {
    if (!dateString) return '—';
    const date = dateString instanceof Date ? dateString : new Date(dateString);
    const locale = this.lang === 'ar' ? 'ar-EG-u-nu-latn' : 'en-GB';
    return new Intl.DateTimeFormat(locale, {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      ...opts,
    }).format(date).replace(/ /g, '\u00a0');
  },

  fmtDateTime(iso) {
    if (!iso) return '—';
    const locale = this.lang === 'ar' ? 'ar-EG-u-nu-latn' : 'en-GB';
    // The database writes its own times in UTC and does not say so.
    const at = /^\d{4}-\d\d-\d\d \d\d:\d\d(:\d\d)?$/.test(iso) ? `${String(iso).replace(' ', 'T')}Z` : iso;
    return new Intl.DateTimeFormat(locale, {
      day: '2-digit',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(new Date(at));
  },

  fmtTime(iso) {
    if (!iso) return '—';
    const locale = this.lang === 'ar' ? 'ar-EG-u-nu-latn' : 'en-GB';
    return new Intl.DateTimeFormat(locale, {
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(new Date(iso));
  },

  fmtDuration(minutes) {
    const total = Number(minutes || 0);
    const h = Math.floor(total / 60);
    const m = Math.round(total % 60);
    if (h === 0) return `${this.fmtNumber(m)} ${this.t('common.minutes')}`;
    return `${this.fmtNumber(h)}:${String(m).padStart(2, '0')} ${this.t('common.hours')}`;
  },

  weekday(dateString) {
    const date = new Date(`${dateString}T00:00:00`);
    const locale = this.lang === 'ar' ? 'ar-EG' : 'en-GB';
    return new Intl.DateTimeFormat(locale, { weekday: 'long' }).format(date);
  },
};

export const t = (key, fallback) => i18n.t(key, fallback);
export default i18n;
