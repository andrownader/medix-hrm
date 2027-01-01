import { api } from '../api.js';
import i18n from '../i18n.js';
import { h, card, pageHead, emptyState, select, input, icon, toast, printLetterhead, printFootline, foldFilters, whole } from '../ui.js';
import { pdfLink } from '../pdf-link.js';
import { can } from '../app.js';

const t = (key, fallback) => i18n.t(key, fallback);

const TYPES = ['daily', 'monthly', 'late', 'absence', 'leave-balance', 'department', 'branch', 'payroll', 'payroll-cash', 'loans', 'fellowship'];
/** Money that is not pay: each report only for whoever may see it. */
const MONEY_TYPES = { loans: 'loans.view_all', fellowship: 'fellowship.view_all' };

// The preview pages the rows so a thousand-line report stays readable on screen;
// the printout is never paged, it carries every row.
const PAGE_SIZE = 20;

// Month names for the payroll picker, so the owner reads «ديسمبر» not «12».
const MONTHS_AR = ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'];
const MONTHS_EN = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const monthLabel = (value) => (i18n.lang === 'ar' ? MONTHS_AR[value - 1] : MONTHS_EN[value - 1]) || String(value);

export async function renderReports(ctx) {
  const now = new Date();
  const state = {
    type: 'daily',
    payrollYear: now.getFullYear(),
    payrollMonth: now.getMonth() + 1,
    // Which pocket the money leaves from: bank, cash, or both on one sheet.
    payMethod: '',
    shiftId: null,
    from: monthStart(),
    to: todayString(),
    department_id: '',
    branch_id: '',
    employee_id: '',
    employeeName: '',
  };

  // The payroll sheets are on the page only for whoever may read them.
  const seesPayroll = (ctx.user?.permissions || []).includes('payroll.view') || ctx.user?.role === 'super_admin';
  const types = TYPES.filter((type) => (MONEY_TYPES[type] ? can(MONEY_TYPES[type]) : seesPayroll || !type.startsWith('payroll')));
  // The newest month there is, not today's: on the first days of a month the sheet of this
  // one does not exist, and an empty page reads as a report that is not there.
  const newest = seesPayroll ? (await api.payrollRuns().catch(() => null))?.items?.[0] : null;
  if (newest) Object.assign(state, { payrollYear: newest.periodYear, payrollMonth: newest.periodMonth });
  const container = h('div', {});

  // The printed footline's total is a live node: each tab has its own numbers,
  // and the first load runs before the page is assembled.
  let printTotalNode = null;
  let printPeriodNode = null;

  async function load() {
    if (state.type === 'payroll' || state.type === 'payroll-cash') {
      const payrollParams = { year: state.payrollYear, month: state.payrollMonth };
      // The cash sheet is the payroll report with the cash lines only: same
      // columns, same totals, its own tab and its own print-out.
      if (state.type === 'payroll-cash') payrollParams.pay_method = 'manual';
      else if (state.payMethod) payrollParams.pay_method = state.payMethod;
      const payrollData = await api.report('payroll', payrollParams);
      draw(payrollData, payrollParams);
      return;
    }
    const params = { from: state.from, to: state.to };
    if (state.department_id) params.department_id = state.department_id;
    if (state.branch_id) params.branch_id = state.branch_id;
    if (state.employee_id) params.employee_id = state.employee_id;
    const data = await api.report(state.type, state.shiftId ? { ...params, shift_id: state.shiftId } : params);
    draw(data, params);
  }

  // What the printed footline says about this tab: its totals, in the tab's own
  // column names. Filled by draw(), read when the page is built.
  let printTotal = '';
  let printPeriod = '';

  function draw(data, params) {
    const meta = data.meta || {};
    printPeriod = [
      meta.year ? `${meta.year}-${String(meta.month || '').padStart(2, '0')}` : '',
      !meta.year && meta.from && meta.to ? `${meta.from} — ${meta.to}` : '',
      state.employeeName || '',
      meta.departmentName || '',
    ].filter(Boolean).join(' · ');
    const summaryOf = (totalsRow) => {
      if (!totalsRow) return '';
      const rank = (key) =>
        key === 'netAmount' ? 0
          : key === 'deductionAmount' ? 1
            : key === 'grossAmount' ? 2
              : /amount|deduction|net|gross|total/i.test(key) ? 3
                : 4;
      const parts = Object.entries(totalsRow.values || {})
        .filter(([key, value]) => key !== 'employee' && value != null && value !== '' && Number.isFinite(Number(value)))
        // Money first: the foot of a payroll page is about what is paid out,
        // not about how many shifts it took.
        .sort((a, b) => rank(a[0]) - rank(b[0]))
        .slice(0, 4)
        .map(([key, value]) => {
          const column = (data.columns || []).find((item) => item.key === key);
          const label = column ? (i18n.lang === 'ar' ? column.labelAr : column.labelEn) : key;
          return `${label} ${i18n.fmtNumber(value)}`;
        });
      return parts.join(' · ');
    };
    // A tab with no money total still says what the page contains.
    printTotal = summaryOf((data.totals || [])[0]) || `${i18n.fmtNumber(data.rows?.length ?? 0)} ${t('rep.rows')}`;
    if (printTotalNode) printTotalNode.textContent = printTotal;
    if (printPeriodNode) printPeriodNode.textContent = printPeriod;
    // Declared before the table is built: the totals row is part of it.
    const note = i18n.lang === 'ar' ? data.meta?.noteAr : data.meta?.noteEn;
    const totals = data.totals || [];

    const columns = data.columns.map((column) => ({
      key: column.key,
      label: i18n.lang === 'ar' ? column.labelAr : column.labelEn,
      align: column.type === 'number' ? 'end' : 'start',
      render: (row) => renderCell(row, column),
    }));

    // The preview shows one page of rows at a time; the printout keeps them all.
    const rowEls = data.rows.map((row, index) =>
      h(
        'tr',
        { class: index < PAGE_SIZE ? '' : 'page-off' },
        columns.map((c) => h('td', { class: c.align === 'end' ? 'num' : '' }, whole(c.render(row)))),
      ),
    );

    const tableEl = data.rows.length
      ? h(
          'div',
          { class: 'table-wrap' },
          h(
            'table',
            { class: 'table' },
            h('thead', {}, h('tr', {}, columns.map((c) => h('th', { class: c.align === 'end' ? 'num' : '' }, c.label)))),
            h('tbody', {}, rowEls),
            // Part of the table itself, so each total stands under its own column.
            totals.length
              ? h(
                  'tfoot',
                  {},
                  totals.map((total) =>
                    h(
                      'tr',
                      { class: 'totals-row' },
                      columns.map((c) =>
                        h(
                          'td',
                          { class: c.align === 'end' ? 'num' : '' },
                          c.key === 'employee' ? (i18n.lang === 'en' ? total.labelEn || t('rep.totals') : total.label) : total.values?.[c.key] == null ? '' : i18n.fmtNumber(total.values[c.key], Number.isInteger(total.values[c.key]) ? 0 : 1),
                        ),
                      ),
                    ),
                  ),
                )
              : null,
          ),
        )
      : emptyState(note || t('common.noData'), '');

    // Paging and the name filter are screen affordances: the print stylesheet
    // turns every row back on, so a printed report is still the whole report.
    let page = 1;
    let needle = '';
    const pageLabel = h('span', { class: 'muted' }, '');
    const prevButton = h(
      'button',
      { class: 'btn ghost sm', onclick: () => { if (page > 1) { page -= 1; paintPage(); } } },
      t('common.prev'),
    );
    const nextButton = h(
      'button',
      { class: 'btn ghost sm', onclick: () => { if (page < pageCount()) { page += 1; paintPage(); } } },
      t('common.next'),
    );
    const noMatch = h('div', { class: 'filter-empty muted', hidden: true }, t('common.noMatches'));
    const filterInput = h('input', {
      class: 'filter-input',
      type: 'search',
      placeholder: t('common.searchByName'),
      'aria-label': t('common.searchByName'),
      oninput: (event) => {
        needle = event.target.value.trim().toLowerCase();
        page = 1;
        paintPage();
      },
    });
    const filterBar = h('div', { class: 'filter-bar no-print' }, icon('search', { size: 15 }), filterInput);
    const matches = () => rowEls.filter((el) => !needle || el.textContent.toLowerCase().includes(needle));
    const pageCount = () => Math.max(1, Math.ceil(matches().length / PAGE_SIZE));
    function paintPage() {
      const hits = matches();
      const start = (page - 1) * PAGE_SIZE;
      const onPage = new Set(hits.slice(start, start + PAGE_SIZE));
      rowEls.forEach((el) => el.classList.toggle('page-off', !onPage.has(el)));
      pageLabel.textContent = `${t('common.page')} ${i18n.fmtNumber(page)} / ${i18n.fmtNumber(pageCount())}`;
      prevButton.disabled = page === 1;
      nextButton.disabled = page >= pageCount();
      noMatch.hidden = hits.length > 0;
    }
    const pager = h(
      'div',
      { class: 'btn-row no-print', style: { marginBlockStart: '12px', alignItems: 'center' } },
      prevButton,
      pageLabel,
      nextButton,
    );
    paintPage();

    const summary = h(
      'div',
      { class: 'chip-row', style: { marginBlockEnd: '14px' } },
      data.summary.map((item) =>
        h(
          'span',
          { class: 'chip' },
          `${i18n.lang === 'ar' ? item.labelAr : item.labelEn}: ${i18n.fmtNumber(item.value)}`,
        ),
      ),
    );

    // The cash sheet is the payroll report on the server; only the screen and
    // the printed title differ, so the exports ask for the payroll report with
    // the cash filter already in the params.
    const exportType = state.type === 'payroll-cash' ? 'payroll' : state.type;
    const csvUrl = api.reportCsvUrl(exportType, params);
    const xlsxUrl = api.reportXlsxUrl(exportType, params);
    const pdfUrl = api.reportPdfUrl(exportType, params);
    const head = h(
      'div',
      { class: 'card-head' },
      h(
        'div',
        {},
        h('h3', {}, t(`rep.${state.type}`)),
        h(
          'div',
          { class: 'sub' },
          state.type === 'payroll' || state.type === 'payroll-cash'
            ? `${monthLabel(state.payrollMonth)} ${state.payrollYear} · ${i18n.fmtNumber(data.rowCount)} ${t('rep.rows')}`
            : state.type === 'loans'
              ? `${t('rep.asOfToday')} ${i18n.fmtDate(data.meta.to)} · ${i18n.fmtNumber(data.rowCount)} ${t('rep.rows')}${state.employeeName ? ` · ${state.employeeName}` : ''}`
            : `${t('rep.range')}: ${i18n.fmtDate(data.meta.from)} — ${i18n.fmtDate(data.meta.to)} · ${i18n.fmtNumber(data.rowCount)} ${t('rep.rows')}${state.employeeName ? ` · ${state.employeeName}` : ''}`,
        ),
      ),
      h('div', { class: 'spacer' }),
      h(
        'div',
        { class: 'btn-row no-print' },
        h('a', { class: 'btn sm ghost', href: csvUrl, download: '' }, icon('download', { size: 15 }), t('rep.exportCsv')),
        h('a', { class: 'btn sm ghost', href: xlsxUrl, download: '' }, icon('download', { size: 15 }), t('rep.exportXlsx')),
        h('a', { class: 'btn sm ghost', href: pdfUrl, download: '' }, icon('download', { size: 15 }), t('rep.exportPdf')),
        // Every tab is wider than an upright page, so the paper is made by the server.
        pdfLink(pdfUrl, { className: 'btn sm ghost' }),
      ),
    );

    const noteBar = note && data.rows.length
      ? h('div', { class: 'notice', style: { marginBlockEnd: '12px' } }, note)
      : '';
    // What the treasury pays out, spelled out under the sheet.
    const grand = data.grandTotal;
    const grandBlock = grand
      ? h(
          'div',
          { class: 'grand-total' },
          h(
            'div',
            { class: 'grand-total-main' },
            h('div', { class: 'grand-total-label' }, i18n.pick(grand, 'label')),
            h('div', { class: 'grand-total-value' }, `${i18n.fmtNumber(grand.net)} ${t('pay.currency', 'ج.م')}`),
            h('div', { class: 'grand-total-sub' }, `${i18n.fmtNumber(grand.employees)} ${t('rep.employees', 'موظف')}`),
          ),
          h(
            'div',
            { class: 'grand-total-parts' },
            (grand.components || []).map((item) =>
              h(
                'div',
                { class: 'grand-total-part' },
                h('span', { class: 'label' }, i18n.pick(item, 'label')),
                h('span', { class: 'value' }, i18n.fmtNumber(item.value)),
              ),
            ),
          ),
        )
      : '';
    const wrap = h(
      'div',
      { class: `card report-sheet report-${state.type}`, style: `--cols: ${columns.length}` },
      head,
      h('div', { class: 'card-body' }, noteBar, summary, filterBar, tableEl, pager, noMatch, grandBlock),
    );
    while (container.firstChild) container.firstChild.remove();
    container.append(wrap);
    // The two money columns at the end stay in view side by side, never one over the other.
    const pin = () => {
      const last = wrap.querySelector('thead th:last-child');
      if (last?.isConnected) wrap.style.setProperty('--last-column', `${last.getBoundingClientRect().width}px`);
    };
    requestAnimationFrame(pin);
    setTimeout(pin, 120);
  }

  const tabs = h(
    'div',
    { class: 'tabs', style: { marginBlockEnd: '14px' } },
    types.map((type) =>
      h(
        'button',
        {
          class: `tab${state.type === type ? ' active' : ''}`,
          onclick: (event) => {
            state.type = type;
            [...event.currentTarget.parentElement.children].forEach((el) => el.classList.remove('active'));
            event.currentTarget.classList.add('active');
            // The payroll report is read by month, the others by date range.
            const byMonth = type === 'payroll' || type === 'payroll-cash';
            if (filters && payrollFilters) {
              filters.style.display = byMonth ? 'none' : '';
              payrollFilters.style.display = byMonth ? '' : 'none';
              // The cash sheet is already filtered to cash: showing the box
              // would invite a choice that cannot change anything.
              payMethodBox.style.display = type === 'payroll-cash' ? 'none' : '';
            }
            // Open loans are as they stand today: there is no period to pick.
            dateInputs.forEach((box) => { box.hidden = type === 'loans'; });
            printTitleNode.textContent = t(`rep.${type}`, type);
            load();
          },
        },
        t(`rep.${type}`),
      ),
    ),
  );

  // The shift list belongs to the departments page; an employee who can only
  // open reports has no right to it, so asking would be a guaranteed 403.
  const canListShifts = ((ctx.user && ctx.user.pages) || []).includes('departments');
  const shiftsData = canListShifts ? await api.shifts().catch(() => ({ items: [] })) : { items: [] };
  const shiftFilter = select({
    options: [{ value: '', label: `${t('rep.shift')}: ${t('common.all')}` }].concat(
      (shiftsData.items || []).map((shift) => ({ value: shift.id, label: i18n.pick(shift, 'name') })),
    ),
    onChange: (value) => {
      state.shiftId = value ? Number(value) : null;
      load();
    },
  });

  // The employee the report is narrowed to. 33 names today and more later, so a
  // plain <select> would be a wall of names: type a name or a code and the list
  // narrows. The list comes from the report's own scope on the server, so an HR
  // clerk who may read reports does not need the employee module's permission.
  const employeeItems = await api.reportEmployees().then((data) => data.items || []).catch(() => []);
  const employeeLabelOf = (item) => `${item.code} · ${i18n.lang === 'ar' ? item.nameAr : item.nameEn}`;
  const employeeInput = input({ placeholder: t('rep.employeeAll') });
  const employeeList = h('div', { class: 'pick-list', hidden: true });
  const employeeBox = h('div', { class: 'pick' }, employeeInput, employeeList);

  function hideEmployeeList() {
    employeeList.hidden = true;
  }

  function chooseEmployee(item) {
    state.employee_id = item ? item.id : '';
    state.employeeName = item ? employeeLabelOf(item) : '';
    employeeInput.value = item ? employeeLabelOf(item) : '';
    hideEmployeeList();
    load();
  }

  function drawEmployeeList() {
    const query = employeeInput.value.trim().toLowerCase();
    const matches = employeeItems
      .filter(
        (item) =>
          !query ||
          String(item.code).toLowerCase().includes(query) ||
          (item.nameAr || '').toLowerCase().includes(query) ||
          (item.nameEn || '').toLowerCase().includes(query),
      )
      .slice(0, 8);
    employeeList.replaceChildren();
    if (!matches.length) {
      employeeList.append(h('div', { class: 'pick-empty' }, t('rep.noMatch')));
    } else {
      matches.forEach((item) =>
        employeeList.append(
          h(
            'button',
            { type: 'button', class: 'pick-item', onclick: () => chooseEmployee(item) },
            h('span', { class: 'pick-code' }, item.code),
            h('span', {}, i18n.lang === 'ar' ? item.nameAr : item.nameEn),
          ),
        ),
      );
    }
    employeeList.hidden = false;
  }

  employeeInput.addEventListener('focus', drawEmployeeList);
  employeeInput.addEventListener('input', () => {
    drawEmployeeList();
    // Typing over a chosen name drops the filter, so the sheet is never narrower
    // than what the box says.
    if (state.employee_id) {
      const chosen = employeeItems.find((item) => String(item.id) === String(state.employee_id));
      if (!chosen || employeeInput.value.trim() !== employeeLabelOf(chosen)) {
        state.employee_id = '';
        state.employeeName = '';
        load();
      }
    }
  });
  employeeInput.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      employeeInput.value = state.employeeName || '';
      hideEmployeeList();
    } else if (event.key === 'Enter') {
      event.preventDefault();
      const first = employeeList.querySelector('.pick-item');
      if (first) first.click();
    }
  });
  employeeInput.addEventListener('blur', () => setTimeout(hideEmployeeList, 160));

  const payrollYearInput = input({
    type: 'number',
    value: state.payrollYear,
    onchange: (event) => {
      state.payrollYear = Number(event.target.value) || state.payrollYear;
      load();
    },
  });
  const payrollMonthSelect = select({
    value: String(state.payrollMonth),
    options: Array.from({ length: 12 }, (_, index) => ({ value: String(index + 1), label: monthLabel(index + 1) })),
    onChange: (value) => {
      state.payrollMonth = Number(value);
      load();
    },
  });
  const payMethodSelect = select({
    value: state.payMethod,
    options: [
      { value: '', label: t('rep.payMethodAll', 'الكل') },
      { value: 'bank', label: t('emp.payMethod.bank', 'بنك') },
      { value: 'manual', label: t('emp.payMethod.manual', 'مانيوال (كاش)') },
    ],
    onChange: (value) => {
      state.payMethod = value;
      load();
    },
  });
  const payMethodBox = h(
    'span',
    { style: { display: 'inline-flex', alignItems: 'center', gap: '6px' } },
    h('span', { class: 'muted' }, t('rep.payMethod', 'طريقة القبض')),
    payMethodSelect,
  );
  const payrollFilters = h(
    'div',
    { class: 'toolbar', style: { marginBlockEnd: '14px', display: 'none' } },
    h('span', { class: 'muted' }, t('rep.payrollMonth')),
    payrollYearInput,
    payrollMonthSelect,
    payMethodBox,
    h('span', { class: 'muted' }, t('rep.payrollHint')),
  );

  const filters = h(
    'div',
    { class: 'toolbar', style: { marginBlockEnd: '14px' } },
    employeeBox,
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
        load();
      },
    }),
    shiftFilter,
  );

  const dateInputs = filters.querySelectorAll('input[type=date]');

  await load();

  // The letterhead follows the tab, so a printed payroll sheet is not headed
  // "daily attendance"; the footline carries that tab's own total.
  // The tab's own name is a live node: switching tabs changes the letterhead
  // title without rebuilding the page.
  const printTitleNode = h('div', { class: 'plh-title' }, t(`rep.${state.type}`, state.type));
  // The footline's total is a live node too: each tab has its own numbers. It
  // starts with the total the first load already produced, so the very first
  // print carries a figure instead of an empty label.
  printTotalNode = h('span', {}, printTotal);
  const printHeader = printLetterhead({
    title: printTitleNode,
    meta: [printPeriod],
    user: ctx.user,
    company: ctx.meta?.company,
  });
  // And so is its period: a payroll sheet was headed with the days of the first tab.
  printPeriodNode = printHeader.querySelector('.plh-meta');

  return h(
    'div',
    {},
    printHeader,
    pageHead({ title: t('rep.title'), sub: t('rep.sub') }),
    tabs,
    foldFilters(filters, 'reports'),
    payrollFilters,
    container,
    printFootline({
      total: { label: t('rep.totals'), value: printTotalNode },
      user: ctx.user,
    }),
  );
}

