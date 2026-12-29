import { api } from '../api.js';
import i18n from '../i18n.js';
import {
  h,
  card,
  statCard,
  sparkline,
  lineChart,
  chartLegend,
  barList,
  table,
  statusBadge,
  avatar,
  pageHead,
  emptyState,
  toast,
} from '../ui.js';

const t = (key, fallback) => i18n.t(key, fallback);

export async function renderDashboard(ctx) {
  const data = await api.dashboard();
  if (data.scope === 'self') return employeeDashboard(ctx, data);
  return adminDashboard(ctx, data);
}

/* ----------------------------- admin / manager --------------------------- */

function adminDashboard(ctx, data) {
  const k = data.kpis;
  const presentSeries = data.trend.map((d) => d.present);
  const lateSeries = data.trend.map((d) => d.late);

  const kpis = h(
    'div',
    { class: 'grid kpi' },
    statCard({
      label: t('dash.totalEmployees'),
      value: i18n.fmtNumber(k.totalEmployees),
      iconName: 'users',
      tone: 'navy',
      foot: `${i18n.fmtNumber(k.workingNow)} ${t('dash.workingNow')}`,
    }),
    statCard({
      label: t('dash.presentToday'),
      value: i18n.fmtNumber(k.presentToday),
      iconName: 'checkCircle',
      tone: 'green',
      spark: sparkline(presentSeries, { color: 'var(--success)' }),
      foot: `${i18n.fmtNumber(k.remoteToday)} ${t('dash.remote')}`,
    }),
    statCard({
      label: t('dash.lateToday'),
      value: i18n.fmtNumber(k.lateToday),
      iconName: 'clock',
      tone: 'orange',
      spark: sparkline(lateSeries, { color: 'var(--warning)' }),
      foot: `${i18n.fmtNumber(k.pendingApprovals)} ${t('dash.waitingForYou')}`,
    }),
    statCard({
      label: t('dash.absentToday'),
      value: i18n.fmtNumber(k.absentToday),
      iconName: 'xCircle',
      tone: 'red',
      foot: `${i18n.fmtNumber(k.onLeaveToday)} ${t('dash.onLeave')}`,
    }),
  );

  const trendCard = card({
    title: t('dash.trend'),
    sub: t('dash.sub'),
    body: [
      lineChart({
        labels: data.trend.map((d) => `${d.date.slice(8, 10)}/${d.date.slice(5, 7)}`),
        series: [
          { label: t('status.present'), color: 'var(--royal-600)', values: presentSeries },
          { label: t('status.late'), color: 'var(--warning)', values: lateSeries },
        ],
      }),
      chartLegend([
        { label: t('status.present'), color: 'var(--royal-600)' },
        { label: t('status.late'), color: 'var(--warning)' },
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
    title: t('dash.pendingApprovals'),
    sub:
      Number(k.inProgressApprovals) > 0
        ? `${i18n.fmtNumber(k.inProgressApprovals)} ${t('dash.inProgress')}`
        : '',
    flush: true,
    actions: h(
      'button',
      { class: 'btn sm ghost', onclick: () => ctx.navigate('#/approvals') },
      t('common.view'),
    ),
    body: data.pendingApprovals.length
      ? data.pendingApprovals.map((item) =>
          h(
            'div',
            { class: 'approval-item', onclick: () => ctx.navigate(`#/approvals/${item.id}`) },
            avatar(i18n.pick(item.requester || item, 'name'), 'sm'),
            h(
              'div',
              { class: 'body' },
              h('div', { class: 'title' }, i18n.pick(item, 'title')),
              h(
                'div',
                { class: 'meta' },
                `${t(`appr.type.${item.request_type}`)} · ${i18n.fmtDateTime(item.created_at)} · ${t('common.step')} ${item.current_level}/${item.total_levels}`,
              ),
            ),
            h('span', { class: 'badge orange' }, t('common.pending')),
          ),
        )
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
    {},
    pageHead({
      title: (() => {
        const name = i18n.pick(ctx.user.employee || {}, 'firstName');
        return name ? `${t('dash.welcome')}، ${name}` : t('dash.welcome');
      })(),
      sub: i18n.fmtDate(data.date, { weekday: 'long' }),
      actions: h(
        'button',
        { class: 'btn ghost sm', onclick: () => ctx.refresh() },
        t('common.refresh'),
      ),
    }),
    kpis,
    h('div', { class: 'grid split-2-1', style: { marginBlockStart: '16px' } }, trendCard, pendingCard),
    h('div', { class: 'grid cols-2', style: { marginBlockStart: '16px' } }, deptCard, branchCard),
    h('div', { style: { marginBlockStart: '16px' } }, recentCard),
  );
}

/* -------------------------------- employee ------------------------------- */

function employeeDashboard(ctx, data) {
  const employee = data.employee;
  const record = data.todayRecord;
  const month = data.month;

  const kpis = h(
    'div',
    { class: 'grid kpi' },
    statCard({
      label: t('dash.daysPresent'),
      value: i18n.fmtNumber(month.presentDays ?? month.present),
      iconName: 'checkCircle',
      tone: 'green',
      foot: `${i18n.fmtNumber(month.days)} ${t('common.records')}`,
    }),
    // Hours are not a unit this lab pays on: by shift or by month, and the card
    // says what that person is actually paid for.
    data.payBasis === 'hourly'
      ? statCard({
          // By the hour: the hours his punches add up to this month.
          label: t('dash.hoursWorked', 'ساعات العمل'),
          value: i18n.fmtNumber(month.workedHours ?? 0, 1),
          iconName: 'clock',
          tone: 'navy',
          foot: t('dash.myMonth'),
        })
      : data.payBasis === 'monthly'
      ? statCard({
          // Two different figures, so a monthly employee never reads the same
          // word twice: days present here, days absent there.
          label: t('dash.absentDaysFull'),
          value: i18n.fmtNumber(month.absentDays ?? month.absent ?? 0),
          iconName: 'alert',
          tone: 'navy',
          foot: t('dash.myMonth'),
        })
      : statCard({
          label: t('dash.shiftsWorked'),
          value: i18n.fmtNumber(month.shifts ?? month.present),
          iconName: 'clock',
          tone: 'navy',
          foot: t('dash.myMonth'),
        }),
    statCard({
      label: t('dash.lateMinutes'),
      value: i18n.fmtNumber(month.lateMinutes),
      iconName: 'alert',
      tone: 'orange',
      foot: t('dash.myMonth'),
    }),
    statCard({
      label: t('dash.pendingApprovals'),
      value: i18n.fmtNumber(data.pendingApprovals),
      iconName: 'inbox',
      tone: 'purple',
      foot: t('nav.leaves'),
    }),
  );

  const punch = h(
    'div',
    { class: 'punch-card' },
    h('div', { class: 'punch-clock num', id: 'dash-clock' }, '--:--'),
    h(
      'div',
      { class: 'punch-date' },
      `${i18n.fmtDate(data.date, { weekday: 'long' })}${employee.shift ? ` · ${i18n.lang === 'ar' ? employee.shift.nameAr : employee.shift.nameEn} \u2066${employee.shift.start}–${employee.shift.end}\u2069` : ''}`,
    ),
    h(
      'div',
      { class: 'punch-actions' },
      record?.checkInAt && !record?.checkOutAt
        ? h(
            'button',
            {
              class: 'btn primary lg',
              onclick: async () => {
                try {
                  await api.checkOut({ method: 'web' });
                  toast(t('att.checkedOutAt'), 'success');
                  ctx.refresh();
                } catch (error) {
                  toast(error.message, 'error');
                }
              },
            },
            t('att.checkOut'),
          )
        : !record?.checkInAt
          ? h(
              'button',
              {
                class: 'btn primary lg',
                onclick: () => ctx.navigate('#/attendance/me'),
              },
              t('att.checkIn'),
            )
          : h('span', { class: 'badge green' }, t('att.checkedOutAt')),
    ),
    h(
      'div',
      { class: 'punch-meta' },
      h('div', {}, h('div', { class: 'k' }, t('att.checkIn')), h('div', { class: 'v num' }, i18n.fmtTime(record?.checkInAt))),
      h('div', {}, h('div', { class: 'k' }, t('att.checkOut')), h('div', { class: 'v num' }, i18n.fmtTime(record?.checkOutAt))),
      h(
        'div',
        {},
        h('div', { class: 'k' }, t('att.worked')),
        h('div', { class: 'v num' }, i18n.fmtDuration(record?.workedMinutes || 0)),
      ),
    ),
  );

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

  // What was taken off him this month, in his own name, with the reason the
  // deduction was raised for.
  const deductions = data.deductions || { count: 0, total: 0, items: [] };
  const deductionsCard = card({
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
    {},
    pageHead({
      title: `${t('dash.welcome')}، ${employee.nameAr || employee.nameEn}`,
      sub: i18n.fmtDate(data.date, { weekday: 'long' }),
      actions: ctx.user.employeeId
        ? h(
            'button',
            { class: 'btn primary sm', onclick: () => ctx.navigate('#/attendance/me') },
            t('nav.myAttendance'),
          )
        : null,
    }),
    kpis,
    h('div', { class: 'grid split-1-2', style: { marginBlockStart: '16px' } }, punch, recent),
    h(
      'div',
      { class: 'grid split-1-2', style: { marginBlockStart: '16px' } },
      balances,
      deductionsCard,
    ),
  );
}
