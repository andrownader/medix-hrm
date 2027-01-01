import i18n from './i18n.js';
import { listsUnderFields } from './select-list.js';

const t = (key, fallback) => i18n.t(key, fallback);
const SVG_NS = 'http://www.w3.org/2000/svg';

/* ----------------------------- DOM helpers ------------------------------ */

export function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs || {})) {
    if (value === null || value === undefined || value === false) continue;
    if (key === 'class') el.className = value;
    else if (key === 'dataset') Object.assign(el.dataset, value);
    else if (key === 'style' && typeof value === 'object') Object.assign(el.style, value);
    else if (key === 'html') el.innerHTML = value;
    else if (key.startsWith('on') && typeof value === 'function') {
      el.addEventListener(key.slice(2).toLowerCase(), value);
    } else if (key in el && key !== 'list' && typeof value !== 'object') {
      el[key] = value;
    } else {
      el.setAttribute(key, value === true ? '' : value);
    }
  }
  append(el, children);
  return el;
}

function append(el, children) {
  for (const child of children.flat(4)) {
    if (child === null || child === undefined || child === false) continue;
    el.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
}

export function clear(el) {
  while (el.firstChild) el.removeChild(el.firstChild);
  return el;
}

/* -------------------------------- icons --------------------------------- */

const ICONS = {
  dashboard: 'M4 13h6V4H4v9Zm0 7h6v-5H4v5Zm10 0h6V11h-6v9Zm0-16v5h6V4h-6Z',
  clock: 'M12 7v5l3 2M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z',
  users: 'M16 20v-1a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v1M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7Zm13 9v-1a4 4 0 0 0-3-3.87M16 4.13A4 4 0 0 1 16 11.9',
  check: 'M20 6 9 17l-5-5',
  checkCircle: 'M22 11.1V12a10 10 0 1 1-5.93-9.14M22 4l-10 10-3-3',
  xCircle: 'M15 9l-6 6m0-6 6 6M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0Z',
  calendar: 'M8 2v4m8-4v4M3 10h18M5 6h14a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2Z',
  chart: 'M3 3v18h18M7 15l4-5 3 3 5-7',
  settings: 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6Zm7.4-3a7.4 7.4 0 0 0-.1-1.2l2-1.6-2-3.4-2.4 1a7.4 7.4 0 0 0-2-1.2L14.5 3h-4l-.4 2.6a7.4 7.4 0 0 0-2 1.2l-2.4-1-2 3.4 2 1.6a7.4 7.4 0 0 0 0 2.4l-2 1.6 2 3.4 2.4-1a7.4 7.4 0 0 0 2 1.2l.4 2.6h4l.4-2.6a7.4 7.4 0 0 0 2-1.2l2.4 1 2-3.4-2-1.6c.1-.4.1-.8.1-1.2Z',
  bell: 'M18 8a6 6 0 1 0-12 0c0 7-3 8-3 8h18s-3-1-3-8M13.7 21a2 2 0 0 1-3.4 0',
  sun: 'M12 17a5 5 0 1 0 0-10 5 5 0 0 0 0 10Zm0-15v2m0 16v2M4.2 4.2l1.4 1.4m12.8 12.8 1.4 1.4M2 12h2m16 0h2M4.2 19.8l1.4-1.4M18.4 5.6l1.4-1.4',
  moon: 'M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8Z',
  search: 'M21 21l-4.3-4.3M19 11a8 8 0 1 1-16 0 8 8 0 0 1 16 0Z',
  plus: 'M12 5v14M5 12h14',
  download: 'M12 3v12m0 0 4-4m-4 4-4-4M4 21h16',
  printer: 'M6 9V3h12v6M6 18H4a2 2 0 0 1-2-2v-4a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v4a2 2 0 0 1-2 2h-2M6 14h12v7H6v-7Z',
  chevronRight: 'M9 6l6 6-6 6',
  chevronLeft: 'M15 6l-6 6 6 6',
  chevronDown: 'M6 9l6 6 6-6',
  menu: 'M3 6h18M3 12h18M3 18h18',
  logout: 'M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4m7 14 5-5-5-5m5 5H9',
  login: 'M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4m-4-4 5-5-5-5m5 5H3',
  filter: 'M3 5h18l-7 8v6l-4 2v-8L3 5Z',
  alert: 'M12 9v4m0 4h.01M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z',
  building: 'M3 21h18M5 21V7l7-4 7 4v14M9 9h1m4 0h1M9 13h1m4 0h1M9 17h1m4 0h1',
  briefcase: 'M20 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2ZM9 7V5a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v2',
  user: 'M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2M12 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8Z',
  edit: 'M12 20h9M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4 12.5-12.5Z',
  file: 'M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8l-6-6Zm0 0v6h6',
  shield: 'M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10Z',
  home: 'M3 10.5 12 3l9 7.5M5 9.5V21h14V9.5',
  arrowRight: 'M5 12h14m0 0-6-6m6 6-6 6',
  arrowLeft: 'M19 12H5m0 0 6-6m-6 6 6 6',
  refresh: 'M21 12a9 9 0 1 1-3-6.7M21 4v5h-5',
  pin: 'M12 22s7-6.2 7-12a7 7 0 1 0-14 0c0 5.8 7 12 7 12Zm0-9.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5Z',
  pushpin: 'M12 17v5M8.5 3h7l-1 5 3 3.5V13H6.5v-1.5L9.5 8l-1-5Z',
  inbox: 'M22 12h-6l-2 3h-4l-2-3H2m20 0-3-7H5l-3 7v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6Z',
  hourglass: 'M7 3h10M7 21h10M8 3c0 5 8 5 8 9s-8 4-8 9M16 3c0 5-8 5-8 9s8 4 8 9',
  wallet: 'M3 6h18v12H3V6Zm9 3a3 3 0 1 0 0 6 3 3 0 0 0 0-6Z',
  sliders: 'M4 7h10m4 0h2M4 17h2m4 0h10M16 4v6M8 14v6',
  bars: 'M4 20V11m5 9V5m5 15v-7m5 7V8',
  request: 'M4 4h16v12h-5l-3 4-3-4H4V4Z',
  more: 'M5 12h.01M12 12h.01M19 12h.01',
  megaphone: 'M3 10v4h4l8 5V5l-8 5H3Zm15-1a4 4 0 0 1 0 6',
  x: 'M6 6l12 12M18 6 6 18',
  lock: 'M6 11h12a1 1 0 0 1 1 1v8a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1v-8a1 1 0 0 1 1-1Zm2 0V7a4 4 0 0 1 8 0v4',
  eye: 'M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12Zm10 3a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z',
  eyeOff: 'M3 3l18 18M10.6 5.1A10 10 0 0 1 12 5c6 0 10 7 10 7a17 17 0 0 1-3 3.6M6.5 6.6A17 17 0 0 0 2 12s4 7 10 7a10 10 0 0 0 5-1.4M9.9 9.9a3 3 0 0 0 4.2 4.2',
  grid: 'M3 3h7v7H3V3Zm11 0h7v7h-7V3ZM3 14h7v7H3v-7Zm11 0h7v7h-7v-7Z',
};

export function icon(name, { size = 18, cls = '' } = {}) {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', size);
  svg.setAttribute('height', size);
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.8');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  if (cls) svg.setAttribute('class', cls);
  const path = document.createElementNS(SVG_NS, 'path');
  path.setAttribute('d', ICONS[name] || ICONS.grid);
  svg.append(path);
  return svg;
}

/* ------------------------------ formatting ------------------------------ */

/**
 * The lab logo, with a graceful fallback.
 *
 * The supplied file is a JPEG with a white background and light areas inside the
 * mark, so it is never keyed out: on navy it sits inside a white rounded tile, on
 * white surfaces it is placed directly. If the file is missing the existing brand
 * mark shows instead, so no screen is ever left with a broken image.
 */
export function logoMark({ size = 40, tile = false, className = '' } = {}) {
  const image = h('img', {
    class: `brand-logo ${className}`.trim(),
    src: '/assets/logo.jpg',
    alt: 'معامل النيل مصر — Nile Egypt Lab',
    height: size,
    style: { height: `${size}px`, width: 'auto', display: 'block' },
  });
  const fallback = h('span', { class: 'brand-mark', style: { display: 'none' } });
  image.addEventListener('error', () => {
    image.style.display = 'none';
    fallback.style.display = '';
  });
  const node = h('span', { class: tile ? 'brand-tile' : 'brand-plain' }, image, fallback);
  return node;
}

export function brandMark({ size = 40, subtitle = true, light = false, className = '' } = {}) {
  const word = h('div', {
    class: 'brand-wordmark',
    style: { fontSize: `${Math.max(13, Math.round(size * 0.44))}px` },
  }, 'MEDIX');
  const parts = [word];
  if (subtitle) {
    parts.push(h('div', {
      class: 'brand-tagline',
      style: { fontSize: `${Math.max(7.5, Math.round(size * 0.185 * 10) / 10)}px` },
    }, 'MEDICAL TECHNOLOGY'));
  }
  return h(
    'span',
    { class: `brand-lockup${light ? ' on-dark' : ''}${className ? ` ${className}` : ''}` },
    h('img', {
      // two artworks: the black-background original reads on dark surfaces,
      // the white-background one reads on light surfaces.
      // Cleaned artwork: the original files carried a black/white matte in
      // their antialiased edge, which showed as a halo off its own background.
      // 128px, not the 444px master: the mark is drawn at 36-58px, so the big
      // file only made the logo arrive late on a slow connection.
      src: light ? '/assets/medix-mark-128-dark-clean.png' : '/assets/medix-mark-128-clean.png',
      alt: 'MEDIX',
      width: size,
      height: size,
      decoding: 'sync',
      fetchpriority: 'high',
      style: { height: `${size}px`, width: `${size}px`, display: 'block' },
    }),
    h('span', { class: 'brand-text' }, ...parts),
  );
}

/** The mark in both artworks; the theme shows the one that reads on it. */
export function themedMark({ size = 40 } = {}) {
  const image = (file, cls) =>
    h('img', { class: cls, src: `/assets/${file}`, alt: 'MEDIX', width: size, height: size, decoding: 'sync' });
  return [image('medix-mark-128-clean.png', 'only-light'), image('medix-mark-128-dark-clean.png', 'only-dark')];
}

/** The mark and the name, readable on whichever theme is showing. */
export function themedBrand({ size = 42 } = {}) {
  return h(
    'span',
    { class: 'brand-lockup' },
    themedMark({ size }),
    h('span', { class: 'brand-text' }, h('span', { class: 'brand-wordmark', style: { fontSize: `${Math.round(size * 0.44)}px` } }, 'MEDIX')),
  );
}

/* ---------------------------- print letterhead --------------------------- */
/**
 * Who is printing: the person's name, or the role of an account with no employee
 * behind it. «النظام» when there is no session (an export or a scheduled job).
 */
export function printActor(user) {
  if (!user) return t('print.system', 'النظام');
  const name = user.employee
    ? [user.employee.firstNameAr, user.employee.lastNameAr].filter(Boolean).join(' ')
    : '';
  return name || (user.role ? t(`role.${user.role}`) : '') || t('print.system', 'النظام');
}

/**
 * The letterhead every printed page carries: the lab's logo and name, the
 * document's own title, the MEDIX mark, and who printed it and when. Hidden on
 * screen; the print stylesheets reveal it.
 */
export function printLetterhead({ title, meta = [], user, company } = {}) {
  const companyName = i18n.pick(company || {}, 'name') || '';
  const printedAt = new Date().toLocaleString(i18n.lang === 'en' ? 'en-GB' : 'ar-EG', {
    dateStyle: 'short',
    timeStyle: 'short',
  });
  return h(
    'div',
    { class: 'print-only print-letterhead' },
    h(
      'div',
      { class: 'plh-main' },
      h(
        'div',
        { class: 'plh-start' },
        // Two marks on an official document: the product's, then the lab's own
        // trimmed of its white matte. The name under them is the lab's.
        h(
          'div',
          { class: 'plh-marks' },
          h('img', {
            class: 'plh-medix-logo',
            src: '/assets/medix-mark-clean.png',
            alt: 'MEDIX',
            decoding: 'sync',
          }),
          h('img', {
            class: 'plh-lab-logo',
            src: '/assets/logo-print.png',
            alt: 'معامل النيل مصر — Nile Egypt Lab',
            decoding: 'sync',
          }),
        ),
        h(
          'div',
          { class: 'plh-text' },
          h('div', { class: 'plh-company' }, companyName),
          title ? (typeof title === 'string' ? h('div', { class: 'plh-title' }, title) : title) : null,
          meta.filter(Boolean).length ? h('div', { class: 'plh-meta' }, meta.filter(Boolean).join(' · ')) : null,
        ),
      ),
      h(
        'div',
        { class: 'plh-end' },
        h(
          'div',
          { class: 'plh-lockup' },
          h('img', { class: 'plh-medix', src: '/assets/medix-mark-128-clean.png', alt: 'MEDIX', width: 22, height: 22 }),
          h('span', { class: 'plh-wordmark' }, 'MEDIX'),
        ),
        h('div', { class: 'plh-stamp' }, `${t('print.printedBy', 'طُبع بواسطة')}: ${printActor(user)}`),
        h('div', { class: 'plh-stamp' }, `${t('print.printedAt', 'طُبع في')}: ${printedAt}`),
      ),
    ),
    h('div', { class: 'plh-rule' }),
  );
}

/**
 * The line at the foot of a printed page: the total the page is about, and the
 * document's own note.
 */
export function printFootline({ total, note, user } = {}) {
  const noteText = note || t('print.footerNote', 'مستند داخلي — معامل النيل مصر');
  return h(
    'div',
    { class: 'print-only print-footline' },
    h('div', { class: 'plf-rule' }),
    h(
      'div',
      { class: 'plf-row' },
      h(
        'div',
        { class: 'plf-total' },
        total?.label
          ? [h('span', {}, `${total.label}: `), typeof total.value === 'object' ? total.value : String(total.value ?? '')]
          : '',
      ),
      h('div', { class: 'plf-note' }, `${noteText} · ${t('print.printedBy', 'طُبع بواسطة')}: ${printActor(user)}`),
    ),
  );
}

export function initials(name) {
  if (!name) return '؟';
  const parts = String(name).trim().split(/\s+/);
  return (parts[0]?.[0] || '') + (parts[1]?.[0] || '');
}

export function avatar(name, size = '') {
  return h('div', { class: `avatar ${size}`.trim() }, initials(name));
}

const STATUS_TONE = {
  present: 'green',
  approved: 'green',
  auto_approved: 'green',
  late: 'orange',
  pending: 'orange',
  early_departure: 'orange',
  absent: 'red',
  rejected: 'red',
  on_leave: 'blue',
  remote: 'blue',
  business_trip: 'purple',
  holiday: 'gray',
  weekend: 'gray',
  cancelled: 'gray',
  not_required: 'gray',
  active: 'green',
  archived: 'gray',
};

export function statusBadge(status) {
  return h('span', { class: `badge ${STATUS_TONE[status] || 'gray'}` }, t(`status.${status}`, status));
}

export function toneBadge(text, tone) {
  return h('span', { class: `badge ${tone || 'gray'}` }, text);
}

/* ------------------------------ components ------------------------------ */

export function card({ title, sub, actions, body, flush = false, className = '', id }) {
  return h(
    'section',
    { class: `card ${className}`.trim(), id },
    (title || actions) &&
      h(
        'div',
        { class: 'card-head' },
        h('div', {}, h('h3', {}, title || ''), sub && h('div', { class: 'sub' }, sub)),
        h('div', { class: 'spacer' }),
        actions || null,
      ),
    h('div', { class: `card-body${flush ? ' flush' : ''}` }, body),
  );
}

export function pageHead({ title, sub, actions }) {
  return h(
    'div',
    { class: 'page-head' },
    h('div', {}, h('h1', {}, title), sub && h('div', { class: 'sub' }, sub)),
    h('div', { class: 'spacer' }),
    actions ? h('div', { class: 'btn-row' }, actions) : null,
  );
}

export function statCard({ label, value, foot, tone = '', iconName, spark }) {
  return h(
    'div',
    { class: 'stat' },
    h(
      'div',
      { class: 'stat-top' },
      h('div', { class: 'stat-label' }, label),
      iconName ? h('div', { class: `stat-ico ${tone}` }, icon(iconName, { size: 17 })) : null,
    ),
    h('div', { class: 'stat-value num' }, value),
    foot ? h('div', { class: 'stat-foot' }, foot) : null,
    spark || null,
  );
}

export function sparkline(values, { color = 'var(--royal-600)', height = 30 } = {}) {
  const max = Math.max(1, ...values);
  const step = values.length > 1 ? 100 / (values.length - 1) : 0;
  const points = values.map((v, i) => `${(i * step).toFixed(2)},${(height - (v / max) * (height - 4) - 2).toFixed(2)}`);
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('class', 'stat-spark');
  svg.setAttribute('viewBox', `0 0 100 ${height}`);
  svg.setAttribute('preserveAspectRatio', 'none');
  const poly = document.createElementNS(SVG_NS, 'polyline');
  poly.setAttribute('points', points.join(' '));
  poly.setAttribute('fill', 'none');
  poly.setAttribute('stroke', color);
  poly.setAttribute('stroke-width', '2');
  poly.setAttribute('stroke-linecap', 'round');
  poly.setAttribute('stroke-linejoin', 'round');
  poly.setAttribute('vector-effect', 'non-scaling-stroke');
  svg.append(poly);
  return svg;
}

export function lineChart({ labels, series, height = 190, wide = false }) {
  // Drawn at about the width it is shown, so its type keeps its size on a phone.
  const width = window.innerWidth <= 620 ? 340 : wide && window.innerWidth > 1080 ? 1100 : 640;
  const pad = { top: 12, right: 8, bottom: 26, left: 34 };
  const plotW = width - pad.left - pad.right;
  const plotH = height - pad.top - pad.bottom;
  const max = Math.max(1, ...series.flatMap((s) => s.values));
  const niceMax = Math.ceil(max / 5) * 5;
  const x = (i) => pad.left + (labels.length > 1 ? (i / (labels.length - 1)) * plotW : plotW / 2);
  const y = (v) => pad.top + plotH - (v / niceMax) * plotH;

  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('class', 'chart');
  svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
  svg.setAttribute('role', 'img');
  // Time runs left to right in both languages, and so do its figures.
  svg.setAttribute('direction', 'ltr');

  for (let i = 0; i <= 4; i += 1) {
    const gy = pad.top + (plotH / 4) * i;
    const line = document.createElementNS(SVG_NS, 'line');
    line.setAttribute('x1', pad.left);
    line.setAttribute('x2', width - pad.right);
    line.setAttribute('y1', gy);
    line.setAttribute('y2', gy);
    line.setAttribute('stroke', 'var(--border)');
    line.setAttribute('stroke-width', '1');
    svg.append(line);

    const text = document.createElementNS(SVG_NS, 'text');
    text.setAttribute('x', pad.left - 8);
    text.setAttribute('y', gy + 3.5);
    text.setAttribute('text-anchor', 'end');
    text.setAttribute('font-size', '12');
    text.setAttribute('fill', 'var(--muted)');
    text.textContent = String(Math.round(niceMax - (niceMax / 4) * i));
    svg.append(text);
  }

  const labelStep = Math.max(1, Math.ceil(labels.length / (width < 400 ? 5 : 10)));
  labels.forEach((label, i) => {
    const last = labels.length - 1;
    if (i !== last && (i % labelStep !== 0 || last - i < labelStep)) return;
    const text = document.createElementNS(SVG_NS, 'text');
    text.setAttribute('x', x(i));
    text.setAttribute('y', height - 6);
    text.setAttribute('text-anchor', 'middle');
    text.setAttribute('font-size', '12');
    text.setAttribute('fill', 'var(--muted)');
    text.textContent = label;
    svg.append(text);
  });

  for (const s of series) {
    const path = s.values
      .map((v, i) => `${i === 0 ? 'M' : 'L'}${x(i).toFixed(1)},${y(v).toFixed(1)}`)
      .join(' ');
    if (s.fill !== false) {
      const area = document.createElementNS(SVG_NS, 'path');
      area.setAttribute(
        'd',
        `${path} L${x(s.values.length - 1).toFixed(1)},${pad.top + plotH} L${x(0).toFixed(1)},${pad.top + plotH} Z`,
      );
      area.setAttribute('fill', s.color);
      area.setAttribute('opacity', '0.14');
      svg.append(area);
    }
    const line = document.createElementNS(SVG_NS, 'path');
    line.setAttribute('d', path);
    line.setAttribute('fill', 'none');
    line.setAttribute('stroke', s.color);
    line.setAttribute('stroke-width', '3');
    line.setAttribute('stroke-linecap', 'round');
    line.setAttribute('stroke-linejoin', 'round');
    svg.append(line);

    s.values.forEach((v, i) => {
      if (i !== s.values.length - 1) return;
      const dot = document.createElementNS(SVG_NS, 'circle');
      dot.setAttribute('cx', x(i));
      dot.setAttribute('cy', y(v));
      dot.setAttribute('r', '5');
      dot.setAttribute('fill', s.color);
      svg.append(dot);
    });
  }
  return svg;
}

export function chartLegend(series) {
  return h(
    'div',
    { class: 'chart-legend' },
    series.map((s) =>
      h('span', {}, h('i', { style: { background: s.color } }), s.label),
    ),
  );
}

export function barList(items, { color = 'var(--royal-600)', secondaryColor = 'var(--danger)' } = {}) {
  const max = Math.max(1, ...items.map((i) => i.total || i.value || 1));
  return h(
    'div',
    {},
    items.map((item) => {
      const total = item.total ?? item.value ?? 0;
      const good = item.present ?? 0;
      const bad = item.absent ?? 0;
      return h(
        'div',
        { class: 'bar-row' },
        h('span', { class: 'bar-label' }, item.label),
        h('span', { class: 'bar-value num', dir: 'ltr' }, `${i18n.fmtNumber(good)} / ${i18n.fmtNumber(total)}`),
        h(
          'div',
          { class: 'bar-track' },
          h('div', {
            class: 'bar-fill',
            style: { width: `${Math.min(100, (good / max) * 100)}%`, background: color },
          }),
          h('div', {
            class: 'bar-fill',
            style: { width: `${Math.min(100, (bad / max) * 100)}%`, background: secondaryColor, opacity: 0.75 },
          }),
        ),
      );
    }),
  );
}

// A column marked `sticky: true` stays pinned to the reading edge while the
// table scrolls sideways, so a wide sheet never loses the row's name. The
// offsets depend on how wide the pinned columns actually render, so they are
// measured once the table is in the page.
/** An employee code stays in one piece instead of breaking at its dash. */
export function whole(value) {
  return typeof value === 'string' && /^[A-Za-z]+-\d+$/.test(value) ? h('span', { class: 'nowrap' }, value) : value;
}

/** The page and the search of each list, kept while the site is open, so saving
    a row or coming back from a detail lands where the person was. */
const listPlaces = new Map();

export function table({ columns, rows, empty, rowKey, footer, search, onRowClick, pageSize = 20 }) {
  if (!rows?.length) {
    return empty || emptyState(t('common.noData'), '');
  }
  const stickyColumns = columns.map((c, i) => (c.sticky ? i : -1)).filter((i) => i >= 0);
  const cellClass = (c, extra = '') =>
    `${c.align === 'end' ? 'num' : ''} ${extra} ${c.sticky ? 'sticky-col' : ''}`.trim();
  // dataset keys are property names: `sticky` renders as data-sticky.
  const stickyAttr = (c, i) => (c.sticky ? { sticky: String(i) } : undefined);
  const rowEls = rows.map((row, index) =>
    h(
      'tr',
      {
        dataset: rowKey ? { key: rowKey(row) } : undefined,
        class: onRowClick ? 'row-click' : undefined,
        onclick: onRowClick ? () => onRowClick(row, index) : undefined,
      },
      columns.map((c, i) =>
        h(
          'td',
          { class: cellClass(c, c.strong ? 'strong' : ''), dataset: stickyAttr(c, i) },
          whole(c.render ? c.render(row, index) : row[c.key] ?? '—'),
        ),
      ),
    ),
  );
  const tableEl = h(
    'table',
    { class: 'table' },
    h(
      'thead',
      {},
      h(
        'tr',
        {},
        columns.map((c, i) => h('th', { class: cellClass(c), dataset: stickyAttr(c, i) }, c.label)),
      ),
    ),
    h(
      'tbody',
      {},
      rowEls,
    ),
  );
  if (footer?.length) {
    tableEl.appendChild(
      h(
        'tfoot',
        {},
        h(
          'tr',
          {},
          columns.map((c, i) =>
            h(
              'td',
              { class: cellClass(c, c.strong ? 'strong' : ''), dataset: stickyAttr(c, i) },
              footer[i] ?? '',
            ),
          ),
        ),
      ),
    );
  }
  const wrap = h('div', { class: 'table-wrap' }, tableEl);
  if (stickyColumns.length) {
    const pin = () => {
      if (!tableEl.isConnected) return;
      const headers = tableEl.querySelectorAll('thead th');
      let offset = 0;
      for (const index of stickyColumns) {
        const width = headers[index]?.getBoundingClientRect().width || 0;
        const edge = index === stickyColumns[stickyColumns.length - 1];
        tableEl.querySelectorAll(`[data-sticky="${index}"]`).forEach((cell) => {
          cell.style.insetInlineStart = `${offset}px`;
          cell.classList.toggle('sticky-edge', edge);
        });
        offset += width;
      }
    };
    // The table is measured after the router puts it on the page; a second pass
    // covers fonts and a late layout, and a resize re-measures the widths.
    requestAnimationFrame(pin);
    setTimeout(pin, 120);
    window.addEventListener('resize', pin, { passive: true });
  }
  const paged = pageSize > 0 && rowEls.length > pageSize;
  if (!search && !paged) return wrap;

  // A long list shows one page of rows. Every row stays in the table, so the
  // search looks through all of them and a printed list is complete.
  const pager = h('div', { class: 'no-print' });
  const placeKey = `${location.hash}|${columns.map((c) => c.label).join('|')}`;
  const place = listPlaces.get(placeKey) || { page: 1, needle: '' };
  listPlaces.set(placeKey, place);
  let { page } = place;
  function paint() {
    const matching = rowEls.filter((row) => !row.hidden);
    const pages = paged ? Math.max(1, Math.ceil(matching.length / pageSize)) : 1;
    page = Math.min(page, pages);
    place.page = page;
    matching.forEach((row, i) => row.classList.toggle('page-off', paged && Math.floor(i / pageSize) + 1 !== page));
    clear(pager);
    if (pages > 1) {
      pager.append(
        pagination({
          page,
          pageSize,
          total: matching.length,
          onChange: (next) => {
            page = next;
            paint();
            wrap.scrollIntoView({ block: 'nearest' });
          },
        }),
      );
    }
  }
  if (!search) {
    paint();
    return h('div', { class: 'table-block' }, wrap, pager);
  }

  // A name filter for the list already on the page: type part of a name and the
  // rows that do not carry it step out of the way. No submit button, no reload.
  const noMatch = h('div', { class: 'filter-empty muted', hidden: true }, t('common.noMatches'));
  const filterInput = h('input', {
    class: 'filter-input',
    type: 'search',
    placeholder: typeof search === 'string' ? search : t('common.searchByName'),
    'aria-label': typeof search === 'string' ? search : t('common.searchByName'),
    value: place.needle,
    oninput: (event) => {
      place.needle = event.target.value;
      page = 1;
      filterRows();
    },
  });
  function filterRows() {
    const needle = place.needle.trim().toLowerCase();
    let shown = 0;
    for (const row of rowEls) {
      const hit = !needle || row.textContent.toLowerCase().includes(needle);
      row.hidden = !hit;
      if (hit) shown += 1;
    }
    noMatch.hidden = shown > 0;
    paint();
  }
  filterRows();
  const bar = h(
    'div',
    { class: 'filter-bar no-print' },
    icon('search', { size: 15 }),
    filterInput,
  );
  return h('div', { class: 'table-block' }, bar, wrap, noMatch, pager);
}

export function pagination({ page, pageSize, total, onChange }) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const btn = (label, target, disabled, active) =>
    h(
      'button',
      {
        class: `page-btn${active ? ' active' : ''}`,
        disabled,
        onclick: () => target !== page && onChange(target),
      },
      label,
    );
  const windowStart = Math.max(1, Math.min(page - 2, pages - 4));
  const windowPages = [];
  for (let p = windowStart; p <= Math.min(pages, windowStart + 4); p += 1) windowPages.push(p);

  return h(
    'div',
    { class: 'pagination' },
    h(
      'span',
      {},
      `${t('common.showing')} ${i18n.fmtNumber(Math.min(total, (page - 1) * pageSize + 1))}–${i18n.fmtNumber(
        Math.min(total, page * pageSize),
      )} ${t('common.of')} ${i18n.fmtNumber(total)}`,
    ),
    h('div', { class: 'spacer' }),
    btn(t('common.prev'), Math.max(1, page - 1), page <= 1),
    windowPages.map((p) => btn(String(p), p, false, p === page)),
    btn(t('common.next'), Math.min(pages, page + 1), page >= pages),
  );
}