function renderCell(row, column) {
  const value = row[column.key];
  if (column.type === 'status') {
    const label = t(`status.${value}`, value);
    const tone =
      value === 'approved' || value === 'present' || value === 'auto_approved'
        ? 'green'
        : value === 'pending' || value === 'late'
          ? 'orange'
          : value === 'rejected' || value === 'absent'
            ? 'red'
            : 'gray';
    return h('span', { class: `badge ${tone}` }, label);
  }
  if (column.type === 'number') return value == null ? '—' : i18n.fmtNumber(value, Number.isInteger(value) ? 0 : column.digits ?? 1);
  if (/Date$/.test(column.key) && /^\d{4}-\d{2}-\d{2}$/.test(String(value))) return i18n.fmtDate(value);
  if (column.key === 'employee') {
    return i18n.lang === 'ar' ? row.employeeAr || value : row.employeeEn || value;
  }
  if (column.key === 'department') {
    return i18n.lang === 'ar' ? row.departmentAr || value : row.departmentEn || value;
  }
  if (column.key === 'shift') {
    // Arabic first: a shift name is never printed in English in the Arabic UI.
    return i18n.lang === 'ar' ? row.shiftAr || row.shift || value : row.shiftEn || value;
  }
  if (column.key === 'branch') {
    return i18n.lang === 'ar' ? row.branchAr || value : row.branchEn || value;
  }
  if (column.key === 'leaveType') {
    return i18n.lang === 'ar' ? row.leaveTypeAr || value : row.leaveTypeEn || value;
  }
  if (column.key === 'weekday') {
    return i18n.lang === 'ar' ? row.weekdayAr || value : row.weekdayEn || value;
  }
  // A word the report carries in both languages.
  const word = row[`${column.key}${i18n.lang === 'ar' ? 'Ar' : 'En'}`];
  return word || (value || value === 0 ? value : '—');
}

export function monthStart() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-01`;
}

export function todayString() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

export { toast };
