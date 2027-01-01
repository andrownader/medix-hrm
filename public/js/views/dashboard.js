import { api } from '../api.js';
import i18n from '../i18n.js';
import {
  h,
  icon,
  card,
  lineChart,
  chartLegend,
  barList,
  table,
  statusBadge,
  avatar,
  pageHead,
  emptyState,
  toast,
  confirmDialog,
} from '../ui.js';
import { can, canOpenPage } from '../app.js';
import { askRefusal, stepsButton, turnText } from '../request-steps.js';
import { punchPanel } from './attendance.js';
import { egp, fill, monthText } from './loan-page.js';

const t = (key, fallback) => i18n.t(key, fallback);

export async function renderDashboard(ctx) {
  const data = await api.dashboard();
  if (data.scope === 'self') return employeeDashboard(ctx, data);
  return adminDashboard(ctx, data);
}

/* ------------------------------ shift board ------------------------------ */

const minutesOf = (hm) => {
  const [hours, minutes] = String(hm).split(':').map(Number);
  return hours * 60 + minutes;
};

/**
 * The day drawn along its hours: a band for each shift, and a dot at the minute
 * each person came in. The figures beside it say the same in words, so nobody
 * needs the picture to know the day.
 */
function shiftBoard(data) {
  const shifts = data.shiftBoard || [];
  if (!shifts.length) return null;
  const runs = shifts.map((shift) => {
    const from = minutesOf(shift.start);
    const end = minutesOf(shift.end);
    return { ...shift, from, to: end > from ? end : end + 1440 };
  });
  const first = Math.max(0, Math.floor(Math.min(...runs.map((run) => run.from)) / 60) - 1) * 60;
  const last = Math.max(...runs.map((run) => run.to));
  const span = last - first;
  // A night shift goes on past midnight, so an early minute can belong to its end.
  const place = (minute) => ((minute - first) / span) * 100;
  const onLine = (minute) => (minute < first && minute + 1440 <= last ? minute + 1440 : minute);

  const hours = [];
  const every = span > 16 * 60 ? 4 : span > 10 * 60 ? 3 : 2;
  for (let at = first + 60; at <= last - 30; at += every * 60) hours.push(at);

  const tracks = runs.map((run) => {
    const track = h(
      'div',
      { class: 'board-track' },
      h('i', { style: { insetInlineStart: `${place(run.from)}%`, width: `${place(run.to) - place(run.from)}%` } }),
      h('span', { class: 'now', style: { insetInlineStart: `${Math.min(100, Math.max(0, place(onLine(data.nowMinute))))}%` } }),
    );
    return { track, run };
  });

  // Dots stand on each other in columns, each in the first free place at or
  // after its minute. That depends on the real width, so it is measured.
  function drawDots() {
    for (const { track, run } of tracks) {
      const width = track.clientWidth;
      if (!width) continue;
      track.querySelectorAll('.board-dot').forEach((dot) => dot.remove());
      const step = 11;
      const rows = 5;
      const columns = Math.max(1, Math.floor((width - 8) / step));
      const filled = new Array(columns).fill(0);
      run.arrivals.forEach((arrival, i) => {
        const wanted = Math.round(((place(onLine(arrival.minute)) / 100) * width) / step);
        let column = Math.min(columns - 1, Math.max(0, wanted));
        while (column < columns - 1 && filled[column] >= rows) column += 1;
        while (column > 0 && filled[column] >= rows) column -= 1;
        const row = Math.min(rows - 1, filled[column]);
        filled[column] += 1;
        track.append(
          h('span', {
            class: `board-dot${arrival.late ? ' late' : ''}`,
            style: { insetInlineStart: `${column * step + 2}px`, bottom: `${7 + row * 10}px`, animationDelay: `${Math.min(i * 12, 500)}ms` },
          }),
        );
      });
    }
  }
  let lastWidth = 0;
  const observer = new ResizeObserver((entries) => {
    const width = Math.round(entries[0].contentRect.width);
    if (width && width !== lastWidth) {
      lastWidth = width;
      drawDots();
    }
  });
  observer.observe(tracks[0].track);

  return h(
    'div',
    { class: 'board on-glass' },
    h(
      'div',
      { class: 'board-scale num', 'aria-hidden': 'true' },
      hours.map((at) =>
        h('span', { style: { insetInlineStart: `${place(at)}%` } }, `${String(Math.floor(at / 60) % 24).padStart(2, '0')}:00`),
      ),
    ),
    tracks.map(({ track, run }) =>
      h(
        'div',
        { class: 'board-row' },
        h(
          'div',
          {},
          h('b', {}, i18n.pick(run, 'name')),
          h('small', {}, `${i18n.fmtNumber(run.arrivals.length)} ${t('common.of')} ${i18n.fmtNumber(run.staff)}`),
        ),
        track,
      ),
    ),
    h(
      'div',
      { class: 'board-legend' },
      h('span', {}, h('i', {}), t('dash.onTime')),
      h('span', {}, h('i', { class: 'late' }), t('status.late')),
      h('span', {}, t('dash.dotIsPerson')),
    ),
  );
}

