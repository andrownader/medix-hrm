import { api } from '../api.js';
import i18n from '../i18n.js';
import { h, card, pageHead, emptyState, statusBadge, logoMark, printLetterhead, printFootline, saveBlob, toast } from '../ui.js';
import { percentText } from '../month-picker.js';
import { pdfLink } from '../pdf-link.js';
import { shortText } from './loan-page.js';

const t = (key, fallback) => i18n.t(key, fallback);

const MONTHS_AR = [
  'يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو',
  'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر',
];

function period(payslip) {
  const month = i18n.lang === 'ar' ? MONTHS_AR[payslip.periodMonth - 1] : payslip.periodMonth;
  return `${month} ${payslip.periodYear}`;
}

function amount(value, currency) {
  if (value == null) return t('pay.notPublished');
  // Piastres show when there are any, so the rows add up to the net by eye.
  return `${i18n.fmtNumber(value, Number.isInteger(Number(value)) ? 0 : 2)} ${currency || ''}`.trim();
}

/** One row: the item, its details or reason, and the figure (or a count). */
function line(item, detail, value, { strong = false, muted = false } = {}) {
  return h(
    'tr',
    { class: strong ? 'ps-total' : muted ? 'ps-muted' : '' },
    h('td', { class: 'ps-item' }, item),
    h('td', { class: 'ps-detail' }, detail || ''),
    h('td', { class: 'ps-amount num' }, value),
  );
}

function section(title, rows) {
  return [
    h('tr', { class: 'ps-section' }, h('td', { colspan: '3' }, title)),
    ...rows,
  ];
}

