import { api } from '../api.js';
import i18n from '../i18n.js';
import { h, card, pageHead, table, statusBadge, emptyState, field, input, select, toast, modal, confirmDialog, printLetterhead, printFootline, saveBlob, employeePicker, tabbed } from '../ui.js';

const t = (key, fallback) => i18n.t(key, fallback);

/**
 * Payroll runs.
 *
 * While the owner has not confirmed the pay formula, this screen deliberately
 * shows no money: a run can be prepared and its snapshot reviewed, and that is
 * all. The server refuses to approve a run in that state.
 */
export async function renderPayroll(ctx) {
  const data = await api.payrollRuns();

  function openRunForm() {
    const now = new Date();
    const year = input({ type: 'number', value: now.getFullYear() });
    const month = input({ type: 'number', min: 1, max: 12, value: now.getMonth() + 1 });
    const save = h(
      'button',
      {
        class: 'btn primary',
        onclick: async () => {
          try {
            await api.createPayrollRun({ year: Number(year.value), month: Number(month.value) });
            toast(t('pay.created'), 'success');
            dialog.close();
            ctx.refresh();
          } catch (error) {
            toast(error.message, 'error', 5000);
          }
        },
      },
      t('common.save'),
    );
    const dialog = modal({
      title: t('pay.newRun'),
      sub: t('pay.newRunHint'),
      content: [h('div', { class: 'field-row' }, field(t('pay.year'), year), field(t('pay.month'), month))],
      footer: [h('button', { class: 'btn ghost', onclick: () => dialog.close() }, t('common.cancel')), save],
    });
  }

  const notice = data.formulaConfirmed
    ? null
    : card({
        title: t('pay.formulaOpen'),
        sub: t('pay.formulaOpenHint'),
        body: [
          h(
            'ul',
            { class: 'muted', style: { paddingInlineStart: '18px', margin: 0 } },
            (data.pendingQuestions || []).map((question) => h('li', {}, question)),
          ),
        ],
      });

  const listCard = card({
    title: t('pay.title'),
    sub: t('pay.sub'),
    flush: true,
    actions: [h('button', { class: 'btn primary sm', onclick: () => openRunForm() }, t('pay.newRun'))],
    body: table({
      columns: [
        { label: t('pay.period'), render: (row) => `${row.periodYear}-${String(row.periodMonth).padStart(2, '0')}` },
        { label: t('pay.employees'), align: 'end', render: (row) => i18n.fmtNumber(row.lines) },
        { label: t('common.status'), render: (row) => statusBadge(row.status === 'draft' ? 'pending' : row.status) },
        { label: t('pay.formula'), render: (row) => (row.formulaConfirmed ? t('pay.formulaReady') : t('pay.formulaWaiting')) },
        {
          label: '',
          render: (row) =>
            h(
              'button',
              { class: 'btn sm ghost', onclick: () => ctx.navigate(`#/payroll/${row.id}`) },
              t('common.view'),
            ),
        },
      ],
      rows: data.items || [],
      empty: emptyState(t('pay.empty'), t('pay.newRun')),
      search: t('common.searchByName')
    }),
  });

  const incentivesCard = card({
    title: t('pay.incentives'),
    body: h('div', { class: 'grid', style: { gap: '10px' } }, h('div', { class: 'hint' }, t('common.loading'))),
  });

  async function paintIncentives() {
    const box = incentivesCard.querySelector('.grid');
    const now = new Date();
    const year = input({ type: 'number', value: now.getFullYear(), style: { maxWidth: '110px' } });
    const month = input({ type: 'number', min: 1, max: 12, value: now.getMonth() + 1, style: { maxWidth: '90px' } });
    const people = await api.employees({ pageSize: '200' }).catch(() => ({ items: [] }));
    // Searching by name or code: the lab has fifty people and a plain dropdown
    // made the owner scroll to find one.
    const employee = employeePicker({
      options: (people.items || []).map((item) => ({
        value: item.id,
        label: `${item.code} · ${i18n.pick(item, 'name')}`,
      })),
      searchPlaceholder: t('common.searchEmployee', 'ابحث بالاسم أو الكود'),
    });
    const amount = input({ type: 'number', placeholder: t('pay.amount') });
    const reason = input({ placeholder: t('pay.reason') });
    const rowsBox = h('div', { class: 'grid', style: { gap: '6px' } });

    async function reload() {
      const data = await api.payrollIncentives(Number(year.value), Number(month.value)).catch(() => ({ items: [] }));
      async function remove(item) {
        const sure = await confirmDialog({
          title: t('pay.deleteIncentive'),
          text: `${item.nameAr} · ${i18n.fmtNumber(item.amount)} ${t('common.egp')}`,
          confirmLabel: t('common.delete'),
          danger: true,
        });
        if (!sure) return;
        try {
          await api.deletePayrollIncentive(item.id);
          toast(t('pay.incentiveDeleted'), 'success');
          await reload();
        } catch (error) {
          toast(error.message || t('err.generic'), 'error', 5000);
        }
      }
      rowsBox.replaceChildren(
        table({
          search: true,
          columns: [
            { label: t('common.employee'), strong: true, render: (item) => item.nameAr },
            { label: t('common.code'), render: (item) => item.employeeCode },
            { label: t('common.reason'), render: (item) => item.reasonAr },
            { label: t('pay.amount'), align: 'end', render: (item) => i18n.fmtNumber(item.amount) },
            {
              label: '',
              render: (item) =>
                item.frozen
                  ? statusBadge('approved')
                  : h('button', { class: 'btn ghost sm', onclick: () => remove(item) }, t('common.delete')),
            },
          ],
          rows: data.items,
          empty: h('div', { class: 'hint' }, t('pay.noIncentives')),
        }),
      );
    }

    box.replaceChildren(
      h('div', { class: 'hint' }, t('pay.incentivesHint')),
      h('div', { class: 'btn-row' }, h('div', { style: { width: '120px' } }, year), h('div', { style: { width: '100px' } }, month)),
      h('div', { class: 'grid', style: { gap: '8px', marginBlockStart: '8px' } },
        employee.wrap, amount, reason,
        h(
          'button',
          {
            class: 'btn primary sm',
            onclick: async () => {
              try {
                await api.addPayrollIncentive({
                  employee_id: Number(employee.value()),
                  year: Number(year.value),
                  month: Number(month.value),
                  amount: Number(amount.value),
                  reason_ar: reason.value.trim(),
                });
                amount.value = '';
                reason.value = '';
                toast(t('common.saved'), 'success', 2000);
                await reload();
              } catch (error) {
                toast(error.message || t('err.generic'), 'error', 5000);
              }
            },
          },
          t('pay.addIncentive'),
        ),
      ),
          rowsBox,
    );
    year.addEventListener('change', reload);
    month.addEventListener('change', reload);
    await reload();
  }

  paintIncentives();

  // The bank's own sheet: whoever is on it, in its order, is in the monthly file.
  const templateBox = h('div', { class: 'grid', style: { gap: '10px' } }, h('div', { class: 'hint' }, t('common.loading')));
  const templateCard = card({ title: t('bank.template'), sub: t('bank.templateSub'), body: templateBox });

  function paintTemplate({ template, canUpload }) {
    const picker = h('input', { type: 'file', accept: '.xlsx', hidden: true });
    const upload = h('button', { class: 'btn primary sm', type: 'button', onclick: () => picker.click() }, template ? t('bank.replace') : t('bank.upload'));
    picker.addEventListener('change', async () => {
      const file = picker.files[0];
      if (!file) return;
      upload.disabled = true;
      try {
        const bytes = new Uint8Array(await file.arrayBuffer());
        let binary = '';
        for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
        const result = await api.uploadBankTemplate({ filename: file.name, file: btoa(binary) });
        toast(t('bank.uploaded').replace('{n}', i18n.fmtNumber(result.template.people)), 'success', 5000);
        paintTemplate(result);
      } catch (error) {
        toast(error.message || t('err.generic'), 'error', 7000);
        upload.disabled = false;
        picker.value = '';
      }
    });
    const names = (title, items) =>
      items.length
        ? h('div', { class: 'notice' }, h('b', {}, `${title}: ${i18n.fmtNumber(items.length)}`),
            h('ul', { style: { margin: '6px 0 0', paddingInlineStart: '18px' } }, items.map((item) => h('li', {}, item))))
        : null;
    templateBox.replaceChildren(
      ...[
        template
          ? h('div', {}, h('b', {}, template.filename),
              h('div', { class: 'hint' }, `${i18n.fmtDateTime(`${template.uploadedAt.replace(' ', 'T')}Z`)} · ${t('bank.matched')
                .replace('{m}', i18n.fmtNumber(template.matched)).replace('{n}', i18n.fmtNumber(template.people))}`))
          : h('div', { class: 'hint' }, t('bank.none')),
        template ? names(t('bank.outside'), template.outside.map((row) => `${row.name} · ${row.code}${row.noAccount ? ` · ${t('bank.noAccount')}` : ''}`)) : null,
        template ? names(t('bank.unknown'), template.unknown) : null,
        h('div', { class: 'btn-row' },
          canUpload ? upload : null,
          canUpload ? picker : null,
          template ? h('a', { class: 'btn ghost sm', href: api.bankTemplateUrl(), download: '' }, t('bank.download')) : null),
      ].filter(Boolean),
    );
  }
  api.bankTemplate().then(paintTemplate).catch(() => templateCard.remove());

  return h(
    'div',
    {},
    pageHead({
      title: t('pay.title'),
      sub: t('pay.sub'),
      // One door to the board that says what is missing before the month is run.
      actions: h(
        'button',
        { class: 'btn ghost sm', onclick: () => ctx.navigate('#/payroll/readiness') },
        t('payroll.readinessLink', 'جاهزية المرتبات'),
      ),
    }),
    notice ? h('div', { style: { marginBlockEnd: '16px' } }, notice) : null,
    tabbed({
      key: 'payroll',
      tabs: [
        { id: 'months', label: t('pay.tab.months'), body: [listCard] },
        { id: 'bonus', label: t('pay.tab.bonus'), body: [incentivesCard] },
        { id: 'bank', label: t('bank.template'), body: [templateCard] },
      ],
    }),
  );
}

