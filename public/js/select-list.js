/**
 * The list that opens under a field, on a computer.
 *
 * The browser draws the list of a <select> by itself, and in Firefox on Windows it came
 * out as a white box with no words. So the browser's list is never asked for: a press or
 * a key on any <select> opens this one. The <select> stays where it is and keeps the
 * value and its `change` event, so whatever reads it does not know the difference. On a
 * phone the phone's own list opens, as before.
 *
 * One pair of listeners on the document serves every <select> there is or will be.
 */
import i18n from './i18n.js';
import { h, icon } from './ui.js';

/** With more choices than this, the list has a box to search in. */
const MANY = 12;
const TALLEST = 340;
/** With this much room under the field the list opens downwards, and scrolls. */
const ENOUGH = 240;
const WIDEST = 440;
const GAP = 4;
const EDGE = 8;

let open = null;
let serial = 0;
/** Gives a field back that is held, or null. */
let release = null;

const onComputer = () => window.matchMedia('(pointer: fine)').matches;

function fieldOf(event) {
  const select = event.target?.closest?.('select');
  return select && !select.multiple && select.size <= 1 && !select.matches(':disabled') ? select : null;
}

/**
 * Keeps the browser's own list shut. Cancelling the press is enough everywhere, but
 * Firefox acts on a key that was cancelled (Mozilla bug 1019630) unless the field is
 * disabled. So it is, for as long as the event takes and not a moment more.
 */
function holdBack(event, select) {
  event.preventDefault();
  if (open?.select !== select) return;
  select.disabled = true;
  release = () => {
    select.disabled = false;
    release = null;
  };
  setTimeout(() => release?.());
}