function dayPanel(data) {
  const k = data.kpis;
  const tile = (value, label) =>
    h('div', { class: 'day-tile on-glass' }, h('b', { class: 'num' }, i18n.fmtNumber(value)), h('span', {}, label));
  return h(
    'section',
    { class: 'navy-panel day-panel' },
    h(
      'div',
      {},
      h('div', { class: 'soft' }, t('dash.cameToday')),
      h(
        'div',
        { class: 'day-count num' },
        i18n.fmtNumber(k.presentToday),
        h('small', {}, ` ${t('common.of')} ${i18n.fmtNumber(k.totalEmployees)}`),
      ),
      h('div', { class: 'soft', style: { fontSize: '14px' } }, `${i18n.fmtNumber(k.workingNow)} ${t('dash.workingNow')}${k.remoteToday ? `، ${i18n.fmtNumber(k.remoteToday)} ${t('dash.remote')}` : ''}`),
      h(
        'div',
        { class: 'day-tiles' },
        tile(k.lateToday, t('dash.lateToday')),
        tile(k.onLeaveToday, t('dash.onLeave')),
        // Not recorded is not absent: the day may only be starting.
        tile(k.notRecordedToday, t('dash.notRecorded')),
        tile(k.absentToday, t('dash.absentConfirmed')),
      ),
    ),
    shiftBoard(data),
  );
}

/* --------------------------- waiting for the reader ----------------------- */

async function decide(ctx, item, decision) {
  let comment = null;
  if (decision === 'reject') {
    comment = await askRefusal(i18n.pick(item, 'title'));
    if (!comment) return;
  } else if (['loan', 'fellowship'].includes(item.request_type)) {
    // Money is asked about once; the rest is one tap. Of a loan, with what he still owes.
    const detail = item.request_type === 'loan' ? (await api.approval(item.id).catch(() => null))?.detail : null;
    const owes = detail?.openLeft ? `. ${fill('loan.owesOther', { left: egp(detail.openLeft), month: monthText(detail.expectedFirstDeductionMonth) })}` : '';
    const sure = await confirmDialog({ title: t('appr.approveConfirm'), text: `${i18n.pick(item, 'title')}${owes}`, confirmLabel: t('common.approve') });
    if (!sure) return;
  }
  try {
    await api.decide(item.id, { decision, comment });
    toast(t('appr.decided'), 'success');
    ctx.refresh();
  } catch (error) {
    toast(error.message, 'error', 5000);
  }
}

