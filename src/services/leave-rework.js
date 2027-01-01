/**
 * What a changed holiday or a corrected card does to leave that was already asked for.
 *
 * An official holiday is nobody's leave day. When one is added, moved, given to another
 * group or deleted, or when somebody's religion or fixed day off is changed on his card,
 * every leave it touches is worked out again (`reworkLeaves`), each person is told once
 * what it did to his balance or his pay, HR is told of the months that were already paid,
 * and the log keeps every leave that changed. All of it in the caller's transaction.
 */
import { all, companyTimezone, get, getSetting, run, transaction } from '../db.js';
import { addDays, eachDate, toDateString } from '../time.js';
import { closedDays } from './holidays.js';
import { monthIsClosed, reworkLeaves } from './leave-days.js';
import { notifyEmployee, notifyUser } from './notify.js';
import { notRepresentative } from './representatives.js';
import { accountsOf } from './seats.js';
import { parseWeeklyOff, worksOn } from './weekly-off.js';

/* --------------------------------- words ---------------------------------- */

const spell = (locale) => new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'long', timeZone: 'UTC' });
const SPELL = { ar: spell('ar-EG-u-nu-latn'), en: spell('en-GB') };
const dayIn = (lang, date) => SPELL[lang].format(new Date(`${date}T00:00:00Z`));
const COMMA = { ar: '، ', en: ', ' };
/** «يوم»، «يومين»، «3 أيام»، «12 يوم». */
const daysAr = (n) => (n === 1 ? 'يوم' : n === 2 ? 'يومين' : `${n} ${n <= 10 ? 'أيام' : 'يوم'}`);
const daysEn = (n) => `${n} ${n === 1 ? 'day' : 'days'}`;

/** «9 مارس، 10 مارس»; a long list ends with how many more there are. */
function datesIn(lang, dates, most = 6) {
  const shown = dates.slice(0, most).map((date) => dayIn(lang, date));
  const rest = dates.length - shown.length;
  if (rest > 0) shown.push(lang === 'ar' ? `و${rest} غيرهم` : `${rest} more`);
  return shown.join(COMMA[lang]);
}

/** What a change did to one person, in a sentence of its own, or null when it did nothing to him. */
function effectOn(leaves) {
  const days = leaves.filter(({ leave }) => leave.status === 'approved').flatMap((row) => row.days);
  const count = (side, charge, closed) => days.filter((day) => day[side] === charge && (closed === undefined || day.closed === closed)).length;
  const balance = count('is', 'balance') - count('was', 'balance');
  // A month that was paid stays as it was paid: what it took is for HR to settle.
  const pay = count('is', 'pay', false) - count('was', 'pay', false);
  const paid = count('is', 'pay', true) - count('was', 'pay', true);
  if (!balance && !pay && !paid) return null;
  const ar = [];
  const en = [];
  if (balance < 0) {
    ar.push(`رجعلك ${daysAr(-balance)} في رصيدك`);
    en.push(`${daysEn(-balance)} went back to your balance`);
  }
  if (balance > 0) {
    ar.push(`اتخصم ${daysAr(balance)} من رصيدك`);
    en.push(`${daysEn(balance)} came off your balance`);
  }
  if (pay < 0) {
    ar.push(`${daysAr(-pay)} مش ${-pay === 1 ? 'هيتخصم' : 'هيتخصموا'} من مرتبك`);
    en.push(`${daysEn(-pay)} will not be taken from your pay`);
  }
  if (pay > 0) {
    ar.push(`${daysAr(pay)} ${pay === 1 ? 'هيتخصم' : 'هيتخصموا'} من مرتبك`);
    en.push(`${daysEn(pay)} will be taken from your pay`);
  }
  if (paid) {
    ar.push('بلّغنا الموارد البشرية تراجع المرتب اللي اتصرف عن الأيام دي');
    en.push('HR was told to look at the pay already given for those days');
  }
  return { ar: ar.join('، و'), en: en.join(', and ') };
}

/** «يوم 9 مارس بقى إجازة رسمية» for the days that changed inside his own leave. */
function happened(leaves, { dates, after }, lang) {
  const his = dates.filter((date) => leaves.some(({ leave }) => leave.start_date <= date && date <= leave.end_date));
  const off = his.filter((date) => !after(date));
  const on = his.filter((date) => after(date));
  const plural = (list, one, many) => (list.length === 1 ? one : many);
  if (lang === 'en') {
    return [
      off.length ? `${datesIn('en', off)} ${plural(off, 'is now a day off', 'are now days off')}` : '',
      on.length ? `${datesIn('en', on)} ${plural(on, 'is a working day again', 'are working days again')}` : '',
    ].filter(Boolean).join(', and ');
  }
  return [
    off.length ? `${plural(off, 'يوم', 'أيام')} ${datesIn('ar', off)} ${plural(off, 'بقى إجازة رسمية', 'بقت إجازة رسمية')}` : '',
    on.length ? `${plural(on, 'يوم', 'أيام')} ${datesIn('ar', on)} ${plural(on, 'رجع يوم شغل عادي', 'رجعت أيام شغل عادية')}` : '',
  ].filter(Boolean).join('، و');
}

