/**
 * Notifications.
 *
 * Four rules the lab actually needs — an approval waiting, a missing punch, a month
 * ending without a run, a holiday whose date is not confirmed — and one pluggable channel underneath them.
 *
 * In-app is always on and needs nothing. Email and WhatsApp are written but
 * switched off until the owner gives us a sending account: nothing here sends to
 * a real person by itself, and a rule that fires while a channel is off leaves a
 * queued row instead of pretending it was delivered.
 */
import { all, get, getSetting, run } from '../db.js';
import { badRequest, forbidden } from '../http.js';
import { tellWaitingSigners } from '../services/approvals.js';
import { closedDays, remindExpectedHolidays } from '../services/holidays.js';
import { openDays } from '../services/open-days.js';
import { toDateString } from '../time.js';

/** Channels we can deliver on. In-app is the only one that needs no account. */
export const CHANNELS = ['in_app', 'email', 'whatsapp'];

export function channelConfig(db) {
  return {
    in_app: { enabled: true, configured: true, reason: null, reasonEn: null },
    email: {
      enabled: Boolean(getSetting(db, 'notify.email.enabled', false)),
      configured: Boolean(String(getSetting(db, 'notify.email.host', '')).trim()),
      reason: 'محتاج حساب إرسال: SMTP host و port و مستخدم وكلمة سر، وعنوان المرسل',
      reasonEn: 'Needs a sending account: SMTP host, port, user and password, and a sender address',
    },
    whatsapp: {
      enabled: Boolean(getSetting(db, 'notify.whatsapp.enabled', false)),
      configured: Boolean(String(getSetting(db, 'notify.whatsapp.token', '')).trim()),
      reason: 'محتاج رقم واتساب بزنس و access token من Meta (WhatsApp Cloud API) وقالب رسالة معتمد',
      reasonEn: 'Needs a WhatsApp Business number, a Meta access token (WhatsApp Cloud API) and an approved message template',
    },
  };
}

/**
 * A transport is a function that delivers one message. Tests swap in a recorder;
 * production uses the real one once a channel is configured. Nothing is delivered
 * when the channel is off.
 */
const transports = new Map();

export function registerTransport(channel, fn) {
  transports.set(channel, fn);
}

export function queueNotification(db, { companyId = 1, kind, titleAr, titleEn, bodyAr, bodyEn, link, userId, email, phone, channel = 'in_app', dedupeKey }) {
  if (!CHANNELS.includes(channel)) throw badRequest(`Unknown channel: ${channel}`);
  if (dedupeKey) {
    const existing = get(db, 'SELECT id FROM notification_outbox WHERE dedupe_key = ?', [dedupeKey]);
    if (existing) return { id: existing.id, skipped: true };
  }
  const config = channelConfig(db);
  const channelState = config[channel];
  const status = channel === 'in_app' ? 'sent' : channelState.enabled && channelState.configured ? 'queued' : 'blocked';
  const inserted = run(
    db,
    `INSERT INTO notification_outbox
       (company_id, kind, channel, user_id, email, phone, title_ar, title_en, body_ar, body_en, link, status, dedupe_key, sent_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      companyId, kind, channel, userId || null, email || null, phone || null,
      titleAr, titleEn || titleAr, bodyAr || null, bodyEn || null, link || null,
      status, dedupeKey || null, status === 'sent' ? new Date().toISOString() : null,
    ],
  );
  if (channel === 'in_app' && userId) {
    run(
      db,
      `INSERT INTO notifications (user_id, type, title_ar, title_en, body_ar, body_en, link)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [userId, kind, titleAr, titleEn || titleAr, bodyAr || null, bodyEn || null, link || null],
    );
  }
  return { id: inserted.lastInsertRowid, status };
}

/** Deliver everything queued on a channel that is switched on. */
export async function deliverQueued(db, channel = 'email') {
  const config = channelConfig(db);
  if (!config[channel]?.enabled || !config[channel]?.configured) {
    return { delivered: 0, reason: 'channel-off' };
  }
  const transport = transports.get(channel);
  if (!transport) return { delivered: 0, reason: 'no-transport' };
  const rows = all(db, "SELECT * FROM notification_outbox WHERE channel = ? AND status = 'queued' LIMIT 200", [channel]);
  let delivered = 0;
  for (const row of rows) {
    try {
      await transport({
        to: row.email || row.phone,
        subject: row.title_ar,
        body: `${row.title_ar}\n\n${row.body_ar || ''}`.trim(),
      });
      run(db, "UPDATE notification_outbox SET status = 'sent', sent_at = ? WHERE id = ?", [new Date().toISOString(), row.id]);
      delivered += 1;
    } catch (error) {
      run(db, "UPDATE notification_outbox SET status = 'failed', error = ? WHERE id = ?", [String(error.message || error).slice(0, 300), row.id]);
    }
  }
  return { delivered };
}

function todayInCairo() {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Cairo', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(new Date());
}

