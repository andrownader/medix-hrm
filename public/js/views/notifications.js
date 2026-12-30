import { api } from '../api.js';
import i18n from '../i18n.js';
import { h, card, pageHead, emptyState, toast } from '../ui.js';

const t = (key, fallback) => i18n.t(key, fallback);

export async function renderNotifications(ctx) {
  const data = await api.notifications();

  return h(
    'div',
    {},
    pageHead({
      title: t('notif.title'),
      sub: `${i18n.fmtNumber(data.unread)} ${t('notif.unread')}`,
      actions: h(
        'button',
        {
          class: 'btn ghost sm',
          onclick: async () => {
            await api.readAll();
            toast(t('common.saved'), 'success');
            ctx.refresh();
          },
        },
        t('notif.markAll'),
      ),
    }),
    card({
      flush: true,
      body: data.items.length
        ? data.items.map((n) =>
            h(
              'div',
              { class: `notif${n.read_at ? '' : ' unread'}`, onclick: () => n.link && ctx.navigate(n.link) },
              h('div', { class: 'ico' }, '•'),
              h(
                'div',
                { class: 'body' },
                // The API returns title_ar / title_en. Reading titleAr here is
                // what made every card render as an empty box with a date.
                h('div', { class: 't' }, i18n.pick({ titleAr: n.title_ar, titleEn: n.title_en }, 'title')),
                n.body_ar || n.body_en
                  ? h('div', { class: 'd' }, i18n.pick({ bodyAr: n.body_ar, bodyEn: n.body_en }, 'body'))
                  : null,
                h('div', { class: 'when' }, i18n.fmtDateTime(`${n.created_at.replace(' ', 'T')}Z`)),
              ),
            ),
          )
        : emptyState(t('notif.empty'), '', 'bell'),
    }),
  );
}
