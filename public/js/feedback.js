import i18n from './i18n.js';

/**
 * Tells the person the site heard them.
 *
 * Every request passes through trackRequest(), so no screen has to remember to
 * show anything: a line runs across the top while something loads or saves, the
 * button that caused a change shows it is working and refuses a second press,
 * and it answers with a pulse or a shake when the server does.
 */

const PRESS_WINDOW_MS = 1500;
const BAR_DELAY_MS = 110;

let pending = 0;
let bar = null;
let pill = null;
let barTimer = null;
let pillTimer = null;
let lastPress = null;
const busyCount = new WeakMap();

function ensureBar() {
  if (bar) return bar;
  bar = document.createElement('div');
  bar.className = 'busy-bar';
  bar.setAttribute('aria-hidden', 'true');
  document.body.append(bar);
  return bar;
}

function showPill() {
  if (!pill) {
    pill = document.createElement('div');
    pill.className = 'busy-pill';
    pill.setAttribute('role', 'status');
    document.body.append(pill);
  }
  pill.textContent = i18n.t('common.saving');
  pill.classList.add('show');
}

function hidePill() {
  clearTimeout(pillTimer);
  pill?.classList.remove('show');
}

function startBar() {
  pending += 1;
  if (pending > 1) return;
  clearTimeout(barTimer);
  // An answer that is already back needs no line: only a real wait shows one.
  barTimer = setTimeout(() => {
    const el = ensureBar();
    el.className = 'busy-bar';
    void el.offsetWidth;
    el.classList.add('run');
  }, BAR_DELAY_MS);
}

function endBar(ok) {
  pending = Math.max(0, pending - 1);
  if (pending) return;
  clearTimeout(barTimer);
  if (!bar?.classList.contains('run')) return;
  bar.classList.remove('run');
  bar.classList.toggle('failed', !ok);
  bar.classList.add('finish');
}

function flash(el, name) {
  if (!el.isConnected) return;
  el.classList.remove('is-done', 'is-failed');
  void el.offsetWidth;
  el.classList.add(name);
  setTimeout(() => el.classList.remove(name), 600);
}

/** Marks a button as working. Returns the call that ends it. */
export function holdButton(el) {
  if (!el) return () => {};
  busyCount.set(el, (busyCount.get(el) || 0) + 1);
  el.classList.add('is-busy');
  el.setAttribute('aria-busy', 'true');
  let ended = false;
  return (ok) => {
    if (ended) return;
    ended = true;
    const left = (busyCount.get(el) || 1) - 1;
    busyCount.set(el, left);
    if (left > 0) return;
    el.classList.remove('is-busy');
    el.removeAttribute('aria-busy');
    if (ok !== undefined) flash(el, ok ? 'is-done' : 'is-failed');
  };
}

/** The button behind this change, if it was pressed just now and is still there. */
function pressedButton() {
  if (!lastPress || Date.now() - lastPress.at > PRESS_WINDOW_MS) return null;
  const { el } = lastPress;
  if (!el.isConnected || el.closest('.closing')) return null;
  return el;
}

/**
 * Called when a request leaves. `write` is a change or a file being prepared;
 * reading a page only moves the line at the top. Returns the call that ends it.
 */
export function trackRequest({ write = false } = {}) {
  startBar();
  const button = write ? pressedButton() : null;
  const release = button ? holdButton(button) : null;
  // A confirmation closes the button it was given on, so the wait is said in words.
  const said = write && !button && lastPress && Date.now() - lastPress.at <= PRESS_WINDOW_MS;
  if (said) {
    clearTimeout(pillTimer);
    pillTimer = setTimeout(showPill, 250);
  }
  return (ok) => {
    endBar(ok);
    release?.(ok);
    if (said) hidePill();
  };
}

/** Presses: remembered for trackRequest, answered with a ripple, never doubled. */
export function installPressFeedback() {
  document.addEventListener(
    'click',
    (event) => {
      const el = event.target.closest?.('button');
      if (!el) return;
      if (el.classList.contains('is-busy')) {
        event.preventDefault();
        event.stopImmediatePropagation();
        return;
      }
      lastPress = { el, at: Date.now() };
    },
    true,
  );
  document.addEventListener(
    'pointerdown',
    (event) => {
      const el = event.target.closest?.('.btn, .quick');
      if (!el || el.disabled) return;
      const box = el.getBoundingClientRect();
      el.style.setProperty('--rx', `${event.clientX - box.left}px`);
      el.style.setProperty('--ry', `${event.clientY - box.top}px`);
      el.classList.remove('rippling');
      void el.offsetWidth;
      el.classList.add('rippling');
      setTimeout(() => el.classList.remove('rippling'), 560);
    },
    { passive: true },
  );
}
