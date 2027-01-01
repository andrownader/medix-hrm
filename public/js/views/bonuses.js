import { api } from '../api.js';
import i18n from '../i18n.js';
import { monthName, monthPicker } from '../month-picker.js';
import { h, card, confirmDialog, emptyState, field, icon, input, modal, pageHead, select, toast, toneBadge } from '../ui.js';

const t = (key, fallback) => i18n.t(key, fallback);
const fill = (key, values) => Object.entries(values).reduce((text, [name, value]) => text.replace(`{${name}}`, value), t(key));
const money = (value) => i18n.fmtNumber(value, Number.isInteger(Number(value)) ? 0 : 2);
const sumOf = (items) => items.reduce((sum, item) => sum + Number(item.amount || 0), 0);
const KINDS = ['bonus', 'greeting'];
const GROUPS = ['people', 'managers', 'department', 'all'];

/** One of a few, as the other forms choose. */
function choices(name, options, chosen, onPick) {
  return h(
    'div',
    { class: 'type-chips', role: 'radiogroup' },
    options.map(([value, label]) =>
      h('label', { class: 'type-chip' }, h('input', { type: 'radio', name, value, checked: value === chosen, onchange: () => onPick(value) }), h('span', {}, label)),
    ),
  );
}

/**
 * المكافآت والمعايدات: the owner picks who, writes the occasion and the amounts, sees
 * the list and the total, and only then saves. Below it is everything given in the
 * month, to change or take back until the month is approved.
 */