/**
 * Several parts of one long page, one at a time.
 *
 * All parts stay in the page, so nothing typed in one is lost by looking at
 * another. The chosen part is remembered for this visit: saving refreshes the
 * screen, and the person should land where he was.
 */
export function tabbed({ key, tabs }) {
  const usable = tabs.filter((tab) => tab && [tab.body].flat(3).some(Boolean));
  const storeKey = `hrm.tab.${key}`;
  let current = null;
  try {
    current = sessionStorage.getItem(storeKey);
  } catch {
    /* private mode: always the first part */
  }
  if (!usable.some((tab) => tab.id === current)) current = usable[0]?.id;
  const buttons = [];
  const panes = [];
  const show = (id) => {
    usable.forEach((tab, i) => {
      const on = tab.id === id;
      buttons[i].classList.toggle('active', on);
      buttons[i].setAttribute('aria-selected', String(on));
      buttons[i].tabIndex = on ? 0 : -1;
      panes[i].hidden = !on;
      if (on) requestAnimationFrame(() => buttons[i].scrollIntoView({ block: 'nearest', inline: 'nearest' }));
    });
    try {
      sessionStorage.setItem(storeKey, id);
    } catch {
      /* private mode */
    }
  };
  usable.forEach((tab, i) => {
    buttons.push(
      h(
        'button',
        {
          class: 'tab',
          type: 'button',
          role: 'tab',
          onclick: () => show(tab.id),
          onkeydown: (event) => {
            const step = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
            if (!step) return;
            const forward = document.documentElement.dir === 'rtl' ? -step : step;
            const next = (i + forward + usable.length) % usable.length;
            show(usable[next].id);
            buttons[next].focus();
          },
        },
        tab.label,
      ),
    );
    panes.push(h('div', { class: 'tab-pane', role: 'tabpanel' }, tab.body));
  });
  show(current);
  return h('div', {}, h('div', { class: 'tabs no-print', role: 'tablist' }, buttons), panes);
}