/* ------------------------------- one person -------------------------------- */

const CHARGE = { free: 'من غير خصم', balance: 'من الرصيد', pay: 'من المرتب', none: 'مش محسوب' };

/** Works out one person's leave again and logs each that changed. `calendar`: his attendance days follow too. */
function reworkPerson(ctx, employeeId, { dates, before, after, why, calendar = false }) {
  const { db, user } = ctx;
  const flipped = dates.filter((date) => before(date) !== after(date));
  const leaves = reworkLeaves(db, employeeId, { dates: flipped, before, after });
  for (const row of leaves) {
    for (const day of row.days) day.closed = monthIsClosed(db, day.date);
    const { leave } = row;
    if (leave.status === 'pending' && row.daysAfter !== row.daysBefore) {
      // The number of days is in the title whoever signs reads.
      run(db, "UPDATE approval_requests SET title_ar = replace(title_ar, ?, ?), title_en = replace(title_en, ?, ?) WHERE id = ? AND status = 'pending'", [
        `(${row.daysBefore} يوم)`, `(${row.daysAfter} يوم)`, `(${row.daysBefore} days)`, `(${row.daysAfter} days)`, leave.approval_request_id,
      ]);
    }
    if (calendar && leave.status === 'approved') followCalendar(db, leave, flipped, after);
    const costs = (side) => row.days.map((day) => `${day.date}: ${CHARGE[day[side] ?? 'none']}`).join('، ');
    run(
      db,
      `INSERT INTO audit_logs (company_id, actor_user_id, action, entity_type, entity_id, before_json, after_json, ip)
       VALUES (?, ?, 'leave.rework', 'leave_request', ?, ?, ?, ?)`,
      [
        user.companyId, user.id, String(leave.id),
        JSON.stringify({ employeeId: Number(employeeId), leave_days: row.daysBefore, dates: costs('was') }),
        JSON.stringify({ employeeId: Number(employeeId), leave_days: row.daysAfter, dates: costs('is'), reason: why.ar }),
        ctx.ip || null,
      ],
    );
  }
  return { employeeId: Number(employeeId), leaves, flipped, after };
}

/** From today on, the attendance page has him on leave on the days he now works, and only on those. */
function followCalendar(db, leave, dates, after) {
  const today = toDateString(new Date(), companyTimezone(db));
  const note = `leave_request:${leave.id}`;
  for (const date of dates) {
    if (date < today || date < leave.start_date || date > leave.end_date) continue;
    if (!after(date)) {
      run(db, "DELETE FROM attendance_records WHERE employee_id = ? AND work_date = ? AND status = 'on_leave' AND notes = ?", [leave.employee_id, date, note]);
    } else if (!get(db, 'SELECT id FROM attendance_records WHERE employee_id = ? AND work_date = ? LIMIT 1', [leave.employee_id, date])) {
      run(
        db,
        `INSERT INTO attendance_records (employee_id, work_date, shift_id, branch_id, status, approval_status, notes)
         SELECT id, ?, shift_id, branch_id, 'on_leave', 'auto_approved', ? FROM employees WHERE id = ?`,
        [date, note, leave.employee_id],
      );
    }
  }
}

const changedPeople = (people) => people.filter((person) => person.leaves.length);
const nameOf = (db, id) => {
  const row = get(db, 'SELECT employee_code, first_name_ar, last_name_ar, first_name_en, last_name_en FROM employees WHERE id = ?', [id]);
  return { id, code: row.employee_code, nameAr: `${row.first_name_ar} ${row.last_name_ar}`, nameEn: `${row.first_name_en} ${row.last_name_en}` };
};

/** What a change touched, for the answer to whoever made it. */
function summary(db, people) {
  const changed = changedPeople(people);
  const of = (person, status) => person.leaves.some(({ leave }) => leave.status === status);
  const shut = (person) => [...new Set(person.leaves.flatMap((row) => row.days.filter((day) => day.closed && paysOrTakes(day)).map((day) => day.date)))].sort();
  return {
    approved: changed.filter((person) => of(person, 'approved')).map((person) => nameOf(db, person.employeeId)),
    waiting: changed.filter((person) => of(person, 'pending')).length,
    paidMonths: changed.map((person) => ({ ...nameOf(db, person.employeeId), dates: shut(person) })).filter((person) => person.dates.length),
  };
}

