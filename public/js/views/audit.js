import { api } from '../api.js';
import i18n from '../i18n.js';
import { h, card, pageHead, table, emptyState, input, select, icon, modal } from '../ui.js';
import { weeklyOffText } from './weekly-off.js';

const t = (key, fallback) => i18n.t(key, fallback);

/**
 * سجل العمليات — everything that was changed, by whom, when and on what.
 *
 * The server has written this log since the first day; until now nothing in the
 * app read it, so "who approved this?" and "who changed that salary?" had no
 * answer on screen. Every row here is one audited action: a decision, an edit,
 * an account change, a payroll run, a settings change.
 */

const ACTION_LABELS = {
  'attendance.correct': ['تصحيح حضور', 'Attendance corrected'],
  'attendance.add': ['إضافة يوم حضور', 'Attendance day added'],
  'employee.create': ['إضافة موظف', 'Employee created'],
  'employee.update': ['تعديل بيانات موظف', 'Employee updated'],
  'employee.pay': ['تعديل مرتب موظف', 'Employee pay changed'],
  'employee.leave_days': ['تعديل أيام إجازة من غير خصم', 'Leave days without a deduction changed'],
  'employee.location_exemption': ['تعديل إذن التسجيل من أي مكان', 'Punching from anywhere changed'],
  'employee.document.upload': ['رفع مستند لموظف', 'Employee document uploaded'],
  'employee.document.delete': ['حذف مستند موظف', 'Employee document deleted'],
  'employee.import': ['استيراد موظفين من إكسل', 'Employees imported from Excel'],
  'position.set': ['تغيير منصب', 'Position changed'],
  'access.role_permissions': ['تعديل صلاحيات دور', 'Role permissions changed'],
  'user.pages.update': ['تعديل صفحات حساب', 'Account pages changed'],
  'account.import': ['إنشاء حسابات للموظفين المستوردين', 'Accounts made for imported employees'],
  'account.credential_sheet': ['ورقة بيانات الدخول', 'Sign-in sheet made'],
  'announcement.send': ['إرسال إشعار للأقسام', 'Announcement sent'],
  'department.restore': ['إعادة تفعيل قسم', 'Department restored'],
  'employee.shift_times': ['تعديل مواعيد شفت موظف', 'Employee shift hours changed'],
  'employee.roster': ['استيراد قائمة موظفين', 'Employee roster imported'],
  'employee.archive': ['أرشفة موظف', 'Employee archived'],
  'user.create': ['إنشاء حساب', 'Account created'],
  'user.update': ['تعديل حساب', 'Account updated'],
  'account.password.reset': ['إعادة تعيين كلمة سر', 'Password reset'],
  'account.pin.issue': ['إصدار رقم سري', 'PIN issued'],
  'approval.decide': ['قرار موافقة', 'Approval decision'],
  'approval.step.skipped': ['تخطي خطوة موافقة', 'Approval step skipped'],
  'settings.update': ['تعديل إعدادات', 'Settings changed'],
  'shift.update': ['تعديل شفت', 'Shift changed'],
  'shift.create': ['إضافة شفت', 'Shift created'],
  'department.create': ['إضافة قسم', 'Department created'],
  'department.update': ['تعديل قسم', 'Department updated'],
  'department.archive': ['أرشفة قسم', 'Department archived'],
  'department.shifts': ['شفتات القسم', 'Department shifts'],
  'branch.create': ['إضافة فرع', 'Branch added'],
  'branch.location': ['بيانات الفرع وموقعه', 'Branch details and location'],
  'branch.update': ['تعديل فرع', 'Branch updated'],
  'leave.entitlement.update': ['تعديل أرصدة الإجازات', 'Leave entitlement changed'],
  'leave.year.grant': ['منح أرصدة الإجازات السنوية', 'Yearly leave grant'],
  'leave.cancel': ['إلغاء إجازة', 'Leave cancelled'],
  'leave.rules.update': ['تغيير أيام الإجازة من غير خصم', 'Free leave days changed'],
  'leave.rules.person': ['تغيير أيام الإجازة لموظف', "An employee's free leave days changed"],
  'payroll.run.create': ['إنشاء كشف مرتب', 'Payroll run created'],
  'payroll.run.recompute': ['إعادة حساب كشف مرتب', 'Payroll run priced again'],
  'payroll.run.submit': ['إرسال كشف المرتب للاعتماد', 'Payroll run sent for approval'],
  'payroll.advance.bulk': ['دفعة مقدمة لمجموعة', 'Advance for a group'],
  'payroll.advance.employee': ['تعديل دفعة مقدمة لموظف', "Employee's advance changed"],
  'payroll.advance.remove': ['حذف دفعة مقدمة', 'Advance removed'],
  'payroll.incentive.bulk': ['حوافز لمجموعة', 'Bonuses for a group'],
  'payroll.incentive.bulk.employee': ['تعديل حافز موظف', "Employee's bonus changed"],
  'payroll.incentive.delete': ['حذف حافز', 'Bonus removed'],
  'pay_rule.change': ['تغيير رقم خصم أو إضافي', 'Pay number changed'],
  'loan.adjust': ['تعديل سلفة قبل الموافقة', 'Loan changed before approval'],
  'leave.balance.adjust': ['تعديل رصيد إجازات', 'Leave balance adjusted'],
  'leave.balance.adjust.remove': ['حذف تعديل رصيد إجازات', 'Leave balance adjustment removed'],
  'kiosk.authorise': ['تشغيل شاشة باب', 'Door screen authorised'],
  'report.print': ['طباعة تقرير', 'Report printed'],
  'restore.staged': ['تجهيز نسخة للاسترجاع', 'Restore prepared'],
  'payroll.bank_template': ['رفع قالب البنك', 'Bank template uploaded'],
  'payroll.run.delete': ['حذف كشف مرتب', 'Payroll run deleted'],
  'payroll.run.approve': ['اعتماد كشف مرتب', 'Payroll run approved'],
  'payroll.incentive.add': ['إضافة حافز', 'Bonus added'],
  'payroll.bonus.add': ['إضافة مكافأة أو معايدة', 'Bonus or holiday gift added'],
  'payroll.bonus.change': ['تعديل مكافأة أو معايدة', 'Bonus or holiday gift changed'],
  'payroll.bonus.remove': ['رجوع في مكافأة أو معايدة', 'Bonus or holiday gift taken back'],
  'payroll.work.set': ['كتابة قيمة شغل موظف بالنسبة', 'Work value entered for a share'],
  'payroll.sheet.print': ['طباعة كشف مرتبات', 'Payroll sheet printed'],
  'payroll.rehearsal_approved': ['اعتماد بروفة', 'Rehearsal approved'],
  'loan.request': ['طلب سلفة', 'Loan requested'],
  'loan.schedule': ['تعديل جدول سداد سلفة', 'Loan schedule changed'],
  'loan.payment': ['سداد جزء من سلفة', 'Loan part payment recorded'],
  'loan.payment_void': ['إلغاء سداد من سلفة', 'Loan part payment voided'],
  'fellowship.request': ['طلب من صندوق الزمالة', 'Fellowship fund request'],
  'fellowship.adjust': ['تعديل مبلغ من صندوق الزمالة', 'Fellowship fund amount changed'],
  'fellowship.cancel': ['إلغاء طلب من صندوق الزمالة', 'Fellowship fund request cancelled'],
  'fellowship.pay': ['صرف من صندوق الزمالة', 'Fellowship fund paid out'],
  'permission.request': ['طلب إذن', 'Permit requested'],
  'leave.rework': ['إعادة حساب إجازة', 'Leave worked out again'],
  'leave.photo.add': ['إضافة صورة تقرير طبي', 'Medical report photo added'],
  'permission.add': ['إضافة إذن لموظف', 'Permit added for an employee'],
  'permission.correct': ['تصحيح إذن', 'Permit corrected'],
  'payslip.print': ['تنزيل كشف راتب PDF', 'Payslip PDF downloaded'],
  'deduction.create': ['طلب خصم', 'Deduction raised'],
  'deduction.approve': ['اعتماد خصم', 'Deduction approved'],
  'deduction.reject': ['رفض خصم', 'Deduction rejected'],
  'deduction.direct': ['خصم من المدير المالي', 'Deduction made by finance'],
  'deduction.take_back': ['رجوع في خصم', 'Deduction taken back'],
  'penalty.create': ['إضافة جزاء للقائمة', 'Penalty added'],
  'penalty.update': ['تعديل جزاء في القائمة', 'Penalty edited'],
  'penalty.delete': ['إيقاف جزاء من القائمة', 'Penalty retired'],
  'holiday.create': ['إضافة عيد', 'Holiday added'],
  'holiday.delete': ['حذف عيد', 'Holiday deleted'],
  'holiday.seed': ['إضافة أعياد السنة الرسمية', 'Year holidays added'],
  'holiday.update': ['تعديل عيد', 'Holiday changed'],
  'holiday.scope': ['تغيير أصحاب العيد', 'Whose holiday it is changed'],
  'holiday.confirm': ['تأكيد تاريخ عيد', 'Holiday date confirmed'],
  'user.delete': ['حذف حساب', 'Account deleted'],
  'backup.download': ['تنزيل نسخة احتياطية', 'Backup downloaded'],
  'install.create': ['إنشاء النظام', 'System installed'],
  'login.failed': ['محاولة دخول فاشلة', 'Failed sign-in'],
  seed: ['تهيئة بيانات', 'Seed data'],
};

