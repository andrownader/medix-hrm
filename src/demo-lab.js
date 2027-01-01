/**
 * A made-up lab, for a copy the customer tries before anything is his: the same
 * departments, shifts and offices as the real one, and nobody real in it. Names,
 * numbers and prices are invented here; national IDs carry a governorate code that
 * does not exist, so none can belong to a person.
 *
 * It builds on the app's own services, so the lab obeys the rules it demonstrates.
 */
import { all, get, run, setSetting, transaction } from './db.js';
import { DEFAULT_APPROVAL_FLAGS, DEFAULT_CHAINS, LAB_DEPARTMENTS, chainJson } from './defaults.js';
import { ensureReferenceData } from './install.js';
import { LEAVE_TYPES } from './leave-types.js';
import { ensureHolidayCalendar } from './migrations.js';
import { computeMetrics } from './services/attendance.js';
import { askForPay } from './services/employee-pay.js';
import { setPositions } from './services/managers.js';
import { notifyUser } from './services/notify.js';
import { ensureBalancesForEmployee } from './services/shift-balances.js';
import { addDays, isoNow, parseHm, toDateString, weekdayOf, zonedToUtc } from './time.js';

const TZ = 'Africa/Cairo';
const DOMAIN = 'smarthrm.local';

const DEPARTMENTS_AR = {
  culture: ['CUL', 'مزارع', 'Culture'],
  chemistry: ['CHEM', 'كيمياء', 'Chemistry'],
  haematology: ['HAEM', 'هيماتولوجي', 'Haematology'],
  immunology: ['IMM', 'مناعة', 'Immunology'],
  hormones: ['HOR', 'هرمونات', 'Hormones'],
  pcr: ['PCR', 'PCR', 'PCR'],
  'sample collection': ['SMP', 'سحب عينات', 'Sample collection'],
  stores: ['STO', 'مخازن', 'Stores'],
  services: ['SRV', 'خدمات', 'Services'],
  'data entry': ['DATA', 'إدخال بيانات', 'Data entry'],
  'call center': ['CALL', 'كول سنتر', 'Call center'],
  'not assigned': ['NONE', 'غير محدد', 'Not assigned'],
};

const SHIFTS = [
  ['SH-A', 'شفت A', 'Shift A', '07:00', '15:00'],
  ['SH-B', 'شفت B', 'Shift B', '15:00', '23:00'],
  ['SH-C', 'شفت C', 'Shift C', '23:00', '07:00'],
];
const BRANCHES = [
  ['MAIN', 'الفرع الرئيسي', 'Main branch', 30.0444, 31.2357],
  ['NORTH', 'فرع الشمال', 'North branch', 30.0916, 31.3228],
  ['WEST', 'فرع الغرب', 'West branch', 30.0131, 31.2089],
];

/** Office people sit in one more department, which has no manager to look for. */
const OFFICE = ['OFF', 'الإدارة', 'Administration'];

/**
 * The people. Each: Arabic name, English name, gender, department, shifts, branch,
 * job title, pay ([basis, amount, amount of the second shift]), and for whoever signs
 * in his name, his label on the sign-in page, his role and what he manages. A
 * representative works no shift, and his pay is ['percent', fixed part, percentage].
 */