const paysOrTakes = (day) => [day.was, day.is].some((charge) => charge === 'balance' || charge === 'pay');

/**
 * The months that were already paid: nothing in them changes, the balance was put right,
 * and HR reads who and which day. Finance reads only the days that were or are on the pay,
 * because nobody else can settle them.
 */
function tellPaidMonths(db, people, why) {
  const lines = (wanted) =>
    changedPeople(people).flatMap((person) => {
      const dates = [...new Set(person.leaves.flatMap((row) => row.days.filter((day) => day.closed && wanted(day)).map((day) => day.date)))].sort();
      return dates.length ? [{ ...nameOf(db, person.employeeId), dates }] : [];
    });
  const say = (list, lang, most = 12) => {
    const shown = list.slice(0, most).map((row) => `${lang === 'ar' ? row.nameAr : row.nameEn} (${datesIn(lang, row.dates)})`);
    if (list.length > most) shown.push(lang === 'ar' ? `و${list.length - most} غيرهم` : `${list.length - most} more`);
    return shown.join(COMMA[lang]);
  };
  const tell = (role, list, words) => {
    if (!list.length) return;
    const held = accountsOf(db, role);
    for (const account of held.length ? held : accountsOf(db, 'super_admin')) {
      notifyUser(db, account.userId, {
        type: 'leave_paid_month',
        titleAr: words.titleAr,
        titleEn: words.titleEn,
        bodyAr: `${why.ar}. ${words.ar} ${say(list, 'ar')}`,
        bodyEn: `${why.en}. ${words.en} ${say(list, 'en')}`,
        link: words.link,
      });
    }
  };
  tell('hr_manager', lines(paysOrTakes), {
    titleAr: 'أيام إجازة اتغيّرت في شهر مرتبه اتصرف',
    titleEn: 'Leave days changed in a month that was already paid',
    ar: 'المرتب ما اتغيرش، والرصيد اتظبط. راجع:',
    en: 'The pay did not change and the balance was put right. Look at:',
    link: '#/leaves',
  });
  tell('finance_manager', lines((day) => day.was === 'pay' || day.is === 'pay'), {
    titleAr: 'راجع مرتب اتصرف: يوم إجازة محسوب على المرتب اتغيّر',
    titleEn: 'Look at pay already given: a leave day charged to pay changed',
    ar: 'الشهر معتمد ومش هيتغير لوحده:',
    en: 'The month is approved and does not change by itself:',
    link: '#/payroll',
  });
}

/* -------------------------------- a holiday -------------------------------- */

/** The employees whose own calendar a change of these dates touches, whether they asked for leave or not. */
function touchedPeople(db, dates, closedBefore, closedAfter) {
  const touched = new Map(['muslim', 'christian', null].map((religion) => [religion, dates.filter((date) => closedBefore(religion, date) !== closedAfter(religion, date))]));
  const count = all(
    db,
    `SELECT COALESCE(e.religion, '') AS religion, COUNT(*) AS n FROM employees e
     WHERE e.archived_at IS NULL AND e.employment_status <> 'terminated' AND ${notRepresentative()} GROUP BY 1`,
  ).reduce((sum, row) => sum + (touched.get(row.religion || null)?.length ? Number(row.n) : 0), 0);
  return { count, dates: [...new Set([...touched.values()].flat())] };
}

/**
 * Runs `write`, which changes holidays on `dates`, and works out again the leave of
 * everybody the change touches. Answers what `write` did, whom it touched, and the dates
 * whose pay has to be worked out again.
 */
