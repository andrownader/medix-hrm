import { api } from '../api.js';
import { can } from '../app.js';
import i18n from '../i18n.js';
import { card, confirmDialog, emptyState, field, h, icon, input, modal, pageHead, select, toast, toneBadge } from '../ui.js';
import { daysText } from '../leave-days.js';

const t = (key) => i18n.t(key);
const SCOPES = ['all', 'muslim', 'christian'];
const TONE = { all: 'blue', muslim: 'green', christian: 'purple' };
const pad = (n) => String(n).padStart(2, '0');
const fill = (key, values) => Object.entries(values).reduce((text, [name, value]) => text.replaceAll(`{${name}}`, value), t(key));
const whose = (scope) => t(`cal.scope.${scope}`);
const nameOf = (holiday) => i18n.pick(holiday, 'name');
const dayText = (date) => `${i18n.weekday(date)} ${i18n.fmtDate(date)}`;
const nextDay = (date, step = 1) => new Date(Date.parse(`${date}T00:00:00Z`) + step * 86400000).toISOString().slice(0, 10);

/** The year on the page, kept while the site is open. */
let shownYear = null;

/**
 * The official holidays of a year: twelve months, each holiday in the colour of whose
 * it is, and the list under them. Everybody reads it; `holidays.manage` presses a day.
 */