const m = 'male';
const f = 'female';
const PEOPLE = [
  // the offices
  [['ماهر', 'الصاوي'], ['Maher', 'Elsawy'], m, 'office', 'A', 0, ['مدير النظام', 'System manager'], ['monthly', 19000], ['admin', 'super_admin', 'مدير النظام', 'System manager']],
  [['نبيل', 'عاشور'], ['Nabil', 'Ashour'], m, 'office', 'A', 0, ['المدير الإداري', 'Administrative manager'], ['monthly', 18000], ['admin.manager', 'admin_manager', 'المدير الإداري', 'Administrative manager']],
  [['هالة', 'مختار'], ['Hala', 'Mokhtar'], f, 'office', 'A', 0, ['مدير الموارد البشرية', 'HR manager'], ['monthly', 15000], ['hr', 'hr_manager', 'الموارد البشرية', 'HR']],
  [['فريد', 'الدالي'], ['Farid', 'Eldaly'], m, 'office', 'A', 0, ['المدير المالي', 'Finance manager'], ['monthly', 17000], ['fin', 'finance_manager', 'المدير المالي', 'Finance manager']],
  [['سحر', 'لبيب'], ['Sahar', 'Labib'], f, 'office', 'A', 0, ['مدير الحسابات', 'Accounts manager'], ['monthly', 14000], ['acc', 'accountant', 'الحسابات', 'Accounts']],
  // the chemists' managers, one for each shift
  [['حازم', 'النجار'], ['Hazem', 'Elnaggar'], m, 'chemistry', 'A', 0, ['مدير شفت A', 'Shift A manager'], ['per_shift', 620], ['chem.a', 'manager', 'مدير الكيميائيين · شفت A', "Chemists' manager · shift A", [[null, 'A']]]],
  [['داليا', 'رشوان'], ['Dalia', 'Rashwan'], f, 'haematology', 'B', 0, ['مدير شفت B', 'Shift B manager'], ['per_shift', 640], ['chem.b', 'manager', 'مدير الكيميائيين · شفت B', "Chemists' manager · shift B", [[null, 'B']]]],
  [['باسم', 'الطوخي'], ['Bassem', 'Eltoukhy'], m, 'immunology', 'C', 0, ['مدير شفت C', 'Shift C manager'], ['per_shift', 680], ['chem.c', 'manager', 'مدير الكيميائيين · شفت C', "Chemists' manager · shift C", [[null, 'C']]]],
  // PCR: three who stand in for each other
  [['لمياء', 'غنيم'], ['Lamia', 'Ghoneim'], f, 'pcr', 'A', 0, ['مدير PCR', 'PCR manager'], ['per_shift', 700], ['pcr.1', 'manager', 'مدير PCR · الأول', 'PCR manager · first', [['pcr', 'A']]]],
  [['أشرف', 'البنا'], ['Ashraf', 'Elbanna'], m, 'pcr', 'B', 0, ['مدير PCR', 'PCR manager'], ['per_shift', 700], ['pcr.2', 'manager', 'مدير PCR · التاني', 'PCR manager · second', [['pcr', 'B']]]],
  [['إيناس', 'شكري'], ['Enas', 'Shokry'], f, 'pcr', 'C', 0, ['مدير PCR', 'PCR manager'], ['per_shift', 720], ['pcr.3', 'manager', 'مدير PCR · التالت', 'PCR manager · third', [['pcr', 'C']]]],
  // one manager for the department, and a manager for its shifts
  [['غادة', 'عوف'], ['Ghada', 'Ouf'], f, 'call center', 'A', 0, ['مدير الكول سنتر', 'Call center manager'], ['monthly', 11000], ['calls', 'manager', 'مدير الكول سنتر', 'Call center manager', [['call center']]]],
  [['تامر', 'راضي'], ['Tamer', 'Rady'], m, 'data entry', 'A', 0, ['مدير إدخال البيانات', 'Data entry manager'], ['monthly', 10500], ['data', 'manager', 'مدير إدخال البيانات', 'Data entry manager', [['data entry']]]],
  [['سعيد', 'الجمال'], ['Said', 'Elgammal'], m, 'stores', 'AB', 0, ['مدير المخازن', 'Stores manager'], ['per_shift', 430, 450], ['stores', 'manager', 'مدير المخازن · شفتين A وB', 'Stores manager · shifts A and B', [['stores', 'A'], ['stores', 'B']]]],
  [['رجب', 'هلال'], ['Ragab', 'Helal'], m, 'services', 'A', 0, ['مدير الخدمات', 'Services manager'], ['monthly', 8500], ['services', 'manager', 'مدير الخدمات', 'Services manager', [['services', 'A'], ['services', 'B'], ['services', 'C']]]],
  [['نهلة', 'سرور'], ['Nahla', 'Sorour'], f, 'sample collection', 'A', 0, ['مدير سحب العينات', 'Sample collection manager'], ['per_shift', 480], ['samples', 'manager', 'مدير سحب العينات', 'Sample collection manager', [['sample collection', 'A'], ['sample collection', 'B'], ['sample collection', 'C']]]],
  // chemists: the first two share a department, a branch and a shift
  [['كريم', 'البدري'], ['Karim', 'Elbadry'], m, 'chemistry', 'A', 0, ['كيميائي', 'Chemist'], ['per_shift', 420], ['employee', 'employee', 'كيميائي · كيمياء شفت A', 'Chemist · chemistry, shift A']],
  [['مي', 'الشاذلي'], ['Mai', 'Elshazly'], f, 'chemistry', 'A', 0, ['كيميائي', 'Chemist'], ['per_shift', 410], ['colleague', 'employee', 'زميلته في نفس القسم والشفت', 'His colleague, same department and shift']],
  [['وائل', 'زهران'], ['Wael', 'Zahran'], m, 'chemistry', 'B', 0, ['كيميائي', 'Chemist'], ['per_shift', 430]],
  [['شيرين', 'عطية'], ['Sherine', 'Attia'], f, 'chemistry', 'C', 0, ['كيميائي', 'Chemist'], ['per_shift', 470]],
  [['عماد', 'السبكي'], ['Emad', 'Elsobky'], m, 'culture', 'A', 0, ['كيميائي', 'Chemist'], ['per_shift', 400]],
  [['رحاب', 'نجيب'], ['Rehab', 'Naguib'], f, 'culture', 'A', 0, ['كيميائي', 'Chemist'], ['per_shift', 400]],
  [['ياسر', 'الفقي'], ['Yasser', 'Elfeky'], m, 'culture', 'BC', 1, ['كيميائي', 'Chemist'], ['per_shift', 430, 480]],
  [['سمر', 'حلمي'], ['Samar', 'Helmy'], f, 'haematology', 'A', 0, ['كيميائي', 'Chemist'], ['per_shift', 415]],
  [['جمال', 'عبيد'], ['Gamal', 'Ebeid'], m, 'haematology', 'B', 0, ['كيميائي', 'Chemist'], ['per_shift', 425]],
  [['أميرة', 'صقر'], ['Amira', 'Sakr'], f, 'haematology', 'B', 0, ['كيميائي', 'Chemist'], ['per_shift', 425]],
  [['صفوت', 'كامل'], ['Safwat', 'Kamel'], m, 'immunology', 'A', 1, ['كيميائي', 'Chemist'], ['per_shift', 420]],
  [['نرمين', 'طلعت'], ['Nermine', 'Talaat'], f, 'immunology', 'AB', 1, ['كيميائي', 'Chemist'], ['per_shift', 420, 440]],
  [['حسين', 'الغزالي'], ['Hussein', 'Elghazaly'], m, 'hormones', 'B', 0, ['كيميائي', 'Chemist'], ['per_shift', 430]],
  [['رضوى', 'بركات'], ['Radwa', 'Barakat'], f, 'hormones', 'C', 0, ['كيميائي', 'Chemist'], ['per_shift', 475]],
  [['مجدي', 'الشيخ'], ['Magdy', 'Elsheikh'], m, 'hormones', 'A', 0, ['طبيب تحاليل', 'Laboratory doctor'], ['hourly', 160]],
  // PCR chemists
  [['هدير', 'فتحي'], ['Hadeer', 'Fathy'], f, 'pcr', 'A', 0, ['كيميائي PCR', 'PCR chemist'], ['per_shift', 460], ['pcr.chemist', 'employee', 'كيميائي PCR', 'PCR chemist']],
  [['شادي', 'مراد'], ['Shady', 'Mourad'], m, 'pcr', 'A', 0, ['كيميائي PCR', 'PCR chemist'], ['per_shift', 460]],
  [['ولاء', 'سالم'], ['Walaa', 'Salem'], f, 'pcr', 'B', 0, ['كيميائي PCR', 'PCR chemist'], ['per_shift', 465]],
  [['إسلام', 'جابر'], ['Islam', 'Gaber'], m, 'pcr', 'C', 0, ['كيميائي PCR', 'PCR chemist'], ['per_shift', 490]],
  // call center and data entry
  [['آية', 'منير'], ['Aya', 'Mounir'], f, 'call center', 'A', 0, ['موظف كول سنتر', 'Call center agent'], ['monthly', 6500], ['agent', 'employee', 'موظف كول سنتر', 'Call center agent']],
  [['محمود', 'القط'], ['Mahmoud', 'Elkott'], m, 'call center', 'B', 0, ['موظف كول سنتر', 'Call center agent'], ['monthly', 6500]],
  [['بسمة', 'وهبة'], ['Basma', 'Wahba'], f, 'call center', 'A', 0, ['موظف كول سنتر', 'Call center agent'], ['monthly', 6400]],
  [['عبير', 'الليثي'], ['Abeer', 'Ellithy'], f, 'data entry', 'A', 0, ['مدخل بيانات', 'Data entry clerk'], ['monthly', 6200]],
  [['مروان', 'حسني'], ['Marwan', 'Hosny'], m, 'data entry', 'B', 2, ['مدخل بيانات', 'Data entry clerk'], ['monthly', 6200]],
  // stores, services, sample collection
  [['رمزي', 'الحداد'], ['Ramzy', 'Elhaddad'], m, 'stores', 'A', 0, ['أمين مخزن', 'Storekeeper'], ['per_shift', 280]],
  [['عادل', 'مكي'], ['Adel', 'Mekky'], m, 'stores', 'B', 0, ['أمين مخزن', 'Storekeeper'], ['per_shift', 290]],
  [['فتحية', 'سلام'], ['Fathia', 'Sallam'], f, 'services', 'A', 0, ['خدمات', 'Services'], ['per_shift', 200]],
  [['جلال', 'أبو العز'], ['Galal', 'Aboelezz'], m, 'services', 'BC', 0, ['خدمات', 'Services'], ['per_shift', 210, 230]],
  [['منة', 'الصيرفي'], ['Menna', 'Elserafy'], f, 'sample collection', 'A', 1, ['أخصائي سحب عينات', 'Phlebotomist'], ['per_shift', 330]],
  [['زكريا', 'نعمان'], ['Zakaria', 'Noaman'], m, 'sample collection', 'B', 2, ['أخصائي سحب عينات', 'Phlebotomist'], ['per_shift', 340]],
  // nobody manages him yet: the system manager answers
  [['لطفي', 'الأسمر'], ['Lotfy', 'Elasmar'], m, 'not assigned', 'A', 0, ['موظف', 'Employee'], ['per_shift', 260], ['no.manager', 'employee', 'موظف من غير مدير', 'Employee with no manager']],
  // added by HR this week, and finance has not written his pay
  [['ندى', 'الخولي'], ['Nada', 'Elkholy'], f, 'chemistry', 'A', 0, ['كيميائي', 'Chemist'], null, ['new.employee', 'employee', 'موظف جديد مستني المرتب', 'New employee waiting for pay']],
  // two who work outside: a fixed part with a percentage, in cash, and a percentage alone, by bank
  [['حسام', 'العشري'], ['Hossam', 'Elashry'], m, 'sample collection', '', 0, ['مندوب', 'Representative'], ['percent', 4500, 3], ['rep.1', 'representative', 'مندوب · مبلغ ثابت ونسبة', 'Representative · fixed part and percentage']],
  [['نهى', 'فوزي'], ['Noha', 'Fawzy'], f, 'sample collection', '', 1, ['مندوب', 'Representative'], ['percent', null, 8], ['rep.2', 'representative', 'مندوب · نسبة بس', 'Representative · percentage only']],
];

