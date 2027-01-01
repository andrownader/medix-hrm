/**
 * The parts of the system in the words of the people who use it: which files make each
 * part, which tests hold it, and which page to open and as whom to see it by eye.
 * `scripts/what-changed.mjs` reads this to say what a change touches. Every file of the
 * system belongs to a part; tests/what-changed.test.js fails when one does not.
 */
export const PARTS = [
  { key: 'sign-in', ar: 'الدخول والأكونتات والصلاحيات', en: 'Sign-in, accounts and permissions', risk: 'access', pages: ['#/accounts', '#/permissions'], who: 'مدير النظام',
    files: [/^src\/(auth|permissions|pages|install|config)\.js$/, /^src\/api\/(access|users|setup|core|admin)\.js$/, /^src\/services\/seats\.js$/, /^public\/js\/views\/(login|accounts|access|setup|profile)\.js$/, /^cloudflare\/login-limit\.js$/],
    tests: /access|sign-in|password|credentials|production|role-isolation|limits|account|seats/ },
  { key: 'people', ar: 'الموظفين والأقسام والفروع والمناصب والمندوبين', en: 'People, departments, branches, positions and representatives', pages: ['#/employees', '#/employees/new', '#/departments'], who: 'الموارد البشرية',
    files: [/^src\/(imports|documents|bank)\.js$/, /^src\/api\/(employees|imports|departments|branches)\.js$/, /^src\/services\/(managers|positions|representatives)\.js$/, /^public\/js\/views\/(employees|employee-form|employee-position|import-employees|departments)\.js$/, /^public\/js\/words\/people\.js$/, /^public\/templates\//],
    tests: /employee|department|branch|position|manager|document|people|names|roster|representative|import/ },
  { key: 'attendance', ar: 'الحضور والشيفتات والإجازة الأسبوعية', en: 'Attendance, shifts and the weekly day off', risk: 'pay', pages: ['#/attendance', '#/attendance/missing', '#/shifts'], who: 'الموارد البشرية',
    files: [/^src\/(kiosk|time)\.js$/, /^src\/api\/(attendance|kiosk|shifts)\.js$/, /^src\/services\/(attendance|shift-times|weekly-off)\.js$/, /^public\/js\/(checkin|kiosk)\.js$/, /^public\/js\/views\/(attendance|missing-punches|shifts|weekly-off)\.js$/],
    tests: /attendance|geofence|checkout|kiosk|shift|night|early|late|location|weekly/ },
  { key: 'leave', ar: 'الإجازات والأذونات', en: 'Leave and permits', risk: 'pay', pages: ['#/leaves', '#/permits', '#/leave-rules'], who: 'موظف وبعدين مديره',
    files: [/^src\/(leave-types|leave-balances)\.js$/, /^src\/api\/(leaves|leave-rules)\.js$/, /^src\/services\/(leave-[a-z]+|permission-balance|shift-balances|year-start)\.js$/, /^public\/js\/leave-days\.js$/, /^public\/js\/views\/(leaves|permits|leave-rules|free-leave)\.js$/, /^public\/js\/words\/leave\.js$/],
    tests: /leave|permission|substitute|year|unpaid|give-back/ },
  { key: 'holidays', ar: 'العطلات الرسمية', en: 'Official holidays', risk: 'pay', pages: ['#/holidays'], who: 'الموارد البشرية',
    files: [/^src\/holiday[a-z-]*\.js$/, /^src\/api\/holidays\.js$/, /^src\/services\/holiday[a-z-]*\.js$/, /^public\/js\/views\/holidays\.js$/, /^public\/js\/words\/calendar\.js$/],
    tests: /holiday|calendar/ },
  { key: 'approvals', ar: 'الموافقات والإشعارات', en: 'Approvals and notifications', pages: ['#/approvals', '#/notifications'], who: 'صاحب العمل والمديرين',
    files: [/^src\/api\/(approvals|approval-policies|notifications|announcements)\.js$/, /^src\/services\/(approvals|approval-policy|notify)\.js$/, /^src\/defaults\.js$/, /^public\/js\/request-steps\.js$/, /^public\/js\/views\/(approvals|notifications|announcements)\.js$/],
    tests: /approval|notif|announce|who-signs|request-steps|stuck|inbox/ },
  { key: 'loans', ar: 'السلف وصندوق الزمالة', en: 'Loans and the fellowship fund', risk: 'money', pages: ['#/loans', '#/fellowship'], who: 'موظف وبعدين المدير المالي ومدير الحسابات',
    files: [/^src\/api\/(loans|fellowship|draft-months)\.js$/, /^src\/services\/(loan|fellowship|fund)[a-z-]*\.js$/, /^src\/(loan|fellowship|fund|receipt)[a-z-]*\.js$/, /^public\/js\/views\/(loans|loan-page|fellowship)\.js$/, /^public\/js\/words\/loans\.js$/],
    tests: /loan|fellowship|fund/ },
  { key: 'deductions', ar: 'الخصومات والجزاءات', en: 'Deductions and penalties', risk: 'money', pages: ['#/deductions'], who: 'المدير المالي وصاحب العمل',
    files: [/^src\/api\/(deductions|penalties)\.js$/, /^public\/js\/views\/deductions\.js$/], tests: /deduction|penalt/ },
  { key: 'pay', ar: 'المرتبات والمكافآت والبنك والكاش', en: 'Payroll, bonuses, bank and cash', risk: 'money', pages: ['#/payroll', '#/payroll/cash', '#/bonuses', '#/payslips'], who: 'المدير المالي وصاحب العمل',
    files: [/^src\/(payroll|payroll-sheets|pay-method|payslip-[a-z]+|bank-template|xlsx|csv)\.js$/, /^src\/api\/(payroll|payroll-sheets|payroll-readiness|pay-rules|bonuses|month-work)\.js$/, /^src\/services\/(employee-pay|pay-rules|percent-pay|open-days|bonus[a-z-]*)\.js$/, /^public\/js\/views\/(payroll|payroll-readiness|payslips|payslip-search|pay-rules|bonuses|cash-sheet|bulk-incentives|advances|employee-pay-card|month-work)\.js$/, /^public\/js\/words\/pay\.js$/, /^public\/js\/open-days\.js$/, /^src\/[a-z-]*\.xlsx$/],
    tests: /pay|open-days|bank|bulk-incentives|hourly|monthly|settled|bonus|cash|percent|run-sheet|frozen/ },
  { key: 'reports', ar: 'التقارير والطباعة', en: 'Reports and printing', pages: ['#/reports'], who: 'صاحب العمل',
    files: [/^src\/(report-pdf|[a-z-]*pdf)\.js$/, /^src\/pdf\//, /^src\/api\/reports\.js$/, /^public\/js\/views\/reports\.js$/, /^public\/js\/pdf-link\.js$/, /^assets\//], tests: /report|pdf|print/ },
  { key: 'photos', ar: 'صور الطلبات', en: 'Photos with requests', pages: ['#/leaves', '#/fellowship'], who: 'موظف',
    files: [/^src\/api\/photos\.js$/, /^src\/services\/photos\.js$/, /^public\/js\/photo-field\.js$/], tests: /photo/ },
  { key: 'log', ar: 'سجل العمليات والإعدادات', en: 'Audit log and settings', pages: ['#/audit', '#/settings'], who: 'مدير النظام',
    files: [/^src\/services\/audit-view\.js$/, /^public\/js\/views\/(audit|settings)\.js$/], tests: /audit|approval-history/ },
  { key: 'look', ar: 'شكل كل الصفحات والقايمة والكلام', en: 'The look, menu and words of every page', everywhere: true, pages: ['#/dashboard'], who: 'كل دور',
    files: [/^public\/css\//, /^public\/js\/(ui|app|api|i18n|dict|feedback|lang-first|boot-company|select-list|month-picker)\.js$/, /^public\/js\/views\/dashboard\.js$/, /^public\/(index|kiosk)[a-z.]*$/, /^public\/(assets|vendor)\//, /^public\/[^/]+$/], tests: /frontend|dashboard/ },
  { key: 'base', ar: 'أساس السيرفر', en: 'The ground the server stands on', everywhere: true, pages: ['#/dashboard'], who: 'كل دور',
    files: [/^src\/(app|http|db|files|portable|backup|seed|demo|demo-lab)\.js$/, /^src\/api\/index\.js$/, /^server\.js$/], tests: /e2e|files|portable|demo/ },
  { key: 'data', ar: 'شكل قاعدة البيانات', en: 'The layout of the database', risk: 'data', everywhere: true, pages: ['#/dashboard'], who: 'كل دور',
    files: [/^src\/migrations\.js$/, /schema\.sql$/], tests: /migration|schema|upgrade/ },
  { key: 'live', ar: 'النشر على الموقع الحقيقي', en: 'Publishing to the live site', risk: 'live', everywhere: true, pages: ['#/dashboard'], who: 'كل دور',
    files: [/^cloudflare\/(?!schema\.sql|login-limit)/, /^wrangler\.jsonc$/, /^scripts\/(deploy-live|guard-live|check-bundle|prepare-cloud-data|dump-cloud-schema)\.mjs$/, /^package(-lock)?\.json$/], tests: /cloud|prepare|public-address/ },
  { key: 'checks', ar: 'الفحوصات نفسها', en: 'The checks themselves', risk: 'checks', pages: [], who: '',
    files: [/^tests\//, /^\.github\//, /^\.githooks\//, /^scripts\//], tests: /what-changed/ },
  { key: 'papers', ar: 'المستندات', en: 'Documents', pages: [], who: '', files: [/^\.(env\.example|nvmrc)$/, /^docs\//, /\.md$/, /^\.[a-z]+ignore$/, /^\.gitattributes$/, /^data\//], tests: /^$/ },
];

/** The parts a file belongs to. The first that names it is its home. */
export const homeOf = (file) => PARTS.find((part) => part.files.some((pattern) => pattern.test(file))) || null;
