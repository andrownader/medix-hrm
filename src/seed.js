import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDatabase, all, get, run, setSetting, transaction, ROOT } from './db.js';
import { hashPassword } from './auth.js';
import { ensureReferenceData } from './install.js';
import { LEAVE_APPROVAL_CHAIN, LEAVE_TYPES } from './leave-types.js';
import { addDays, toDateString, weekdayOf, zonedToUtc, isoNow } from './time.js';
import { computeMetrics, isWorkingDay } from './services/attendance.js';
import { openApproval } from './services/approvals.js';
import { notifyUser } from './services/notify.js';

const TZ = 'Africa/Cairo';

/* Deterministic pseudo-random so every seed produces the same demo data. */
function mulberry32(seed) {
  let a = seed;
  return function next() {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const MALE_FIRST = [
  ['أحمد', 'Ahmed'], ['محمد', 'Mohamed'], ['مصطفى', 'Mostafa'], ['كريم', 'Karim'], ['يوسف', 'Youssef'],
  ['عمر', 'Omar'], ['خالد', 'Khaled'], ['طارق', 'Tarek'], ['شريف', 'Sherif'], ['هاني', 'Hany'],
  ['محمود', 'Mahmoud'], ['إبراهيم', 'Ibrahim'], ['عمرو', 'Amr'], ['سامح', 'Sameh'], ['أيمن', 'Ayman'],
  ['زياد', 'Ziad'], ['حسام', 'Hossam'], ['رامي', 'Ramy'], ['وليد', 'Waleed'], ['نادر', 'Nader'],
];
const FEMALE_FIRST = [
  ['سارة', 'Sara'], ['مريم', 'Mariam'], ['نور', 'Nour'], ['هبة', 'Heba'], ['دينا', 'Dina'],
  ['ياسمين', 'Yasmin'], ['منى', 'Mona'], ['رانيا', 'Rania'], ['شيماء', 'Shaimaa'], ['أمنية', 'Omnia'],
  ['فاطمة', 'Fatma'], ['سلمى', 'Salma'], ['هند', 'Hend'], ['جنى', 'Jana'], ['بسنت', 'Basmant'],
];
const LAST_NAMES = [
  ['النادي', 'El-Nady'], ['عبد الرحمن', 'Abdelrahman'], ['فؤاد', 'Fouad'], ['السيد', 'El-Sayed'],
  ['حسن', 'Hassan'], ['شعبان', 'Shaaban'], ['الشرقاوي', 'El-Sharkawy'], ['منصور', 'Mansour'],
  ['عبد العزيز', 'Abdelaziz'], ['زكي', 'Zaki'], ['رمضان', 'Ramadan'], ['قاسم', 'Kassem'],
  ['الجندي', 'El-Gendy'], ['سليمان', 'Soliman'], ['بدوي', 'Badawy'], ['خليل', 'Khalil'],
  ['عوض', 'Awad'], ['الشامي', 'El-Shamy'], ['مرسي', 'Morsi'], ['حجازي', 'Hegazy'],
];

const JOB_TITLES = {
  IT: [['مهندس برمجيات', 'Software Engineer'], ['مطور واجهات', 'Frontend Developer'], ['مهندس أنظمة', 'Systems Engineer'], ['أخصائي أمن معلومات', 'Security Specialist']],
  HR: [['أخصائي موارد بشرية', 'HR Specialist'], ['مسؤول توظيف', 'Recruiter'], ['أخصائي رواتب', 'Payroll Specialist']],
  FIN: [['محاسب', 'Accountant'], ['محلل مالي', 'Financial Analyst'], ['أخصائي حسابات دائنة', 'AP Specialist']],
  OPS: [['مشرف عمليات', 'Operations Supervisor'], ['منسق لوجستي', 'Logistics Coordinator'], ['أخصائي جودة', 'Quality Specialist']],
  SLS: [['تنفيذي مبيعات', 'Sales Executive'], ['مدير حسابات', 'Account Manager'], ['أخصائي تسويق', 'Marketing Specialist']],
};

const DEPT_DEFS = [
  ['IT', 'تقنية المعلومات', 'Information Technology', 'IT Manager', 'مدير تقنية المعلومات', 10],
  ['HR', 'الموارد البشرية', 'Human Resources', 'HR Manager', 'مدير الموارد البشرية', 8],
  ['FIN', 'الشؤون المالية', 'Finance', 'Finance Manager', 'مدير الشؤون المالية', 8],
  ['OPS', 'العمليات', 'Operations', 'Operations Manager', 'مدير العمليات', 14],
  ['SLS', 'المبيعات', 'Sales', 'Sales Manager', 'مدير المبيعات', 10],
];

export const DEMO_ACCOUNTS = [
  { email: 'admin@smarthrm.local', password: 'Admin@12345', role: 'super_admin', employeeCode: 'EMP-0004' },
  { email: 'hr@smarthrm.local', password: 'Hr@12345', role: 'hr_manager', employeeCode: 'EMP-0003' },
  { email: 'manager@smarthrm.local', password: 'Manager@12345', role: 'department_manager', employeeCode: 'EMP-0001' },
  { email: 'employee@smarthrm.local', password: 'Employee@12345', role: 'employee', employeeCode: 'EMP-0002' },
  { email: 'colleague@smarthrm.local', password: 'Colleague@12345', role: 'employee', employeeCode: 'EMP-0005' },
];

export function seedDatabase(db, { force = false } = {}) {
  const alreadySeeded = get(db, 'SELECT COUNT(*) AS c FROM users');
  if (Number(alreadySeeded?.c || 0) > 0 && !force) {
    return { seeded: false, reason: 'database already contains users' };
  }

  return transaction(db, () => {
    if (force) wipe(db);

    const rnd = mulberry32(20261221);
    const pick = (arr) => arr[Math.floor(rnd() * arr.length)];
    const int = (min, max) => min + Math.floor(rnd() * (max - min + 1));

    /* ---------------- company, branches, shifts ---------------- */
    run(
      db,
      `INSERT INTO companies (id, name_ar, name_en, timezone, currency)
       VALUES (1, ?, ?, ?, ?)`,
      ['معامل النيل مصر', 'Nile Egypt Labs', TZ, 'EGP'],
    );

    const branches = [
      ['CAI-HQ', 'المقر الرئيسي - القاهرة', 'Cairo HQ', '٤٥ شارع الجلاء، وسط البلد، القاهرة', '02 2574 8890', 30.0444, 31.2357, 250, 'NILE-HQ'],
      ['ALX', 'فرع الإسكندرية', 'Alexandria Branch', '١٢ شارع صفية زغلول، الإسكندرية', '03 487 2210', 31.2001, 29.9187, 300, 'NILE-ALX'],
      ['SWZ', 'مركز الابتكار - الشيخ زايد', 'Innovation Center - Sheikh Zayed', 'الحي الأول، القرية الذكية، الشيخ زايد', '02 3535 1177', 30.0716, 31.0179, 250, 'NILE-SWZ'],
    ];
    for (const b of branches) {
      run(
        db,
        `INSERT INTO branches (company_id, code, name_ar, name_en, address, phone, latitude, longitude,
                               geofence_radius_m, wifi_ssid, qr_secret, timezone)
         VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [...b, `demo-${b[0]}`, TZ],
      );
    }

    const shifts = [
      ['SH-MORN', 'الوردية الصباحية', 'Morning Shift', '09:00', '17:00', 60, 10, '[0,1,2,3,4]', 30, 0, 0],
      ['SH-EVE', 'الوردية المسائية', 'Evening Shift', '13:00', '21:00', 45, 10, '[0,1,2,3,4]', 30, 0, 0],
      ['SH-NIGHT', 'الوردية الليلية', 'Night Shift', '22:00', '06:00', 45, 15, '[0,1,2,3,4]', 30, 0, 0],
      ['SH-FLEX', 'دوام مرن', 'Flexible Shift', '09:00', '18:00', 60, 0, '[0,1,2,3,4]', 30, 1, 60],
    ];
    for (const s of shifts) {
      run(
        db,
        `INSERT INTO shifts (company_id, code, name_ar, name_en, start_time, end_time, break_minutes,
                             grace_minutes, working_days, overtime_after_minutes, is_flexible, flexible_window_minutes)
         VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        s,
      );
    }

    /* ---------------- departments ---------------- */
    for (const [code, ar, en, , , ] of DEPT_DEFS) {
      run(
        db,
        `INSERT INTO departments (company_id, branch_id, code, name_ar, name_en)
         VALUES (1, 1, ?, ?, ?)`,
        [code, ar, en],
      );
    }
    const deptRows = all(db, 'SELECT * FROM departments ORDER BY id');
    const deptByCode = Object.fromEntries(deptRows.map((d) => [d.code, d]));

    /* ---------------- roles, permissions, default settings ---------------- */
    ensureReferenceData(db);
    const roleId = Object.fromEntries(all(db, 'SELECT id, key FROM roles').map((r) => [r.key, r.id]));

    /* ---------------- leave types + holidays ---------------- */
    // Exactly three leave types, from the single shared list.
    for (const type of LEAVE_TYPES) {
      run(
        db,
        `INSERT INTO leave_types (company_id, key, name_ar, name_en, is_paid, deducts_balance,
                                 requires_attachment, max_days_per_request, color)
         VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          type.key, type.nameAr, type.nameEn, type.isPaid, type.deductsBalance,
          type.requiresAttachment, type.maxDaysPerRequest, type.color,
        ],
      );
    }
    const leaveTypeRows = all(db, 'SELECT * FROM leave_types');
    const leaveTypeByKey = Object.fromEntries(leaveTypeRows.map((t) => [t.key, t]));

    const holidays = [
      ['عيد الميلاد المجيد', 'Coptic Christmas', '2026-01-07'],
      ['عيد الشرطة', 'Police Day', '2026-01-25'],
      ['عيد تحرير سيناء', 'Sinai Liberation Day', '2026-04-25'],
      ['عيد العمال', 'Labour Day', '2026-05-01'],
      ['ثورة ٣٠ يونيو', 'June 30 Revolution', '2026-06-30'],
      ['ثورة ٢٣ يوليو', 'July 23 Revolution', '2026-07-23'],
      ['عيد القوات المسلحة', 'Armed Forces Day', '2026-10-06'],
    ];
    for (const h of holidays) {
      run(
        db,
        'INSERT INTO holidays (company_id, name_ar, name_en, holiday_date) VALUES (1, ?, ?, ?)',
        h,
      );
    }

    /* ---------------- settings + approval policies ---------------- */
    const settings = {
      'attendance.approval_mode': 'exceptions',
      'attendance.approval_flags': ['late', 'early_departure', 'out_of_geofence', 'overtime'],
      'attendance.methods': ['gps', 'qr', 'wifi', 'web', 'fingerprint'],
      'attendance.gps_required': false,
      'attendance.geofence_enforcement': 'flag',
      'attendance.duplicate_window_minutes': 2,
      'attendance.allow_remote_checkin': true,
      'attendance.overtime_enabled': true,
      'work.working_days': [0, 1, 2, 3, 4],
      'work.weekend_days': [5, 6],
      'leave.annual_entitlement': 15,
      'leave.casual_entitlement': 6,
      'leave.sick_entitlement': 14,
      'leave.min_notice_days': 1,
      'leave.require_attachment_over_days': 3,
      'notifications.email_enabled': false,
      'notifications.whatsapp_enabled': false,
      'security.session_hours': 12,
      'security.password_min_length': 8,
      'security.max_failed_logins': 5,
    };
    for (const [key, value] of Object.entries(settings)) setSetting(db, key, value);

    const policies = [
      ['attendance', [{ level: 1, role: 'department_manager' }]],
      ['leave', LEAVE_APPROVAL_CHAIN],
      ['permission', [{ level: 1, role: 'department_manager' }, { level: 2, role: 'hr_manager' }]],
    ];
    for (const [type, levels] of policies) {
      run(
        db,
        'INSERT INTO approval_policies (company_id, request_type, levels_json) VALUES (1, ?, ?)',
        [type, JSON.stringify(levels)],
      );
    }

    /* ---------------- employees ---------------- */
    // Explicit head-office people first so the demo accounts land on known records.
    const fixed = [
      {
        code: 'EMP-0001', firstAr: 'مصطفى', lastAr: 'الشامي', firstEn: 'Mostafa', lastEn: 'El-Shamy',
        gender: 'male', dept: 'IT', titleAr: 'مدير تقنية المعلومات', titleEn: 'IT Manager',
        manager: null, rate: 900, shift: 'SH-MORN', hire: '2019-03-04', branch: 1,
        birth: '1987-05-12', phone: '01001234501',
      },
      {
        code: 'EMP-0002', firstAr: 'أحمد', lastAr: 'النادي', firstEn: 'Ahmed', lastEn: 'El-Nady',
        gender: 'male', dept: 'IT', titleAr: 'مهندس برمجيات', titleEn: 'Software Engineer',
        manager: 'EMP-0001', rate: 520, shift: 'SH-MORN', hire: '2021-09-19', branch: 1,
        birth: '1995-02-08', phone: '01001234502',
      },
      {
        code: 'EMP-0003', firstAr: 'هبة', lastAr: 'منصور', firstEn: 'Heba', lastEn: 'Mansour',
        gender: 'female', dept: 'HR', titleAr: 'مدير الموارد البشرية', titleEn: 'HR Manager',
        manager: null, rate: 850, shift: 'SH-MORN', hire: '2018-06-11', branch: 1,
        birth: '1988-11-23', phone: '01001234503',
      },
      {
        code: 'EMP-0004', firstAr: 'سارة', lastAr: 'حجازي', firstEn: 'Sara', lastEn: 'Hegazy',
        gender: 'female', dept: 'HR', titleAr: 'مدير الأنظمة', titleEn: 'Systems Administrator',
        manager: 'EMP-0003', rate: 760, shift: 'SH-MORN', hire: '2018-01-15', branch: 1,
        birth: '1990-07-30', phone: '01001234504',
      },
      {
        // The demo employee's colleague in the same department: the substitute.
        code: 'EMP-0005', firstAr: 'ياسمين', lastAr: 'فؤاد', firstEn: 'Yasmin', lastEn: 'Fouad',
        gender: 'female', dept: 'IT', titleAr: 'مهندسة نظم', titleEn: 'Systems Engineer',
        manager: 'EMP-0001', rate: 480, shift: 'SH-MORN', hire: '2022-04-10', branch: 1,
        birth: '1996-09-14', phone: '01001234505',
      },
    ];

    // Remaining department heads.
    const headDefs = DEPT_DEFS.filter(([code]) => code !== 'IT' && code !== 'HR');
    let codeCounter = 6;
    const heads = headDefs.map(([code, , , , titleAr], i) => {
      const [firstAr, firstEn] = i % 2 === 0 ? MALE_FIRST[3 + i] : FEMALE_FIRST[2 + i];
      const [lastAr, lastEn] = LAST_NAMES[5 + i];
      const code2 = `EMP-${String(codeCounter++).padStart(4, '0')}`;
      return {
        code: code2, firstAr, lastAr, firstEn, lastEn, gender: i % 2 === 0 ? 'male' : 'female',
        dept: code, titleAr, titleEn: DEPT_DEFS.find(([c]) => c === code)[3],
        manager: null, rate: 700 + i * 20, shift: 'SH-MORN', hire: '2019-02-01',
        branch: i % 2 === 0 ? 1 : 3, birth: '1986-04-02', phone: `0100123${String(4600 + i)}`,
      };
    });

    const employees = [...fixed, ...heads];
    const deptCounts = Object.fromEntries(DEPT_DEFS.map(([code, , , , , count]) => [code, count]));
    for (const [code] of DEPT_DEFS) deptCounts[code] -= employees.filter((e) => e.dept === code).length;

    const allCodes = new Set(employees.map((e) => e.code));
    for (const [code] of DEPT_DEFS) {
      for (let i = 0; i < deptCounts[code]; i += 1) {
        const isFemale = rnd() > 0.55;
        const [firstAr, firstEn] = isFemale ? pick(FEMALE_FIRST) : pick(MALE_FIRST);
        const [lastAr, lastEn] = pick(LAST_NAMES);
        const [titleAr, titleEn] = pick(JOB_TITLES[code]);
        const empCode = `EMP-${String(codeCounter++).padStart(4, '0')}`;
        if (allCodes.has(empCode)) continue;
        allCodes.add(empCode);
        employees.push({
          code: empCode, firstAr, lastAr, firstEn, lastEn,
          gender: isFemale ? 'female' : 'male', dept: code, titleAr, titleEn,
          manager: null, rate: 320 + int(0, 12) * 20, shift: rnd() > 0.15 ? 'SH-MORN' : (rnd() > 0.5 ? 'SH-FLEX' : 'SH-EVE'),
          hire: `${2019 + int(0, 6)}-${String(int(1, 12)).padStart(2, '0')}-${String(int(1, 28)).padStart(2, '0')}`,
          branch: int(1, 3), birth: `${1988 + int(0, 12)}-${String(int(1, 12)).padStart(2, '0')}-${String(int(1, 28)).padStart(2, '0')}`,
          phone: `010${String(10000000 + int(0, 89999999)).slice(0, 8)}`,
        });
      }
    }

    const shiftId = Object.fromEntries(
      all(db, 'SELECT id, code FROM shifts').map((s) => [s.code, s.id]),
    );

    for (const emp of employees) {
      run(
        db,
        `INSERT INTO employees
           (company_id, employee_code, first_name_ar, last_name_ar, first_name_en, last_name_en,
            email, phone, address, national_id, birth_date, gender, branch_id, department_id,
            job_title_ar, job_title_en, hire_date, employment_status, contract_type, shift_rate,
            shift_id, annual_leave_balance, sick_leave_balance, emergency_contact_name, emergency_contact_phone)
         VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          emp.code, emp.firstAr, emp.lastAr, emp.firstEn, emp.lastEn,
          `${emp.code.toLowerCase()}@nile-tech.example`,
          emp.phone,
          emp.branch === 1 ? 'القاهرة، مدينة نصر' : emp.branch === 2 ? 'الإسكندرية، سموحة' : 'الجيزة، الشيخ زايد',
          `2${String(88010112345 + int(0, 9999))}${String(int(10, 99))}`.slice(0, 14),
          emp.birth,
          emp.gender,
          emp.branch,
          deptByCode[emp.dept].id,
          emp.titleAr,
          emp.titleEn,
          emp.hire,
          rnd() > 0.06 ? 'active' : 'probation',
          rnd() > 0.8 ? 'contract' : 'full_time',
          emp.rate,
          shiftId[emp.shift],
          21,
          14,
          emp.gender === 'male' ? 'والدته' : 'والدها',
          `011${String(20000000 + int(0, 79999999)).slice(0, 8)}`,
        ],
      );
    }

    const empRows = all(db, 'SELECT * FROM employees');
    const empByCode = Object.fromEntries(empRows.map((e) => [e.employee_code, e]));
    const empByDept = {};
    for (const e of empRows) (empByDept[e.department_id] ||= []).push(e);

    // Managers: fixed people by code, everyone else reports to their department head.
    for (const emp of employees) {
      const row = empByCode[emp.code];
      const deptRow = deptByCode[emp.dept];
      const headCode = fixed.find((f) => f.dept === emp.dept && f.manager === null)?.code
        || heads.find((h) => h.dept === emp.dept)?.code;
      const managerId = emp.manager ? empByCode[emp.manager].id : (emp.code === headCode ? null : empByCode[headCode].id);
      run(db, 'UPDATE employees SET manager_id = ? WHERE id = ?', [managerId, row.id]);
      if (emp.code === headCode) {
        run(db, 'UPDATE departments SET manager_employee_id = ? WHERE id = ?', [row.id, deptRow.id]);
      }
    }

    // The three shifts the lab runs, each with its general manager: the
    // approver for everyone working that shift. The flexible shift stays as an
    // inactive leftover from the demo, so exactly three are offered.
    const shiftManagers = [
      ['SH-MORN', 'EMP-0001'],
      ['SH-EVE', heads[0].code],
      ['SH-NIGHT', heads[1].code],
    ];
    for (const [code, employeeCode] of shiftManagers) {
      const manager = empByCode[employeeCode];
      if (manager) run(db, 'UPDATE shifts SET manager_employee_id = ? WHERE code = ?', [manager.id, code]);
    }
    run(db, "UPDATE shifts SET is_active = 0 WHERE code = 'SH-FLEX'");
    // Nobody stays on the retired flexible shift: the lab runs three.
    run(
      db,
      "UPDATE employees SET shift_id = (SELECT id FROM shifts WHERE code = 'SH-MORN') WHERE shift_id = (SELECT id FROM shifts WHERE code = 'SH-FLEX')",
    );
    // Units sit inside a shift.
    const unitShifts = { IT: 'SH-MORN', HR: 'SH-MORN', FIN: 'SH-EVE', OPS: 'SH-EVE', SLS: 'SH-NIGHT' };
    for (const [code, shiftCode] of Object.entries(unitShifts)) {
      if (deptByCode[code]) {
        run(db, 'UPDATE departments SET shift_id = ? WHERE id = ?', [shiftId[shiftCode], deptByCode[code].id]);
      }
    }

    /* ---------------- users ---------------- */
    const userDefs = DEMO_ACCOUNTS.map((d) => ({ ...d, employee: empByCode[d.employeeCode] }));
    // Department heads get accounts too, so every department can demo its own approvals.
    const extraHeads = [
      { email: 'finance.manager@smarthrm.local', password: 'Manager@12345', role: 'department_manager', employee: empByCode[heads[0].code] },
      { email: 'ops.manager@smarthrm.local', password: 'Manager@12345', role: 'department_manager', employee: empByCode[heads[1].code] },
      { email: 'sales.manager@smarthrm.local', password: 'Manager@12345', role: 'department_manager', employee: empByCode[heads[2].code] },
    ];

    for (const def of [...userDefs, ...extraHeads]) {
      const passwordHash = hashPassword(def.password);
      run(
        db,
        `INSERT INTO users (company_id, email, phone, password_hash, role_id, employee_id, locale, theme)
         VALUES (1, ?, ?, ?, ?, ?, 'ar', 'light')`,
        [def.email, def.employee.phone, passwordHash, roleId[def.role], def.employee.id],
      );
    }

    /* ---------------- shifts per employee + per-shift balances ---------------- */
    for (const emp of empRows) {
      if (!emp.shift_id) continue;
      run(db, 'INSERT OR IGNORE INTO employee_shifts (employee_id, shift_id, is_primary) VALUES (?, ?, 1)', [
        emp.id,
        emp.shift_id,
      ]);
    }
    const activeShifts = all(db, "SELECT id FROM shifts WHERE is_active = 1 ORDER BY id");
    const secondShiftCount = Math.round(empRows.length * 0.15);
    for (let i = 0; i < secondShiftCount; i += 1) {
      const emp = empRows[int(0, empRows.length - 1)];
      const other = activeShifts.find((shift) => shift.id !== emp.shift_id);
      if (!other) continue;
      run(db, 'INSERT OR IGNORE INTO employee_shifts (employee_id, shift_id, is_primary) VALUES (?, ?, 0)', [
        emp.id,
        other.id,
      ]);
    }

    const year = new Date().getFullYear();
    const memberships = all(db, 'SELECT employee_id, shift_id FROM employee_shifts');
    for (const membership of memberships) {
      for (const [key, entitled] of [['regular', 15], ['casual', 6]]) {
        run(
          db,
          `INSERT OR IGNORE INTO leave_balances
             (employee_id, leave_type_id, shift_id, year, entitled_days, used_days)
           VALUES (?, ?, ?, ?, ?, ?)`,
          [membership.employee_id, leaveTypeByKey[key].id, membership.shift_id, year, entitled, int(0, 4)],
        );
      }
    }

    /* ---------------- attendance history ---------------- */
    const today = toDateString(new Date(), TZ);
    const demoEmployeeId = empByCode['EMP-0002'].id;
    const demoManagerId = empByCode['EMP-0001'].id;
    const morningShift = get(db, "SELECT * FROM shifts WHERE code = 'SH-MORN'");

    const holidayDates = new Set(holidays.map((h) => h[2]));
    const historyDays = [];
    for (let i = 1; i <= 45 && historyDays.length < 22; i += 1) {
      const date = addDays(today, -i);
      if (!isWorkingDay(morningShift, date)) continue;
      if (holidayDates.has(date)) continue;
      historyDays.push(date);
    }
    historyDays.reverse();

    const insertRecord = (emp, date, { checkInMin, checkOutMin, status, remote = false }) => {
      const shift = get(db, 'SELECT * FROM shifts WHERE id = ?', [emp.shift_id]) || morningShift;
      const checkInAt = checkInMin === null ? null : zonedToUtc(date, checkInMin, TZ);
      const checkOutAt = checkOutMin === null ? null : zonedToUtc(date, checkOutMin, TZ);
      const metrics = checkInAt
        ? computeMetrics({ shift, checkInAt, checkOutAt, timeZone: TZ })
        : { lateMinutes: 0, earlyDepartureMinutes: 0, workedMinutes: 0, overtimeMinutes: 0, status };
      const finalStatus = status || metrics.status;
      run(
        db,
        `INSERT INTO attendance_records
           (employee_id, work_date, shift_id, check_in_at, check_out_at, check_in_method, check_out_method,
            check_in_lat, check_in_lng, check_in_distance_m, branch_id, is_remote, worked_minutes,
            late_minutes, early_departure_minutes, overtime_minutes, status, approval_status)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          emp.id, date, shift.id, checkInAt, checkOutAt,
          checkInAt ? (remote ? 'gps' : 'gps') : null, checkOutAt ? 'gps' : null,
          checkInAt ? 30.0444 : null, checkInAt ? 31.2357 : null, checkInAt ? int(8, 90) : null,
          emp.branch_id, remote ? 1 : 0,
          metrics.workedMinutes, metrics.lateMinutes, metrics.earlyDepartureMinutes,
          metrics.overtimeMinutes, finalStatus,
          metrics.lateMinutes > 0 ? 'approved' : 'auto_approved',
        ],
      );
    };

    for (const date of historyDays) {
      for (const emp of empRows) {
        if (emp.employment_status === 'terminated') continue;
        const roll = rnd();
        if (roll < 0.035) {
          insertRecord(emp, date, { checkInMin: null, checkOutMin: null, status: 'absent' });
          continue;
        }
        if (roll < 0.055) {
          insertRecord(emp, date, { checkInMin: null, checkOutMin: null, status: 'on_leave' });
          continue;
        }
        const late = rnd() < 0.16;
        const checkInMin = late ? 9 * 60 + int(12, 55) : 8 * 60 + int(35, 58);
        const checkOutMin = 17 * 60 + int(0, 75);
        insertRecord(emp, date, { checkInMin, checkOutMin, remote: rnd() < 0.05 });
      }
    }

    // Today: everyone except the two demo check-in accounts has a record, so the
    // dashboard has live numbers and the demo employee still has an empty day.
    for (const emp of empRows) {
      if (emp.id === demoEmployeeId || emp.id === demoManagerId) continue;
      const roll = rnd();
      if (roll < 0.06) {
        insertRecord(emp, today, { checkInMin: null, checkOutMin: null, status: 'absent' });
        continue;
      }
      if (roll < 0.10) {
        insertRecord(emp, today, { checkInMin: null, checkOutMin: null, status: 'on_leave' });
        continue;
      }
      const late = rnd() < 0.18;
      const checkInMin = late ? 9 * 60 + int(12, 40) : 8 * 60 + int(30, 58);
      const checkOutMin = rnd() < 0.35 ? 17 * 60 + int(2, 50) : null;
      insertRecord(emp, today, { checkInMin, checkOutMin, remote: rnd() < 0.06 });
    }

    /* ---------------- leave requests + approvals ---------------- */
    // A leave request from the demo employee, with his colleague as the substitute,
    // so the whole chain is walkable with the demo logins:
    // colleague -> manager -> owner (admin).
    const itEmployee = empByCode['EMP-0002'];
    const itColleague = empByCode['EMP-0005'];

    const pendingLeaveStart = addDays(today, 6);
    const pendingLeave = run(
      db,
      `INSERT INTO leave_requests
         (employee_id, leave_type_id, start_date, end_date, days, reason, contact_during_leave, substitute_employee_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        itEmployee.id, leaveTypeByKey.regular.id, pendingLeaveStart, addDays(pendingLeaveStart, 2), 3,
        'إجازة اعتيادية مع العائلة', itEmployee.phone, itColleague.id,
      ],
    );
    const pendingLeaveApproval = openApproval(db, {
      companyId: 1,
      requestType: 'leave',
      requestId: pendingLeave.lastInsertRowid,
      requester: itEmployee,
      titleAr: `طلب إجازة اعتيادية - ${itEmployee.first_name_ar} ${itEmployee.last_name_ar}`,
      titleEn: `Regular leave request - ${itEmployee.first_name_en} ${itEmployee.last_name_en}`,
      context: { substituteEmployeeId: itColleague.id },
    });
    run(db, 'UPDATE leave_requests SET approval_request_id = ? WHERE id = ?', [
      pendingLeaveApproval,
      pendingLeave.lastInsertRowid,
    ]);
    for (const row of all(db, 'SELECT shift_id FROM employee_shifts WHERE employee_id = ?', [itEmployee.id])) {
      run(
        db,
        'INSERT OR IGNORE INTO leave_request_shifts (leave_request_id, shift_id, days) VALUES (?, ?, ?)',
        [pendingLeave.lastInsertRowid, row.shift_id, 3],
      );
    }

    // A second pending request from another department, so HR's inbox isn't empty either.
    const salesPair = all(
      db,
      `SELECT e.* FROM employees e JOIN departments d ON d.id = e.department_id
       WHERE d.code = 'SLS' ORDER BY e.id LIMIT 2`,
    );
    const salesEmp = salesPair[0];
    const salesColleague = salesPair[1] || salesPair[0];
    const salesLeave = run(
      db,
      `INSERT INTO leave_requests
         (employee_id, leave_type_id, start_date, end_date, days, reason, substitute_employee_id)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [
        salesEmp.id, leaveTypeByKey.sick.id, addDays(today, 2), addDays(today, 3), 2,
        'إجازة مرضية بشهادة طبية', salesColleague.id === salesEmp.id ? null : salesColleague.id,
      ],
    );
    const salesApproval = openApproval(db, {
      companyId: 1,
      requestType: 'leave',
      requestId: salesLeave.lastInsertRowid,
      requester: salesEmp,
      titleAr: `طلب إجازة مرضية - ${salesEmp.first_name_ar} ${salesEmp.last_name_ar}`,
      titleEn: `Sick leave request - ${salesEmp.first_name_en} ${salesEmp.last_name_en}`,
      context: { substituteEmployeeId: salesColleague.id === salesEmp.id ? null : salesColleague.id },
    });
    run(db, 'UPDATE leave_requests SET approval_request_id = ? WHERE id = ?', [
      salesApproval,
      salesLeave.lastInsertRowid,
    ]);

    // Past approved leave, for history and balance reporting.
    for (let i = 0; i < 6; i += 1) {
      const emp = empRows[int(0, empRows.length - 1)];
      const start = addDays(today, -(10 + i * 7));
      const days = int(1, 4);
      run(
        db,
        `INSERT INTO leave_requests (employee_id, leave_type_id, start_date, end_date, days, reason, status, submitted_at, decided_at)
         VALUES (?, ?, ?, ?, ?, ?, 'approved', ?, ?)`,
        [emp.id, leaveTypeByKey.regular.id, start, addDays(start, days - 1), days, 'إجازة اعتيادية', isoNow(), isoNow()],
      );
    }

    /* ---------------- a pending attendance exception for the demo manager ---- */
    const lateToday = get(
      db,
      `SELECT ar.* FROM attendance_records ar
       JOIN employees e ON e.id = ar.employee_id
       WHERE ar.work_date = ? AND ar.late_minutes > 0 AND e.department_id = ? AND e.id != ?
       ORDER BY ar.id LIMIT 1`,
      [today, deptByCode.IT.id, demoManagerId],
    );
    if (lateToday) {
      const requester = get(db, 'SELECT * FROM employees WHERE id = ?', [lateToday.employee_id]);
      const approvalId = openApproval(db, {
        companyId: 1,
        requestType: 'attendance',
        requestId: lateToday.id,
        requester,
        titleAr: `تأخير صباحي - ${requester.first_name_ar} ${requester.last_name_ar}`,
        titleEn: `Late arrival - ${requester.first_name_en} ${requester.last_name_en}`,
      });
      run(
        db,
        "UPDATE attendance_records SET approval_status = 'pending', approval_request_id = ? WHERE id = ?",
        [approvalId, lateToday.id],
      );
    }

    /* ---------------- notifications ---------------- */
    const adminUser = get(db, "SELECT u.id FROM users u JOIN roles r ON r.id = u.role_id WHERE r.key = 'super_admin'");
    const hrUser = get(db, "SELECT u.id FROM users u JOIN roles r ON r.id = u.role_id WHERE r.key = 'hr_manager'");
    const demoManagerUser = get(db, 'SELECT id FROM users WHERE employee_id = ?', [demoManagerId]);
    const demoEmployeeUser = get(db, 'SELECT id FROM users WHERE employee_id = ?', [demoEmployeeId]);

    notifyUser(db, demoManagerUser.id, {
      type: 'approval_pending', titleAr: 'لديك طلبات بانتظار الموافقة', titleEn: 'You have requests awaiting approval',
      bodyAr: 'راجع صندوق الموافقات', bodyEn: 'Review your approval inbox', link: '#/approvals',
    });
    notifyUser(db, demoEmployeeUser.id, {
      type: 'announcement', titleAr: 'مرحباً بك في MEDIX', titleEn: 'Welcome to MEDIX',
      bodyAr: 'سجّل حضورك اليومي من لوحة التحكم', bodyEn: 'Check in from your dashboard', link: '#/attendance',
    });
    notifyUser(db, hrUser.id, {
      type: 'announcement', titleAr: 'تقرير الحضور الشهري جاهز', titleEn: 'Monthly attendance report is ready',
      bodyAr: 'يمكنك تصديره من صفحة التقارير', bodyEn: 'Export it from the reports page', link: '#/reports',
    });
    notifyUser(db, adminUser.id, {
      type: 'announcement', titleAr: 'تم إعداد بيانات العرض', titleEn: 'Demo data seeded',
      bodyAr: '٥٠ موظف، ٥ أقسام، ٣ فروع', bodyEn: '50 employees, 5 departments, 3 branches', link: '#/employees',
    });

    /* ---------------- audit ---------------- */
    run(
      db,
      `INSERT INTO audit_logs (company_id, actor_user_id, action, entity_type, entity_id, after_json)
       VALUES (1, ?, 'seed', 'database', 'initial', ?)`,
      [adminUser.id, JSON.stringify({ employees: empRows.length, branches: branches.length })],
    );

    return {
      seeded: true,
      employees: empRows.length,
      departments: deptRows.length,
      branches: branches.length,
      accounts: [...userDefs, ...extraHeads].map((u) => ({ email: u.email, role: u.role })),
    };
  });
}

function wipe(db) {
  const tables = [
    'audit_logs', 'notifications', 'approval_steps', 'approval_requests', 'attendance_corrections',
    'attendance_events', 'attendance_records', 'leave_requests', 'permission_requests',
    'leave_balances', 'employee_documents', 'sessions', 'users', 'holidays', 'settings',
    'approval_policies', 'leave_types', 'role_permissions', 'permissions', 'roles',
    'employees', 'departments', 'shifts', 'branches', 'companies', 'app_meta',
  ];
  for (const table of tables) {
    try {
      db.exec(`DELETE FROM ${table}`);
    } catch {
      /* table may not exist yet */
    }
  }
}

/* CLI: node src/seed.js --force | --reset */
const isCli = process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1]);
if (isCli) {
  const force = process.argv.includes('--force') || process.argv.includes('--reset');
  const db = openDatabase();
  const result = seedDatabase(db, { force });
  console.log(JSON.stringify(result, null, 2));
  db.close();
}