/**
 * On a phone a row of filters stands between the person and the list. The first
 * control (the search) stays, the rest open with one tap.
 */
export function foldFilters(toolbar, key) {
  const storeKey = `hrm.filters.${key}`;
  const paint = () => {
    const open = sessionStorage.getItem(storeKey) === '1';
    toolbar.classList.toggle('open', open);
    button.setAttribute('aria-expanded', String(open));
  };
  const button = h(
    'button',
    {
      class: 'btn ghost filter-toggle',
      type: 'button',
      onclick: () => {
        sessionStorage.setItem(storeKey, sessionStorage.getItem(storeKey) === '1' ? '0' : '1');
        paint();
      },
    },
    icon('filter'),
    t('common.filter'),
  );
  toolbar.classList.add('foldable');
  toolbar.firstElementChild?.after(button);
  paint();
  return toolbar;
}

export function emptyState(title, text, iconName = 'inbox') {
  return h(
    'div',
    { class: 'empty' },
    h('div', { class: 'icon' }, icon(iconName, { size: 24 })),
    h('h4', {}, title),
    text ? h('p', {}, text) : null,
  );
}

export function field(label, control, hint) {
  return h('div', { class: 'field' }, h('label', {}, label), control, hint ? h('div', { class: 'hint' }, hint) : null);
}