/** Who is paid in cash, by his place in the list. */
const IN_CASH = new Set([7, 19, 31, 37, 41, 42, 43, 45, 48]);
/** Everybody takes one day a week, spread over the week as the lab does it. */
const restDay = (i) => (i * 3 + 5) % 7;
/** For these the day is fixed on the file; one of them has two. The attendance below follows it. */
const FIXED_OFF = new Map([...[2, 12, 13, 31, 35].map((i) => [i, [restDay(i)]]), [38, [0, 5]]]);

const codeOf = (i) => `EMP-${String(i + 1).padStart(4, '0')}`;

/** Every sign-in of the lab, in the order the sign-in page offers them. The owner is nobody's employee. */
export const LAB_LOGINS = [
  { name: 'owner', role: 'owner', labelAr: 'صاحب العمل', labelEn: 'Owner' },
  ...PEOPLE.map((person, i) => [codeOf(i), person[8]]).filter(([, login]) => login).map(([employeeCode, [name, role, labelAr, labelEn]]) => ({
    name, role: role === 'manager' ? 'department_manager' : role, labelAr, labelEn, employeeCode,
  })),
].map((login) => ({ ...login, email: `${login.name}@${DOMAIN}` }));

export const isLab = (db) => Boolean(get(db, 'SELECT id FROM users WHERE email = ?', [LAB_LOGINS[0].email]));

