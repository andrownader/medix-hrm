import { api } from '../api.js';
import i18n from '../i18n.js';
import { holdButton } from '../feedback.js';
import {
  h,
  card,
  pageHead,
  table,
  statusBadge,
  emptyState,
  field,
  input,
  select,
  textarea,
  modal,
  toast,
  pagination,
  icon,
  clear,
  foldFilters,
  employeePicker,
} from '../ui.js';
import { can } from '../app.js';
import { stepsButton } from '../request-steps.js';

const t = (key, fallback) => i18n.t(key, fallback);

/* ------------------------- geolocation helper ---------------------------- */

function getPosition() {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) return reject(new Error('unsupported'));
    navigator.geolocation.getCurrentPosition(
      (position) => resolve(position),
      (error) => reject(error),
      { enableHighAccuracy: true, timeout: 8000, maximumAge: 30000 },
    );
  });
}

/* ----------------------------- punch panel -------------------------------- */

const minutesOf = (hm) => {
  const [hours, minutes] = String(hm || '0:0').split(':').map(Number);
  return hours * 60 + minutes;
};

/** Where the shift and this minute sit on a line that starts an hour before it. */
function shiftPlace(from, to, now) {
  const length = to > from ? to - from : to + 1440 - from;
  const span = length + 120;
  // Before the shift counts as before it, not as the end of the last one.
  let since = now - from;
  if (since < -720) since += 1440;
  const at = Math.min(100, Math.max(0, ((since + 60) / span) * 100));
  return { start: (60 / span) * 100, width: (length / span) * 100, now: at };
}

/**
 * Checking in and out. Used on "my attendance" and on the employee's home, so
 * both ask for the location and answer in the same words.
 */