export async function renderHolidays(ctx) {
  const today = new Date();
  const todayText = `${today.getFullYear()}-${pad(today.getMonth() + 1)}-${pad(today.getDate())}`;
  shownYear ??= today.getFullYear();
  const year = shownYear;
  const data = await api.get(`/api/holidays?year=${year}`);
  const plan = data.canManage ? await api.get(`/api/holidays/plan?year=${year}`).catch(() => null) : null;
  const byDate = new Map();
  for (const item of data.items) byDate.set(item.date, [...(byDate.get(item.date) || []), item]);

  // Whose card says nothing keeps only the days that are everybody's.
  const isMine = (item) => !data.me || item.scope === 'all' || item.scope === data.me.religion;
  const go = (to) => {
    shownYear = to;
    ctx.refresh();
  };
  const saved = (message) => {
    toast(message, 'success');
    ctx.refresh();
  };
  const actions = { data, byDate, year, saved };

  const missing = (plan?.days || []).filter((day) => !day.held && !day.apart);
  const head = pageHead({
    title: t('cal.title'),
    sub: t('cal.rule'),
    actions: data.canManage
      ? [
          h('button', { class: 'btn ghost', type: 'button', onclick: () => holidayForm(actions, {}) }, icon('plus'), t('cal.add')),
          h('button', { class: 'btn primary', type: 'button', onclick: () => fillYear(actions, plan) }, icon('calendar'), fill('cal.fill', { year })),
        ]
      : null,
  });

  const swatch = (cls, text) => h('span', { class: 'cal-key' }, h('i', { class: `cal-day holiday ${cls}`, 'aria-hidden': 'true' }), text);
  const months = Array.from({ length: 12 }, (_, month) => monthGrid(year, month));
  const yearCard = card({
    className: 'cal-card',
    body: [
      h(
        'div',
        { class: 'cal-bar' },
        h(
          'div',
          { class: 'cal-years' },
          h('button', { class: 'icon-btn', type: 'button', 'aria-label': fill('cal.openYear', { year: year - 1 }), onclick: () => go(year - 1) }, icon(i18n.dir === 'rtl' ? 'chevronRight' : 'chevronLeft')),
          h('h2', { class: 'num', 'aria-live': 'polite' }, String(year)),
          h('button', { class: 'icon-btn', type: 'button', 'aria-label': fill('cal.openYear', { year: year + 1 }), onclick: () => go(year + 1) }, icon(i18n.dir === 'rtl' ? 'chevronLeft' : 'chevronRight')),
        ),
        h(
          'div',
          { class: 'cal-keys' },
          SCOPES.map((scope) => swatch(`is-${scope}`, whose(scope))),
          swatch('is-all expected', t('cal.expected')),
          data.me && data.items.some((item) => !isMine(item)) ? swatch('is-muslim not-mine', t('cal.notMine')) : null,
        ),
      ),
      h('div', { class: 'cal-year' }, months),
    ],
  });

  function monthGrid(ofYear, month) {
    const first = new Date(Date.UTC(ofYear, month, 1));
    const length = new Date(Date.UTC(ofYear, month + 1, 0)).getUTCDate();
    // The week starts on Saturday.
    const blanks = (first.getUTCDay() + 1) % 7;
    const title = new Intl.DateTimeFormat(i18n.lang === 'ar' ? 'ar-EG' : 'en-GB', { month: 'long', timeZone: 'UTC' }).format(first);
    return h(
      'section',
      { class: 'cal-month', 'aria-label': `${title} ${ofYear}` },
      h('h3', {}, title),
      h(
        'div',
        { class: 'cal-grid' },
        t('cal.weekdays').split(' ').map((day) => h('span', { class: 'cal-weekday', 'aria-hidden': 'true' }, day)),
        Array.from({ length: blanks }, () => h('span')),
        Array.from({ length }, (_, i) => dayCell(`${ofYear}-${pad(month + 1)}-${pad(i + 1)}`, i + 1)),
      ),
    );
  }

  function dayCell(date, number) {
    const items = byDate.get(date) || [];
    const classes = ['cal-day', 'num'];
    if (date === todayText) classes.push('today');
    if (items.length) {
      classes.push('holiday', ...items.map((item) => `is-${item.scope}`));
      if (items.length > 1) classes.push('shared');
      if (items.some((item) => item.isExpected)) classes.push('expected');
      if (!items.some(isMine)) classes.push('not-mine');
    }
    if (!items.length && !data.canManage) return h('span', { class: classes.join(' ') }, String(number));
    const said = [
      dayText(date),
      ...items.map((item) => `${nameOf(item)} (${whose(item.scope)}${item.isExpected ? `${i18n.lang === 'ar' ? '،' : ','} ${t('cal.expected')}` : ''})`),
    ].join(i18n.lang === 'ar' ? '، ' : ', ');
    const button = h(
      'button',
      { class: classes.join(' '), type: 'button', 'aria-label': said, title: items.length ? said : null, onclick: () => openDay(actions, date, isMine) },
      String(number),
    );
    // Two groups share the day: each has its part of it.
    if (items.length > 1) {
      const step = 100 / items.length;
      const parts = items.map((item, i) => `var(--cal-${item.scope}) ${i * step}% ${(i + 1) * step}%`);
      button.style.backgroundImage = `linear-gradient(135deg, ${parts.join(', ')})`;
    }
    return button;
  }

  /* ------------------------------ the list ------------------------------ */
  const list = card({
    title: fill('cal.list', { year }),
    sub: data.items.length ? fill('cal.count', { n: i18n.fmtNumber(byDate.size) }) : '',
    flush: true,
    body: data.items.length
      ? data.items.map((item) =>
          h(
            'div',
            { class: `cal-row${item.date < todayText ? ' past' : ''}` },
            h('div', { class: 'cal-date' }, h('b', { class: 'num' }, i18n.fmtDate(item.date, { day: 'numeric', year: undefined })), h('span', {}, i18n.weekday(item.date))),
            h(
              'div',
              { class: 'cal-name' },
              h('b', {}, nameOf(item)),
              h(
                'div',
                { class: 'chip-row' },
                toneBadge(whose(item.scope), TONE[item.scope]),
                item.isExpected ? toneBadge(t('cal.expectedLong'), 'orange') : null,
                data.me?.religion && item.scope !== 'all' && isMine(item) ? toneBadge(t('cal.mine'), 'green') : null,
              ),
            ),
            data.canManage ? h('div', { class: 'btn-row' }, rowActions(actions, item)) : null,
          ),
        )
      : emptyState(t('cal.empty'), t(data.canManage ? 'cal.emptyManage' : 'cal.emptyRead'), 'calendar'),
  });

  return h(
    'div',
    { class: 'cal' },
    head,
    data.me
      ? h(
          'p',
          { class: 'people-note' },
          icon('user', { size: 18 }),
          h('span', {}, data.me.religion ? fill('cal.yours', { whose: whose(data.me.religion) }) : t('cal.yoursUnknown')),
        )
      : null,
    missing.length
      ? h(
          'div',
          { class: 'people-note warning cal-note' },
          icon('calendar', { size: 18 }),
          h('span', {}, `${fill('cal.missing', { year, days: daysText(missing.length) })} ${t('cal.missingWhy')}`),
          h('button', { class: 'btn sm ghost', type: 'button', onclick: () => fillYear(actions, plan) }, t('cal.seeThem')),
        )
      : null,
    data.withoutReligion
      ? h(
          'div',
          { class: 'people-note warning cal-note' },
          icon('users', { size: 18 }),
          h('span', {}, fill('cal.noReligion', { n: i18n.fmtNumber(data.withoutReligion) })),
          h('button', { class: 'btn sm ghost', type: 'button', onclick: () => fixReligion(ctx) }, t('cal.noReligionFix')),
        )
      : null,
    yearCard,
    list,
  );
}