// Anything else a screen passes (a handler, a width, a keyboard hint) reaches
// the field. Dropping it silently left date filters that did nothing.
export function input({ type = 'text', value = '', placeholder = '', name, required, min, max, step, disabled, ...rest }) {
  return h('input', {
    ...rest,
    class: 'input',
    type,
    value,
    placeholder,
    name,
    required,
    min,
    max,
    step,
    disabled,
  });
}

export function textarea({ value = '', placeholder = '', name, rows = 3 }) {
  return h('textarea', { class: 'textarea', name, placeholder, rows }, value);
}

// On a computer the list that opens under every <select> is our own: see select-list.js.
listsUnderFields();

export function select({ options, value, name, onChange, disabled, ...rest }) {
  const el = h(
    'select',
    // As in input(): the month pickers of the advance and the bonuses passed
    // their handler here, it was dropped, and every save went to this month.
    { ...rest, class: 'select', name, disabled },
    options.map((opt) =>
      h('option', { value: opt.value, selected: String(opt.value) === String(value) }, opt.label),
    ),
  );
  if (onChange) el.addEventListener('change', () => onChange(el.value));
  return el;
}

/* --------------------------- employee search ---------------------------- */

/**
 * A searchable employee picker: a search box over the same dropdown.
 *
 * The owner asked for name-or-code search everywhere a screen makes you pick a
 * person. One component, so every screen searches the same way: typing narrows
 * the dropdown to the people whose code or name contains what was typed, and
 * the chosen id stays a plain value the caller reads with `.value()`.
 */