/** The requests that wait on the reader, signed from the home page. */
function waitingRows(ctx, items) {
  // Without the approvals page the details open from the list itself.
  const open = (item) => ctx.navigate(canOpenPage('approvals') ? `#/approvals/${item.id}` : '#/approvals');
  return items.map((item) =>
    h(
      'div',
      { class: 'approval-item' },
      avatar(i18n.pick(item.requester, 'name')),
      h(
        'button',
        { class: 'body link-body', type: 'button', onclick: () => open(item) },
        h('div', { class: 'title' }, i18n.pick(item.requester, 'name')),
        h('div', { class: 'meta' }, i18n.pick(item, 'title')),
      ),
      h(
        'div',
        { class: 'btn-row item-actions' },
        h('button', { class: 'btn sm ghost', onclick: () => decide(ctx, item, 'reject') }, t('common.reject')),
        h('button', { class: 'btn sm primary', onclick: () => decide(ctx, item, 'approve') }, t('common.approve')),
      ),
    ),
  );
}

/* ----------------------------- the month's pay ---------------------------- */

/** Where the month stands, read from its sheet: nothing here is worked out. */
function payStepsCard(ctx, runs) {
  const now = new Date();
  const key = (run) => run.periodYear * 100 + run.periodMonth;
  const latest = [...runs].sort((a, b) => key(b) - key(a))[0];
  const open = latest && latest.status !== 'approved' ? latest : null;
  const month = open || latest || { periodYear: now.getFullYear(), periodMonth: now.getMonth() + 1 };
  const label = i18n.fmtDate(new Date(month.periodYear, month.periodMonth - 1, 1), { day: undefined, month: 'long' });
  // 0: no sheet yet. 2: a sheet to review. 3: approved, the bank file is next.
  const at = !latest ? 0 : open ? 2 : 3;
  const steps = [
    { label: t('nav.payrollReadiness'), route: '#/payroll/readiness' },
    { label: t('dash.payExtras'), route: can('payroll.manage') ? '#/bulk-incentives' : '#/payroll' },
    { label: t('dash.payReview'), route: open ? `#/payroll/${open.id}` : '#/payroll' },
    { label: t('dash.payBank'), route: latest ? `#/payroll/${latest.id}` : '#/payroll' },
    { label: t('nav.payslips'), route: '#/payslips' },
  ];
  return card({
    title: `${t('nav.pay')} · ${label}`,
    body: steps.map((step, i) =>
      h(
        'div',
        { class: `step${i < at ? ' done' : i === at ? ' now-step' : ''}` },
        h('i', {}, i < at ? icon('check') : i18n.fmtNumber(i + 1)),
        step.label,
        i === at ? h('button', { class: 'btn primary sm', onclick: () => ctx.navigate(step.route) }, t('dash.payGoOn')) : null,
      ),
    ),
  });
}

/* ----------------------------- admin / manager --------------------------- */

