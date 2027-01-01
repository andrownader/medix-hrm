import { api } from '../api.js';
import i18n from '../i18n.js';
import { h, icon, card, pageHead, table, statusBadge, toneBadge, emptyState, field, input, select, toast, modal, confirmDialog, printLetterhead, printFootline, saveBlob, employeePicker, tabbed } from '../ui.js';
import { percentText } from '../month-picker.js';
import { pdfLink } from '../pdf-link.js';
import { openDaysNote, openDaysSentence } from '../open-days.js';
import { monthWorkCard } from './month-work.js';
import { fill, shortText } from './loan-page.js';

const t = (key, fallback) => i18n.t(key, fallback);

/** Where a month stands, in one badge: with finance, with the owner, or approved. */
const turnBadge = (run) =>
  run.turn === 'done' ? statusBadge(run.status) : toneBadge(t(`pay.turn.${run.turn}`), run.turn === 'owner' ? 'blue' : 'orange');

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
    actions: data.can.prepare ? [h('button', { class: 'btn primary sm', onclick: () => openRunForm() }, t('pay.newRun'))] : null,
    body: table({
      columns: [
        { label: t('pay.period'), render: (row) => `${row.periodYear}-${String(row.periodMonth).padStart(2, '0')}` },
        { label: t('pay.employees'), align: 'end', render: (row) => i18n.fmtNumber(row.lines) },
        { label: t('common.status'), render: turnBadge },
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
      empty: emptyState(t('pay.empty'), data.can.prepare ? t('pay.newRunHint') : t('pay.emptyOwner')),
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
    const people = data.can.prepare ? await api.employees({ pageSize: '200' }).catch(() => ({ items: [] })) : { items: [] };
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
      const bonuses = await api.payrollIncentives(Number(year.value), Number(month.value)).catch(() => ({ items: [] }));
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
            // The owner's own are here to be read: finance cannot change them.
            { label: t('common.reason'), render: (item) => (item.bonusKind ? [item.reasonAr, ' ', toneBadge(`${t(`bonus.kind.${item.bonusKind}`)} · ${t('bonus.fromOwner')}`, 'blue')] : item.reasonAr) },
            { label: t('pay.amount'), align: 'end', render: (item) => i18n.fmtNumber(item.amount) },
            {
              label: '',
              render: (item) =>
                item.frozen
                  ? statusBadge('approved')
                  : data.can.prepare && !item.bonusKind && h('button', { class: 'btn ghost sm', onclick: () => remove(item) }, t('common.delete')),
            },
          ],
          rows: bonuses.items,
          empty: h('div', { class: 'hint' }, t('pay.noIncentives')),
        }),
      );
    }

    box.replaceChildren(...[
      h('div', { class: 'hint' }, data.can.prepare ? t('pay.incentivesHint') : t('pay.bonusReadOnly')),
      h('div', { class: 'btn-row' }, h('div', { style: { width: '120px' } }, year), h('div', { style: { width: '100px' } }, month)),
      data.can.prepare && h('div', { class: 'grid', style: { gap: '8px', marginBlockStart: '8px' } },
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
    ].filter(Boolean));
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

  // For the month being prepared now: the newest one that is not approved, else this one.
  const today = new Date();
  const open = (data.items || []).find((run) => run.turn !== 'done');
  const workCard = await monthWorkCard({ year: open?.periodYear ?? today.getFullYear(), month: open?.periodMonth ?? today.getMonth() + 1, picker: true });

  return h(
    'div',
    {},
    pageHead({
      title: t('pay.title'),
      sub: t('pay.sub'),
    }),
    notice ? h('div', { style: { marginBlockEnd: '16px' } }, notice) : null,
    tabbed({
      key: 'payroll',
      tabs: [
        { id: 'months', label: t('pay.tab.months'), body: [listCard] },
        { id: 'work', label: t('pay.tab.work'), body: [workCard] },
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
    bonuses: sum('bonusAmount'),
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

  const show = (value) => i18n.fmtNumber(Number(value || 0), Number.isInteger(Number(value || 0)) ? 0 : 2);
  const takes = (value) => (Number(value || 0) ? `−\u00A0${show(value)}` : '—');
  /** An amount one of the four rules came to, with how it was worked out on hover. */
  const ruleCell = (row, key, value, text) => {
    if (!Number(value || 0)) return '—';
    const how = (row.ruleRows?.[key] || []).map((part) => (i18n.lang === 'ar' ? part.reasonAr : part.reasonEn)).join('\n');
    return h('span', { class: 'nowrap', title: how }, text);
  };
  const anyLine = (key) => rowsForTotals.some((row) => Number(row[key] || 0) > 0);

  const columns = [
      // Pinned so the row's name and code stay visible while the wide sheet
      // scrolls sideways to الصافي.
      { label: t('common.code'), sticky: true, render: (row) => row.employeeCode },
      { label: t('common.employee'), sticky: true, render: (row) => i18n.pick(row, 'name'), total: advanceTotal ? t('pay.netTotal', 'إجمالي الصافي') : t('pay.treasuryTotal') },
      {
        label: t('pay.basis'),
        render: (row) => (row.payByPercent ? h('span', { class: 'nowrap' }, `${t('pay.basis.percentShort')} ${percentText(row.workPercent || 0)}`) : t(`pay.basis.${row.payBasis || 'per_shift'}`)),
      },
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
      // A share of the work, only on a month with somebody paid that way.
      ...((data.lines || []).some((row) => row.payByPercent)
        ? [
            {
              label: t('pay.workAmount'),
              align: 'end',
              render: (row) => (row.missingWork ? h('span', { class: 'pill danger' }, t('payroll.notPriced')) : row.payByPercent && row.workAmount != null ? show(row.workAmount) : '—'),
              total: show(sum('workAmount')),
            },
            { label: t('pay.workShare'), align: 'end', render: (row) => (row.payByPercent ? show(row.workShare) : '—'), total: show(sum('workShare')) },
          ]
        : []),
      // «مدفوعة» is the count that prices the gross: worked days plus paid leave.
      { label: t('pay.paidShiftsSplit'), align: 'end', render: (row) => i18n.fmtNumber(row.paidShifts), total: i18n.fmtNumber(totals.paidShifts) },
      { label: t('pay.scheduled'), align: 'end', render: (row) => i18n.fmtNumber(row.scheduledShifts), total: i18n.fmtNumber(totals.scheduledShifts) },
      { label: t('pay.worked'), align: 'end', render: (row) => i18n.fmtNumber(row.workedShifts), total: i18n.fmtNumber(totals.workedShifts) },
      { label: t('pay.leave'), align: 'end', render: (row) => i18n.fmtNumber(row.leaveShifts), total: i18n.fmtNumber(totals.leaveShifts) },
      // Approved leave charged to pay: not in «إجازة», because that one is paid.
      ...(anyLine('unpaidLeaveDays')
        ? [
            {
              label: t('pay.unpaidLeave'),
              align: 'end',
              render: (row) =>
                row.unpaidLeaveDays
                  ? h('span', { class: 'nowrap', title: t('pay.unpaidLeaveWhy') },
                      `${i18n.fmtNumber(row.unpaidLeaveDays)} ${t('pay.unpaidLeaveDays')}${row.unpaidLeaveAmount ? ` · ${takes(row.unpaidLeaveAmount)}` : ''}`)
                  : '—',
              total: i18n.fmtNumber(sum('unpaidLeaveDays')),
            },
          ]
        : []),
      { label: t('pay.absent'), align: 'end', render: (row) => i18n.fmtNumber(row.absentShifts), total: i18n.fmtNumber(totals.absentShifts) },
      // One punch of two: neither paid nor an absence, until somebody completes it.
      ...(anyLine('openDays')
        ? [
            {
              label: t('pay.openDays'),
              align: 'end',
              render: (row) =>
                row.openDays
                  ? h('span', { class: 'nowrap', title: t('pay.openDaysWhy') }, `${i18n.fmtNumber(row.openDays)}${row.openDayAmount ? ` · ${takes(row.openDayAmount)}` : ''}`)
                  : '—',
              total: i18n.fmtNumber(sum('openDays')),
            },
          ]
        : []),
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
              total: money(sum('grossAmount')),
            },
            // What each rule came to, next to its count: the net adds up by eye.
            {
              label: t('pay.absenceDeduction'),
              align: 'end',
              render: (row) => ruleCell(row, 'absence', row.breakdown?.absenceDeduction, takes(row.breakdown?.absenceDeduction)),
              total: totals.absence ? takes(totals.absence) : '—',
            },
            {
              label: t('pay.overtime'),
              align: 'end',
              render: (row) => ruleCell(row, 'overtime', row.overtimeAmount, show(row.overtimeAmount)),
              total: totals.overtime ? money(totals.overtime) : '—',
            },
            {
              label: t('pay.lateness'),
              align: 'end',
              render: (row) => ruleCell(row, 'late', row.latenessAmount, takes(row.latenessAmount)),
              total: totals.lateness ? takes(totals.lateness) : '—',
            },
            {
              label: t('pay.earlyDeduction'),
              align: 'end',
              render: (row) => ruleCell(row, 'early', row.earlyAmount, takes(row.earlyAmount)),
              total: sum('earlyAmount') ? takes(sum('earlyAmount')) : '—',
            },
            {
              label: t('pay.incentives'),
              align: 'end',
              render: (row) => (row.incentiveAmount == null ? '—' : i18n.fmtNumber(row.incentiveAmount)),
              total: totals.incentives ? money(totals.incentives) : '—',
            },
            // What the owner gave, beside the incentives and never inside them.
            ...(totals.bonuses
              ? [
                  {
                    label: t('pay.bonuses'),
                    align: 'end',
                    render: (row) =>
                      row.bonusAmount
                        ? h('span', { class: 'nowrap', title: row.bonusItems.map((item) => `${t(`bonus.kind.${item.kind}`)}: ${item.reason_ar} ${show(item.amount)}`).join('\n') }, show(row.bonusAmount))
                        : '—',
                    total: show(totals.bonuses),
                  },
                ]
              : []),
            {
              label: t('pay.insurance'),
              align: 'end',
              render: (row) => (row.insuranceAmount == null ? '—' : i18n.fmtNumber(row.insuranceAmount)),
              total: totals.insurance ? money(totals.insurance) : '—',
            },
            {
              label: t('pay.loanDeduction'),
              align: 'end',
              // What was taken, beside what was due when the pay did not cover it.
              render: (row) =>
                Number(row.loanDue || 0) > Number(row.loanAmount || 0)
                  ? h('span', { class: 'nowrap', title: shortText({ due: row.loanDue, amount: row.loanAmount }) }, fill('loan.shortSum', { taken: show(row.loanAmount), due: show(row.loanDue) }))
                  : row.loanAmount ? i18n.fmtNumber(row.loanAmount) : '—',
              total: totals.loan ? money(totals.loan) : '—',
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
              total: totals.approved ? money(totals.approved) : '—',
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
                if (Number(row.bonusAmount || 0)) parts.push(`+ ${t('pay.bonuses')} ${money(row.bonusAmount)}`);
                if (Number(breakdown.absenceDeduction || 0)) parts.push(`− ${t('pay.absent')} ${money(breakdown.absenceDeduction)}`);
                if (Number(row.latenessAmount || 0)) parts.push(`− ${t('pay.lateness')} ${money(row.latenessAmount)}`);
                if (Number(breakdown.earlyDepartureDeduction || 0))
                  parts.push(`− ${t('att.early')} ${money(breakdown.earlyDepartureDeduction)}`);
                if (Number(row.unpaidLeaveAmount || 0)) parts.push(`− ${t('pay.unpaidLeave')} ${money(row.unpaidLeaveAmount)}`);
                if (Number(row.openDayAmount || 0)) parts.push(`− ${t('pay.openDays')} ${money(row.openDayAmount)}`);
                if (Number(row.insuranceAmount || 0)) parts.push(`− ${t('pay.insurance')} ${money(row.insuranceAmount)}`);
                if (Number(row.loanAmount || 0)) parts.push(`− ${t('pay.loanDeduction')} ${money(row.loanAmount)}`);
                if (Number(row.deductionAmount || 0)) parts.push(`− ${t('pay.managerDeduction')} ${money(row.deductionAmount)}`);
                return h('span', { title: parts.join(' · ') }, i18n.fmtNumber(row.netAmount));
              },
              total: money(totals.net),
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
      // again, for whoever may print payroll.
      ...(data.can.print && ['approved', 'paid'].includes(run.status)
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
  ];

  const lines = table({
    columns,
    rows: data.lines || [],
    empty: emptyState(t('common.noData'), ''),
    // The same sums a treasury hand-off needs, and what repeats at the foot of
    // every printed page.
    footer: data.formulaConfirmed ? columns.map((column) => column.total ?? '') : undefined,
    search: t('common.searchByName'),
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
          `${gaps.lines.every((line) => line.workMissing) ? t('pay.blockedWorkBody') : t('pay.blockedBody', 'فيه سطور من غير سعر شفت، فلازم تحدد الأسعار الأول:')} ${gaps.count}`,
        ),
        h(
          'ul',
          { class: 'hint', style: { marginBlockStart: '8px' } },
          ...gaps.lines.map((line) =>
            h(
              'li',
              {},
              line.workMissing
                ? `${line.employeeCode} ${i18n.pick(line, 'name')} — ${t('pay.blockedWork')}`
                : line.outsideNoPay
                ? `${line.employeeCode} ${i18n.pick(line, 'name')} — ${t('pay.blockedOutside')}`
                : line.monthlyNoSalary
                ? `${line.employeeCode} ${line.nameAr} — ${t('pay.blockedMonthly', 'شهري بدون راتب شهري ولا سعر للشفت المسند')}`
                : `${line.employeeCode} ${line.nameAr} — ${(line.shiftNames || []).join(' · ') || t('pay.blockedShift', 'شفت')}${
                    line.days ? ` — ${line.days} ${t('common.days', 'يوم')}` : ''
                  }`,
            ),
          ),
        ),
      )
    : null;

  // Whose pay does not cover his instalment: read before the month is sent, and after.
  const short = data.shortOfLoan || [];
  const shortCard = short.length
    ? h(
        'div',
        { class: 'card card-pad turn-note loan-short no-print', role: 'status' },
        icon('wallet', { size: 20 }),
        h(
          'div',
          {},
          h('b', {}, `${t('pay.loanShortTitle')}: ${i18n.fmtNumber(short.length)}`),
          h('span', { class: 'hint' }, t('pay.loanShortHint')),
          h('ul', { class: 'hint' }, short.map((row) => h('li', {}, `${row.employeeCode} ${i18n.pick(row, 'name')} — ${shortText(row)}`))),
        ),
      )
    : null;
  const shortWords = short.length ? ` ${fill('pay.loanShortConfirm', { n: i18n.fmtNumber(short.length) })}` : '';
  // Said before the month is sent and again before it is approved; it stops neither.
  const openNote = run.status === 'draft'
    ? openDaysNote(ctx, data.openDays, {
        month: `${run.periodYear}-${String(run.periodMonth).padStart(2, '0')}`,
        canComplete: (ctx.user?.permissions || []).includes('attendance.manage') || ctx.user?.role === 'super_admin',
      })
    : null;
  const openSentence = openDaysSentence(data.openDays);
  /** Somebody checked out, or a shift ended, while the month was on the screen: show it as it is now. */
  const onRefused = (error) => {
    toast(error.message || t('err.generic'), 'error', 7000);
    if (error.details?.repriced) ctx.refresh();
  };

  // Finance types what the work came to right here, above the sheet it prices.
  const workCard = await monthWorkCard({ year: run.periodYear, month: run.periodMonth, onSaved: () => ctx.refresh() });

  const saved = rowsForTotals.find((row) => row.breakdown?.rules)?.breakdown.rules;
  const rulesUsed = saved
    ? Object.entries(saved).map(([key, values]) =>
        `${t(`pay.rule.${key}`)} ${values.map((item) => `× ${item.value}${item.since ? ` ${t('pay.rule.from')} ${i18n.fmtDate(item.since)}` : ''}`).join(` ${t('pay.rule.then')} `)}`)
    : null;
  const mineToSend = data.can.prepare && run.turn === 'finance';
  const mineToApprove = data.can.approve && run.status === 'draft' && (run.turn === 'owner' || data.can.prepare);
  const sentOn = i18n.fmtDate(run.submittedAt);
  const turn = {
    finance: mineToSend
      ? ['pay.turn.financeMine', t('pay.turn.financeMineHint')]
      : ['pay.turn.financeOther', t('pay.turn.financeOtherHint')],
    owner: mineToApprove
      ? ['pay.turn.ownerMine', t('pay.turn.ownerMineHint').replace('{date}', sentOn)]
      : ['pay.turn.ownerOther', t('pay.turn.ownerOtherHint').replace('{date}', sentOn)],
    done: [
      'pay.turn.done',
      run.approvedByAr
        ? t('pay.turn.doneBy')
            .replace('{name}', run.standIn ? `${i18n.pick(run, 'approvedBy')} (${t('pay.turn.standIn')})` : i18n.pick(run, 'approvedBy'))
            .replace('{date}', i18n.fmtDate(run.approvedAt))
        : '',
    ],
  }[run.turn];
  const turnNote = h(
    'div',
    { class: `card card-pad turn-note no-print ${run.turn === 'done' ? 'done' : (run.turn === 'finance' ? mineToSend : mineToApprove) ? 'mine' : ''}`.trim(), role: 'status' },
    icon(run.turn === 'done' ? 'check' : 'clock', { size: 20 }),
    h('div', {}, h('b', {}, t(turn[0])), turn[1] ? h('span', { class: 'hint' }, turn[1]) : null),
  );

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
    { class: 'payroll-run-sheet', style: `--cols: ${columns.length}` },
    printHeader,
    pageHead({
      title: `${t('pay.period')} ${run.periodYear}-${String(run.periodMonth).padStart(2, '0')}`,
      sub: t('pay.sub'),
      actions: h(
        'div',
        { class: 'btn-row' },
        mineToSend
          ? h(
              'button',
              {
                class: 'btn primary sm',
                disabled: blocked,
                title: blocked ? t('pay.blockedApprove', 'مينفعش يتعمد وفيه شفت من غير سعر') : '',
                onclick: async () => {
                  const ok = await confirmDialog({
                    title: t('pay.submit'),
                    text: [`${t('pay.submitConfirm')}${shortWords}`, openSentence ? h('b', { class: 'open-sentence' }, openSentence) : null],
                    confirmLabel: t('pay.submit'),
                    cancelLabel: t('common.back'),
                  });
                  if (!ok) return;
                  try {
                    await api.post(`/api/payroll/runs/${run.id}/submit`);
                    toast(t('pay.submitted'), 'success');
                    ctx.refresh();
                  } catch (error) {
                    onRefused(error);
                  }
                },
              },
              t('pay.submit'),
            )
          : null,
        mineToApprove
          ? h(
              'button',
              {
                class: `btn ${mineToSend ? 'ghost' : 'primary'} sm`,
                disabled: blocked,
                title: blocked ? t('pay.blockedApprove', 'مينفعش يتعمد وفيه شفت من غير سعر') : '',
                onclick: async () => {
                  const ok = await confirmDialog({
                    title: t('pay.approveRun'),
                    text: [`${t('pay.approveRunConfirm')}${shortWords}`, openSentence ? h('b', { class: 'open-sentence' }, openSentence) : null],
                    confirmLabel: t('common.approve'),
                    cancelLabel: t('common.back'),
                  });
                  if (!ok) return;
                  try {
                    await api.approvePayrollRun(run.id);
                    toast(t('pay.runApproved'), 'success');
                    ctx.refresh();
                  } catch (error) {
                    onRefused(error);
                  }
                },
              },
              t('pay.approveRun'),
            )
          : null,
        data.can.print && ['approved', 'paid'].includes(run.status)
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
        data.can.print && ['approved', 'paid'].includes(run.status)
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
        data.can.print && ['approved', 'paid'].includes(run.status)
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
        // Beside the bank file: the same month, for whoever is paid by hand.
        h(
          'button',
          { class: 'btn ghost sm', type: 'button', onclick: () => ctx.navigate(`#/payroll/cash/${run.periodYear}-${String(run.periodMonth).padStart(2, '0')}`) },
          icon('wallet', { size: 15 }),
          t('cash.open'),
        ),
        data.can.prepare && run.status === 'draft'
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
        data.can.prepare && run.status === 'draft'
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
        data.can.print
          ? pdfLink(`/api/payroll/runs/${run.id}/sheet.pdf`, { label: t('pay.printSheet') })
          : null,
        h('button', { class: 'btn ghost sm', onclick: () => ctx.navigate('#/payroll') }, t('common.back')),
      ),
    }),
    turnNote,
    gapBanner,
    openNote,
    shortCard,
    workCard ? h('div', { class: 'no-print', style: { marginBlockEnd: '16px' } }, workCard) : null,
    h(
      'div',
      { style: { marginBlockEnd: '16px' } },
      card({
        title: t('pay.formula'),
        sub: run.formulaConfirmed ? t('pay.formulaReady') : t('pay.formulaWaiting'),
        body: run.formulaConfirmed
          ? [
              h('div', { class: 'hint' }, t(`pay.formulaVersion.${run.formulaVersion}`, run.formulaVersion)),
              // The numbers this month was priced with, and the day one changed.
              rulesUsed ? h('div', { class: 'chip-row', style: { marginBlockStart: '8px' } }, rulesUsed.map((text) => h('span', { class: 'chip' }, text))) : null,
            ]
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
