import i18n from './i18n.js';
import { h, icon } from './ui.js';

/**
 * «طباعة» for a sheet wider than a page: opens the server's own PDF in a new tab, so
 * the paper is the same from Chrome, Firefox and a phone. A plain link and not a
 * script, because a browser never takes a link for a pop-up.
 */
export function pdfLink(url, { label = i18n.t('pay.printPdf'), className = 'btn ghost sm' } = {}) {
  const address = new URL(url, location.origin);
  address.searchParams.set('open', '1');
  return h(
    'a',
    { class: className, href: address.pathname + address.search, target: '_blank', rel: 'noopener', title: i18n.t('pay.printPdfHint') },
    icon('printer', { size: 15 }),
    label,
  );
}