async function adminDashboard(ctx, data) {
  const k = data.kpis;
  const seesPay = can('payroll.view') && canOpenPage('payroll');
  const runs = seesPay ? await api.payrollRuns().then((answer) => answer.items || []).catch(() => null) : null;

  // Days off have no attendance to draw: they only cut the line to zero.
  const worked = data.trend.filter((day) => day.present || day.late || day.absent);
  const days = worked.length > 1 ? worked : data.trend;
  const trendCard = card({
    title: t('dash.trend'),
    body: [
      lineChart({
        wide: Boolean(runs),
        labels: days.map((d) => `${d.date.slice(8, 10)}/${d.date.slice(5, 7)}`),
        series: [
          { label: t('status.present'), color: 'var(--royal-600)', values: days.map((d) => d.present) },
          { label: t('status.late'), color: 'var(--amber)', values: days.map((d) => d.late) },
        ],
      }),
      chartLegend([
        { label: t('status.present'), color: 'var(--royal-600)' },
        { label: t('status.late'), color: 'var(--amber)' },
      ]),
    ],
  });

  const deptCard = card({
    title: t('dash.byDept'),
    body: barList(
      data.byDepartment.map((d) => ({
        label: i18n.pick(d, 'name'),
        total: d.total,
        present: d.present,
        absent: d.absent,
      })),
    ),
  });

  const branchCard = card({
    title: t('dash.byBranch'),
    body: barList(
      data.byBranch.map((b) => ({ label: i18n.pick(b, 'name'), total: b.total, present: b.present, absent: b.absent })),
      { color: 'var(--info)' },
    ),
  });

  const pendingCard = card({
    title: t('dash.waitingTitle'),
    sub:
      Number(k.inProgressApprovals) > 0
        ? `${i18n.fmtNumber(k.inProgressApprovals)} ${t('dash.inProgress')}`
        : '',
    flush: true,
    actions: h('button', { class: 'btn sm soft', onclick: () => ctx.navigate('#/approvals') }, t('common.all')),
    body: data.pendingApprovals.length
      ? waitingRows(ctx, data.pendingApprovals)
      : emptyState(t('dash.noPending'), '', 'checkCircle'),
  });

  const recentCard = card({
    title: t('dash.recent'),
    flush: true,
    body: table({
      columns: [
        {
          label: t('common.employee'),
          render: (row) =>
            h(
              'div',
              { class: 'cell-user' },
              avatar(`${i18n.pick(row, 'firstName')} ${i18n.pick(row, 'lastName')}`, 'sm'),
              h(
                'div',
                {},
                h('div', { class: 'name' }, `${i18n.pick(row, 'firstName')} ${i18n.pick(row, 'lastName')}`),
                h('div', { class: 'sub' }, row.employee_code),
              ),
            ),
        },
        { label: t('att.checkIn'), render: (row) => i18n.fmtTime(row.check_in_at) },
        { label: t('att.checkOut'), render: (row) => i18n.fmtTime(row.check_out_at) },
        { label: t('common.status'), render: (row) => statusBadge(row.status) },
      ],
      rows: data.recentActivity,
      empty: emptyState(t('common.noData'), '', 'clock'),
    }),
  });

  return h(
    'div',
    { class: 'grid' },
    pageHead({
      title: greeting(ctx),
      sub: i18n.fmtDate(data.date, { weekday: 'long' }),
      actions: h('button', { class: 'btn ghost sm', onclick: () => ctx.refresh() }, icon('refresh'), t('common.refresh')),
    }),
    dayPanel(data),
    h('div', { class: 'grid split-2-1' }, pendingCard, runs ? payStepsCard(ctx, runs) : trendCard),
    runs ? trendCard : null,
    h('div', { class: 'grid cols-2' }, deptCard, branchCard),
    recentCard,
  );
}

function greeting(ctx) {
  const name = i18n.pick(ctx.user.employee || {}, 'firstName');
  return name ? `${t('dash.hello')} ${name}` : t('dash.welcome');
}

/* -------------------------------- employee ------------------------------- */

/** His month as a row of days: blue he came, amber late, red absent. */
function monthCard(data, rows, daysOff = []) {
  const byDay = new Map();
  const rank = { absent: 0, on_leave: 1, present: 2 };
  for (const row of rows) {
    if (row.isCancelled) continue;
    const tone = row.status === 'absent' ? 'absent' : row.status === 'on_leave' ? 'leave' : ['holiday', 'weekend'].includes(row.status) ? 'off' : Number(row.lateMinutes) > 0 ? 'late' : 'came';
    const had = byDay.get(row.workDate);
    if (!had || (rank[row.status] ?? 2) >= (rank[had.status] ?? 2)) byDay.set(row.workDate, { tone, status: row.status });
  }
  for (const date of daysOff) if (!byDay.has(date)) byDay.set(date, { tone: 'off', status: 'weekend' });
  const days = [...byDay.entries()].sort(([a], [b]) => a.localeCompare(b));
  const month = data.month;
  const facts = [
    `${i18n.fmtNumber(month.presentDays ?? month.present)} ${t('dash.daysPresent')}`,
    data.payBasis === 'hourly'
      ? `${i18n.fmtNumber(month.workedHours ?? 0, 1)} ${t('common.hours')}`
      : data.payBasis === 'monthly'
        ? `${i18n.fmtNumber(month.absentDays ?? month.absent ?? 0)} ${t('dash.absentDaysFull')}`
        : `${i18n.fmtNumber(month.shifts ?? month.present)} ${t('dash.shiftsShort')}`,
    `${i18n.fmtNumber(month.lateMinutes)} ${t('dash.lateMinutes')}`,
  ];
  return card({
    title: t('dash.monthSoFar'),
    body: [
      days.length
        ? h(
            'div',
            { class: 'month-days', role: 'img', 'aria-label': facts.join('، ') },
            days.map(([date, day], i) =>
              h('i', { class: day.tone, title: `${i18n.fmtDate(date)}: ${t(`status.${day.status}`)}`, style: { animationDelay: `${i * 14}ms` } }),
            ),
          )
        : null,
      h('div', { class: 'chip-row', style: { marginBlockStart: '12px' } }, facts.map((fact) => h('span', { class: 'chip' }, fact))),
    ],
  });
}