/** The expected days in a row around one: a feast is confirmed and moved as one, as the server does it. */
function feastOf({ byDate }, item) {
  if (!item.isExpected) return [item];
  const beside = (date) => (byDate.get(date) || []).find((other) => other.isExpected && other.scope === item.scope);
  const days = [item];
  for (let day = beside(nextDay(item.date, -1)); day; day = beside(nextDay(day.date, -1))) days.unshift(day);
  for (let day = beside(nextDay(item.date)); day; day = beside(nextDay(day.date))) days.push(day);
  return days;
}

/* ------------------------------ whom it touches ----------------------------- */

const LIST = () => (i18n.lang === 'ar' ? '، ' : ', ');
function namesText(people, most = 5) {
  const names = people.slice(0, most).map(nameOf);
  if (people.length > most) names.push(fill('cal.touch.more', { n: i18n.fmtNumber(people.length - most) }));
  return names.join(LIST());
}

/** What a change does to people, in sentences: how many, whose leave, and whose month was paid. */
function touchLines(touched) {
  if (!touched.people) return [];
  const n = (count) => i18n.fmtNumber(count);
  return [
    fill('cal.touch.people', { n: n(touched.people) }),
    touched.approved.length ? fill('cal.touch.approved', { n: n(touched.approved.length), names: namesText(touched.approved) }) : t('cal.touch.noLeave'),
    touched.waiting ? fill('cal.touch.waiting', { n: n(touched.waiting) }) : '',
    touched.paidMonths.length ? fill('cal.touch.paid', { names: namesText(touched.paidMonths) }) : '',
  ].filter(Boolean);
}

/** A line under a form that follows it: whom the change would touch, before it is saved. */
function touchNote(read) {
  const box = h('div', { class: 'people-note cal-touch', role: 'status', hidden: true });
  let turn = 0;
  let timer = null;
  const show = (lines, problem = false) => {
    box.hidden = !lines.length;
    box.classList.toggle('warning', problem);
    box.replaceChildren(icon(problem ? 'alert' : 'users', { size: 18 }), h('div', {}, lines.map((line) => h('div', {}, line))));
  };
  const ask = () => {
    clearTimeout(timer);
    timer = setTimeout(async () => {
      const mine = (turn += 1);
      const body = read();
      if (!body) return show([]);
      try {
        const touched = await api.previewHoliday(body);
        if (mine === turn) show(touchLines(touched), touched.paidMonths.length > 0);
      } catch (error) {
        if (mine === turn) show([error.message], true);
      }
      return undefined;
    }, 250);
  };
  return { box, ask };
}

/** «العطلة اتضافت. اتحسبت إجازة 3 موظفين من جديد واتبلّغوا.» */
const withTouched = (message, answer) =>
  answer?.touched?.approved.length ? `${message}. ${fill('cal.touch.done', { n: i18n.fmtNumber(answer.touched.approved.length) })}` : message;

