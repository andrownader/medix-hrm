import { api } from '../api.js';
import i18n from '../i18n.js';
import { h, card, clear, emptyState, employeePicker, field, input, pageHead, select, table, toast } from '../ui.js';
import { daysText } from '../leave-days.js';

const t = (key, fallback) => i18n.t(key, fallback);

/** A whole number of days, or null after saying what is wrong. */
function readDays(box) {
  const days = box.value === '' ? NaN : Number(box.value);
  if (Number.isInteger(days) && days >= 0 && days <= 31) return days;
  toast(t('leaveRules.badDays'), 'error', 5000);
  box.focus();
  return null;
}

/**
 * How many days of leave cost nothing, for everybody and for one person, and what
 * the days above that come off. HR, the owner and the system manager change it.
 */
export async function renderLeaveRules() {
  const data = await api.get('/api/leave-rules');
  let { rules } = data;
  const people = new Map(data.people.map((person) => [person.id, person]));

  /* ------------------------------- everybody ------------------------------ */
  const period = select({
    value: rules.period,
    options: ['week', 'month'].map((key) => ({ value: key, label: t(`leaveRules.${key}`) })),
  });
  const days = (value) => input({ type: 'number', min: 0, max: 31, step: '1', value, inputmode: 'numeric' });
  const chemist = days(rules.chemistDays);
  const other = days(rules.otherDays);
  const excess = select({
    value: rules.excessFrom,
    options: ['balance', 'pay'].map((key) => ({ value: key, label: t(`leaveRules.${key}`) })),
  });

  async function saveRules() {
    const chemistDays = readDays(chemist);
    if (chemistDays === null) return;
    const otherDays = readDays(other);
    if (otherDays === null) return;
    try {
      const answer = await api.put('/api/leave-rules', { period: period.value, chemistDays, otherDays, excessFrom: excess.value });
      rules = answer.rules;
      toast(t(answer.changed ? 'common.saved' : 'leaveRules.same'), answer.changed ? 'success' : 'info');
    } catch (error) {
      toast(error.message, 'error', 5000);
    }
  }

  const everybody = card({
    title: t('leaveRules.forAll'),
    sub: t('leaveRules.forAllSub'),
    body: [
      h('div', { class: 'field-row' }, field(t('leaveRules.period'), period, t('leaveRules.periodHint')), field(t('leaveRules.excess'), excess)),
      h('div', { class: 'field-row' }, field(t('leaveRules.chemist'), chemist), field(t('leaveRules.other'), other)),
      h('div', { class: 'hint', style: { marginBlockEnd: '14px' } }, t('leaveRules.note')),
      h('div', { class: 'btn-row' }, h('button', { class: 'btn primary', onclick: saveRules }, t('common.save'))),
    ],
  });

  /* ------------------------------- one person ------------------------------ */
  const listBox = h('div', {});
  async function savePerson(id, value) {
    try {
      const { person } = await api.put(`/api/leave-rules/people/${id}`, { days: value });
      people.set(person.id, person);
      toast(t('common.saved'), 'success');
      drawPeople();
    } catch (error) {
      toast(error.message, 'error', 5000);
    }
  }

  const picker = employeePicker({
    value: '',
    searchPlaceholder: t('common.searchEmployee', 'ابحث بالاسم أو الكود'),
    options: [{ value: '', label: '—' }].concat(
      data.people.map((person) => ({
        value: person.id,
        label: [person.code, i18n.pick(person, 'name'), i18n.pick(person, 'department'), person.isChemist ? t('leaveRules.isChemist') : ''].filter(Boolean).join(' · '),
      })),
    ),
  });
  const personDays = days('');

  function drawPeople() {
    const own = [...people.values()].filter((person) => person.days !== null);
    clear(listBox).append(
      table({
        columns: [
          { label: t('common.employee'), render: (person) => i18n.pick(person, 'name') },
          { label: t('common.department'), render: (person) => i18n.pick(person, 'department') },
          { label: t('leaveRules.days'), render: (person) => daysText(person.days) },
          {
            label: t('common.actions'),
            render: (person) => h('button', { class: 'btn sm ghost', onclick: () => savePerson(person.id, null) }, t('leaveRules.remove')),
          },
        ],
        rows: own,
        empty: emptyState(t('leaveRules.nobody'), t('leaveRules.nobodyHint'), 'users'),
      }),
    );
  }
  drawPeople();

  const oneByOne = card({
    title: t('leaveRules.people'),
    sub: t('leaveRules.peopleSub'),
    body: [
      field(t('common.employee'), picker.wrap),
      field(t('leaveRules.days'), personDays),
      h(
        'div',
        { class: 'btn-row', style: { marginBlockEnd: '16px' } },
        h(
          'button',
          {
            class: 'btn primary',
            onclick: () => {
              if (!picker.value()) {
                toast(t('err.required'), 'error');
                return;
              }
              const value = readDays(personDays);
              if (value !== null) savePerson(Number(picker.value()), value);
            },
          },
          t('leaveRules.setDays'),
        ),
      ),
      listBox,
    ],
  });

  return h('div', {}, pageHead({ title: t('leaveRules.title'), sub: t('leaveRules.sub') }), h('div', { class: 'grid cols-2' }, everybody, oneByOne));
}