/** One thing of his on a card: what it is, the figure, a line under it, and what he can do about it. */
function ownCard({ title, figure, line, action, onOpen }) {
  return card({
    title,
    className: 'own-card',
    body: [
      h('div', { class: 'own-figure' }, figure ? h('b', { class: 'num' }, figure) : null, h('div', { class: 'muted' }, line)),
      onOpen ? h('button', { class: 'btn soft sm', type: 'button', onclick: onOpen }, action) : null,
    ],
  });
}

/**
 * A representative's home: his loan, the fund, his payslip and what was sent to him.
 * He has no attendance and no leave, so nothing here asks for them.
 */
async function representativeHome(ctx, data) {
  const quiet = (promise) => promise.catch(() => null);
  const [loans, slips, news] = await Promise.all([
    canOpenPage('loans') ? quiet(api.get('/api/loans/mine')) : null,
    canOpenPage('my-payslips') ? quiet(api.get('/api/payroll/my-payslips')) : null,
    quiet(api.notifications()),
  ]);
  const money = (value) => `${i18n.fmtNumber(value, Number(value) % 1 ? 2 : 0)} ${t('common.egp')}`;
  const open = (loans?.items || []).filter((loan) => loan.status === 'approved' && Number(loan.remainingAmount) > 0);
  const asked = (loans?.items || []).some((loan) => loan.status === 'pending');
  const slip = slips?.items?.[0];
  const slipMonth = slip ? i18n.fmtDate(new Date(slip.periodYear, slip.periodMonth - 1, 1), { day: undefined, month: 'long' }) : null;
  const latest = (news?.items || []).slice(0, 5);

  const cards = [
    loans && ownCard({
      title: t('repHome.loan'),
      figure: open.length ? money(open.reduce((sum, loan) => sum + Number(loan.remainingAmount), 0)) : null,
      line: [open.length ? t('repHome.loanLeft') : null, asked ? t('repHome.loanWaiting') : null].filter(Boolean).join(' · ') || t('repHome.loanNone'),
      action: t(open.length || asked ? 'repHome.loanOpen' : 'repHome.loanAsk'),
      onOpen: () => ctx.navigate('#/loans'),
    }),
    canOpenPage('fellowship') && ownCard({
      title: t('repHome.fund'),
      figure: data.fund ? money(data.fund.amount) : null,
      line: data.fund ? `${t(`status.${data.fund.status}`)} · ${i18n.fmtDate(data.fund.requestedAt.slice(0, 10))}` : t('repHome.fundNone'),
      action: t(data.fund?.status === 'pending' ? 'repHome.fundOpen' : 'repHome.fundAsk'),
      onOpen: () => ctx.navigate('#/fellowship'),
    }),
    slips && ownCard({
      title: t('repHome.payslip'),
      figure: slip ? money(slip.netAmount) : null,
      line: slipMonth || t('repHome.payslipNone'),
      action: t('repHome.payslipOpen'),
      onOpen: slip ? () => ctx.navigate('#/my-payslips') : null,
    }),
  ].filter(Boolean);

  const newsCard = card({
    title: t('repHome.news'),
    flush: true,
    actions: latest.length ? h('button', { class: 'btn sm soft', type: 'button', onclick: () => ctx.navigate('#/notifications') }, t('common.all')) : null,
    body: latest.length
      ? latest.map((item) =>
          h(
            'button',
            { class: `notif own-news${item.read_at ? '' : ' unread'}`, type: 'button', onclick: () => item.link && ctx.navigate(item.link) },
            h('div', { class: 'ico' }, '•'),
            h(
              'div',
              { class: 'body' },
              h('div', { class: 't' }, i18n.pick({ titleAr: item.title_ar, titleEn: item.title_en }, 'title')),
              h('div', { class: 'd' }, i18n.pick({ bodyAr: item.body_ar, bodyEn: item.body_en }, 'body')),
            ),
          ),
        )
      : emptyState(t('repHome.newsNone'), '', 'bell'),
  });

  return h(
    'div',
    { class: 'grid' },
    pageHead({ title: greeting(ctx), sub: i18n.fmtDate(data.date, { weekday: 'long' }) }),
    h('div', { class: 'grid cols-3' }, cards),
    data.waitingForMe?.length ? card({ title: t('home.waiting'), flush: true, body: waitingRows(ctx, data.waitingForMe) }) : null,
    data.myRequests?.length ? roadCardOf(data.myRequests) : null,
    data.deductions?.count ? deductionsCardOf(data.deductions) : null,
    newsCard,
  );
}