export function changeHolidays(ctx, { dates: given, why, write }) {
  const { db } = ctx;
  const dates = [...new Set(given)].sort();
  const closedBefore = closedDays(db, dates[0], dates.at(-1));
  const answer = write();
  const closedAfter = closedDays(db, dates[0], dates.at(-1));
  const touched = touchedPeople(db, dates, closedBefore, closedAfter);
  const working = getSetting(db, 'work.working_days', [0, 1, 2, 3, 4]).map(Number);
  const askers = touched.dates.length
    ? all(
        db,
        `SELECT DISTINCT e.id, e.religion, e.weekly_off_days FROM employees e JOIN leave_requests lr ON lr.employee_id = e.id
         WHERE lr.status IN ('approved', 'pending')
           AND EXISTS (SELECT 1 FROM json_each(?) d WHERE d.value BETWEEN lr.start_date AND lr.end_date) ORDER BY e.id`,
        [JSON.stringify(touched.dates)],
      )
    : [];
  const people = askers.map((row) => {
    const off = parseWeeklyOff(row.weekly_off_days);
    const works = (closed) => (date) => worksOn(off, date, working) && !closed(row.religion || null, date);
    return reworkPerson(ctx, row.id, { dates: touched.dates, before: works(closedBefore), after: works(closedAfter), why });
  });
  for (const person of changedPeople(people)) {
    const effect = effectOn(person.leaves);
    if (!effect) continue;
    const approved = person.leaves.filter(({ leave }) => leave.status === 'approved');
    const what = { dates: person.flipped, after: person.after };
    notifyEmployee(db, person.employeeId, {
      type: 'leave_reworked',
      titleAr: 'إجازتك اتحسبت من جديد',
      titleEn: 'Your leave was worked out again',
      bodyAr: `${happened(approved, what, 'ar')}، ف${effect.ar}.`,
      bodyEn: `${happened(approved, what, 'en')}, so ${effect.en}.`,
      link: '#/leaves',
    });
  }
  tellPaidMonths(db, people, why);
  return {
    answer,
    touched: { people: touched.count, ...summary(db, people) },
    payDates: [...new Set([...touched.dates, ...people.flatMap((person) => person.leaves.flatMap((row) => row.days.map((day) => day.date)))])],
  };
}

/* ---------------------------------- a card --------------------------------- */

/**
 * Somebody's religion or fixed day off was changed on his card. The religion was wrong, so
 * it is put right for every leave he ever took. A new day off counts from today: the weeks
 * before it were worked by the old one.
 *
 * Answers the sentence to add to what he is told anyway, or null, and the dates whose pay
 * has to be worked out again.
 */
export function changeCard(ctx, employeeId, was, is) {
  const { db } = ctx;
  const religion = (was.religion || null) !== (is.religion || null);
  const dayOff = (was.weekly_off_days || null) !== (is.weekly_off_days || null);
  if (!religion && !dayOff) return { effect: null, payDates: [] };
  const today = toDateString(new Date(), companyTimezone(db));
  const span = get(
    db,
    "SELECT MIN(start_date) AS first, MAX(end_date) AS last FROM leave_requests WHERE employee_id = ? AND status IN ('approved', 'pending')",
    [Number(employeeId)],
  );
  const holidays = religion ? all(db, 'SELECT DISTINCT holiday_date AS date FROM holidays').map((row) => row.date) : [];
  const payDates = holidays.filter((date) => differs(db, date, was.religion, is.religion));
  if (!span.first) return { effect: null, payDates };

  const working = getSetting(db, 'work.working_days', [0, 1, 2, 3, 4]).map(Number);
  const closed = closedDays(db, span.first, span.last);
  const [offWas, offIs] = [parseWeeklyOff(was.weekly_off_days), parseWeeklyOff(is.weekly_off_days)];
  const works = (faith, off) => (date) => worksOn(date < today ? offWas : off, date, working) && !closed(faith || null, date);
  const dates = [];
  for (let from = span.first; from <= span.last; from = addDays(from, 360)) {
    dates.push(...eachDate(from, [addDays(from, 359), span.last].sort()[0]));
  }
  const why = religion ? { ar: 'الديانة اتعدّلت على الكارت', en: 'The religion on the card was changed' } : { ar: 'الإجازة الأسبوعية اتغيّرت', en: 'The weekly day off changed' };
  const person = reworkPerson(ctx, employeeId, { dates, before: works(was.religion, offWas), after: works(is.religion, offIs), why, calendar: dayOff });
  const effect = effectOn(person.leaves);
  if (effect && !dayOff) {
    notifyEmployee(db, employeeId, {
      type: 'leave_reworked',
      titleAr: 'إجازتك اتحسبت من جديد',
      titleEn: 'Your leave was worked out again',
      bodyAr: `${why.ar}، ف${effect.ar}.`,
      bodyEn: `${why.en}, so ${effect.en}.`,
      link: '#/leaves',
    });
  }
  tellPaidMonths(db, [person], why);
  return {
    effect: dayOff ? effect : null,
    payDates: [...new Set([...payDates, ...person.leaves.flatMap((row) => row.days.map((day) => day.date))])],
  };
}

const differs = (db, date, was, is) => {
  const closed = closedDays(db, date, date);
  return closed(was || null, date) !== closed(is || null, date);
};

/* --------------------------------- trying it -------------------------------- */

class OnlyTrying extends Error {}

/** Does all of it and takes it back: what a change would touch, exactly, before anybody makes it. */
export function tryOut(db, work) {
  let answer;
  try {
    transaction(db, () => {
      answer = work();
      throw new OnlyTrying();
    });
  } catch (error) {
    if (!(error instanceof OnlyTrying)) throw error;
  }
  return answer;
}