const ENTITY_LABELS = {
  employee: ['موظف', 'Employee'],
  user: ['حساب', 'Account'],
  department: ['قسم', 'Department'],
  branch: ['فرع', 'Branch'],
  shift: ['شفت', 'Shift'],
  setting: ['إعداد', 'Setting'],
  settings: ['إعدادات', 'Settings'],
  role: ['دور', 'Role'],
  payroll_run: ['كشف مرتب', 'Payroll run'],
  payroll_line: ['سطر مرتب', 'Payroll line'],
  leave_request: ['طلب إجازة', 'Leave request'],
  loan: ['سلفة', 'Loan'],
  deduction_request: ['خصم', 'Deduction'],
  fellowship_request: ['طلب صندوق الزمالة', 'Fellowship fund request'],
  approval_request: ['طلب موافقة', 'Approval request'],
  company: ['الشركة', 'Company'],
  penalty: ['جزاء', 'Penalty'],
  holiday: ['عيد', 'Holiday'],
  database: ['قاعدة البيانات', 'Database'],
};

/** The keys worth showing, in the order they read best, with Arabic names. */
const DETAIL_KEYS = {
  email: ['البريد', 'Email'],
  username: ['اسم الدخول', 'Username'],
  code: ['الكود', 'Code'],
  employee_code: ['كود الموظف', 'Employee code'],
  status: ['الحالة', 'Status'],
  decision: ['القرار', 'Decision'],
  amount: ['المبلغ', 'Amount'],
  year: ['السنة', 'Year'],
  month: ['الشهر', 'Month'],
  employees: ['الموظفون', 'Employees'],
  branches: ['الفروع', 'Branches'],
  departments: ['الأقسام', 'Departments'],
  keys: ['الإعدادات', 'Settings'],
  password: ['كلمة السر', 'Password'],
  role: ['المنصب', 'Position'],
  position: ['مدير إيه', 'Manages'],
  free_leave_days: ['أيام من غير خصم', 'Days without a deduction'],
  leave_days: ['أيام الإجازة', 'Leave days'],
  weekly_off_days: ['الإجازة الأسبوعية', 'Weekly day off'],
  shifts: ['الشفتات', 'Shifts'],
  shift_prices: ['أسعار الشفتات', 'Shift prices'],
  allowAnyLocation: ['يسجل من أي مكان', 'Punches from anywhere'],
  is_chemists: ['قسم كيميائيين', 'Chemists'],
  national_id: ['الرقم القومي', 'National ID'],
  address: ['العنوان', 'Address'],
  title: ['اسم المستند', 'Title'],
  is_active: ['مُفعّل', 'Active'],
  first_name_ar: ['الاسم الأول', 'First name'],
  first_name_en: ['الاسم الأول (EN)', 'First name (EN)'],
  last_name_ar: ['اسم العائلة', 'Last name'],
  last_name_en: ['اسم العائلة (EN)', 'Last name (EN)'],
  name_ar: ['الاسم', 'Name'],
  name_en: ['الاسم (EN)', 'Name (EN)'],
  nameAr: ['الاسم', 'Name'],
  nameEn: ['الاسم (EN)', 'Name (EN)'],
  phone: ['الموبايل', 'Phone'],
  job_title_ar: ['المسمى الوظيفي', 'Job title'],
  hire_date: ['تاريخ التعيين', 'Hire date'],
  employment_status: ['حالة التوظيف', 'Employment status'],
  contract_type: ['نوع العقد', 'Contract type'],
  basic_salary: ['المرتب الأساسي', 'Basic salary'],
  monthly_salary: ['المرتب الشهري', 'Monthly salary'],
  shift_rate: ['سعر الشفت', 'Shift rate'],
  hourly_rate: ['سعر الساعة', 'Hourly rate'],
  pay_by_percent: ['بيقبض نسبة من شغله', 'Paid a share of his work'],
  work_percent: ['النسبة من الشغل', 'Share of the work'],
  work_amount: ['قيمة الشغل', 'Work value'],
  pay_basis: ['أساس الأجر', 'Pay basis'],
  pay_method: ['طريقة القبض', 'Paid by'],
  bank_name: ['البنك', 'Bank'],
  bank_account: ['الحساب البنكي', 'Bank account'],
  work_date: ['تاريخ اليوم', 'Work date'],
  worked_minutes: ['دقائق العمل', 'Minutes worked'],
  late_minutes: ['دقائق التأخير', 'Minutes late'],
  notes: ['ملاحظات', 'Notes'],
  reason: ['السبب', 'Reason'],
  created: ['تم الإنشاء', 'Created'],
  skipped: ['تم تخطيه', 'Skipped'],
  codes: ['الأكواد', 'Codes'],
  rows: ['عدد الأرصدة', 'Balances'],
  carriedDays: ['أيام مرحّلة', 'Days carried'],
  bytes: ['الحجم (بايت)', 'Size (bytes)'],
  period: ['الفترة', 'Period'],
  months: ['عدد الشهور', 'Months'],
  installment: ['القسط', 'Installment'],
  start_time: ['من', 'Start'],
  end_time: ['إلى', 'End'],
  latitude: ['خط العرض', 'Latitude'],
  longitude: ['خط الطول', 'Longitude'],
  radius: ['النطاق (متر)', 'Radius (m)'],
  manager_scope: ['بيتدار إزاي', 'How it is managed'],
  requestType: ['نوع الطلب', 'Request type'],
  level: ['المرحلة', 'Level'],
  holiday_date: ['تاريخ العيد', 'Holiday date'],
  date: ['التاريخ', 'Date'],
  kind: ['النوع', 'Kind'],
  max_amount: ['الحد الأقصى', 'Ceiling'],
  is_active: ['مُفعّل', 'Active'],
  is_recurring: ['متكرر كل سنة', 'Recurring yearly'],
  added: ['عدد الأعياد المضافة', 'Holidays added'],
  dates: ['التواريخ', 'Dates'],
};
// Noise that only means something to the database.
const NOISE_KEYS = new Set(['id', 'company_id', 'created_at', 'updated_at', 'entity_id', 'employee_id']);