function payslipSheet(payslip, ctx) {
  const currency = payslip.currency;
  const shiftLabel = i18n.lang === 'ar' ? payslip.shiftAr : payslip.shiftEn;
  const shiftLine = shiftLabel
    ? `${shiftLabel}${payslip.shiftStart ? ` · ${payslip.shiftStart}–${payslip.shiftEnd}` : ''}`
    : t('emp.notSet');

  const monthlyBasis = payslip.payBasis === 'monthly';
  // Paid for his work: a fixed part when he has one, his share, and no shifts to count.
  const byPercent = Boolean(payslip.payByPercent);
  const plain = (value) => i18n.fmtNumber(value, Number.isInteger(Number(value)) ? 0 : 2);
  const earnRows = [
    line(t('pay.basis'), t(`pay.basis.${byPercent ? 'percent' : payslip.payBasis || 'per_shift'}`), ''),
    ...(monthlyBasis && !(byPercent && !payslip.monthlySalary)
      ? [line(t(byPercent ? 'pay.fixedPartShort' : 'emp.monthlySalary'), t('pay.fullMonth'), amount(payslip.monthlySalary, currency))]
      : []),
    byPercent && payslip.workPercent
      ? line(t('pay.workShareRow'), t('pay.workShareHow').replace('{work}', plain(payslip.workAmount)).replace('{percent}%', percentText(payslip.workPercent)), amount(payslip.workShare, currency))
      : null,
    payslip.noAttendance ? null : line(t('emp.shiftRate'), '', amount(payslip.shiftRate, currency)),
    payslip.noAttendance ? null : line(
      t('pay.paidShifts'),
      `${i18n.fmtNumber(payslip.workedShifts || 0)} ${t('pay.presentShifts')} · ${i18n.fmtNumber(payslip.leaveShifts || 0)} ${t('pay.leaveShifts')}`,
      i18n.fmtNumber(payslip.paidShifts || 0),
    ),
    // Public holidays are paid days, not skipped days: show the money and the count.
    ...(Number(payslip.holidayAmount || 0) > 0
      ? [
          line(
            t('pay.holidayPay'),
            `${i18n.fmtNumber(payslip.holidayDays || 0)} ${t('pay.holidayDays')}${
              Number(payslip.holidayWorkedDays || 0) > 0
                ? monthlyBasis
                  ? ` · ${i18n.fmtNumber(payslip.holidayWorkedDays)} ${t('pay.holidayWorkedMonthly')}`
                  : ` · ${i18n.fmtNumber(payslip.holidayWorkedDays)} ${t('pay.holidayWorked')} ×2`
                : ''
            }`,
            amount(payslip.holidayAmount, currency),
          ),
        ]
      : []),
    line(t('pay.gross'), '', amount(payslip.grossAmount, currency), { strong: true }),
  ];

  const attendanceRows = [
    line(t('pay.scheduled'), '', i18n.fmtNumber(payslip.scheduledShifts || 0)),
    line(t('pay.workedShifts'), '', i18n.fmtNumber(payslip.workedShifts || 0)),
    line(t('pay.leaveShifts'), '', i18n.fmtNumber(payslip.leaveShifts || 0)),
    line(t('pay.absentShifts'), '', i18n.fmtNumber(payslip.absentShifts || 0)),
    ...(Number(payslip.unpaidLeaveDays || 0) > 0
      ? [line(t('pay.unpaidLeave'), t('pay.unpaidLeaveWhy'), h('bdi', {}, `${i18n.fmtNumber(payslip.unpaidLeaveDays)} ${t('pay.unpaidLeaveDays')}`))]
      : []),
    // One punch of two: not paid, and not an absence either.
    ...(Number(payslip.openDays || 0) > 0
      ? [
          line(
            t('pay.openDays'),
            t('pay.openDaysWhy') + (payslip.openHolidays ? `. ${t('pay.openDaysHoliday').replace('{n}', i18n.fmtNumber(payslip.openHolidays))}` : ''),
            i18n.fmtNumber(payslip.openDays),
          ),
        ]
      : []),
  ];

  // The loan as the person knows it: the whole, where he is in it, and what is left.
  const loan = payslip.loan;
  const loanRows = loan
    ? [
        line(t('pay.loanTotal'), '', amount(loan.total, currency)),
        // A month that took nothing is no instalment, so it has no number.
        line(t('pay.loanNumber'), '', loan.number ? h('bdi', {}, t('pay.loanNumberOf').replace('{k}', i18n.fmtNumber(loan.number)).replace('{n}', i18n.fmtNumber(loan.months))) : t('loan.state.none')),
        line(t('pay.loanThis'), shortText(loan), amount(loan.amount, currency)),
        line(t('pay.loanLeft'), '', amount(loan.left, currency)),
      ]
    : [];

  // One row for each value the overtime number had; a month with none says so.
  const overtimeRows = (payslip.overtimeRows || []).map((row) =>
    line(t('pay.overtime'), i18n.lang === 'ar' ? row.reasonAr : row.reasonEn, amount(row.amount, currency)),
  );

  const incentiveRows = [
    ...(overtimeRows.length ? overtimeRows : payslip.noAttendance ? [] : [line(t('pay.overtime'), '', amount(0, currency), { muted: true })]),
    ...((payslip.incentives || []).length
      ? (payslip.incentives || []).map((item) =>
          line(t('pay.incentives'), item.reasonAr || '', amount(item.amount, currency)),
        )
      : (payslip.bonuses || []).length ? [] : [line(t('pay.incentives'), t('pay.noIncentives'), amount(0, currency), { muted: true })]),
    // What the owner gave, each on a line of its own with its occasion.
    ...(payslip.bonuses || []).map((item) => line(i18n.pick(item, 'label'), item.reasonAr || '', amount(item.amount, currency))),
  ];

  const deductionRows = (payslip.deductions || []).filter((item) => Number(item.amount || 0) > 0).map((item) =>
    line(i18n.lang === 'ar' ? item.labelAr : item.labelEn, i18n.lang === 'ar' ? item.reasonAr : item.reasonEn, amount(item.amount, currency)),
  );

  const table = h(
    'table',
    { class: 'ps-table' },
    h(
      'thead',
      {},
      h(
        'tr',
        {},
        h('th', { class: 'ps-item' }, t('pay.item')),
        h('th', { class: 'ps-detail' }, t('pay.details')),
        h('th', { class: 'ps-amount' }, t('pay.amountShort')),
      ),
    ),
    h(
      'tbody',
      {},
      section(t('pay.sectionEarnings'), earnRows),
      payslip.noAttendance ? null : section(t('pay.sectionAttendance'), attendanceRows),
      section(t('pay.sectionIncentives'), incentiveRows),
      section(t('pay.sectionDeductions'), deductionRows.length ? deductionRows : [line(t('pay.noDeductions'), '', '', { muted: true })]),
      ...(Number(payslip.writtenOffAmount || 0) > 0
        ? [
            h(
              'tr',
              { class: 'ps-muted' },
              h('td', { class: 'ps-item' }, t('pay.writtenOff')),
              h('td', { class: 'ps-detail' }, t('pay.writtenOffWhy')),
              h('td', { class: 'ps-amount num' }, amount(payslip.writtenOffAmount, currency)),
            ),
          ]
        : []),
      h(
        'tr',
        { class: 'ps-net' },
        h('td', { class: 'ps-item' }, t('pay.net')),
        h('td', { class: 'ps-detail' }, payslip.formulaConfirmed ? '' : t('pay.notPublishedNote')),
        h('td', { class: 'ps-amount num' }, amount(payslip.netAmount, currency)),
      ),
      ...(loanRows.length ? section(t('pay.sectionLoan'), loanRows) : []),
    ),
  );

  const letterhead = printLetterhead({
    title: `${t('pay.payslip')} · ${period(payslip)}`,
    meta: [payslip.nameAr, payslip.employeeCode],
    user: ctx?.user,
    company: { nameAr: payslip.companyAr, nameEn: payslip.companyEn },
  });
  const footline = printFootline({
    total: { label: t('pay.net'), value: amount(payslip.netAmount, payslip.currency) },
    user: ctx?.user,
  });

  return h(
    'div',
    { class: 'payslip-sheet' },
    letterhead,
    h(
      'div',
      { class: 'ps-head' },
      h(
        'div',
        { class: 'ps-brand' },
        logoMark({ size: 40 }),
        h('div', {}, h('div', { class: 'ps-company' }, i18n.lang === 'ar' ? payslip.companyAr : payslip.companyEn)),
      ),
      h('div', { class: 'ps-title' }, `${t('pay.payslip')} · ${period(payslip)}`),
    ),
    h(
      'div',
      { class: 'ps-identity' },
      h('span', {}, h('b', {}, payslip.nameAr)),
      h('span', {}, `${t('login.code')}: ${payslip.employeeCode}`),
      payslip.noAttendance ? null : h('span', {}, `${t('common.shift')}: ${shiftLine}`),
      h('span', {}, `${t('pay.period')}: ${period(payslip)}`),
    ),
    table,
    h(
      'div',
      { class: 'ps-foot' },
      h(
        'span',
        { class: 'ps-issued' },
        h('img', { class: 'ps-issued-mark', src: '/assets/medix-mark-96-clean.png', alt: 'MEDIX' }),
        h('span', {}, t('pay.printedFrom')),
      ),
      h(
        'div',
        { class: 'btn-row no-print' },
        // The official sheet, as a file the employee keeps.
        h(
          'button',
          {
            class: 'btn primary sm',
            type: 'button',
            onclick: async () => {
              try {
                const { blob, filename } = await api.payslipPdf(payslip.id);
                saveBlob(blob, filename);
                toast(t('pay.payslipSaved', 'القسيمة نزلت على جهازك'), 'success');
              } catch (error) {
                toast(error.message || t('err.generic'), 'error', 5000);
              }
            },
          },
          t('pay.downloadPdf', 'تنزيل PDF'),
        ),
        pdfLink(`/api/payslips/${payslip.id}/pdf`, { className: 'btn ghost sm no-print' }),
      ),
    ),
    footline,
  );
}