/** His own requests on their way, each with whose turn it is. */
const roadCardOf = (requests) =>
  card({
    title: t('home.myRequests'),
    flush: true,
    body: requests.map((item) =>
      h(
        'div',
        { class: 'approval-item' },
        h('div', { class: 'body' }, h('div', { class: 'title' }, i18n.pick(item, 'title')), h('div', { class: 'meta' }, turnText(item.turn))),
        stepsButton(item.id),
      ),
    ),
  });

/** What was taken off him this month, in his own name, with the reason it was raised for. */
const deductionsCardOf = (deductions) =>
  card({
    title: t('dash.myDeductions'),
    sub: `${i18n.fmtNumber(deductions.count)} · ${i18n.fmtNumber(deductions.total, 2)} ${t('common.egp')}`,
    body: deductions.items.length
      ? deductions.items.map((item) =>
          h(
            'div',
            { class: 'bar-row' },
            h('span', { class: 'bar-label' }, item.reasonAr),
            h('span', { class: 'bar-value num' }, `${i18n.fmtNumber(item.amount, 2)} ${t('common.egp')}`),
          ),
        )
      : emptyState(t('dash.noDeductions'), ''),
  });

async function employeeDashboard(ctx, data) {
  const employee = data.employee;
  if (!employee) {
    return h('div', {}, pageHead({ title: greeting(ctx) }), card({ title: t('noEmployee.title'), body: h('p', { class: 'muted' }, t('noEmployee.body')) }));
  }
  if (data.representative) return representativeHome(ctx, data);
  const punches = ctx.user.employeeId && canOpenPage('attendance-me') && can('attendance.check_self');
  const [today, history, permits] = await Promise.all([
    punches ? api.today().catch(() => null) : null,
    punches ? api.attendance({ from: `${data.date.slice(0, 7)}-01`, to: data.date, pageSize: '62' }).catch(() => null) : null,
    canOpenPage('permits') && can('permissions.request') ? api.permits().catch(() => null) : null,
  ]);

  const annual = data.balances.find((balance) => !balance.unlimited && Number(balance.entitled_days) > 0);
  const left = annual ? Math.max(0, Number(annual.entitled_days) + Number(annual.carried_over || 0) - Number(annual.used_days)) : null;
  const hoursLeft = permits?.balance ? Math.round((Number(permits.balance.remainingMinutes || 0) / 60) * 10) / 10 : null;
  const quick = (route, iconName, label, note) =>
    h('button', { class: 'quick', type: 'button', onclick: () => ctx.navigate(route) }, icon(iconName, { size: 24 }), label, note ? h('small', {}, note) : null);
  const asks = [
    can('leaves.view_self') && canOpenPage('leaves')
      ? quick('#/leaves', 'calendar', t('appr.type.leave'), left === null ? '' : `${t('dash.left')} ${i18n.fmtNumber(left)} ${t('common.days')}`)
      : null,
    can('permissions.request') && canOpenPage('permits')
      ? quick('#/permits', 'hourglass', t('appr.type.permission'), hoursLeft === null ? '' : `${t('dash.left')} ${i18n.fmtNumber(hoursLeft, hoursLeft % 1 ? 1 : 0)} ${t('common.hours')}`)
      : null,
    can('loans.view_self') && canOpenPage('loans') ? quick('#/loans', 'wallet', t('appr.type.loan')) : null,
    can('fellowship.request') && canOpenPage('fellowship') ? quick('#/fellowship', 'users', t('appr.type.fellowship')) : null,
  ].filter(Boolean);

  const askCard = asks.length
    ? card({
        title: t('dash.askFor'),
        sub: data.pendingApprovals ? `${i18n.fmtNumber(data.pendingApprovals)} ${t('dash.myPending')}` : '',
        body: h('div', { class: 'quick-row' }, asks),
      })
    : null;

  const waitingCard = data.waitingForMe?.length
    ? card({ title: t('home.waiting'), flush: true, body: waitingRows(ctx, data.waitingForMe) })
    : null;
  const roadCard = data.myRequests?.length ? roadCardOf(data.myRequests) : null;

  const balances = card({
    title: t('dash.myBalance'),
    body: data.balances.length
      ? data.balances.map((b) =>
          h(
            'div',
            { class: 'bar-row' },
            h(
                'span',
                { class: 'bar-label' },
                i18n.pick(b, 'shift') ? `${i18n.pick(b, 'name')} · ${i18n.pick(b, 'shift')}` : i18n.pick(b, 'name'),
              ),
            h(
              'span',
              { class: 'bar-value num' },
              `${i18n.fmtNumber(Math.max(0, Number(b.entitled_days) - Number(b.used_days)))} / ${i18n.fmtNumber(b.entitled_days)}`,
            ),
            h(
              'div',
              { class: 'bar-track' },
              h('div', {
                class: 'bar-fill',
                style: {
                  width: `${Math.min(100, (Number(b.used_days) / Math.max(1, Number(b.entitled_days))) * 100)}%`,
                  background: 'var(--royal-600)',
                },
              }),
            ),
          ),
        )
      : emptyState(t('common.noData'), ''),
  });

  const deductionsCard = deductionsCardOf(data.deductions || { count: 0, total: 0, items: [] });

  const recent = card({
    title: t('att.history'),
    flush: true,
    body: table({
      columns: [
        { label: t('common.date'), render: (r) => i18n.fmtDate(r.work_date) },
        { label: t('att.checkIn'), render: (r) => i18n.fmtTime(r.check_in_at) },
        { label: t('att.checkOut'), render: (r) => i18n.fmtTime(r.check_out_at) },
        { label: t('att.late'), align: 'end', render: (r) => `${i18n.fmtNumber(r.late_minutes)} ${t('common.minutes')}` },
        { label: t('common.status'), render: (r) => statusBadge(r.status) },
      ],
      rows: data.recent,
      empty: emptyState(t('common.noData'), ''),
    }),
  });

  return h(
    'div',
    { class: 'grid' },
    pageHead({ title: greeting(ctx), sub: today ? '' : i18n.fmtDate(data.date, { weekday: 'long' }) }),
    h(
      'div',
      { class: 'grid split-1-2 home-top' },
      today ? punchPanel(ctx, today) : null,
      h('div', { class: 'grid' }, monthCard(data, history?.rows || [], history?.daysOff), askCard),
    ),
    waitingCard || roadCard ? h('div', { class: `grid${waitingCard && roadCard ? ' cols-2' : ''}` }, waitingCard, roadCard) : null,
    h('div', { class: 'grid cols-2' }, balances, deductionsCard),
    recent,
  );
}
