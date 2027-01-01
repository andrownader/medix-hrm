/**
 * A field for photos that makes them small in the browser before anything is sent: a
 * phone's photo of several megabytes becomes a clear page of about 200 KB. Drawing it
 * again also drops what the phone hid in it, such as where it was taken.
 *
 *   const photos = photoField({ max: 3 });
 *   form.append(photos.el);
 *   await photos.ready();   // a photo may still be on its way to being small
 *   await api.post('/api/...', { ..., photos: photos.value() });
 */
import i18n from './i18n.js';
import { h, icon, toast } from './ui.js';

const t = (key) => i18n.t(key);
/** A page held in front of a phone is easy to read at this length. */
const LONGEST_SIDE = 1500;
/** A tall photo, such as a long screenshot, keeps this much across or its words are lost. */
const READABLE_WIDTH = 900;
const MOST_PIXELS = 8_000_000;
const WANTED_BYTES = 260 * 1024;
/** The server refuses a photo over 600 KB. */
const MOST_BYTES = 560 * 1024;
const LOWEST_QUALITY = 0.5;

/** The site lets a picture come from itself or from `data:`, and never from a `blob:` address. */
const load = (file) =>
  new Promise((resolve, reject) => {
    const refuse = () => reject(new Error(t('photo.notAPhoto')));
    const reader = new FileReader();
    reader.onerror = refuse;
    reader.onload = () => {
      const image = new Image();
      image.onload = () => resolve(image);
      image.onerror = refuse;
      image.src = reader.result;
    };
    reader.readAsDataURL(file);
  });

function firstScale(width, height) {
  const scale = Math.max(LONGEST_SIDE / Math.max(width, height), READABLE_WIDTH / Math.min(width, height));
  return Math.min(1, scale, Math.sqrt(MOST_PIXELS / (width * height)), 16000 / Math.max(width, height));
}

function draw(image, scale, quality) {
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
  canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
  const pen = canvas.getContext('2d');
  // What was see-through is paper, not black.
  pen.fillStyle = '#fff';
  pen.fillRect(0, 0, canvas.width, canvas.height);
  pen.imageSmoothingQuality = 'high';
  pen.drawImage(image, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL('image/jpeg', quality);
}

/** The photo as a small JPEG data URL: less quality first, and only then less size. */
export async function shrinkPhoto(file) {
  const image = await load(file);
  let scale = firstScale(image.naturalWidth, image.naturalHeight);
  let quality = 0.82;
  for (;;) {
    const data = draw(image, scale, quality);
    const bytes = data.length * 0.75;
    if (bytes <= WANTED_BYTES || (quality <= LOWEST_QUALITY && bytes <= MOST_BYTES)) return data;
    if (quality > LOWEST_QUALITY) quality = Math.max(LOWEST_QUALITY, quality - 0.12);
    else scale *= 0.88;
  }
}

export function photoField({ max = 3, label = t('photo.add'), hint = t('photo.hint') } = {}) {
  const photos = [];
  let working = Promise.resolve();
  const list = h('div', { class: 'photo-list' });
  const busy = h('div', { class: 'hint', role: 'status', hidden: true }, t('photo.working'));
  const picker = h('input', { type: 'file', accept: 'image/*', multiple: max > 1, hidden: true });
  const add = h('button', { class: 'btn ghost sm', type: 'button', onclick: () => picker.click() }, icon('plus', { size: 15 }), label);

  function paint() {
    list.replaceChildren(
      ...photos.map((data, index) =>
        h(
          'div',
          { class: 'photo-item' },
          h('img', { src: data, alt: `${t('photo.photo')} ${index + 1}` }),
          h('button', { class: 'icon-btn', type: 'button', 'aria-label': t('photo.remove'), onclick: () => { photos.splice(index, 1); paint(); } }, icon('x', { size: 14 })),
        ),
      ),
    );
    add.hidden = photos.length >= max;
  }

  async function take(files) {
    add.disabled = true;
    busy.hidden = false;
    for (const file of files) {
      try {
        photos.push(await shrinkPhoto(file));
      } catch (error) {
        toast(error.message, 'error');
      }
    }
    add.disabled = false;
    busy.hidden = true;
    paint();
  }

  picker.addEventListener('change', () => {
    const files = [...picker.files];
    picker.value = '';
    if (files.length > max - photos.length) toast(`${t('photo.most')} ${max}`, 'info', 5000);
    working = take(files.slice(0, max - photos.length));
  });

  return { el: h('div', { class: 'photo-field' }, list, busy, add, picker, h('div', { class: 'hint' }, hint)), value: () => [...photos], ready: () => working };
}

/** The photos of a request already sent, as `photosOf` on the server answers them. */
export function photoStrip(photos = []) {
  if (!photos.length) return '';
  return h(
    'div',
    { class: 'photo-list' },
    photos.map((photo, index) =>
      photo.url
        ? h('a', { class: 'photo-item', href: photo.url, target: '_blank', rel: 'noopener' }, h('img', { src: photo.url, alt: `${t('photo.photo')} ${index + 1}`, loading: 'lazy' }))
        : h('span', { class: 'hint' }, `${t('photo.deleted')} ${i18n.fmtDate(photo.deletedAt)}`),
    ),
  );
}

/** The medical report of a leave: what was written for it, and its photos. */
export const reportView = (report) => h('div', { class: 'report-view' }, report.note ? h('p', {}, report.note) : null, photoStrip(report.photos));