/** «أحمد» and «احمد» are the same word to whoever is searching. */
const plain = (text) =>
  String(text)
    .toLowerCase()
    .replace(/[\u064B-\u0652\u0640]/g, '')
    .replace(/[أإآ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .trim();

const labelOf = (select) =>
  select.getAttribute('aria-label') || select.labels?.[0]?.textContent || select.closest('.field')?.querySelector('label')?.textContent || i18n.t('list.choose');

function show(select, { typed = '', at = null } = {}) {
  const choices = [...select.options].filter((option) => !option.hidden);
  if (!choices.length) return;
  const id = `list-${(serial += 1)}`;
  const rows = choices.map((option, i) =>
    h(
      'div',
      { class: 'list-option', id: `${id}-${i}`, role: 'option', 'aria-selected': String(option.selected), 'aria-disabled': option.disabled ? 'true' : null },
      h('span', {}, option.textContent.trim() || '—'),
      option.selected ? icon('check', { size: 16 }) : null,
    ),
  );
  const list = h('div', { class: 'list-options', id, role: 'listbox', tabindex: '-1', 'aria-label': labelOf(select) }, rows);
  const nothing = h('div', { class: 'list-none', role: 'status', hidden: true }, i18n.t('common.noMatches'));
  const search =
    choices.length > MANY
      ? h('input', {
          class: 'input',
          type: 'text',
          role: 'combobox',
          autocomplete: 'off',
          spellcheck: 'false',
          placeholder: i18n.t('list.search'),
          'aria-label': `${i18n.t('list.search')}: ${labelOf(select)}`,
          'aria-expanded': 'true',
          'aria-controls': id,
          'aria-autocomplete': 'list',
        })
      : null;
  const panel = h('div', { class: 'list-under', dir: getComputedStyle(select).direction }, search, list, nothing);
  const holder = search || list;
  let active = -1;
  let upward = null;

  const usable = (i) => i >= 0 && i < rows.length && !rows[i].hidden && !choices[i].disabled;
  function activate(i) {
    rows[active]?.classList.remove('active');
    active = usable(i) ? i : -1;
    if (active < 0) {
      holder.removeAttribute('aria-activedescendant');
      return;
    }
    const row = rows[active];
    row.classList.add('active');
    holder.setAttribute('aria-activedescendant', row.id);
    if (row.offsetTop < list.scrollTop) list.scrollTop = row.offsetTop;
    else if (row.offsetTop + row.offsetHeight > list.scrollTop + list.clientHeight) list.scrollTop = row.offsetTop + row.offsetHeight - list.clientHeight;
  }
  /** The next choice that can be taken, `step` at a time, stopping at the ends. */
  function move(step) {
    const way = Math.sign(step);
    let last = active;
    let left = Math.abs(step);
    for (let i = active + way; i >= 0 && i < rows.length && left; i += way) {
      if (!usable(i)) continue;
      last = i;
      left -= 1;
    }
    activate(last);
  }
  const first = () => rows.findIndex((_, i) => usable(i));
  const last = () => rows.findLastIndex((_, i) => usable(i));

  /* ------------------------------ where it sits ----------------------------- */
  function place() {
    const box = select.getBoundingClientRect();
    if (!select.isConnected || !box.width || box.bottom < 0 || box.top > window.innerHeight) {
      close(false);
      return;
    }
    panel.style.minWidth = `${Math.round(box.width)}px`;
    panel.style.maxWidth = `${Math.min(Math.max(WIDEST, box.width), window.innerWidth - 2 * EDGE)}px`;
    panel.style.maxHeight = `${TALLEST}px`;
    const below = window.innerHeight - box.bottom - GAP - EDGE;
    const above = box.top - GAP - EDGE;
    // Decided once: the list must not jump over the field while somebody types.
    upward ??= below < Math.min(panel.offsetHeight, ENOUGH) && above > below;
    panel.style.maxHeight = `${Math.max(96, Math.min(TALLEST, upward ? above : below))}px`;
    const wide = panel.offsetWidth;
    const start = panel.dir === 'rtl' ? box.right - wide : box.left;
    panel.style.left = `${Math.max(EDGE, Math.min(start, window.innerWidth - wide - EDGE))}px`;
    panel.style.top = `${upward ? box.top - GAP - panel.offsetHeight : box.bottom + GAP}px`;
  }

  /* -------------------------------- choosing -------------------------------- */
  function close(back = true) {
    if (open?.panel !== panel) return;
    open = null;
    window.removeEventListener('scroll', onScroll, true);
    window.removeEventListener('resize', shut);
    window.removeEventListener('hashchange', shut);
    select.classList.remove('list-open');
    // The next key may come before the field was given back, and then it could not take it.
    release?.();
    if (back && select.isConnected) select.focus({ preventScroll: true });
    panel.remove();
  }
  const shut = () => close(false);
  function choose(i) {
    if (!usable(i)) return;
    const option = choices[i];
    const changed = select.isConnected && option.isConnected && !option.selected;
    close();
    if (!changed) return;
    select.selectedIndex = option.index;
    select.dispatchEvent(new Event('input', { bubbles: true }));
    select.dispatchEvent(new Event('change', { bubbles: true }));
  }

  /* --------------------------------- typing --------------------------------- */
  function filter() {
    const needle = plain(search.value);
    rows.forEach((row, i) => { row.hidden = Boolean(needle) && !plain(choices[i].textContent).includes(needle); });
    nothing.hidden = rows.some((row) => !row.hidden);
    list.hidden = !nothing.hidden;
    activate(needle ? first() : rows.findIndex((_, i) => choices[i].selected));
    place();
  }
  let letters = '';
  let lettersAt = 0;
  /** The first letters of a choice go to it; the same letter again goes to the next one. */
  function jump(letter) {
    letters = Date.now() - lettersAt < 800 ? letters + letter : letter;
    lettersAt = Date.now();
    const same = [...letters].every((one) => one === letters[0]);
    const needle = plain(same ? letters[0] : letters);
    const from = same ? active + 1 : Math.max(active, 0);
    for (let n = 0; n < rows.length; n += 1) {
      const i = (from + n) % rows.length;
      if (usable(i) && plain(choices[i].textContent).startsWith(needle)) {
        activate(i);
        return;
      }
    }
  }

  panel.addEventListener('keydown', (event) => {
    // The window behind closes on Escape: while the list is open, the keys are the list's.
    event.stopPropagation();
    const steps = { ArrowDown: 1, ArrowUp: -1, PageDown: 8, PageUp: -8 };
    if (steps[event.key]) move(steps[event.key]);
    else if (event.key === 'Home') activate(first());
    else if (event.key === 'End') activate(last());
    else if (event.key === 'Enter') choose(active);
    else if (event.key === 'Escape') close();
    else if (event.key === 'Tab') {
      // Takes the choice and goes on to the next field.
      if (active >= 0) choose(active);
      else close();
      return;
    } else if (!search && event.key === ' ' && Date.now() - lettersAt > 800) choose(active);
    else if (!search && event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) jump(event.key);
    else return;
    event.preventDefault();
  });
  search?.addEventListener('input', filter);
  // Pressing in the list does not take the keys away from it.
  panel.addEventListener('mousedown', (event) => event.target !== search && event.preventDefault());
  panel.addEventListener('mousemove', (event) => {
    const i = rows.indexOf(event.target.closest?.('.list-option'));
    if (i >= 0 && i !== active) activate(i);
  });
  panel.addEventListener('click', (event) => {
    event.stopPropagation();
    choose(rows.indexOf(event.target.closest?.('.list-option')));
  });
  panel.addEventListener('focusout', (event) => {
    if (event.relatedTarget && !panel.contains(event.relatedTarget)) close(false);
  });
  function onScroll(event) {
    if (panel.contains(event.target)) return;
    const box = select.getBoundingClientRect();
    const frame = event.target.getBoundingClientRect?.();
    // Scrolled out of its table or its window: a list with no field under it.
    if (frame && (box.right < frame.left || box.left > frame.right || box.bottom < frame.top || box.top > frame.bottom)) close(false);
    else place();
  }

  open?.close(false);
  open = { select, panel, close };
  select.classList.add('list-open');
  // Inside the window it belongs to, and above everything where the browser can do it.
  (select.closest('[role="dialog"]') || document.body).append(panel);
  if (panel.showPopover) {
    panel.popover = 'manual';
    panel.showPopover();
  }
  place();
  if (open?.panel !== panel) return;
  activate(at === 'first' ? first() : at === 'last' ? last() : rows.findIndex((_, i) => choices[i].selected));
  if (active < 0) activate(first());
  window.addEventListener('scroll', onScroll, true);
  window.addEventListener('resize', shut);
  window.addEventListener('hashchange', shut);
  holder.focus({ preventScroll: true });
  if (typed && search) {
    search.value = typed;
    filter();
  } else if (typed) jump(typed);
}

const OPENS = { ArrowDown: null, ArrowUp: null, Enter: null, ' ': null, F4: null, PageDown: null, PageUp: null, Home: 'first', End: 'last' };

/** Called once, by ui.js. */
export function listsUnderFields() {
  document.addEventListener(
    'mousedown',
    (event) => {
      const select = fieldOf(event);
      if (open && !open.panel.contains(event.target)) {
        const again = open.select === select;
        open.close(again);
        if (again) {
          event.preventDefault();
          return;
        }
      }
      if (!select || event.button !== 0 || !onComputer()) return;
      select.focus({ preventScroll: true });
      show(select);
      holdBack(event, select);
    },
    true,
  );
  document.addEventListener(
    'keydown',
    (event) => {
      const select = fieldOf(event);
      if (!select || !onComputer() || event.ctrlKey || event.metaKey) return;
      const letter = event.key.length === 1 && event.key !== ' ' && !event.altKey;
      if (!letter && !(event.key in OPENS)) return;
      event.stopPropagation();
      show(select, { typed: letter ? event.key : '', at: OPENS[event.key] });
      holdBack(event, select);
    },
    true,
  );
}