/** Runs one change, and says what went wrong when it fails. */
async function change(button, work) {
  button.disabled = true;
  try {
    await work();
  } catch (error) {
    toast(error.message, 'error', 6000);
    button.disabled = false;
  }
}

/** Confirm, edit and delete, on a line of the list and in the day's window. */
function rowActions(actions, item, close = null) {
  const days = feastOf(actions, item);
  const confirm = h('button', { class: 'btn sm soft', type: 'button' }, icon('check'), t(days.length > 1 ? 'cal.confirmFeast' : 'cal.confirmDate'));
  confirm.addEventListener('click', async () => {
    const span = days.length > 1 ? `${dayText(days[0].date)} — ${dayText(days.at(-1).date)}` : dayText(item.date);
    const sure = await confirmDialog({ title: t('cal.confirmTitle'), text: `${days.map(nameOf).join(i18n.lang === 'ar' ? '، ' : ', ')}: ${span}`, confirmLabel: t('cal.confirmDate') });
    if (!sure) return;
    change(confirm, async () => {
      await api.updateHoliday(item.id, { is_expected: false, together: true });
      close?.();
      actions.saved(t('cal.confirmed'));
    });
  });
  const remove = h('button', { class: 'btn sm ghost', type: 'button' }, t('common.delete'));
  remove.addEventListener('click', async () => {
    const touched = await api.previewHoliday({ action: 'delete', id: item.id }).catch(() => null);
    const sure = await confirmDialog({
      title: t('cal.deleteTitle'),
      text: [`${nameOf(item)}: ${dayText(item.date)}. ${t('cal.deleteText')}`, ...(touched ? touchLines(touched) : [])].join(' '),
      confirmLabel: t('common.delete'),
      danger: true,
    });
    if (!sure) return;
    change(remove, async () => {
      const answer = await api.deleteHoliday(item.id);
      close?.();
      actions.saved(withTouched(t('cal.deleted'), answer));
    });
  });
  const edit = h('button', { class: 'btn sm ghost', type: 'button', onclick: () => { close?.(); holidayForm(actions, { item }); } }, t('common.edit'));
  // In the list a feast is confirmed from its first day; in the day's own window, from any.
  const confirms = item.isExpected && (close || days[0] === item);
  return [confirms ? confirm : null, edit, remove];
}

/** A day that was pressed: what it holds, and what may be done with it. */
function openDay(actions, date, isMine) {
  const { data, byDate } = actions;
  const items = byDate.get(date) || [];
  if (!items.length) {
    holidayForm(actions, { date });
    return;
  }
  let dialog = null;
  const close = () => dialog.close();
  const left = SCOPES.filter((scope) => !items.some((item) => item.scope === scope));
  dialog = modal({
    title: dayText(date),
    content: items.map((item) =>
      h(
        'div',
        { class: 'cal-row' },
        h(
          'div',
          { class: 'cal-name' },
          h('b', {}, nameOf(item)),
          h(
            'div',
            { class: 'chip-row' },
            toneBadge(whose(item.scope), TONE[item.scope]),
            item.isExpected ? toneBadge(t('cal.expectedLong'), 'orange') : null,
            data.me && !isMine(item) ? toneBadge(t('cal.notMine'), 'gray') : null,
          ),
        ),
        data.canManage ? h('div', { class: 'btn-row' }, rowActions(actions, item, close)) : null,
      ),
    ),
    footer: [
      data.canManage && left.length
        ? h('button', { class: 'btn ghost', type: 'button', onclick: () => { close(); holidayForm(actions, { date, scope: left[0] }); } }, icon('plus'), t('cal.addSecond'))
        : null,
      h('button', { class: 'btn primary', type: 'button', onclick: close }, t('common.close')),
    ],
  });
}

const scopeSelect = (value) => select({ options: SCOPES.map((scope) => ({ value: scope, label: whose(scope) })), value });