export async function renderMyPayslips(ctx) {
  const data = await api.get('/api/payroll/my-payslips');
  const items = data.items || [];

  const list = card({
    title: t('pay.myPayslips'),
    body: items.length
      ? h(
          'div',
          { class: 'grid', style: { gap: '10px' } },
          items.map((payslip) =>
            h(
              'div',
              { class: 'bar-row', style: { alignItems: 'center' } },
              h('span', { class: 'bar-label' }, period(payslip)),
              statusBadge(payslip.status === 'paid' ? 'paid' : 'approved'),
              h('span', { class: 'bar-value num' }, amount(payslip.netAmount, payslip.currency)),
              h(
                'button',
                {
                  class: 'btn ghost sm no-print',
                  onclick: () => {
                    document.getElementById('payslip-sheet').replaceChildren(payslipSheet(payslip, ctx));
                  },
                },
                t('common.view'),
              ),
            ),
          ),
        )
      : emptyState(t('pay.noPayslips'), t('pay.noPayslipsHint'), 'file'),
  });

  return h(
    'div',
    {},
    pageHead({ title: t('pay.myPayslips'), sub: t('pay.myPayslipsSub') }),
    data.formulaConfirmed ? null : h('div', { class: 'hint', style: { marginBlockEnd: '12px' } }, t('pay.notPublishedNote')),
    list,
    h('div', { id: 'payslip-sheet', style: { marginBlockStart: '16px' } }),
  );
}