/* The same lab every time. */
function dice(seed) {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Builds the lab in an empty database. `passwordHash` is the one made-up password of every account. */
export function buildLab(db, passwordHash) {
  return transaction(db, () => {
    run(db, 'INSERT INTO companies (id, name_ar, name_en, timezone, currency) VALUES (1, ?, ?, ?, ?)', ['معمل تجريبي', 'Trial lab', TZ, 'EGP']);
    ensureReferenceData(db);

    const branches = BRANCHES.map(([code, ar, en, lat, lng]) =>
      run(
        db,
        `INSERT INTO branches (company_id, code, name_ar, name_en, latitude, longitude, geofence_radius_m, qr_secret, timezone)
         VALUES (1, ?, ?, ?, ?, ?, 250, ?, ?)`,
        [code, ar, en, lat, lng, `lab-${code}`, TZ],
      ).lastInsertRowid);
    const shifts = Object.fromEntries(SHIFTS.map(([code, ar, en, start, end]) => [
      code.slice(-1),
      run(
        db,
        `INSERT INTO shifts (company_id, code, name_ar, name_en, start_time, end_time, break_minutes, grace_minutes, working_days, overtime_after_minutes)
         VALUES (1, ?, ?, ?, ?, ?, 0, 10, '[0,1,2,3,4,6]', 30)`,
        [code, ar, en, start, end],
      ).lastInsertRowid,
    ]));
    const departments = { office: addDepartment(db, OFFICE, 'department', 0) };
    for (const [name, scope, chemists] of LAB_DEPARTMENTS) departments[name] = addDepartment(db, DEPARTMENTS_AR[name], scope, chemists);

    for (const type of LEAVE_TYPES) {
      run(
        db,
        `INSERT INTO leave_types (company_id, key, name_ar, name_en, is_paid, deducts_balance, requires_attachment, max_days_per_request, color)
         VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [type.key, type.nameAr, type.nameEn, type.isPaid, type.deductsBalance, type.requiresAttachment, type.maxDaysPerRequest, type.color],
      );
    }
    ensureHolidayCalendar(db);
    setSetting(db, 'work.working_days', [0, 1, 2, 3, 4, 6]);
    setSetting(db, 'work.weekend_days', [5]);
    setSetting(db, 'attendance.approval_flags', DEFAULT_APPROVAL_FLAGS);
    for (const [type, roles] of Object.entries(DEFAULT_CHAINS)) {
      run(db, 'INSERT INTO approval_policies (company_id, request_type, levels_json) VALUES (1, ?, ?)', [type, chainJson(roles)]);
    }
    // The update of 30 December set these on a running lab; this one starts with them.
    run(db, "INSERT OR REPLACE INTO app_meta (key, value) VALUES ('update.2026-12-30', ?)", [isoNow()]);

    const account = (login, employeeId, phone) =>
      run(
        db,
        `INSERT INTO users (company_id, email, username, phone, password_hash, role_id, employee_id, locale, theme)
         VALUES (1, ?, ?, ?, ?, (SELECT id FROM roles WHERE key = ?), ?, 'ar', 'light')`,
        [login.email, login.name, phone, passwordHash, login.role, employeeId],
      );
    account(LAB_LOGINS[0], null, null);

    const today = toDateString(new Date(), TZ);
    const people = PEOPLE.map((person, i) => addPerson(db, person, i, { branches, departments, shifts, today, account }));
    PEOPLE.forEach((person, i) => {
      const seats = person[8]?.[4];
      if (!seats) return;
      setPositions(db, people[i].id, seats.map(([department, shift]) => ({
        scope: department ? get(db, 'SELECT manager_scope AS scope FROM departments WHERE id = ?', [departments[department]]).scope : 'shift',
        departmentId: department ? departments[department] : null,
        shiftId: shift ? shifts[shift] : null,
      })));
    });
    addAttendance(db, people, today);

    for (const user of all(db, 'SELECT id FROM users')) {
      notifyUser(db, user.id, {
        type: 'announcement',
        titleAr: 'أهلًا بيك في المعمل التجريبي',
        titleEn: 'Welcome to the trial lab',
        bodyAr: 'كل الناس والأرقام هنا متألفة. جرّب براحتك، مفيش حاجة بتوصل للنظام الحقيقي.',
        bodyEn: 'Everybody and every number here is made up. Try anything; nothing reaches the real system.',
        link: '#/dashboard',
      });
    }
    askForPay(db, people.filter((person) => person.isNew).map((person) => person.id));
    addHalfPaidLoan(db, people.find((person) => person.signsIn === 'agent').id, today);
    // One person with a number of his own, so the card shows both kinds.
    run(db, 'UPDATE employees SET free_leave_days = 2 WHERE id = ?', [people[17].id]);
    run(
      db,
      `INSERT INTO audit_logs (company_id, actor_user_id, action, entity_type, entity_id, after_json) VALUES (1, NULL, 'seed', 'database', 'lab', ?)`,
      [JSON.stringify({ employees: people.length, branches: branches.length, departments: Object.keys(departments).length })],
    );
    return { seeded: true, lab: true, employees: people.length, departments: Object.keys(departments).length, branches: branches.length };
  });
}

/**
 * A loan signed by the three seats and half paid back by hand, so somebody who still
 * owes money can ask for a second one.
 */
function addHalfPaidLoan(db, employeeId, today) {
  const on = (date, time) => `${date} ${time}:00`;
  const asked = addDays(today, -40);
  const approved = addDays(today, -37);
  const [year, month] = approved.split('-').map(Number);
  const first = month === 12 ? `${year + 1}-01` : `${year}-${String(month + 1).padStart(2, '0')}`;
  const userOf = (name) => get(db, 'SELECT id FROM users WHERE username = ?', [name]).id;
  const loanId = run(
    db,
    `INSERT INTO loans (company_id, employee_id, amount, months, installment, remaining_amount, status, reason, first_deduction_month,
                        requested_at, approved_at, created_by_user_id)
     VALUES (1, ?, 6000, 6, 1000, 3000, 'approved', 'مصاريف مدارس', ?, ?, ?, ?)`,
    [employeeId, first, on(asked, '10:00'), on(approved, '12:00'), userOf('agent')],
  ).lastInsertRowid;
  const approvalId = run(
    db,
    `INSERT INTO approval_requests (company_id, request_type, request_id, requester_employee_id, title_ar, title_en, status, current_level,
                                    total_levels, created_at, decided_at)
     VALUES (1, 'loan', ?, ?, 'طلب سلفة 6000 جنيه على 6 شهر', 'Loan request 6000 EGP over 6 months', 'approved', 3, 3, ?, ?)`,
    [loanId, employeeId, on(asked, '10:00'), on(approved, '12:00')],
  ).lastInsertRowid;
  [['owner', 'owner'], ['finance_manager', 'fin'], ['accountant', 'acc']].forEach(([role, name], i) => {
    run(
      db,
      `INSERT INTO approval_steps (approval_request_id, level, approver_role, approver_user_id, status, decided_at) VALUES (?, ?, ?, ?, 'approved', ?)`,
      [approvalId, i + 1, role, userOf(name), on(addDays(asked, i + 1), '12:00')],
    );
  });
  run(db, 'UPDATE loans SET approval_request_id = ? WHERE id = ?', [approvalId, loanId]);
  for (const [days, amount] of [[-20, 2000], [-6, 1000]]) {
    run(db, 'INSERT INTO loan_payments (loan_id, amount, paid_on, recorded_by_user_id) VALUES (?, ?, ?, ?)', [loanId, amount, addDays(today, days), userOf('acc')]);
  }
}

function addDepartment(db, [code, ar, en], scope, chemists) {
  const id = run(
    db,
    'INSERT INTO departments (company_id, code, name_ar, name_en, manager_scope, is_chemists) VALUES (1, ?, ?, ?, ?, ?)',
    [code, ar, en, scope, chemists],
  ).lastInsertRowid;
  for (const shift of all(db, 'SELECT id FROM shifts')) {
    run(db, 'INSERT INTO department_shifts (department_id, shift_id, is_open) VALUES (?, ?, 1)', [id, shift.id]);
  }
  return id;
}

function addPerson(db, [ar, en, gender, department, works, branch, title, pay, login], i, { branches, departments, shifts, today, account }) {
  const n = String(i + 1);
  const [basis, amount, second] = pay || ['per_shift'];
  const listed = [...works].map((letter) => shifts[letter]);
  const phone = `0100000${n.padStart(4, '0')}`;
  const cash = IN_CASH.has(i);
  const share = basis === 'percent';
  const id = run(
    db,
    `INSERT INTO employees
       (company_id, employee_code, first_name_ar, last_name_ar, first_name_en, last_name_en, phone, address, national_id, birth_date, gender,
        religion, branch_id, department_id, job_title_ar, job_title_en, hire_date, shift_id, pay_basis, shift_rate, monthly_salary, hourly_rate,
        pay_by_percent, work_percent, weekly_off_days, annual_leave_balance, sick_leave_balance, emergency_contact_name, emergency_contact_phone,
        pay_method, bank_name, bank_account)
     VALUES (1, ?, ?, ?, ?, ?, ?, 'عنوان تجريبي', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'قريب للطوارئ', ?, ?, ?, ?)`,
    [
      codeOf(i), ar[0], ar[1], en[0], en[1], phone,
      // Governorate 00 does not exist, so the number is nobody's.
      `2${80 + (i % 19)}010100${n.padStart(4, '0')}0`,
      `19${80 + (i % 19)}-01-01`, gender, i % 5 === 3 ? 'christian' : 'muslim',
      branches[branch], departments[department], title[0], title[1],
      pay ? `20${String(17 + (i % 8))}-0${1 + (i % 9)}-15` : addDays(today, -2),
      listed[0] ?? null, share ? 'monthly' : basis, basis === 'per_shift' ? amount ?? null : null,
      basis === 'monthly' || share ? amount : null, basis === 'hourly' ? amount : null,
      share ? 1 : 0, share ? second : null, FIXED_OFF.has(i) ? JSON.stringify(FIXED_OFF.get(i)) : null, share ? 0 : 15, share ? 0 : 14,
      `0110000${n.padStart(4, '0')}`,
      cash ? 'manual' : 'bank', pay && !cash ? 'بنك تجريبي' : null, pay && !cash ? `990000${n.padStart(6, '0')}` : null,
    ],
  ).lastInsertRowid;
  listed.forEach((shiftId, at) => {
    run(db, 'INSERT INTO employee_shifts (employee_id, shift_id, is_primary) VALUES (?, ?, ?)', [id, shiftId, at === 0 ? 1 : 0]);
    if (basis === 'per_shift' && pay) {
      run(db, 'INSERT INTO employee_shift_rates (employee_id, shift_id, rate) VALUES (?, ?, ?)', [id, shiftId, at === 0 ? amount : second]);
    }
  });
  const year = Number(today.slice(0, 4));
  for (const each of [year, year + 1]) ensureBalancesForEmployee(db, id, each);
  if (login) account(LAB_LOGINS.find((row) => row.name === login[0]), id, phone);
  return { id, shifts: listed, off: FIXED_OFF.get(i) || [restDay(i)], isNew: !pay, signsIn: login?.[0], departmentId: departments[department], branchId: branches[branch] };
}

/** The last five weeks and today: mostly on time, some late, some early, some absent. */
function addAttendance(db, people, today) {
  const roll = dice(20261230);
  const shifts = new Map(all(db, 'SELECT * FROM shifts').map((row) => [Number(row.id), row]));
  const branches = new Map(all(db, 'SELECT id, latitude, longitude FROM branches').map((row) => [Number(row.id), row]));
  const holidays = new Set(all(db, 'SELECT holiday_date FROM holidays').map((row) => row.holiday_date));
  const now = isoNow();
  for (let back = 35; back >= 0; back -= 1) {
    const date = addDays(today, -back);
    if (holidays.has(date)) continue;
    people.forEach((person) => {
      if (!person.shifts.length || (person.isNew && back > 1)) return;
      // The chemist who signs in finds today empty, so checking in can be tried.
      if (back === 0 && person.signsIn === 'employee') return;
      if (person.off.includes(weekdayOf(date))) return;
      const shift = shifts.get(person.shifts.length > 1 && weekdayOf(date) % 2 ? person.shifts[1] : person.shifts[0]);
      const luck = roll();
      const drift = roll();
      if (luck < 0.03 && back > 0) {
        run(
          db,
          `INSERT INTO attendance_records (employee_id, work_date, shift_id, department_id, branch_id, status, shift_start, shift_end)
           VALUES (?, ?, ?, ?, ?, 'absent', ?, ?)`,
          [person.id, date, shift.id, person.departmentId, person.branchId, shift.start_time, shift.end_time],
        );
        return;
      }
      const start = parseHm(shift.start_time);
      const end = parseHm(shift.end_time) + (parseHm(shift.end_time) <= start ? 1440 : 0);
      const checkIn = zonedToUtc(date, start + Math.round(luck < 0.12 ? 15 + drift * 40 : drift * 12 - 6), TZ);
      if (checkIn > now) return;
      let checkOut = zonedToUtc(date, end + Math.round(luck > 0.96 ? -20 - drift * 40 : luck > 0.88 ? 45 + drift * 60 : drift * 12), TZ);
      if (checkOut > now) checkOut = null;
      const day = computeMetrics({ shift, workDate: date, checkInAt: checkIn, checkOutAt: checkOut, timeZone: TZ });
      const place = branches.get(Number(person.branchId));
      run(
        db,
        `INSERT INTO attendance_records
           (employee_id, work_date, shift_id, department_id, branch_id, check_in_at, check_out_at, check_in_method, check_out_method,
            check_in_lat, check_in_lng, check_in_distance_m, worked_minutes, late_minutes, early_departure_minutes, overtime_minutes, status,
            shift_start, shift_end)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'gps', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          person.id, date, shift.id, person.departmentId, person.branchId, checkIn, checkOut, checkOut ? 'gps' : null,
          place.latitude, place.longitude, 10 + Math.round(drift * 60),
          day.workedMinutes, day.lateMinutes, day.earlyDepartureMinutes, day.overtimeMinutes, day.status, shift.start_time, shift.end_time,
        ],
      );
    });
  }
}
