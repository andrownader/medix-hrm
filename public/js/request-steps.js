/**
 * The road of a request: who signs it, who approved or refused, when and why, whose
 * turn it is now, and what has not started. One drawing for leave, permits, attendance
 * and loans; the server answers it at /api/approvals/:id and /api/approvals/:id/steps.
 */
import { api } from './api.js';
import i18n from './i18n.js';
import { emptyState, field, h, modal, statusBadge, textarea, toneBadge } from './ui.js';

const t = (key) => i18n.t(key);
const names = (people) => (people || []).map((person) => i18n.pick(person, 'name')).filter(Boolean).join(` ${t('road.or')} `);

/** The seat a step belongs to: «المدير المباشر · شفت A». */
export function seatText(step) {
  const seat = t(`seat.${step.approverRole}`);
  return step.shift ? `${seat} · ${i18n.pick(step.shift, 'name')}` : seat;
}

/** Whoever answers a step today; the system manager when nobody else does, with why. */
function answersText(step) {
  const who = names(step.people);
  if (!step.waitsOnSystem) return who;
  const system = who && who !== t('seat.super_admin') ? `${t('seat.super_admin')} (${who})` : t('seat.super_admin');
  return `${system} — ${t(step.why === 'away' ? 'road.away' : 'road.nobody')}`;
}

/** One line for a list: whose turn it is. */
export function turnText(step) {
  if (!step) return '';
  const who = step.waitsOnSystem ? t('seat.super_admin') : names(step.people);
  return `${t('road.turn')}: ${seatText(step)}${who && who !== t(`seat.${step.approverRole}`) ? ` (${who})` : ''}`;
}

const TONE = { approved: 'green', rejected: 'red', now: 'blue', later: 'gray', skipped: 'gray', dropped: 'gray' };

/** Who signed, in whose place, and when. */
function signedText(step) {
  const who = step.decidedBy ? i18n.pick(step.decidedBy, 'name') : '';
  const at = step.decidedAt ? i18n.fmtDateTime(step.decidedAt) : '';
  if (!step.standIn) return [who, at].filter(Boolean).join(' · ');
  const verb = t(step.status === 'approved' ? 'road.approvedFor' : 'road.refusedFor');
  const absent = step.inPlaceOf ? i18n.pick(step.inPlaceOf, 'name') : seatText(step);
  return [`${t('seat.super_admin')}${who ? ` (${who})` : ''} ${verb} ${absent}`, at].filter(Boolean).join(' · ');
}

const lines = {
  approved: (step) => signedText(step),
  rejected: (step) => signedText(step),
  skipped: (step) => (step.decidedBy ? signedText(step) : ''),
  now: (step) => answersText(step),
  later: (step) => answersText(step),
  dropped: () => '',
};

/** The list of steps, first to last. `corrections` are what HR put right afterwards. */
export function requestSteps(steps, { corrections = [] } = {}) {
  return h(
    'ol',
    { class: 'timeline road' },
    (steps || []).map((step) => {
      const line = lines[step.state]?.(step);
      return h(
        'li',
        { class: `timeline-item is-${step.state}`, 'aria-current': step.state === 'now' ? 'step' : null },
        h('div', { class: 't' }, h('span', {}, seatText(step)), toneBadge(t(`road.${step.state}`), TONE[step.state])),
        line ? h('div', { class: 'd' }, line) : null,
        step.comment ? h('div', { class: 'why' }, step.comment) : null,
      );
    }),
    corrections.map((row) =>
      h(
        'li',
        { class: 'timeline-item is-fixed' },
        h('div', { class: 't' }, h('span', {}, t('road.corrected')), row.status ? toneBadge(t(`status.${row.status}`), 'gray') : null),
        h('div', { class: 'd' }, [i18n.pick(row.by || {}, 'name'), i18n.fmtDateTime(row.at)].filter(Boolean).join(' · ')),
        row.reason ? h('div', { class: 'why' }, row.reason) : null,
      ),
    ),
  );
}

/** Opens the road of a request over the page it is on. */
export async function openSteps(approvalId) {
  const body = h('div', { 'aria-live': 'polite' }, h('div', { class: 'muted' }, t('common.loading')));
  const dialog = modal({
    title: t('road.title'),
    content: body,
    footer: [h('button', { class: 'btn ghost', onclick: () => dialog.close() }, t('common.close'))],
  });
  const load = async () => {
    try {
      const request = await api.get(`/api/approvals/${approvalId}/steps`);
      body.replaceChildren(
        h('div', { class: 'road-title' }, i18n.pick(request, 'title')),
        h('div', { class: 'hint' }, `${t('road.sentAt')} ${i18n.fmtDateTime(request.createdAt)}`),
        requestSteps(request.steps, request),
      );
    } catch (error) {
      body.replaceChildren(
        emptyState(t('road.failed'), error.message, 'alert'),
        h('div', { class: 'btn-row', style: { justifyContent: 'center' } }, h('button', { class: 'btn ghost sm', onclick: load }, t('road.again'))),
      );
    }
  };
  await load();
}

/**
 * One request of the reader's own, as a row that needs no scrolling on a phone:
 * what it is, its details, where it stands, and what he can do with it.
 */
export function ownRequest({ title, details = [], status, turn, approvalId, actions = [] }) {
  return h(
    'div',
    { class: 'approval-item own-request' },
    h(
      'div',
      { class: 'body' },
      h('div', { class: 'title' }, title, statusBadge(status)),
      details.filter(Boolean).map((line) => h('div', { class: 'meta' }, line)),
      turn ? h('div', { class: 'meta turn' }, turnText(turn)) : null,
    ),
    h('div', { class: 'btn-row item-actions' }, stepsButton(approvalId), actions),
  );
}

/** The button that opens it, for a row of a list. Nothing when the row never had a request. */
export function stepsButton(approvalId) {
  return approvalId ? h('button', { class: 'btn sm ghost', type: 'button', onclick: () => openSteps(approvalId) }, t('road.follow')) : null;
}

/** Asks why a request is refused: the person who asked reads it. Answers the reason, or null. */
export function askRefusal(title) {
  return new Promise((resolve) => {
    const reason = textarea({ placeholder: t('road.refuseWhy') });
    const problem = h('div', { class: 'error-text', role: 'alert', hidden: true }, t('road.refuseNeeded'));
    let answer = null;
    const dialog = modal({
      title: t('appr.rejectConfirm'),
      sub: title,
      content: [field(t('common.reason'), reason, t('road.refuseHint')), problem],
      footer: [
        h('button', { class: 'btn ghost', onclick: () => dialog.close() }, t('common.cancel')),
        h(
          'button',
          {
            class: 'btn danger',
            onclick: () => {
              if (!reason.value.trim()) {
                problem.hidden = false;
                reason.focus();
                return;
              }
              answer = reason.value.trim();
              dialog.close();
            },
          },
          t('common.reject'),
        ),
      ],
      onClose: () => resolve(answer),
    });
    reason.focus();
  });
}