export function employeePicker({ options, placeholder, searchPlaceholder, value, onChange }) {
  const all = options.slice();
  const box = select({ options: all, value, onChange });
  const search = input({ placeholder: searchPlaceholder || 'ابحث بالاسم أو الكود' });
  const repaint = () => {
    const query = search.value.trim().toLowerCase();
    const kept = query
      ? all.filter((opt) => String(opt.label).toLowerCase().includes(query))
      : all;
    const current = box.value;
    box.replaceChildren(...kept.map((opt) => h('option', { value: opt.value }, opt.label)));
    if (kept.some((opt) => String(opt.value) === String(current))) box.value = current;
    else if (kept.length) box.value = kept[0].value;
  };
  search.addEventListener('input', repaint);
  const wrap = h('div', { class: 'grid', style: { gap: '6px' } }, search, box);
  return {
    wrap,
    search,
    select: box,
    value: () => box.value,
  };
}

/* -------------------------------- modal --------------------------------- */

export function modal({ title, sub, content, footer, wide = false, onClose }) {
  const root = document.getElementById('modal-root');
  const backdrop = h('div', { class: 'modal-backdrop' });
  const panel = h(
    'div',
    { class: `modal${wide ? ' wide' : ''}`, role: 'dialog', 'aria-modal': 'true', 'aria-label': typeof title === 'string' ? title : undefined, tabindex: '-1' },
    h('div', { class: 'modal-head' }, h('div', {}, h('h3', {}, title), sub ? h('div', { class: 'sub' }, sub) : null)),
    h('div', { class: 'modal-body' }, content),
    footer ? h('div', { class: 'modal-foot' }, footer) : null,
  );
  backdrop.append(panel);
  backdrop.addEventListener('click', (event) => {
    if (event.target === backdrop) close();
  });
  const onKey = (event) => {
    if (event.key === 'Escape') close();
  };
  document.addEventListener('keydown', onKey);
  const cameFrom = document.activeElement;
  root.append(backdrop);
  panel.focus({ preventScroll: true });

  function close() {
    if (backdrop.classList.contains('closing')) return;
    document.removeEventListener('keydown', onKey);
    backdrop.classList.add('closing');
    setTimeout(() => backdrop.remove(), 190);
    if (cameFrom?.isConnected) cameFrom.focus?.({ preventScroll: true });
    onClose?.();
  }
  return { close, panel };
}