const label = (dict, key, base) => {
  const entry = dict[key];
  if (!entry) return key || '—';
  return i18n.lang === 'ar' ? entry[0] : entry[1];
};

/** Stored values that are codes, not words a person reads. */
const WORD_KEYS = {
  role: 'role', manager_scope: 'deptScope', pay_basis: 'pay.basis', pay_method: 'emp.payMethod', employment_status: 'emp.employmentStatus', contract_type: 'emp.contract',
};
const VALUE_LABELS = {
  kind: {
    fixed: ['مبلغ ثابت', 'Fixed amount'],
    shift: ['شفت كامل', 'One shift'],
    half_shift: ['نصف شفت', 'Half shift'],
  },
};

/** true/false read as words: a log line saying "false" tells nobody anything. */
function showValue(raw, key = null) {
  if (typeof raw === 'boolean') return raw ? t('common.yes', 'نعم') : t('common.no', 'لا');
  const code = key ? VALUE_LABELS[key]?.[String(raw)] : null;
  if (code) return i18n.lang === 'ar' ? code[0] : code[1];
  if (key === 'weekly_off_days') return weeklyOffText(JSON.parse(raw));
  if (WORD_KEYS[key]) return t(`${WORD_KEYS[key]}.${raw}`, String(raw));
  return String(raw);
}

