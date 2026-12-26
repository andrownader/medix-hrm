/**
 * Timezone-aware helpers.
 *
 * Rule used across the app: instants are stored as ISO-8601 UTC, while business
 * dates (work_date, leave ranges) are calendar dates in the company timezone.
 * Shift times are wall-clock "HH:MM" in the company timezone, so lateness is
 * computed from local minutes-of-day rather than from UTC arithmetic.
 */

const partsCache = new Map();

function formatter(timeZone) {
  if (!partsCache.has(timeZone)) {
    partsCache.set(
      timeZone,
      new Intl.DateTimeFormat('en-US', {
        timeZone,
        hourCycle: 'h23',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      }),
    );
  }
  return partsCache.get(timeZone);
}

export function localParts(date = new Date(), timeZone = 'Africa/Cairo') {
  const d = date instanceof Date ? date : new Date(date);
  const parts = formatter(timeZone).formatToParts(d);
  const bag = {};
  for (const part of parts) if (part.type !== 'literal') bag[part.type] = part.value;
  const hour = Number(bag.hour) % 24;
  return {
    year: Number(bag.year),
    month: Number(bag.month),
    day: Number(bag.day),
    hour,
    minute: Number(bag.minute),
    second: Number(bag.second),
  };
}

const pad = (n) => String(n).padStart(2, '0');

export function toDateString(date = new Date(), timeZone = 'Africa/Cairo') {
  const p = localParts(date, timeZone);
  return `${p.year}-${pad(p.month)}-${pad(p.day)}`;
}

export function minutesOfDay(date, timeZone = 'Africa/Cairo') {
  const p = localParts(date, timeZone);
  return p.hour * 60 + p.minute + p.second / 60;
}

/** "09:30" -> 570 */
export function parseHm(value) {
  const [h, m] = String(value).split(':').map(Number);
  return h * 60 + (m || 0);
}

/** 570 -> "09:30" */
export function formatHm(minutes) {
  const total = ((Math.round(minutes) % 1440) + 1440) % 1440;
  return `${pad(Math.floor(total / 60))}:${pad(total % 60)}`;
}

/** Adds days to a YYYY-MM-DD string without timezone drift. */
export function addDays(dateString, days) {
  const [y, m, d] = dateString.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  dt.setUTCDate(dt.getUTCDate() + days);
  return `${dt.getUTCFullYear()}-${pad(dt.getUTCMonth() + 1)}-${pad(dt.getUTCDate())}`;
}

/** 0 = Sunday ... 6 = Saturday */
export function weekdayOf(dateString) {
  const [y, m, d] = dateString.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

export function daysBetween(startDate, endDate) {
  const [y1, m1, d1] = startDate.split('-').map(Number);
  const [y2, m2, d2] = endDate.split('-').map(Number);
  const a = Date.UTC(y1, m1 - 1, d1);
  const b = Date.UTC(y2, m2 - 1, d2);
  return Math.round((b - a) / 86400000);
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
export const MAX_RANGE_DAYS = 366;

/** True only for a real calendar day written as YYYY-MM-DD. */
export function isRealDate(value) {
  const text = String(value || '');
  if (!DATE_RE.test(text)) return false;
  const year = Number(text.slice(0, 4));
  const month = Number(text.slice(5, 7));
  const day = Number(text.slice(8, 10));
  const dt = new Date(Date.UTC(year, month - 1, day));
  return dt.getUTCFullYear() === year && dt.getUTCMonth() === month - 1 && dt.getUTCDate() === day;
}

/** Why a from/to or start/end pair cannot be used, or null when it can. */
export function rangeProblem(from, to) {
  if (!isRealDate(from) || !isRealDate(to)) return 'Dates must be real calendar dates in YYYY-MM-DD';
  if (from > to) return 'The start date must be on or before the end date';
  if (daysBetween(from, to) + 1 > MAX_RANGE_DAYS) return 'A date range cannot be longer than 366 days';
  return null;
}

export function eachDate(startDate, endDate) {
  if (!isRealDate(startDate) || !isRealDate(endDate)) return [];
  const total = daysBetween(startDate, endDate);
  if (total < 0) return [];
  const last = Math.min(total, MAX_RANGE_DAYS - 1);
  const out = [];
  for (let i = 0; i <= last; i += 1) out.push(addDays(startDate, i));
  return out;
}

export function isoNow() {
  return new Date().toISOString();
}

function tzOffsetMinutes(date, timeZone) {
  const p = localParts(date, timeZone);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  const whole = Math.floor(date.getTime() / 1000) * 1000;
  return Math.round((asUtc - whole) / 60000);
}

/**
 * Converts a local wall-clock time in a timezone to a UTC ISO instant.
 * Two passes so DST boundaries resolve correctly.
 */
export function zonedToUtc(dateString, minutes, timeZone = 'Africa/Cairo') {
  const [y, m, d] = dateString.split('-').map(Number);
  const hh = Math.floor(minutes / 60);
  const mm = Math.round(minutes % 60);
  const guess = Date.UTC(y, m - 1, d, hh, mm, 0);
  const offset1 = tzOffsetMinutes(new Date(guess), timeZone);
  let ts = guess - offset1 * 60000;
  const offset2 = tzOffsetMinutes(new Date(ts), timeZone);
  if (offset2 !== offset1) ts = guess - offset2 * 60000;
  return new Date(ts).toISOString();
}

/** Minutes between two instants, floored at 0. */
export function minutesBetween(startIso, endIso) {
  if (!startIso || !endIso) return 0;
  return Math.max(0, Math.round((new Date(endIso).getTime() - new Date(startIso).getTime()) / 60000));
}