export function confirmDialog({ title, text, confirmLabel, cancelLabel, danger = false }) {
  return new Promise((resolve) => {
    let settled = false;
    const dialog = modal({
      title,
      content: h('p', { class: 'muted' }, text),
      footer: [
        h(
          'button',
          {
            class: 'btn ghost',
            onclick: () => {
              settled = true;
              dialog.close();
              resolve(false);
            },
          },
          cancelLabel || t('common.cancel'),
        ),
        h(
          'button',
          {
            class: `btn ${danger ? 'danger' : 'primary'}`,
            onclick: () => {
              settled = true;
              dialog.close();
              resolve(true);
            },
          },
          confirmLabel || t('common.confirm'),
        ),
      ],
      onClose: () => {
        if (!settled) resolve(false);
      },
    });
  });
}

/* -------------------------------- toasts -------------------------------- */

/**
 * Saves a downloaded file on the person's device. Used for the payslip PDFs and
 * the bank file, so every download behaves the same way.
 */
export function saveBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename || 'download';
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

export function toast(message, type = 'info', timeout = 3600) {
  const root = document.getElementById('toast-root');
  const el = h(
    'div',
    { class: `toast ${type}` },
    h('span', { class: 'ico' }, icon(type === 'error' ? 'alert' : type === 'success' ? 'check' : 'bell', { size: 16 })),
    h('span', {}, message),
    h('span', { class: 'life', style: { animationDuration: `${timeout}ms` } }),
  );
  root.append(el);
  setTimeout(() => {
    el.classList.add('leaving');
    setTimeout(() => el.remove(), 260);
  }, timeout);
}

export function skeletonList(rows = 4) {
  return h(
    'div',
    { style: { padding: '18px', display: 'grid', gap: '12px' } },
    Array.from({ length: rows }, (_, i) =>
      h('div', { class: 'skeleton', style: { width: `${100 - i * 7}%`, height: '16px' } }),
    ),
  );
}

export { i18n };