/** Adds one day or several in a row, or changes one that is there. */
function holidayForm(actions, { item = null, date = '', scope = 'all' }) {
  const days = item ? feastOf(actions, item) : [];
  const nameAr = input({ value: item?.nameAr || '', required: true });
  const nameEn = input({ value: item?.nameEn || '', dir: 'ltr' });
  const from = input({ type: 'date', value: item?.date || date, required: true });
  const to = input({ type: 'date', value: '' });
  const who = scopeSelect(item?.scope || scope);
  const expected = h('input', { type: 'checkbox', checked: Boolean(item?.isExpected) });
  const together = h('input', { type: 'checkbox', checked: true });
  const wanted = () => ({ name_ar: nameAr.value.trim(), name_en: nameEn.value.trim(), date: from.value, scope: who.value, is_expected: expected.checked });
  const asOne = () => days.length > 1 && together.checked;
  const note = touchNote(() => {
    if (!from.value) return null;
    if (!item) return { action: 'add', ...wanted(), to: to.value || undefined };
    // Only what moves the day or its people touches anybody.
    return from.value === item.date && who.value === item.scope ? null : { action: 'edit', id: item.id, date: from.value, scope: who.value, together: asOne() };
  });
  for (const box of [from, to, who, together]) box.addEventListener('change', note.ask);
  const save = h('button', { class: 'btn primary', type: 'button', onclick: () => form.requestSubmit() }, t(item ? 'common.save' : 'common.add'));
  let dialog = null;
  const form = h(
    'form',
    {
      onsubmit: (event) => {
        event.preventDefault();
        change(save, async () => {
          const answer = item
            ? await api.updateHoliday(item.id, { ...wanted(), together: asOne() })
            : await api.createHoliday({ ...wanted(), to: to.value || undefined });
          dialog.close();
          shownYear = Number(from.value.slice(0, 4));
          actions.saved(withTouched(t(item ? 'common.saved' : 'cal.added'), answer));
        });
      },
    },
    h('div', { class: 'field-row' }, field(t('cal.nameAr'), nameAr), field(t('cal.nameEn'), nameEn)),
    h('div', { class: 'field-row' }, field(t(item ? 'common.date' : 'cal.firstDay'), from), item ? null : field(t('cal.lastDay'), to, t('cal.lastDayHint'))),
    field(t('cal.whose'), who, t('cal.whoseHint')),
    h('label', { class: 'pick-row' }, expected, h('span', {}, t('cal.isExpected'))),
    days.length > 1 ? h('label', { class: 'pick-row' }, together, h('span', {}, fill('cal.together', { days: daysText(days.length) }))) : null,
    note.box,
  );
  note.ask();
  dialog = modal({
    title: t(item ? 'cal.editTitle' : 'cal.addTitle'),
    content: form,
    footer: [h('button', { class: 'btn ghost', type: 'button', onclick: () => dialog.close() }, t('common.cancel')), save],
  });
  (nameAr.value ? from : nameAr).focus();
}