/** Every named field of one stored JSON blob, as label/value pairs. */
function fields(json) {
  if (!json) return [];
  let value;
  try {
    value = JSON.parse(json);
  } catch {
    return [];
  }
  if (!value || typeof value !== 'object') return [];
  const out = [];
  for (const key of Object.keys(DETAIL_KEYS)) {
    if (!(key in value)) continue;
    const raw = value[key];
    if (raw == null || raw === '') continue;
    if (typeof raw === 'object') continue;
    out.push([label(DETAIL_KEYS, key), showValue(raw, key)]);
  }
  return out;
}

/** The full record behind one log line, for the row the manager clicked. */
function openDetail(row) {
  const after = fields(row.after_json);
  const before = fields(row.before_json);
  const block = (title, pairs) =>
    pairs.length
      ? h(
          'div',
          { style: { marginBlockEnd: '14px' } },
          h('div', { class: 'nav-group-label' }, title),
          h(
            'div',
            { class: 'detail-grid' },
            pairs.map(([name, shown]) =>
              h('div', { class: 'detail-row' }, h('span', { class: 'detail-name' }, name), h('span', { class: 'detail-value' }, shown)),
            ),
          ),
        )
      : null;
  modal({
    title: label(ACTION_LABELS, row.action),
    sub: `${row.when || ''} · ${row.who || ''}${row.on ? ` · ${row.on}` : ''}`,
    content: h(
      'div',
      {},
      block(t('audit.after', 'بعد التغيير'), after),
      block(t('audit.before', 'قبل التغيير'), before),
      !after.length && !before.length ? h('p', { class: 'muted' }, t('audit.noFields', 'مفيش تفاصيل مسجلة للعملية دي')) : null,
    ),
  });
}