export async function renderBonuses() {
  const now = new Date();
  const { people, open } = await api.get('/api/bonuses/people');
  let period = open || { year: now.getFullYear(), month: now.getMonth() + 1 };
  const departments = [...new Map(people.filter((person) => person.departmentId).map((person) => [person.departmentId, i18n.pick(person, 'department')]))];
  const form = { kind: 'bonus', who: 'people', department: departments[0]?.[0], reason: '', common: '', picked: new Map() };
  const addBox = h('div', {});
  const monthBox = h('div', {});

  async function load() {
    try {
      showMonth(await api.get(`/api/bonuses?year=${period.year}&month=${period.month}`));
    } catch (error) {
      toast(error.message || t('err.generic'), 'error', 5000);
    }
  }

  /* ------------------------------- a new one ------------------------------ */

  function addCard() {
    const reason = input({ value: form.reason, maxlength: 120, oninput: () => { form.reason = reason.value; } });
    const reasonHint = h('div', { class: 'hint' });
    const kindHint = () => { reasonHint.textContent = t(`bonus.reasonHint.${form.kind}`); };
    kindHint();
    const common = input({
      type: 'number', min: 0, step: '0.01', inputmode: 'decimal', value: form.common,
      oninput: () => {
        form.common = common.value;
        for (const id of form.picked.keys()) form.picked.set(id, common.value);
        paintList();
      },
    });
    const chooser = h('div', {});
    const list = h('div', { class: 'give-list' });
    const total = h('div', { class: 'give-total', role: 'status' });
    const review = h('button', { class: 'btn primary', type: 'button', onclick: () => save(review) }, t('bonus.review'));

    const give = (persons) => {
      for (const person of persons) if (!form.picked.has(person.id)) form.picked.set(person.id, form.common);
      paintList();
    };
    /** Choosing a whole group replaces the list, so nobody stays on it unseen. */
    const giveGroup = (persons) => {
      form.picked.clear();
      give(persons);
    };

    function paintChooser() {
      if (form.who === 'people') {
        chooser.replaceChildren(personSearch(give));
      } else if (form.who === 'department') {
        const unit = select({
          'aria-label': t('common.department'),
          options: departments.map(([value, label]) => ({ value, label })),
          value: form.department,
          onChange: (value) => { form.department = Number(value); giveGroup(people.filter((person) => person.departmentId === form.department)); },
        });
        chooser.replaceChildren(field(t('common.department'), unit));
      } else chooser.replaceChildren();
    }

    function personSearch(onPick) {
      const box = input({ placeholder: t('bonus.find'), 'aria-label': t('bonus.find'), autocomplete: 'off' });
      const hits = h('div', { class: 'pick-list', hidden: true });
      const paint = () => {
        const needle = box.value.trim().toLowerCase();
        const found = people.filter((person) => !form.picked.has(person.id) && `${person.code} ${person.nameAr} ${person.nameEn}`.toLowerCase().includes(needle)).slice(0, 8);
        hits.replaceChildren(
          ...(found.length
            ? found.map((person) =>
                h(
                  'button',
                  { type: 'button', class: 'pick-item', onmousedown: (event) => event.preventDefault(), onclick: () => { box.value = ''; onPick([person]); paint(); box.focus(); } },
                  h('span', { class: 'pick-code' }, person.code),
                  h('span', {}, i18n.pick(person, 'name')),
                ))
            : [h('div', { class: 'pick-empty' }, t('bonus.noMatch'))]),
        );
        hits.hidden = false;
      };
      box.addEventListener('focus', paint);
      box.addEventListener('input', paint);
      box.addEventListener('blur', () => { hits.hidden = true; });
      box.addEventListener('keydown', (event) => {
        if (event.key === 'Escape') hits.hidden = true;
        if (event.key === 'Enter') {
          event.preventDefault();
          hits.querySelector('.pick-item')?.click();
        }
      });
      return h('div', { class: 'pick' }, box, hits);
    }

    const chosen = () => people.filter((person) => form.picked.has(person.id)).map((person) => ({ ...person, amount: Number(form.picked.get(person.id)) || 0 }));
    const paintTotal = () => {
      const items = chosen();
      total.textContent = items.length ? fill('bonus.totalOf', { n: i18n.fmtNumber(items.length), total: money(sumOf(items)) }) : '';
      review.disabled = !items.length;
    };
    function paintList() {
      const items = chosen();
      list.replaceChildren(
        ...(items.length
          ? items.map((person) =>
              h(
                'div',
                { class: 'give-row' },
                h('div', { class: 'body' }, h('div', { class: 'title' }, i18n.pick(person, 'name')), h('div', { class: 'meta' }, `${person.code} · ${i18n.pick(person, 'department') || '—'}`)),
                input({
                  type: 'number', min: 0, step: '0.01', inputmode: 'decimal', value: form.picked.get(person.id), 'aria-label': `${t('bonus.amount')}: ${i18n.pick(person, 'name')}`,
                  oninput: (event) => { form.picked.set(person.id, event.target.value); paintTotal(); },
                }),
                h('button', { class: 'icon-btn', type: 'button', 'aria-label': `${t('bonus.drop')}: ${i18n.pick(person, 'name')}`, title: t('bonus.drop'), onclick: () => { form.picked.delete(person.id); paintList(); } }, icon('x', { size: 16 })),
              ))
          : [emptyState(t('bonus.listEmpty'), t('bonus.listEmptyHint'), 'users')]),
      );
      paintTotal();
    }

    async function save(button) {
      const items = chosen();
      const problem = form.reason.trim().length < 2 ? 'bonus.needReason' : !items.length ? 'bonus.needPeople' : items.some((item) => !(item.amount > 0)) ? 'bonus.needAmounts' : null;
      if (problem) {
        toast(t(problem), 'error', 5000);
        if (problem === 'bonus.needReason') reason.focus();
        return;
      }
      const figures = { n: i18n.fmtNumber(items.length), total: money(sumOf(items)) };
      const ok = await confirmDialog({
        title: fill('bonus.confirm', { kind: t(`bonus.kind.${form.kind}`), reason: form.reason.trim() }),
        text: [
          fill('bonus.confirmText', { ...figures, month: monthName(period.year, period.month) }),
          h('span', { class: 'give-review' }, items.map((item) => h('span', {}, h('span', {}, i18n.pick(item, 'name')), h('b', {}, money(item.amount))))),
        ],
        confirmLabel: t('common.save'),
        cancelLabel: t('common.back'),
      });
      if (!ok) return;
      button.disabled = true;
      try {
        const month = await api.post('/api/bonuses', {
          ...period, kind: form.kind, reason: form.reason.trim(), items: items.map((item) => ({ employee_id: item.id, amount: item.amount })),
        });
        toast(fill('bonus.saved', figures), 'success', 5000);
        Object.assign(form, { reason: '', common: '', who: 'people' });
        form.picked.clear();
        showMonth(month);
      } catch (error) {
        toast(error.message || t('err.generic'), 'error', 7000);
        button.disabled = false;
      }
    }

    paintChooser();
    paintList();
    return card({
      title: t('bonus.add'),
      body: h(
        'div',
        { class: 'grid', style: { gap: '16px' } },
        field(t('bonus.kind'), choices('bonus-kind', KINDS.map((kind) => [kind, t(`bonus.kind.${kind}`)]), form.kind, (kind) => { form.kind = kind; kindHint(); })),
        h('div', { class: 'field' }, h('label', {}, t('bonus.reason')), reason, reasonHint),
        h(
          'div',
          {},
          field(t('bonus.who'), choices('bonus-who', GROUPS.map((who) => [who, t(`bonus.who.${who}`)]), form.who, (who) => {
            form.who = who;
            paintChooser();
            if (who === 'all') giveGroup(people);
            else if (who === 'managers') giveGroup(people.filter((person) => person.manager));
            else if (who === 'department') giveGroup(people.filter((person) => person.departmentId === form.department));
            else giveGroup([]);
          })),
          chooser,
        ),
        field(t('bonus.amountAll'), common, t('bonus.amountAllHint')),
        h('div', { class: 'field' }, h('label', {}, t('bonus.list')), list),
        h('div', { class: 'give-foot' }, total, review),
      ),
    });
  }

  /* ---------------------------- given this month --------------------------- */

  function showMonth(data) {
    addBox.replaceChildren(
      data.closed ? h('div', { class: 'card card-pad turn-note done', role: 'status' }, icon('lock', { size: 20 }), h('div', {}, t('bonus.closed'))) : addCard(),
    );
    const groups = new Map();
    for (const item of data.items) {
      const key = `${item.kind}|${item.reason}`;
      groups.set(key, [...(groups.get(key) || []), item]);
    }
    monthBox.replaceChildren(
      card({
        title: fill('bonus.ofMonth', { month: monthName(data.year, data.month) }),
        sub: data.items.length ? fill('bonus.totalOf', { n: i18n.fmtNumber(data.people), total: money(data.total) }) : null,
        body: data.items.length ? [...groups.values()].map((items) => occasion(items, data.closed)) : emptyState(t('bonus.ofMonthEmpty'), t('bonus.ofMonthEmptyHint')),
      }),
    );
  }

  function occasion(items, closed) {
    const [first] = items;
    const names = items.length === 1 ? i18n.pick(first, 'name') : `${i18n.fmtNumber(items.length)} ${t('rep.employees')}`;
    return h(
      'section',
      { class: 'occasion' },
      h(
        'div',
        { class: 'occasion-head' },
        h('div', { class: 'body' }, h('div', { class: 'title' }, toneBadge(t(`bonus.kind.${first.kind}`), first.kind === 'bonus' ? 'green' : 'blue'), ' ', h('b', {}, first.reason)),
          h('div', { class: 'meta' }, `${names} · ${money(sumOf(items))} ${t('common.egp')} · ${fill('bonus.by', { name: i18n.pick(first, 'by') })}`)),
        closed || items.length < 2 ? null : h('button', { class: 'btn ghost sm', type: 'button', onclick: () => takeBack(items) }, t('bonus.takeBackAll')),
      ),
      items.map((item) =>
        h(
          'div',
          { class: 'give-row given' },
          h('div', { class: 'body' }, h('div', { class: 'title' }, i18n.pick(item, 'name')), h('div', { class: 'meta' }, `${item.code} · ${i18n.pick(item, 'department') || '—'}`)),
          h('b', { class: 'num' }, `${money(item.amount)} ${t('common.egp')}`),
          closed
            ? null
            : h('div', { class: 'btn-row' },
                h('button', { class: 'btn ghost sm', type: 'button', onclick: () => change(item) }, t('bonus.edit')),
                h('button', { class: 'btn ghost sm', type: 'button', onclick: () => takeBack([item]) }, t('bonus.takeBack'))),
        )),
    );
  }

  function change(item) {
    const amount = input({ type: 'number', min: 0, step: '0.01', inputmode: 'decimal', value: item.amount });
    const reason = input({ value: item.reason, maxlength: 120 });
    let kind = item.kind;
    const save = h('button', { class: 'btn primary', type: 'button' }, t('common.save'));
    save.onclick = async () => {
      if (!(Number(amount.value) > 0)) { toast(t('bonus.needAmounts'), 'error', 5000); return; }
      save.disabled = true;
      try {
        showMonth(await api.patch(`/api/bonuses/${item.id}`, { amount: Number(amount.value), reason: reason.value.trim(), kind }));
        toast(t('bonus.changed'), 'success');
        dialog.close();
      } catch (error) {
        toast(error.message || t('err.generic'), 'error', 6000);
        save.disabled = false;
      }
    };
    const dialog = modal({
      title: i18n.pick(item, 'name'),
      sub: item.code,
      content: h('div', { class: 'grid', style: { gap: '14px' } },
        field(t('bonus.amount'), amount),
        field(t('bonus.reason'), reason),
        field(t('bonus.kind'), choices('bonus-change-kind', KINDS.map((each) => [each, t(`bonus.kind.${each}`)]), kind, (each) => { kind = each; }))),
      footer: [h('button', { class: 'btn ghost', type: 'button', onclick: () => dialog.close() }, t('common.cancel')), save],
    });
  }

  async function takeBack(items) {
    const ok = await confirmDialog({
      title: fill('bonus.takeBackAsk', { reason: items[0].reason }),
      text: fill('bonus.takeBackText', { who: items.length === 1 ? i18n.pick(items[0], 'name') : `${i18n.fmtNumber(items.length)} ${t('rep.employees')}`, total: money(sumOf(items)) }),
      confirmLabel: t('bonus.takeBack'),
      cancelLabel: t('common.back'),
      danger: true,
    });
    if (!ok) return;
    try {
      showMonth(await api.post('/api/bonuses/take-back', { ids: items.map((item) => item.id) }));
      toast(t('bonus.takenBack'), 'success');
    } catch (error) {
      toast(error.message || t('err.generic'), 'error', 6000);
    }
  }

  await load();
  return h(
    'div',
    {},
    pageHead({ title: t('bonus.title'), sub: t('bonus.sub') }),
    monthPicker({ ...period, label: t('bonus.month'), onChange: (next) => { period = next; load(); } }),
    h('div', { class: 'grid', style: { gap: '16px' } }, addBox, monthBox),
  );
}