/** «املأ السنة»: every day the year should have, before any of it is written. */
function fillYear(actions, plan) {
  const { year } = actions;
  if (!plan) {
    toast(t('cal.planFailed'), 'error', 5000);
    return;
  }
  const lines = plan.days.filter((day) => !day.held).map((day) => ({ day, tick: h('input', { type: 'checkbox', checked: !day.apart, 'aria-label': nameOf(day) }), date: input({ type: 'date', value: day.date, min: `${year}-01-01`, max: `${year}-12-31`, 'aria-label': `${t('common.date')}: ${nameOf(day)}` }), who: scopeSelect(day.scope) }));
  const held = plan.days.filter((day) => day.held);
  const add = h('button', { class: 'btn primary', type: 'button' });
  const count = () => {
    const n = lines.filter((line) => line.tick.checked).length;
    add.textContent = fill('cal.fillAdd', { days: daysText(n) });
    add.disabled = n === 0;
  };
  for (const line of lines) {
    line.who.setAttribute('aria-label', `${t('cal.whose')}: ${nameOf(line.day)}`);
    line.tick.addEventListener('change', count);
  }
  count();
  const chosen = () =>
    lines
      .filter((line) => line.tick.checked)
      .map(({ day, date, who }) => ({ date: date.value, name_ar: day.nameAr, name_en: day.nameEn, scope: who.value, is_expected: Boolean(day.expected) }));
  const note = touchNote(() => (chosen().length ? { action: 'fill', year, days: chosen() } : null));
  for (const line of lines) for (const box of [line.tick, line.date, line.who]) box.addEventListener('change', note.ask);
  note.ask();
  let dialog = null;
  add.addEventListener('click', () =>
    change(add, async () => {
      const answer = await api.post('/api/holidays/seed-year', { year, days: chosen() });
      dialog.close();
      actions.saved(withTouched(fill('cal.filled', { days: daysText(answer.added) }), answer));
    }),
  );
  const why = (day) => (day.apart ? t('cal.why.apart') : day.expected ? t(`cal.why.${day.expected}`) : '');
  dialog = modal({
    title: fill('cal.fill', { year }),
    sub: t('cal.fillSub'),
    wide: true,
    content: [
      plan.moonKnown ? null : h('p', { class: 'people-note warning' }, icon('alert', { size: 18 }), h('span', {}, fill('cal.moonUnknown', { year }))),
      lines.length
        ? lines.map(({ day, tick, date, who }) =>
            h(
              'div',
              { class: 'cal-fill-row' },
              h('label', { class: 'pick-row' }, tick, h('span', {}, h('b', {}, nameOf(day)), why(day) ? h('small', {}, why(day)) : null)),
              date,
              who,
            ),
          )
        : emptyState(fill('cal.full', { year }), '', 'checkCircle'),
      note.box,
      held.length ? h('p', { class: 'hint' }, `${t('cal.held')}: ${held.map((day) => `${nameOf(day.held)} (${i18n.fmtDate(day.held.date, { year: undefined })})`).join(i18n.lang === 'ar' ? '، ' : ', ')}.`) : null,
      h('p', { class: 'hint' }, t('cal.law')),
    ],
    footer: [h('button', { class: 'btn ghost', type: 'button', onclick: () => dialog.close() }, t('common.cancel')), lines.length ? add : null],
  });
}

/** The people whose card does not say which feasts are theirs, each with the two answers beside the name. */
async function fixReligion(ctx) {
  let changed = false;
  const body = h('div', {}, h('div', { class: 'hint' }, t('common.loading')));
  const dialog = modal({
    title: t('cal.noReligionTitle'),
    sub: t('cal.noReligionSub'),
    content: body,
    footer: h('button', { class: 'btn primary', type: 'button', onclick: () => dialog.close() }, t('common.close')),
    onClose: () => changed && ctx.refresh(),
  });
  const editable = can('employees.manage');
  try {
    const { items } = await api.get('/api/holidays/without-religion');
    body.replaceChildren(
      ...(items.length
        ? items.map((person) => {
            const pick = select({
              options: [{ value: '', label: '—' }, ...['muslim', 'christian'].map((value) => ({ value, label: t(`emp.religion.${value}`) }))],
              value: '',
              disabled: !editable,
              'aria-label': `${t('emp.religion')}: ${i18n.pick(person, 'name')}`,
              onChange: async (religion) => {
                try {
                  await api.updateEmployee(person.id, { religion });
                  changed = true;
                  toast(t('common.saved'), 'success', 1800);
                } catch (error) {
                  toast(error.message, 'error', 5000);
                }
              },
            });
            return h('div', { class: 'cal-row' }, h('div', { class: 'cal-name' }, h('b', {}, i18n.pick(person, 'name')), h('span', { class: 'hint' }, person.code)), pick);
          })
        : [emptyState(t('cal.noReligionDone'), '', 'checkCircle')]),
    );
  } catch (error) {
    body.replaceChildren(emptyState(error.message, '', 'alert'));
  }
}