/** A short, readable "what changed" line out of the stored JSON. */
function summarise(json) {
  if (!json) return '';
  let value;
  try {
    value = JSON.parse(json);
  } catch {
    return '';
  }
  if (!value || typeof value !== 'object') return '';
  const parts = [];
  const keys = Object.keys(value).filter((key) => !NOISE_KEYS.has(key));
  // Known keys first, in the order above; anything else after them.
  const ordered = [
    ...Object.keys(DETAIL_KEYS).filter((key) => keys.includes(key)),
    ...keys.filter((key) => !(key in DETAIL_KEYS)),
  ];
  for (const key of ordered) {
    const raw = value[key];
    if (raw == null || raw === '') continue;
    if (typeof raw === 'object') continue;
    const shown = showValue(raw, key);
    // A key we have no name for is a database column: keep it off the screen
    // rather than showing `first_name_ar` to a manager.
    if (!DETAIL_KEYS[key]) continue;
    const name = label(DETAIL_KEYS, key);
    parts.push(`${name}: ${shown.length > 40 ? `${shown.slice(0, 40)}…` : shown}`);
    if (parts.length === 3) break;
  }
  return parts.join(' · ');
}

export async function renderAudit(ctx) {
  const state = { search: '', action: '', limit: '200' };
  const container = h('div', {});

  async function load() {
    let data;
    try {
      data = await api.audit(Number(state.limit));
    } catch (error) {
      container.replaceChildren(
        card({
          title: t('err.noAccess', 'مالكش صلاحية للشاشة دي'),
          body: h('p', { class: 'muted' }, error.message || t('err.noAccessHint')),
        }),
      );
      return;
    }
    draw(data.items || []);
  }

  function draw(items) {
    const actions = [...new Set(items.map((row) => row.action))].sort();
    const filtered = items.filter((row) => {
      if (state.action && row.action !== state.action) return false;
      if (!state.search) return true;
      const haystack = [row.action, row.actor_email, row.entity_type, row.entity_id, row.after_json]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      return haystack.includes(state.search.toLowerCase());
    });

    const toolbar = h(
      'div',
      { class: 'toolbar', style: { marginBlockEnd: '14px' } },
      h(
        'div',
        { class: 'search-wrap' },
        icon('search'),
        h('input', {
          class: 'input',
          placeholder: t('audit.search'),
          value: state.search,
          oninput: (event) => {
            state.search = event.target.value;
            clearTimeout(toolbar._timer);
            toolbar._timer = setTimeout(() => draw(items), 250);
          },
        }),
      ),
      select({
        value: state.action,
        options: [{ value: '', label: `${t('audit.action')}: ${t('common.all')}` }].concat(
          actions.map((action) => ({ value: action, label: label(ACTION_LABELS, action) })),
        ),
        onChange: (value) => {
          state.action = value;
          draw(items);
        },
      }),
      select({
        value: state.limit,
        options: [
          { value: '50', label: '50' },
          { value: '100', label: '100' },
          { value: '200', label: '200' },
        ],
        onChange: (value) => {
          state.limit = value;
          load();
        },
      }),
    );

    const rows = filtered.map((row) => ({
      ...row,
      when: i18n.fmtDateTime(row.created_at),
      // An account that signs in by username has no email, and used to read as
      // "the system" - the one thing a log must never say about a person's act.
      who:
        row.actor_email ||
        row.actor_username ||
        (i18n.lang === 'ar' ? row.actor_name_ar : row.actor_name_en) ||
        (i18n.lang === 'ar' ? row.actor_name_en : row.actor_name_ar) ||
        t('audit.system'),
      what: label(ACTION_LABELS, row.action),
      on: ENTITY_LABELS[row.entity_type]
        ? `${label(ENTITY_LABELS, row.entity_type)}${row.entity_id ? ` #${row.entity_id}` : ''}`
        : row.entity_id
          ? `#${row.entity_id}`
          : '—',
      detail: summarise(row.after_json) || summarise(row.before_json),
    }));

    const tableEl = rows.length
      ? table({
          columns: [
            { label: t('audit.when'), render: (row) => row.when },
            { label: t('audit.who'), render: (row) => row.who },
            { label: t('audit.action'), render: (row) => row.what },
            { label: t('audit.on'), render: (row) => row.on },
            { label: t('audit.details'), render: (row) => h('span', { class: 'hint' }, row.detail || '—') },
          ],
          rows,
          onRowClick: (row) => openDetail(row),
        })
      : emptyState(t('audit.empty'), t('audit.emptyHint'), 'file');

    while (container.firstChild) container.firstChild.remove();
    container.append(h('div', { class: 'card' }, h('div', { class: 'card-body' }, toolbar, tableEl)));
  }

  await load();
  return h(
    'div',
    {},
    pageHead({
      title: t('audit.title'),
      sub: t('audit.sub'),
      actions: h('button', { class: 'btn ghost sm', onclick: () => load() }, t('common.refresh')),
    }),
    container,
  );
}
