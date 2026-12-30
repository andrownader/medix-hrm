/**
 * What an hour late, an hour gone early, an hour of overtime and a day absent
 * without leave cost or pay, as multiples of the person's own price. The owner,
 * the system manager and the finance manager change them on a screen.
 *
 * A change counts from the day it is made: each day of work is priced by the rule
 * in force on that day, and a month already approved keeps its own figures.
 */
import { all } from '../db.js';

export const PAY_RULES = [
  { key: 'late', nameAr: 'ساعة تأخير من غير إذن', nameEn: 'An hour late without permission', effect: 'deduct', unit: 'hour', value: 3 },
  { key: 'early', nameAr: 'ساعة انصراف مبكر من غير إذن', nameEn: 'An hour gone early without permission', effect: 'deduct', unit: 'hour', value: 3 },
  { key: 'overtime', nameAr: 'ساعة عمل إضافي', nameEn: 'An hour of overtime', effect: 'add', unit: 'hour', value: 1 },
  { key: 'absence', nameAr: 'يوم غياب من غير إذن', nameEn: 'A day absent without leave', effect: 'deduct', unit: 'shift', value: 3 },
];

const DEFAULTS = Object.fromEntries(PAY_RULES.map((rule) => [rule.key, rule.value]));

/** Every rule ever set, newest first. Read once per payroll, not once per day. */
export function loadPayRules(db) {
  return all(db, 'SELECT id, key, value, effective_from FROM pay_rules ORDER BY effective_from DESC, id DESC');
}

/** The value of a rule on a day of work (YYYY-MM-DD). */
export function payRuleOn(rules, key, date) {
  const row = rules.find((rule) => rule.key === key && rule.effective_from <= String(date));
  return row ? Number(row.value) : DEFAULTS[key];
}
