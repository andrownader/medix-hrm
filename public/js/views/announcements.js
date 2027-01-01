import { api } from '../api.js';
import i18n from '../i18n.js';
import { h, card, pageHead, table, toast, field, textarea, select, emptyState, modal } from '../ui.js';

const t = (key, fallback) => i18n.t(key, fallback);

/**
 * A message to one department, or to everybody.
 *
 * In-app only: it arrives in the notification bell of every person in the
 * audience. Email and WhatsApp stay off until the owner gives us an account for
 * them, so there is no channel picker here.
 */
export async function renderAnnouncements(ctx) {
  const data = await api.get('/api/announcements');
  const departments = data.departments || [];

  const messageInput = textarea({
    placeholder: t('ann.messagePlaceholder', 'اكتب الرسالة اللي عايز تبلغها…'),
    rows: 5,
  });
  const audience = select({
    options: [
      { value: '', label: t('ann.allDepartments', 'كل الأقسام') },
      ...departments.map((row) => ({ value: String(row.id), label: i18n.pick(row, 'name') })),
    ],
    value: '',
  });
  const sendButton = h(
    'button',
    { class: 'btn primary', type: 'button' },
    t('ann.send', 'إرسال الإشعار'),
  );
  const result = h('div', { class: 'hint', style: { marginBlockStart: '10px' } });

  sendButton.addEventListener('click', async () => {
    const message = messageInput.value.trim();
    if (!message) {
      toast(t('ann.needMessage', 'اكتب الرسالة الأول'), 'error');
      return;
    }
    const picked = audience.value ? Number(audience.value) : null;
    const label = picked ? i18n.pick(departments.find((row) => row.id === picked), 'name') : t('ann.allDepartments', 'كل الأقسام');
    const ok = await new Promise((resolve) => {
      const dialog = modal({
        title: t('ann.confirmTitle', 'تأكيد الإرسال'),
        content: h(
          'div',
          {},
          h('p', { class: 'muted' }, `${t('ann.confirmTo', 'الرسالة هتوصل لـ')}: ${label}`),
          h('p', { style: { whiteSpace: 'pre-wrap' } }, message),
        ),
        footer: [
          // Answered before it closes: closing answers «no» by itself, and the first answer stands.
          h('button', { class: 'btn ghost', onclick: () => { resolve(false); dialog.close(); } }, t('common.cancel', 'إلغاء')),
          h('button', { class: 'btn primary', onclick: () => { resolve(true); dialog.close(); } }, t('ann.send', 'إرسال الإشعار')),
        ],
        onClose: () => resolve(false),
      });
    });
    if (!ok) return;
    sendButton.disabled = true;
    try {
      const sent = await api.post('/api/announcements', {
        message,
        department_id: picked,
      });
      toast(
        `${t('ann.sent', 'الإشعار اتبعت')} · ${i18n.fmtNumber(sent.recipients)} ${t('ann.people', 'موظف')}`,
        'success',
        5000,
      );
      messageInput.value = '';
      ctx.refresh();
    } catch (error) {
      toast(error.message || t('err.generic'), 'error', 6000);
    } finally {
      sendButton.disabled = false;
    }
  });

  const compose = card({
    title: t('ann.compose', 'إشعار جديد'),
    sub: t('ann.composeSub', 'يظهر في جرس الإشعارات لكل اللي في الجمهور المختار. داخلي فقط.'),
    body: h(
      'div',
      {},
      field(t('ann.message', 'الرسالة'), messageInput),
      h('div', { style: { marginBlockStart: '12px' } }, field(t('ann.audience', 'الجمهور'), audience)),
      h('div', { style: { marginBlockStart: '16px' } }, sendButton, result),
    ),
  });

  const log = card({
    title: t('ann.log', 'الإشعارات اللي اتبعتت'),
    flush: true,
    body: table({
      columns: [
        { label: t('ann.when', 'الوقت'), render: (row) => i18n.fmtDateTime(row.at) },
        { label: t('ann.sender', 'المرسل'), render: (row) => row.senderName || '—' },
        { label: t('ann.message', 'الرسالة'), render: (row) => row.message },
        { label: t('ann.audience', 'الجمهور'), render: (row) => row.audienceAr },
        { label: t('ann.reached', 'وصلت لـ'), align: 'end', render: (row) => i18n.fmtNumber(row.recipients) },
      ],
      rows: data.items || [],
      empty: emptyState(t('ann.noLog', 'مفيش إشعارات اتبعتت لسه'), ''),
    }),
  });

  return h(
    'div',
    {},
    pageHead({
      title: t('ann.title', 'إشعار للأقسام'),
      sub: t('ann.sub', 'رسالة لكل الأقسام أو لقسم واحد، في جرس الإشعارات.'),
    }),
    compose,
    h('div', { style: { marginBlockStart: '16px' } }, log),
  );
}