export async function renderPayrollRun(ctx) {
  const id = Number(ctx.params[0]);
  const data = await api.payrollRun(id);
  const run = data.run;

  const rowsForTotals = data.lines || [];
  const sum = (key, get = (row) => Number(row[key] || 0)) => rowsForTotals.reduce((total, row) => total + get(row), 0);
  const money = (value) => i18n.fmtNumber(Number(value || 0));
  // What is still to leave the treasury: an advance was already handed over.
  const treasuryTotal = sum('payableAmount', (row) => Number(row.payableAmount ?? row.netAmount ?? 0));
  const advanceTotal = sum('advanceAmount');
  const totals = {
    paidShifts: sum('paidShifts'),
    scheduledShifts: sum('scheduledShifts'),
    workedShifts: sum('workedShifts'),
    leaveShifts: sum('leaveShifts'),
    absentShifts: sum('absentShifts'),
    absence: sum('absenceDeduction', (row) => Number(row.breakdown?.absenceDeduction || 0)),
    overtime: sum('overtimeAmount'),
    lateness: sum('latenessAmount'),
    incentives: sum('incentiveAmount'),
    insurance: sum('insuranceAmount'),
    loan: sum('loanAmount'),
    approved: sum('deductionAmount'),
    net: sum('netAmount'),
  };
  const printedAt = new Date().toLocaleString(i18n.locale?.() === 'en' ? 'en-GB' : 'ar-EG', {
    dateStyle: 'short',
    timeStyle: 'short',
  });

  const lines_have_hourly = (data.lines || []).some((row) => row.payBasis === 'hourly');

  const lines = table({
    columns: [
      // Pinned so the row's name and code stay visible while the wide sheet
      // scrolls sideways to الصافي.
      { label: t('common.code'), sticky: true, render: (row) => row.employeeCode },
      { label: t('common.employee'), sticky: true, render: (row) => i18n.pick(row, 'name') },
      { label: t('pay.basis'), render: (row) => t(`pay.basis.${row.payBasis || 'per_shift'}`) },
      {
        label: t('pay.rate'),
        align: 'end',
        render: (row) => {
          if (row.payBasis === 'monthly') return row.monthlySalary == null ? '—' : i18n.fmtNumber(row.monthlySalary);
          // An hourly line is paid by the price of an hour, not of a shift.
          if (row.payBasis === 'hourly') {
            return row.hourlyRate == null ? '—' : `${i18n.fmtNumber(row.hourlyRate)} ${t('pay.perHour')}`;
          }
          return row.shiftRate == null ? '—' : i18n.fmtNumber(row.shiftRate);
        },
      },
      // Hours only matter on a run that has an hourly line; the column stays out
      // of the sheet otherwise.
      ...(lines_have_hourly
        ? [
            {
              label: t('pay.hoursColumn', 'ساعات العمل'),
              align: 'end',
              render: (row) =>
                row.payBasis === 'hourly' ? i18n.fmtNumber(row.workedHours ?? 0) : '—',
            },
          ]
        : []),
      // «مدفوعة» is the count that prices the gross: worked days plus paid leave.
      { label: t('pay.paidShiftsSplit'), align: 'end', render: (row) => i18n.fmtNumber(row.paidShifts) },
      { label: t('pay.scheduled'), align: 'end', render: (row) => i18n.fmtNumber(row.scheduledShifts) },
      { label: t('pay.worked'), align: 'end', render: (row) => i18n.fmtNumber(row.workedShifts) },
      { label: t('pay.leave'), align: 'end', render: (row) => i18n.fmtNumber(row.leaveShifts) },
      { label: t('pay.absent'), align: 'end', render: (row) => i18n.fmtNumber(row.absentShifts) },
      // No amount column at all while the formula is open.
      ...(data.formulaConfirmed
        ? [
            // The gross, before anything is taken off. Without it the net on the
            // line cannot be checked: an hourly line is hours × rate, and the
            // reader has to see that product.
            {
              label: t('pay.gross'),
              align: 'end',
              render: (row) => i18n.fmtNumber(row.grossAmount ?? 0),
            },
            // Absence is charged at three times the shift price; show the money
            // next to the day count so the net can be added up by eye.
            {
              label: t('pay.absenceDeduction'),
              align: 'end',
              render: (row) => {
                const amount = Number(row.breakdown?.absenceDeduction || 0);
                if (!amount) return '—';
                const days = Number(row.absentShifts || 0);
                return h(
                  'span',
                  { style: { whiteSpace: 'nowrap' }, title: days ? `${i18n.fmtNumber(days)} ${t('pay.absent')} × 3` : '' },
                  `−\u00A0${i18n.fmtNumber(amount)}`,
                );
              },
            },
            // What the month added for overtime and took for lateness, so the
            // net on this line can be reconciled by hand.
            {
              label: t('pay.overtime'),
              align: 'end',
              render: (row) => {
                const amount = Number(row.overtimeAmount || 0);
                if (!amount) return '—';
                const hours = Number(row.overtimeHours || 0);
                return h(
                  'span',
                  { style: { whiteSpace: 'nowrap' }, title: hours ? `${i18n.fmtNumber(hours)} ${t('common.hours')}` : '' },
                  i18n.fmtNumber(amount),
                );
              },
            },
            {
              label: t('pay.lateness'),
              align: 'end',
              render: (row) => {
                const amount = Number(row.latenessAmount || 0);
                if (!amount) return '—';
                const hours = Number(row.lateHours || 0);
                return h(
                  'span',
                  { style: { whiteSpace: 'nowrap' }, title: hours ? `${i18n.fmtNumber(hours)} ${t('common.hours')}` : '' },
                  `−\u00A0${i18n.fmtNumber(amount)}`,
                );
              },
            },
            {
              label: t('pay.incentives'),
              align: 'end',
              render: (row) => (row.incentiveAmount == null ? '—' : i18n.fmtNumber(row.incentiveAmount)),
            },
            {
              label: t('pay.insurance'),
              align: 'end',
              render: (row) => (row.insuranceAmount == null ? '—' : i18n.fmtNumber(row.insuranceAmount)),
            },
            {
              label: t('pay.loanDeduction'),
              align: 'end',
              render: (row) => (row.loanAmount ? i18n.fmtNumber(row.loanAmount) : '—'),
            },
            // Deductions a manager raised and the owner approved for this month.
            {
              label: t('pay.managerDeduction', 'خصم معتمد'),
              align: 'end',
              render: (row) => {
                const total = Number(row.deductionAmount || 0);
                if (!total) return '—';
                const reasons = (row.deductionItems || []).map((item) => item.reasonAr).filter(Boolean);
                return h('span', { title: reasons.join(' · ') }, i18n.fmtNumber(total));
              },
            },
            {
              label: t('pay.net'),
              align: 'end',
              // The arithmetic behind the net, so a line whose net looks lower
              // than its gross explains itself without another column.
              render: (row) => {
                const breakdown = row.breakdown || {};
                // Two decimals in the arithmetic, so the parts add up to the net
                // exactly instead of drifting by a pound on rounding.
                const money = (value) => i18n.fmtNumber(Number(value || 0), 2);
                const parts = [`${t('pay.gross')} ${money(row.grossAmount)}`];
                if (Number(row.overtimeAmount || 0)) parts.push(`+ ${t('pay.overtime')} ${money(row.overtimeAmount)}`);
                if (Number(row.incentiveAmount || 0)) parts.push(`+ ${t('pay.incentives')} ${money(row.incentiveAmount)}`);
                if (Number(breakdown.absenceDeduction || 0)) parts.push(`− ${t('pay.absent')} ${money(breakdown.absenceDeduction)}`);
                if (Number(row.latenessAmount || 0)) parts.push(`− ${t('pay.lateness')} ${money(row.latenessAmount)}`);
                if (Number(breakdown.earlyDepartureDeduction || 0))
                  parts.push(`− ${t('att.early')} ${money(breakdown.earlyDepartureDeduction)}`);
                if (Number(row.insuranceAmount || 0)) parts.push(`− ${t('pay.insurance')} ${money(row.insuranceAmount)}`);
                if (Number(row.loanAmount || 0)) parts.push(`− ${t('pay.loanDeduction')} ${money(row.loanAmount)}`);
                if (Number(row.deductionAmount || 0)) parts.push(`− ${t('pay.managerDeduction')} ${money(row.deductionAmount)}`);
                return h('span', { title: parts.join(' · ') }, i18n.fmtNumber(row.netAmount));
              },
            },
          ]
        : []),
      // A line the engine could not price says so on the line itself.
      {
        label: '',
        render: (row) =>
          row.missingRate
            ? h(
                'span',
                { class: 'pill danger', title: t('pay.missingPriceLine', 'الشفت من غير سعر') },
                t('pay.missingPriceLine', 'الشفت من غير سعر'),
              )
            : '',
      },
      // One employee's sheet, on its own: for the person who asks for his paper
      // again. Only the accounts the owner named get this column.
      ...(data.canPrintPayslips && ['approved', 'paid'].includes(run.status)
        ? [
            {
              label: '',
              render: (row) =>
                h(
                  'button',
                  {
                    class: 'btn ghost sm no-print',
                    type: 'button',
                    title: t('pay.payslipPdfHint', 'نزّل قسيمة هذا الموظف لوحده'),
                    onclick: async () => {
                      try {
                        const { blob, filename } = await api.payslipPdf(row.id);
                        saveBlob(blob, filename);
                        toast(t('pay.payslipSaved', 'القسيمة نزلت على جهازك'), 'success');
                      } catch (error) {
                        toast(error.message || t('err.generic'), 'error', 5000);
                      }
                    },
                  },
                  t('pay.payslipPdf'),
                ),
            },
          ]
        : []),
    ],
    rows: data.lines || [],
    empty: emptyState(t('common.noData'), ''),
    // The same sums a treasury hand-off needs, and what repeats at the foot of
    // every printed page.
    footer: data.formulaConfirmed
      ? [
          '',
          advanceTotal ? t('pay.netTotal', 'إجمالي الصافي') : t('pay.treasuryTotal'),
          '',
          '',
          i18n.fmtNumber(totals.paidShifts),
          i18n.fmtNumber(totals.scheduledShifts),
          i18n.fmtNumber(totals.workedShifts),
          i18n.fmtNumber(totals.leaveShifts),
          i18n.fmtNumber(totals.absentShifts),
          totals.absence ? `−\u00A0${money(totals.absence)}` : '—',
          totals.overtime ? money(totals.overtime) : '—',
          totals.lateness ? `−\u00A0${money(totals.lateness)}` : '—',
          totals.incentives ? money(totals.incentives) : '—',
          totals.insurance ? money(totals.insurance) : '—',
          totals.loan ? money(totals.loan) : '—',
          totals.approved ? money(totals.approved) : '—',
          money(totals.net),
          '',
          '',
        ]
      : undefined,
      search: t('common.searchByName')
    });

  // The run cannot be approved while a line has no price: say it here, in the
  // same words the server would refuse with.
  const gaps = data.priceGaps || { count: 0, lines: [] };
  const blocked = run.status === 'draft' && gaps.count > 0;
  const gapBanner = blocked
    ? h(
        'div',
        {
          class: 'card card-pad',
          style: { marginBlockEnd: '16px', borderInlineStart: '4px solid var(--danger, #b42318)' },
        },
        h('div', { style: { fontWeight: '700', marginBlockEnd: '6px' } }, t('pay.blockedTitle', 'الكشف مش هيتعمد كده')),
        h(
          'div',
          { class: 'hint', style: { color: 'var(--danger, #b42318)' } },
          `${t('pay.blockedBody', 'فيه سطور من غير سعر شفت، فلازم تحدد الأسعار الأول:')} ${gaps.count}`,
        ),
        h(
          'ul',
          { class: 'hint', style: { marginBlockStart: '8px' } },
          ...gaps.lines.map((line) =>
            h(
              'li',
              {},
              line.monthlyNoSalary
                ? `${line.employeeCode} ${line.nameAr} — ${t('pay.blockedMonthly', 'شهري بدون راتب شهري ولا سعر للشفت المسند')}`
                : `${line.employeeCode} ${line.nameAr} — ${t('pay.blockedShift', 'شفت')} ${(line.shiftNames || []).join(' · ') || '—'}${
                    line.days ? ` — ${line.days} ${t('common.days', 'يوم')}` : ''
                  }`,
            ),
          ),
        ),
      )
    : null;

  // The paper version: the shared letterhead carries the two logos, the month,
  // and who printed it; the footline carries the treasury total.
  const printHeader = printLetterhead({
    title: t('pay.printTitle'),
    meta: [
      `${t('pay.period')} ${run.periodYear}-${String(run.periodMonth).padStart(2, '0')}`,
      t(`status.${run.status}`, run.status),
    ],
    user: ctx.user,
    // The run carries its company; fall back to the account's company so the
    // letterhead is never blank above the title.
    company: run.companyAr ? { nameAr: run.companyAr, nameEn: run.companyEn } : ctx.meta?.company,
  });
  const printFooter = printFootline({
    total: { label: t('pay.treasuryTotal'), value: `${money(treasuryTotal)} · ${rowsForTotals.length} ${t('rep.employees')}` },
    user: ctx.user,
  });

  return h(
    'div',
    { class: 'payroll-run-sheet' },
    printHeader,
    pageHead({
      title: `${t('pay.period')} ${run.periodYear}-${String(run.periodMonth).padStart(2, '0')}`,
      sub: t('pay.sub'),
      actions: h(
        'div',
        { class: 'btn-row' },
        run.status === 'draft' && ctx.user.role === 'super_admin'
          ? h(
              'button',
              {
                class: 'btn primary sm',
                disabled: blocked,
                title: blocked ? t('pay.blockedApprove', 'مينفعش يتعمد وفيه شفت من غير سعر') : '',
                onclick: async () => {
                  const ok = await confirmDialog({
                    title: t('pay.approveRun'),
                    text: t('pay.approveRunConfirm'),
                    confirmLabel: t('common.approve'),
                    cancelLabel: t('common.back'),
                  });
                  if (!ok) return;
                  try {
                    await api.approvePayrollRun(run.id);
                    toast(t('pay.runApproved'), 'success');
                    ctx.navigate('#/payroll');
                  } catch (error) {
                    toast(error.message || t('err.generic'), 'error', 5000);
                  }
                },
              },
              t('pay.approveRun'),
            )
          : null,
        data.canPrintPayslips && ['approved', 'paid'].includes(run.status)
          ? h(
              'button',
              {
                class: 'btn ghost sm',
                type: 'button',
                title: t('pay.monthPayslipsHint', 'ملف واحد فيه قسيمة كل موظف، كل واحد في صفحة'),
                onclick: async () => {
                  try {
                    const { blob, filename } = await api.runPayslipsPdf(run.id);
                    saveBlob(blob, filename);
                    toast(t('pay.monthPayslipsSaved', 'ملف القسايم نزل على جهازك'), 'success');
                  } catch (error) {
                    toast(error.message || t('err.generic'), 'error', 5000);
                  }
                },
              },
              t('pay.monthPayslipsPdf'),
            )
          : null,
        ['approved', 'paid'].includes(run.status)
          ? h(
              'button',
              {
                class: 'btn ghost sm',
                type: 'button',
                title: t('pay.bankFileHint'),
                onclick: async () => {
                  try {
                    const { blob, filename } = await api.bankFile(run.id);
                    const url = URL.createObjectURL(blob);
                    const save = document.createElement('a');
                    save.href = url;
                    save.download = filename;
                    document.body.appendChild(save);
                    save.click();
                    save.remove();
                    setTimeout(() => URL.revokeObjectURL(url), 10000);
                    toast(t('pay.bankSaved', 'الملف نزل على جهازك'), 'success');
                  } catch (error) {
                    const outside = error.details?.outside;
                    const missing = outside || error.details?.missing;
                    if (Array.isArray(missing) && missing.length) {
                      const dialog = modal({
                        title: outside ? t('bank.outsideTitle') : t('pay.bankMissingTitle'),
                        content: h(
                          'div',
                          {},
                          h(
                            'p',
                            { class: 'muted' },
                            outside ? error.message : t('pay.bankMissingLead').replace('{n}', String(missing.length)),
                          ),
                          h(
                            'ul',
                            { style: { marginBlockStart: '8px', paddingInlineStart: '18px' } },
                            ...missing.map((row) => h('li', {}, `${row.name} · ${row.code}`)),
                          ),
                        ),
                        footer: h(
                          'button',
                          { class: 'btn primary', onclick: () => dialog.close() },
                          t('common.close', 'تمام'),
                        ),
                      });
                      return;
                    }
                    toast(error.message || t('err.generic'), 'error', 6000);
                  }
                },
              },
              t('pay.bankFile', 'ملف تحويل المرتبات'),
            )
          : null,
        ['approved', 'paid'].includes(run.status)
          ? h(
              'a',
              {
                class: 'btn ghost sm',
                href: api.bankFileUrl(run.id, 'csv'),
                download: '',
                title: t('pay.bankCsv', 'CSV للخزينة'),
              },
              t('pay.bankCsv', 'CSV للخزينة'),
            )
          : null,
        run.status === 'draft'
          ? h(
              'button',
              {
                class: 'btn ghost sm',
                onclick: async () => {
                  const ok = await confirmDialog({
                    title: t('pay.recompute', 'احسب تاني'),
                    text: t('pay.recomputeConfirm'),
                    confirmLabel: t('pay.recompute', 'احسب تاني'),
                    cancelLabel: t('common.back'),
                  });
                  if (!ok) return;
                  try {
                    const result = await api.recomputePayrollRun(run.id);
                    toast(
                      `${t('pay.recomputed', 'الكشف اتحسب تاني')} · ${result.employees} ${t('rep.employees', 'موظف')}`,
                      'success',
                    );
                    ctx.refresh();
                  } catch (error) {
                    toast(error.message || t('err.generic'), 'error', 5000);
                  }
                },
              },
              t('pay.recompute', 'احسب تاني'),
            )
          : null,
        run.status === 'draft'
          ? h(
              'button',
              {
                class: 'btn danger sm',
                onclick: async () => {
                  const ok = await confirmDialog({
                    title: t('pay.deleteRun'),
                    text: t('pay.deleteRunConfirm'),
                    confirmLabel: t('common.confirm'),
                    cancelLabel: t('common.back'),
                    danger: true,
                  });
                  if (!ok) return;
                  try {
                    await api.deletePayrollRun(run.id);
                    toast(t('pay.runDeleted'), 'success');
                    ctx.navigate('#/payroll');
                  } catch (error) {
                    toast(error.message, 'error', 5000);
                  }
                },
              },
              t('pay.deleteRun'),
            )
          : null,
        h('button', { class: 'btn ghost sm', onclick: () => ctx.navigate('#/payroll') }, t('common.back')),
      ),
    }),
    h(
      'div',
      { style: { marginBlockEnd: '16px' } },
      card({
        title: t('pay.formula'),
        sub: run.formulaConfirmed ? t('pay.formulaReady') : t('pay.formulaWaiting'),
        body: run.formulaConfirmed
          ? [h('div', { class: 'hint' }, t(`pay.formulaVersion.${run.formulaVersion}`, run.formulaVersion))]
          : [
              h(
                'ul',
                { class: 'muted', style: { paddingInlineStart: '18px', margin: 0 } },
                (data.pendingQuestions || []).map((question) => h('li', {}, question)),
              ),
            ],
      }),
    ),
    card({ title: t('pay.lines'), flush: true, body: lines }),
    printFooter,
  );
}