function daysInMonth(year, month) {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/**
 * The four rules. Each returns how many messages it queued, and each is safe to
 * run again: the dedupe key stops the same message being written twice.
 */
export async function runNotificationRules(db, { now = new Date() } = {}) {
  const today = todayInCairo();
  const results = { approvalWaiting: 0, missingPunch: 0, monthEnd: 0, expectedHolidays: 0 };

  // 1. An approval waiting on someone. Whoever must sign was told when it reached
  // him; this tells the ones it reached since, because a manager went on leave or
  // came back, or a seat changed hands.
  results.approvalWaiting = tellWaitingSigners(db);

  // 2. A punch missing from yesterday: in without out, or the other way round. Asked
  // about an hour after his shift ended, so nobody is told while he is still leaving.
  const yesterday = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Cairo', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(new Date(now.getTime() - 86400000));
  const gaps = openDays(db, { from: yesterday, to: yesterday, now: new Date(now.getTime() - 3600000) });
  const closed = closedDays(db, yesterday, yesterday);
  for (const gap of gaps) {
    const account = get(db, 'SELECT u.id, e.religion FROM users u JOIN employees e ON e.id = u.employee_id WHERE u.employee_id = ? AND u.is_active = 1', [gap.employeeId]);
    if (!account) continue;
    // A holiday left open is still paid as one he did not work: it is his work on it that waits.
    const holiday = closed(account.religion, gap.date);
    const queued = queueNotification(db, {
      kind: 'missing_punch',
      titleAr: gap.missing === 'out' ? 'ناقص انصراف أمس' : 'ناقص حضور أمس',
      titleEn: gap.missing === 'out' ? 'Yesterday has no check-out' : 'Yesterday has no check-in',
      bodyAr: `يوم ${gap.date}: ${gap.missing === 'out' ? 'فيه حضور من غير انصراف' : 'فيه انصراف من غير حضور'}. ${holiday ? 'شغلك في العطلة دي' : 'اليوم ده'} مش محسوب في مرتبك لحد ما يكتمل. كلّم الموارد البشرية تكتب الوقت الناقص.`,
      bodyEn: `${gap.date}: ${gap.missing === 'out' ? 'a check-in with no check-out' : 'a check-out with no check-in'}. ${holiday ? 'Your work on that holiday' : 'The day'} is not paid until it is completed. Ask HR to write the missing time.`,
      link: '#/attendance/me',
      userId: account.id,
      channel: 'in_app',
      dedupeKey: `missing:${gap.recordId}:${today}`,
    });
    if (!queued.skipped) results.missingPunch += 1;
  }

  // 3. The month is ending and the run is not prepared.
  const parts = today.split('-').map(Number);
  const year = parts[0];
  const month = parts[1];
  const day = parts[2];
  const remaining = daysInMonth(year, month) - day;
  if (remaining <= 3) {
    const payrollUsers = all(
      db,
      `SELECT u.id FROM users u JOIN roles r ON r.id = u.role_id
       WHERE r.key IN ('super_admin', 'finance_manager') AND u.is_active = 1`,
    );
    const runRow = get(db, 'SELECT id, status FROM payroll_runs WHERE period_year = ? AND period_month = ?', [year, month]);
    const state = runRow ? `الكشف ${runRow.status === 'draft' ? 'لسه مسودة' : 'معتمد'}` : 'مفيش كشف متجهّز للشهر';
    for (const user of payrollUsers) {
      const queued = queueNotification(db, {
        kind: 'month_end',
        titleAr: `آخر الشهر فاضل ${remaining} يوم — ${state}`,
        titleEn: `Month end in ${remaining} days`,
        bodyAr: `شهر ${month}/${year}: ${state}. راجع البصمات الناقصة والخصومات قبل الاعتماد.`,
        link: '#/payroll',
        userId: user.id,
        channel: 'in_app',
        dedupeKey: `monthend:${year}-${month}:${user.id}:${today}`,
      });
      if (!queued.skipped) results.monthEnd += 1;
    }
  }

  // 4. An expected holiday is two weeks away and nobody confirmed its date.
  results.expectedHolidays = remindExpectedHolidays(db, toDateString(now));

  return results;
}

export function registerNotificationRoutes(router) {
  router.get('/api/notification-channels', (ctx) => {
    if (!['super_admin', 'hr_manager', 'finance_manager'].includes(ctx.user.role)) throw forbidden();
    return {
      channels: channelConfig(ctx.db),
      rules: {
        approvalWaiting: Boolean(getSetting(ctx.db, 'notify.rule.approval_waiting', true)),
        missingPunch: Boolean(getSetting(ctx.db, 'notify.rule.missing_punch', true)),
        monthEnd: Boolean(getSetting(ctx.db, 'notify.rule.month_end', true)),
      },
    };
  });

  router.get('/api/notification-outbox', (ctx) => {
    if (ctx.user.role !== 'super_admin') throw forbidden();
    const items = all(
      ctx.db,
      `SELECT id, kind, channel, status, email, phone, title_ar, created_at, sent_at, error
       FROM notification_outbox ORDER BY id DESC LIMIT 100`,
    ).map((row) => ({
      id: row.id,
      kind: row.kind,
      channel: row.channel,
      status: row.status,
      to: row.email || row.phone || null,
      titleAr: row.title_ar,
      createdAt: row.created_at,
      sentAt: row.sent_at,
      error: row.error,
    }));
    return { items, count: items.length };
  });

  /** Run the rules now. The scheduler calls the same function on a timer. */
  router.post('/api/notifications/run-rules', async (ctx) => {
    if (ctx.user.role !== 'super_admin') throw forbidden('تشغيل قواعد الإشعارات لصاحب العمل');
    const results = await runNotificationRules(ctx.db);
    return { ok: true, ...results };
  });

  /** Try to deliver what is queued. Does nothing while a channel is off. */
  router.post('/api/notifications/deliver', async (ctx) => {
    if (ctx.user.role !== 'super_admin') throw forbidden();
    const email = await deliverQueued(ctx.db, 'email');
    const whatsapp = await deliverQueued(ctx.db, 'whatsapp');
    return { ok: true, email, whatsapp };
  });
}
