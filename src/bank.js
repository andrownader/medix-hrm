/**
 * Bank account numbers, in one place.
 *
 * The bank's transfer sheet carries the account as a plain number, so what the
 * owner types has to survive the trip: spaces and dashes are dropped, Arabic
 * (٠١٢) and Persian (۰۱۲) digits become Latin, and anything that is still not a
 * digit is refused before it can reach a payment file.
 */

const ARABIC_INDIC = '٠١٢٣٤٥٦٧٨٩';
const PERSIAN = '۰۱۲۳۴۵۶۷۸۹';

export function normalizeAccount(value) {
  const text = String(value ?? '')
    .trim()
    .replace(/[\u0660-\u0669]/g, (digit) => String(ARABIC_INDIC.indexOf(digit)))
    .replace(/[\u06f0-\u06f9]/g, (digit) => String(PERSIAN.indexOf(digit)))
    .replace(/[\s\u00a0\u2013\u2014-]/g, '');
  return text;
}

/** An account the bank's sheet can take: digits only, a sane length. */
export function isValidAccount(value) {
  const text = normalizeAccount(value);
  return text === '' || /^\d{6,24}$/.test(text);
}

/** The Arabic reason an account number cannot be used, or null when it can. */
export function accountProblem(value) {
  const text = normalizeAccount(value);
  if (!text) return null;
  if (!/^\d+$/.test(text)) return 'رقم الحساب لازم يكون أرقام فقط';
  if (text.length < 6 || text.length > 24) return 'رقم الحساب لازم يكون من ٦ إلى ٢٤ رقم';
  return null;
}