export function punchPanel(ctx, data) {
  const record = data.record;
  const enforcement = (data.geofence && data.geofence.enforcement) || 'flag';
  const canIn = data.canCheckIn;
  const canOut = data.canCheckOut;
  let punchCard;

  const clock = h('div', { class: 'punch-clock num', id: 'punch-clock' }, '--:--:--');
  const clockFormatter = new Intl.DateTimeFormat(i18n.lang === 'ar' ? 'ar-EG-u-nu-latn' : 'en-GB', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
  clock.textContent = clockFormatter.format(new Date());
  let clockRendered = false;
  const tick = () => {
    // The first tick runs before this view is mounted; only stop the interval
    // once the clock has been shown and the view has since been replaced.
    if (!clock.isConnected) {
      if (clockRendered) clearInterval(timer);
      return;
    }
    clockRendered = true;
    clock.textContent = clockFormatter.format(new Date());
  };
  const timer = setInterval(tick, 1000);
  tick();

  const geoNote = h('div', { class: 'punch-note', id: 'geo-note' }, `${t('att.branch')}: ${i18n.pick(data.employee, 'branch')} · ${t('att.insideGeofence')} (${i18n.fmtNumber(data.geofence.radiusMeters)} م)`);

  // A second shift on the same day is a real check-in, not a duplicate tap: the
  // server answers "which shift?" and the person picks one.
  function askShift(shifts, onPick) {
    const wrap = h(
      'div',
      { class: 'card card-pad', style: { marginBlockStart: '12px' } },
      h('div', { class: 'hint' }, t('att.pickShift', 'عندك سجل النهاردة بالفعل — اختار الشفت اللي بتبدأه')),
      h(
        'div',
        { class: 'toolbar', style: { marginBlockStart: '8px' } },
        ...shifts.map((shift) =>
          h(
            'button',
            {
              class: 'btn',
              type: 'button',
              onclick: () => {
                wrap.remove();
                onPick(shift.id);
              },
            },
            `${i18n.pick(shift, 'name')} (${shift.code})`,
          ),
        ),
      ),
    );
    punchCard.after(wrap);
  }

  async function punch(kind, shiftId, button) {
    // The phone is asked where it is first, which can take seconds: the button
    // is held from the tap, not from the request.
    const release = holdButton(button);
    let payload = shiftId ? { method: 'web', shift_id: shiftId } : { method: 'web' };
    try {
      const position = await getPosition();
      payload = {
        method: 'gps',
        latitude: position.coords.latitude,
        longitude: position.coords.longitude,
        accuracy: position.coords.accuracy,
        ...(shiftId ? { shift_id: shiftId } : {}),
      };
      // What the browser gives us is the accuracy of the fix, not the distance to
      // the branch. The distance comes back from the server, which is the only
      // side that knows where the branch is.
      geoNote.textContent = `${t('att.accuracy')}: ${i18n.fmtNumber(Math.round(position.coords.accuracy))} م`;
    } catch {
      geoNote.textContent =
        enforcement === 'block' ? t('att.locationRequired') : t('att.locationDenied');
    }
    try {
      const result = kind === 'in' ? await api.checkIn(payload) : await api.checkOut(payload);
      // The distance the server measured, once it accepted the punch. Until then
      // the screen says nothing about how far away the person was.
      const measured = result && result.record ? result.record.distanceMeters : null;
      if (measured != null) {
        geoNote.textContent = `${t('att.distance')}: ${i18n.fmtNumber(Math.round(measured))} م`;
      }
      if (result.approval && result.approval.status === 'pending') {
        toast(`${t(kind === 'in' ? 'att.checkedInAt' : 'att.checkedOutAt')} — ${t('att.approvalPending')}`, 'success', 5000);
      } else {
        toast(t(kind === 'in' ? 'att.checkedInAt' : 'att.checkedOutAt'), 'success');
      }
      release(true);
      ctx.refresh();
    } catch (error) {
      release(false);
      if (kind === 'in' && error.details && error.details.needsShift) {
        askShift(error.details.shifts || [], (picked) => punch('in', picked));
        return;
      }
      toast(error.message, 'error', 5000);
    }
  }

  const [from, to] = [minutesOf(data.shift.start), minutesOf(data.shift.end)];
  const now = new Date();
  const place = shiftPlace(from, to, now.getHours() * 60 + now.getMinutes());

  // One button at a time: the step that comes next. The other one would only
  // be a grey key to wonder about.
  const next = canIn
    ? h('button', { class: 'btn primary lg', onclick: (event) => punch('in', null, event.currentTarget) }, icon('login'), t('att.checkIn'))
    : canOut
      ? h('button', { class: 'btn out lg', onclick: (event) => punch('out', null, event.currentTarget) }, icon('logout'), t('att.checkOut'))
      : null;

  const meta = (label, value) =>
    h('div', { class: 'on-glass' }, h('div', { class: 'k' }, label), h('div', { class: 'v num' }, value));

  punchCard = h(
    'div',
    { class: 'navy-panel punch-card' },
    h(
      'div',
      { class: 'punch-top' },
      h('span', { class: 'soft' }, i18n.pick(data.shift, 'name')),
      h('span', { class: 'on-glass num', dir: 'ltr' }, `${data.shift.start} – ${data.shift.end}`),
    ),
    clock,
    h('div', { class: 'punch-date' }, i18n.fmtDate(data.date, { weekday: 'long' })),
    h(
      'div',
      { class: 'punch-line on-glass', 'aria-hidden': 'true' },
      h('i', { style: { insetInlineStart: `${place.start}%`, width: `${place.width}%` } }),
      h('span', { class: 'now', style: { insetInlineStart: `${place.now}%` } }),
    ),
    data.dayOff && !record ? h('div', { class: 'punch-note day-off' }, t('weeklyOff.today')) : null,
    h('div', { class: 'punch-actions', id: 'punch-actions' }, next),
    h(
      'div',
      { class: 'punch-note' },
      !record
        ? null
        : record.checkOutAt
          ? t('att.punchHintDone', 'سجلت حضورك وانصرافك النهاردة.')
          : t('att.punchHintCanOut', 'سجلت حضورك — تقدر تسجل انصرافك دلوقتي.'),
    ),
    geoNote,
    record
      ? h(
          'div',
          { class: 'punch-meta' },
          meta(t('att.checkIn'), i18n.fmtTime(record.checkInAt)),
          meta(t('att.checkOut'), i18n.fmtTime(record.checkOutAt)),
          meta(t('att.worked'), i18n.fmtDuration(record.workedMinutes || 0)),
        )
      : null,
  );
  return punchCard;
}

/* ---------------------------- my attendance ------------------------------ */

export async function renderMyAttendance(ctx) {
  if (!ctx.user.employeeId) {
    return h(
      'div',
      {},
      pageHead({ title: t('nav.myAttendance') }),
      card({ title: t('noEmployee.title'), body: h('p', { class: 'muted' }, t('noEmployee.body')) }),
    );
  }
  const data = await api.today();
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const record = data.record;

  const punchCard = punchPanel(ctx, data);

  const shiftCard = card({
    title: t('att.shiftLabel'),
    body: h(
      'div',
      { class: 'kv' },
      h('span', { class: 'k' }, t('att.shiftStart')),
      h('span', { class: 'v num' }, data.shift.start),
      h('span', { class: 'k' }, t('att.shiftEnd')),
      h('span', { class: 'v num' }, data.shift.end),
      h('span', { class: 'k' }, t('att.grace')),
      h('span', { class: 'v num' }, `${i18n.fmtNumber(data.shift.graceMinutes)} ${t('common.minutes')}`),
      h('span', { class: 'k' }, t('att.worked')),
      h('span', { class: 'v num' }, i18n.fmtDuration(record?.workedMinutes || 0)),
      h('span', { class: 'k' }, t('att.late')),
      h('span', { class: 'v num' }, `${i18n.fmtNumber(record?.lateMinutes || 0)} ${t('common.minutes')}`),
      h('span', { class: 'k' }, t('att.approvalStatus')),
      h('span', { class: 'v' }, record ? statusBadge(record.approvalStatus) : '—'),
    ),
  });

  const timelineCard = card({
    title: t('att.timeline'),
    body: record
      ? h(
          'div',
          { class: 'timeline' },
          h(
            'div',
            { class: `timeline-item ${record.lateMinutes > 0 ? 'warn' : 'ok'}` },
            h('div', { class: 't' }, `${t('att.checkedInAt')} · ${i18n.fmtTime(record.checkInAt)}`),
            h(
              'div',
              { class: 'd' },
              `${t(`method.${record.checkInMethod}`)}${record.lateMinutes > 0 ? ` · ${t('att.late')} ${i18n.fmtNumber(record.lateMinutes)} ${t('common.minutes')}` : ''}`,
            ),
          ),
          record.checkOutAt
            ? h(
                'div',
                { class: 'timeline-item ok' },
                h('div', { class: 't' }, `${t('att.checkedOutAt')} · ${i18n.fmtTime(record.checkOutAt)}`),
                h('div', { class: 'd' }, `${t('att.worked')} ${i18n.fmtDuration(record.workedMinutes)}`),
              )
            : h(
                'div',
                { class: 'timeline-item' },
                h('div', { class: 't' }, t('att.notCheckedIn')),
                h('div', { class: 'd' }, t('att.checkOut')),
              ),
          record.approvalStatus === 'pending'
            ? h(
                'div',
                { class: 'timeline-item warn' },
                h('div', { class: 't' }, t('att.approvalPending')),
                h('div', { class: 'd' }, stepsButton(record.approvalRequestId)),
              )
            : null,
        )
      : emptyState(t('att.notCheckedIn'), t('att.checkIn'), 'clock'),
  });

  const history = await api.attendance({ from: monthStart(), to: data.date, pageSize: '60' });

  // A day nobody wrote anything on, because it is his day off, is shown as one.
  const days = [...history.rows, ...(history.daysOff || []).map((workDate) => ({ workDate, status: 'weekend', workedMinutes: 0, lateMinutes: 0 }))]
    .sort((a, b) => b.workDate.localeCompare(a.workDate));

  const historyCard = card({
    title: t('att.history'),
    flush: true,
    body: table({
      columns: [
        { label: t('common.date'), render: (r) => i18n.fmtDate(r.workDate) },
        { label: t('att.checkIn'), render: (r) => h('div', {}, i18n.fmtTime(r.checkInAt), r.outsideGeofence ? h('div', {}, h('span', { class: 'badge orange', style: { marginBlockStart: '4px' } }, t('att.outsideRing'))) : null) },
        { label: t('att.checkOut'), render: (r) => i18n.fmtTime(r.checkOutAt) },
        { label: t('att.worked'), align: 'end', render: (r) => i18n.fmtDuration(r.workedMinutes) },
        { label: t('att.late'), align: 'end', render: (r) => `${i18n.fmtNumber(r.lateMinutes)}` },
        { label: t('common.status'), render: (r) => statusBadge(r.isCancelled ? 'cancelled' : r.status) },
        {
          label: t('att.approvalStatus'),
          render: (r) => (r.approvalStatus ? h('div', { class: 'btn-row nowrap-row' }, statusBadge(r.approvalStatus), stepsButton(r.approvalRequestId)) : '—'),
        },
      ],
      rows: days,
      pageSize: 10,
      empty: emptyState(t('common.noData'), ''),
    }),
  });

  return h(
    'div',
    {},
    pageHead({ title: t('att.title'), sub: `${i18n.fmtDate(data.date, { weekday: 'long' })} · ${tz}` }),
    h('div', { class: 'grid split-1-2' }, punchCard, h('div', { class: 'grid', style: { gap: '16px' } }, shiftCard, timelineCard)),
    h('div', { style: { marginBlockStart: '16px' } }, historyCard),
  );
}

/* --------------------------- all records (HR) ---------------------------- */

export async function renderAttendanceRecords(ctx) {
  const state = {
    from: monthStart(),
    to: todayString(),
    department_id: '',
    branch_id: '',
    shiftId: null,
    status: '',
    search: '',
    page: 1,
  };
  const container = h('div', {});
  const canCorrect = can('attendance.manage');
  // Public holidays in the loaded range: the correction form offers the
  // substitute-day flag only on a day that really is a holiday.
  let holidaySet = new Set();

  async function load() {
    const params = { from: state.from, to: state.to, page: String(state.page), pageSize: '20' };
    if (state.department_id) params.department_id = state.department_id;
    if (state.branch_id) params.branch_id = state.branch_id;
    if (state.shiftId) params.shift_id = state.shiftId;
    if (state.status) params.status = state.status;
    if (state.search) params.search = state.search;
    let data;
    try {
      data = await api.attendance(params);
    } catch (error) {
      // Dates the wrong way round, mostly while the second one is still being chosen.
      toast(error.message || t('err.generic'), 'error', 5000);
      return;
    }
    const holidays = await api.holidays().catch(() => ({ items: [] }));
    holidaySet = new Set((holidays.items || []).map((item) => item.date).filter(Boolean));
    draw(data);
  }

  function draw(data) {
    const summary = data.summary;
    const filters = h(
      'div',
      { class: 'toolbar', style: { marginBlockEnd: '14px' } },
      h(
        'div',
        { class: 'search-wrap' },
        icon('search'),
        h('input', {
          class: 'input',
          placeholder: t('att.searchEmployee'),
          value: state.search,
          oninput: (event) => {
            state.search = event.target.value;
            state.page = 1;
            clearTimeout(filters._timer);
            filters._timer = setTimeout(load, 320);
          },
        }),
      ),
      h('input', {
        class: 'input',
        type: 'date',
        value: state.from,
        onchange: (event) => {
          state.from = event.target.value;
          load();
        },
      }),
      h('input', {
        class: 'input',
        type: 'date',
        value: state.to,
        onchange: (event) => {
          state.to = event.target.value;
          load();
        },
      }),
      select({
        value: state.department_id,
        options: [
          { value: '', label: `${t('common.department')}: ${t('common.all')}` },
          ...ctx.meta.departments.map((d) => ({ value: d.id, label: i18n.pick(d, 'name') })),
        ],
        onChange: (value) => {
          state.department_id = value;
          state.page = 1;
          load();
        },
      }),
      select({
        value: state.branch_id,
        options: [
          { value: '', label: `${t('common.branch')}: ${t('common.all')}` },
          ...ctx.meta.branches.map((b) => ({ value: b.id, label: i18n.pick(b, 'name') })),
        ],
        onChange: (value) => {
          state.branch_id = value;
          state.page = 1;
          load();
        },
      }),
      select({
        value: state.shiftId || '',
        options: [
          { value: '', label: `${t('rep.shift')}: ${t('common.all')}` },
          ...ctx.meta.shifts.map((shift) => ({ value: shift.id, label: i18n.pick(shift, 'name') })),
        ],
        onChange: (value) => {
          state.shiftId = value ? Number(value) : null;
          state.page = 1;
          load();
        },
      }),
      select({
        value: state.status,
        options: [
          { value: '', label: `${t('common.status')}: ${t('common.all')}` },
          ...['present', 'late', 'absent', 'on_leave', 'remote'].map((s) => ({ value: s, label: t(`status.${s}`) })),
        ],
        onChange: (value) => {
          state.status = value;
          state.page = 1;
          load();
        },
      }),
    );

    // A person who opens this screen in a new month sees an empty list and reads
    // it as "he has no days". So the period is always written out, and while it is
    // still the default the screen says it is showing the current month only.
    const isDefaultPeriod = state.from === monthStart() && state.to === todayString();
    const periodNote = h(
      'div',
      { class: 'hint', style: { marginBlockEnd: '10px' } },
      [isDefaultPeriod ? t('att.defaultPeriod') : '', t('att.exportWhere')].filter(Boolean).join(' '),
    );

    const rows = data.rows.map((row) =>
      h(
        'tr',
        { style: { cursor: canCorrect ? 'pointer' : 'default' }, onclick: () => canCorrect && openCorrection(row) },
        h(
          'td',
          {},
          h(
            'div',
            { class: 'cell-user' },
            h(
              'div',
              {},
              h('div', { class: 'name' }, i18n.lang === 'ar' ? row.nameAr : row.nameEn),
              h('div', { class: 'sub' }, `${row.employeeCode} · ${i18n.pick(row, 'department')}`),
            ),
          ),
        ),
        h('td', {}, i18n.fmtDate(row.workDate)),
        h(
          'td',
          { class: 'num' },
          i18n.fmtTime(row.checkInAt),
          // A punch taken outside the branch ring says so here, so nobody has to
          // open the record to find out why it looks odd.
          row.outsideGeofence
            ? h('div', {}, h('span', { class: 'badge orange', style: { marginBlockStart: '4px' } }, t('att.outsideRing')))
            : null,
        ),
        h('td', { class: 'num' }, i18n.fmtTime(row.checkOutAt)),
        h('td', { class: 'num' }, i18n.fmtDuration(row.workedMinutes)),
        h('td', { class: 'num' }, i18n.fmtNumber(row.lateMinutes)),
        h('td', {}, statusBadge(row.isCancelled ? 'cancelled' : row.status)),
        h('td', {}, statusBadge(row.approvalStatus)),
      ),
    );

    const tableEl = rows.length
      ? h(
          'div',
          { class: 'table-wrap' },
          h(
            'table',
            { class: 'table' },
            h(
              'thead',
              {},
              h(
                'tr',
                {},
                [
                  t('common.employee'),
                  t('common.date'),
                  t('att.checkIn'),
                  t('att.checkOut'),
                  t('att.worked'),
                  t('att.late'),
                  t('common.status'),
                  t('att.approvalStatus'),
                ].map((label, i) => h('th', { class: i >= 2 && i <= 5 ? 'num' : '' }, label)),
              ),
            ),
            h('tbody', {}, rows),
          ),
        )
      : emptyState(t('common.noData'), '');

    const chips = h(
      'div',
      { class: 'chip-row', style: { marginBlockEnd: '14px' } },
      h(
        'span',
        { class: 'chip' },
        `${t('att.period')}: ${i18n.fmtDate(state.from)} — ${i18n.fmtDate(state.to)}`,
      ),
      h('span', { class: 'chip' }, `${t('status.present')}: ${i18n.fmtNumber(summary.present)}`),
      h('span', { class: 'chip' }, `${t('status.late')}: ${i18n.fmtNumber(summary.late)}`),
      h('span', { class: 'chip' }, `${t('status.absent')}: ${i18n.fmtNumber(summary.absent)}`),
      h('span', { class: 'chip' }, `${t('status.on_leave')}: ${i18n.fmtNumber(summary.onLeave)}`),
      h('span', { class: 'chip' }, `${t('att.late')}: ${i18n.fmtNumber(summary.lateMinutes)} ${t('common.minutes')}`),
      h('span', { class: 'chip' }, `${t('att.worked')}: ${i18n.fmtNumber(summary.workedHours, 1)} ${t('common.hours')}`),
    );

    const pager = pagination({
      page: data.page,
      pageSize: data.pageSize,
      total: data.total,
      onChange: (page) => {
        state.page = page;
        load();
      },
    });

    const cardEl = h('div', { class: 'card' }, h('div', { class: 'card-body' }, foldFilters(filters, 'attendance'), periodNote, chips, tableEl), pager);
    clear(container).append(cardEl);
  }

  function openCorrection(row) {
    const inInput = input({ type: 'time', value: timeInputValue(row.checkInAt) });
    const outInput = input({ type: 'time', value: timeInputValue(row.checkOutAt) });
    const reason = textarea({ placeholder: t('att.reasonRequired') });
    const statusSelect = select({
      value: row.status,
      options: ['present', 'late', 'absent', 'on_leave', 'remote', 'business_trip'].map((s) => ({
        value: s,
        label: t(`status.${s}`),
      })),
    });

    // An absence that is given its time is no absence any more.
    inInput.addEventListener('change', () => {
      if (inInput.value && statusSelect.value === 'absent') statusSelect.value = 'present';
    });

    // A public holiday is a paid day by law (Labour Law 14/2025 art. 129).
    // Working it doubles the day unless a substitute day off is filed instead,
    // so on a holiday the correction form asks which of the two it is.
    const onHoliday = holidaySet.has(String(row.workDate || '').slice(0, 10));
    const substituteBox = h('input', { type: 'checkbox', checked: Boolean(row.holidaySubstitute) });
    const holidayFields = onHoliday
      ? [
          h(
            'div',
            { class: 'hint', style: { marginBlockEnd: '8px' } },
            t('att.holidayNotice', 'اليوم ده عطلة رسمية: بيتدفع كيوم شغل عادي. لو اشتغل فيه، اليوم بيتضاعف إلا لو اتسجل له بدل يوم.'),
          ),
          h(
            'label',
            { class: 'check-row', style: { display: 'flex', gap: '8px', alignItems: 'center' } },
            substituteBox,
            h('span', {}, t('att.holidaySubstitute', 'بدل يوم: اشتغل العطلة وهخد يوم بدلها (مش أجر مضاعف)')),
          ),
        ]
      : [];

    // A day keeps the hours it was punched on; this judges it by today's instead.
    const currentTimesBox = h('input', { type: 'checkbox' });
    const dialog = modal({
      title: t('att.correct'),
      sub: `${i18n.lang === 'ar' ? row.nameAr : row.nameEn} · ${i18n.fmtDate(row.workDate)}`,
      content: [
        h('div', { class: 'field-row' }, field(t('att.checkInTime'), inInput), field(t('att.checkOutTime'), outInput)),
        field(t('common.status'), statusSelect),
        ...holidayFields,
        h(
          'label',
          { class: 'check-row', style: { display: 'flex', gap: '8px', alignItems: 'center' } },
          currentTimesBox,
          h('span', {}, t('att.useCurrentTimes', 'احسب اليوم ده بمواعيد الشفت الحالية للموظف')),
        ),
        field(t('common.reason'), reason, t('att.correctSub')),
      ],
      footer: [
        h('button', { class: 'btn ghost', onclick: () => dialog.close() }, t('common.cancel')),
        h(
          'button',
          {
            class: 'btn primary',
            onclick: async () => {
              if (reason.value.trim().length < 5) {
                toast(t('att.reasonRequired'), 'error');
                return;
              }
              try {
                await api.correctAttendance(row.id, {
                  check_in_time: inInput.value || null,
                  check_out_time: outInput.value || null,
                  status: statusSelect.value,
                  holiday_substitute: onHoliday && substituteBox.checked ? 1 : 0,
                  ...(currentTimesBox.checked ? { use_current_times: true } : {}),
                  reason: reason.value.trim(),
                });
                toast(t('att.corrected'), 'success');
                dialog.close();
                load();
              } catch (error) {
                toast(error.message, 'error');
              }
            },
          },
          t('common.save'),
        ),
      ],
    });
  }

  const head = pageHead({
    title: t('att.recordsTitle'),
    sub: t('att.recordsSub'),
    actions: h(
      'div',
      { class: 'btn-row' },
      canCorrect ? h('button', { class: 'btn primary sm', onclick: () => openAddDay(ctx, load) }, icon('plus'), t('dayAdd.open')) : null,
      h('button', { class: 'btn ghost sm', onclick: () => load() }, t('common.refresh')),
    ),
  });

  await load();
  return h('div', {}, head, container);
}

/* ------------------------------ a missing day ---------------------------- */

/** HR writes a day that has no record at all: somebody forgot to punch. */
export async function openAddDay(ctx, onSaved) {
  const people = (await api.employees({ pageSize: '500', status: 'active' }).catch(() => ({ items: [] }))).items || [];
  const shift = select({ options: ctx.meta.shifts.map((item) => ({ value: item.id, label: `${i18n.pick(item, 'name')} · ${item.startTime}–${item.endTime}` })) });
  // His own shift is offered first; HR may still choose another he covered.
  const followShift = (id) => {
    const his = people.find((person) => String(person.id) === String(id))?.shiftId;
    if (his && ctx.meta.shifts.some((item) => item.id === his)) shift.value = String(his);
  };
  const picker = employeePicker({
    value: '',
    options: [{ value: '', label: '—' }, ...people.map((person) => ({ value: String(person.id), label: `${person.code} · ${i18n.pick(person, 'name')}` }))],
    searchPlaceholder: t('att.searchEmployee'),
    onChange: followShift,
  });
  const date = input({ type: 'date', max: todayString() });
  const inInput = input({ type: 'time' });
  const outInput = input({ type: 'time' });
  const reason = textarea({ placeholder: t('att.reasonRequired'), rows: 2 });
  const dialog = modal({
    title: t('dayAdd.title'),
    sub: t('dayAdd.sub'),
    content: [
      field(t('common.employee'), picker.wrap),
      h('div', { class: 'field-row' }, field(t('common.date'), date), field(t('common.shift'), shift)),
      h('div', { class: 'field-row' }, field(t('att.checkInTime'), inInput), field(t('att.checkOutTime'), outInput)),
      field(t('dayAdd.why'), reason, t('att.correctSub')),
    ],
    footer: [
      h('button', { class: 'btn ghost', onclick: () => dialog.close() }, t('common.cancel')),
      h(
        'button',
        {
          class: 'btn primary',
          onclick: async () => {
            if (!picker.value() || !date.value || !inInput.value) {
              toast(t('dayAdd.need'), 'error', 5000);
              return;
            }
            if (reason.value.trim().length < 5) {
              toast(t('att.reasonRequired'), 'error', 5000);
              return;
            }
            try {
              await api.post('/api/attendance/records', {
                employee_id: Number(picker.value()),
                work_date: date.value,
                shift_id: Number(shift.value),
                check_in_time: inInput.value,
                check_out_time: outInput.value || null,
                reason: reason.value.trim(),
              });
              toast(t('dayAdd.saved'), 'success');
              dialog.close();
              onSaved();
            } catch (error) {
              toast(error.message, 'error', 5000);
            }
          },
        },
        t('common.save'),
      ),
    ],
  });
}

/* -------------------------------- helpers -------------------------------- */

export function monthStart() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-01`;
}

export function todayString() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

function timeInputValue(iso) {
  if (!iso) return '';
  const date = new Date(iso);
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}
