import { readSheet } from './xlsx.js';
import { accountProblem, normalizeAccount } from './bank.js';
import { all, get, run } from './db.js';

/**
 * Reading a filled-in import sheet and turning it into employee records.
 * Everything here is pure validation over plain rows, so the preview and the
 * commit cannot disagree about what a row means.
 */

export const COLUMNS = [
  ['كود الموظف', 'employee_code'],
  ['الاسم الأول (عربي)', 'first_name_ar'],
  ['اسم العائلة (عربي)', 'last_name_ar'],
  ['الاسم الأول (إنجليزي)', 'first_name_en'],
  ['اسم العائلة (إنجليزي)', 'last_name_en'],
  ['البريد الإلكتروني', 'email'],
  ['الموبايل', 'phone'],
  ['العنوان', 'address'],
  ['الرقم القومي', 'national_id'],
  ['تاريخ الميلاد', 'birth_date'],
  ['النوع', 'gender'],
  ['كود الفرع', 'branch_code'],
  ['كود القسم', 'department_code'],
  ['المسمى الوظيفي (عربي)', 'job_title_ar'],
  ['المسمى الوظيفي (إنجليزي)', 'job_title_en'],
  ['كود المدير المباشر', 'manager_code'],
  ['تاريخ التعيين', 'hire_date'],
  ['حالة التوظيف', 'employment_status'],
  ['نوع العقد', 'contract_type'],
  ['أساس الأجر', 'pay_basis'],
  ['قيمة الشفت', 'shift_rate'],
  ['الراتب الشهري', 'monthly_salary'],
  ['سعر الساعة', 'hourly_rate'],
  ['كود الشفت', 'shift_code'],
  ['رصيد الإجازات السنوية', 'annual_leave_balance'],
  ['رصيد الإجازات المرضية', 'sick_leave_balance'],
  ['اسم جهة اتصال الطوارئ', 'emergency_contact_name'],
  ['رقم الطوارئ', 'emergency_contact_phone'],
  ['البنك', 'bank_name'],
  ['رقم الحساب', 'bank_account'],
];

// An email is not required: a row without one still makes a person, and the
// login is the username. See src/api/imports.js for how it is chosen.
// An employee code is not required either: a blank cell gets the next free
// number, so nobody has to invent a hundred codes before loading a hundred
// people. A code he types is kept, and a duplicate inside the file is still an
// error.
const REQUIRED = ['first_name_ar', 'last_name_ar', 'first_name_en', 'last_name_en', 'branch_code', 'department_code', 'hire_date'];
const ENUMS = {
  gender: ['male', 'female'],
  employment_status: ['active', 'probation', 'on_leave', 'suspended', 'terminated'],
  contract_type: ['full_time', 'part_time', 'contract', 'intern'],
  pay_basis: ['per_shift', 'monthly', 'hourly'],
};
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

const norm = (value) => String(value == null ? '' : value).trim();

function isDate(value) {
  if (!DATE_RE.test(value)) return false;
  const time = Date.parse(`${value}T00:00:00Z`);
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value;
}

/** Turns the worksheet into objects keyed by the template's headers. */
export function rowsFromWorkbook(buffer) {
  const sheet = readSheet(buffer);
  const headerIndex = sheet.findIndex((row) => row.some((cell) => norm(cell) === 'كود الموظف'));
  if (headerIndex < 0) throw new Error('الملف مش قالب الاستيراد: مش لاقي صف العناوين');
  const header = sheet[headerIndex].map(norm);
  const index = new Map();
  for (const [label, key] of COLUMNS) {
    const at = header.indexOf(label);
    if (at >= 0) index.set(key, at);
  }
  const missing = REQUIRED.filter((key) => !index.has(key));
  if (missing.length) throw new Error(`أعمدة ناقصة في الملف: ${missing.join(', ')}`);

  // One price column per shift: any header that starts with «سعر شفت» is a price
  // for the shift named in the rest of the header (its code or its letter).
  const priceColumns = [];
  header.forEach((label, at) => {
    if (/^سعر\s*شفت/.test(label)) priceColumns.push({ at, label });
  });

  const rows = [];
  for (let i = headerIndex + 1; i < sheet.length; i += 1) {
    const raw = sheet[i] || [];
    const values = [...index.values()].map((at) => norm(raw[at]));
    // the hint row under the header, and blank rows, are not data. A row whose
    // employee-code cell is empty is data: the code is generated for it.
    if (values.every((value) => !value)) continue;
    if (values.some((value) => value.startsWith('مطلوب') || value.startsWith('اختياري'))) continue;
    const record = {};
    for (const [key, at] of index) record[key] = norm(raw[at]);
    record.line = i + 1;
    if (priceColumns.length) {
      record.shiftPrices = priceColumns
        .map((column) => ({ label: column.label, value: norm(raw[column.at]) }))
        .filter((price) => price.value !== '');
    }
    rows.push(record);
  }
  return rows;
}


/**
 * Reads a shift out of a price column header: the shift code wins, then the
 * shift's own name, then the letter A/B/C in the header, then the column order.
 */
function resolveShiftFromLabel(shiftByCode, shifts, label) {
  const text = String(label || '').toUpperCase();
  for (const shift of shifts) {
    if (shift.code && text.includes(String(shift.code).toUpperCase())) return shift.id;
  }
  const byName = shifts.find((shift) => shift.name_ar && label.includes(shift.name_ar));
  if (byName) return byName.id;
  const byNameEn = shifts.find((shift) => shift.name_en && text.includes(String(shift.name_en).toUpperCase()));
  if (byNameEn) return byNameEn.id;
  const letter = text.match(/(?:^|[^A-Z])([ABC])(?:[^A-Z]|$)/);
  if (letter) {
    const wanted = letter[1];
    const inName = shifts.find((shift) => {
      const name = `${shift.name_ar || ''} ${shift.name_en || ''}`.toUpperCase();
      return name.includes(` ${wanted} `) || name.endsWith(` ${wanted}`) || name.startsWith(`${wanted} `);
    });
    if (inName) return inName.id;
    // Nothing in the names: the letter follows the shifts' own order.
    const at = { A: 0, B: 1, C: 2 }[wanted];
    if (shifts[at]) return shifts[at].id;
  }
  return null;
}

/**
 * Checks every row against the live reference data and returns what would
 * happen, without writing anything.
 */
export function previewRows(db, companyId, rows) {
  const departments = all(db, 'SELECT id, code FROM departments WHERE company_id = ?', [companyId]);
  const branches = all(db, 'SELECT id, code FROM branches WHERE company_id = ?', [companyId]);
  const shifts = all(
    db,
    'SELECT id, code, name_ar, name_en, start_time FROM shifts WHERE company_id = ? AND is_active = 1 ORDER BY start_time, id',
    [companyId],
  );
  const byCode = (list) => new Map(list.map((row) => [String(row.code).toUpperCase(), row.id]));
  const deptBy = byCode(departments);
  const branchBy = byCode(branches);
  const shiftBy = byCode(shifts);

  const seenCodes = new Set();
  const seenEmails = new Set();
  const out = [];
  // The next free EMP number, worked out once: the highest one in the database
  // plus one, so a hundred generated codes come out in order and never collide.
  const takenCodes = new Set(
    all(db, 'SELECT employee_code FROM employees').map((row) => String(row.employee_code || '').toUpperCase()),
  );
  let nextNumber = (() => {
    let highest = 0;
    for (const code of takenCodes) {
      const match = /^EMP-(\d+)$/.exec(code);
      if (match) highest = Math.max(highest, Number(match[1]));
    }
    return highest + 1;
  })();
  const freeCode = () => {
    let candidate;
    do {
      candidate = `EMP-${String(nextNumber).padStart(4, '0')}`;
      nextNumber += 1;
    } while (takenCodes.has(candidate) || seenCodes.has(candidate));
    return candidate;
  };

  for (const row of rows) {
    const errors = [];
    const warnings = [];
    for (const key of REQUIRED) {
      if (!row[key]) errors.push(`الحقل مطلوب: ${key}`);
    }
    if (row.email && !EMAIL_RE.test(row.email)) errors.push('البريد الإلكتروني غير صحيح');
    // The bank transfer sheet needs the account as digits; a row without one is
    // still a valid employee, but it cannot be paid through the file, so say so.
    const accountIssue = accountProblem(row.bank_account);
    if (accountIssue) errors.push(accountIssue);
    if (!normalizeAccount(row.bank_account)) {
      warnings.push('من غير رقم حساب — مش هيدخل ملف تحويل المرتبات');
    }
    if (row.hire_date && !isDate(row.hire_date)) errors.push('تاريخ التعيين لازم يكون YYYY-MM-DD');
    if (row.birth_date && !isDate(row.birth_date)) errors.push('تاريخ الميلاد لازم يكون YYYY-MM-DD');
    for (const [field, allowed] of Object.entries(ENUMS)) {
      if (row[field] && !allowed.includes(row[field])) errors.push(`قيمة غير مقبولة في ${field}: ${row[field]}`);
    }
    const branchId = branchBy.get(norm(row.branch_code).toUpperCase());
    const departmentId = deptBy.get(norm(row.department_code).toUpperCase());
    const shiftId = row.shift_code ? shiftBy.get(norm(row.shift_code).toUpperCase()) : null;
    if (row.branch_code && !branchId) errors.push(`كود الفرع غير موجود: ${row.branch_code}`);
    if (row.department_code && !departmentId) errors.push(`كود القسم غير موجود: ${row.department_code}`);
    if (row.shift_code && !shiftId) errors.push(`كود الشفت غير موجود: ${row.shift_code}`);

    // Per-shift prices from the sheet, resolved against the live shifts.
    const shiftRates = {};
    const unknownPriceColumns = [];
    for (const price of row.shiftPrices || []) {
      const shiftId = resolveShiftFromLabel(shiftBy, shifts, price.label);
      const value = Number(price.value);
      if (!shiftId) {
        unknownPriceColumns.push(price.label);
        continue;
      }
      if (!Number.isFinite(value) || value <= 0) {
        errors.push(`سعر غير مقبول في ${price.label}: ${price.value}`);
        continue;
      }
      shiftRates[shiftId] = value;
    }
    for (const label of unknownPriceColumns) errors.push(`عمود سعر الشفت مش معروف: ${label}`);

    const payBasis = row.pay_basis || 'per_shift';
    const shiftRate = row.shift_rate ? Number(row.shift_rate) : null;
    const monthly = row.monthly_salary ? Number(row.monthly_salary) : null;
    const hourly = row.hourly_rate ? Number(row.hourly_rate) : null;
    const hasShiftPrices = Object.keys(shiftRates).length > 0;
    // The basis locks the other side: say it in the preview instead of storing a
    // number the payroll will ignore.
    if (payBasis === 'monthly' && hasShiftPrices) {
      warnings.push('أساس الأجر شهري — أسعار الشفتات في الصف مش هتتحسب');
    }
    if (payBasis === 'per_shift' && monthly != null && monthly > 0) {
      warnings.push('أساس الأجر بالشفت — الراتب الشهري في الصف مش هيتحسب');
    }
    if (payBasis === 'per_shift' && !(shiftRate > 0) && !hasShiftPrices) {
      errors.push('أساس الأجر بالشفت يحتاج سعر للشفت');
    }
    if (payBasis === 'monthly' && !(monthly > 0)) errors.push('أساس الأجر شهري يحتاج الراتب الشهري');
    // By the hour, for the doctors: the row needs the price of an hour, and the
    // other bases' numbers on it are ignored, so say that instead of storing them.
    if (payBasis === 'hourly') {
      if (!(hourly > 0)) errors.push('أساس الأجر بالساعة يحتاج سعر الساعة');
      if (hasShiftPrices) warnings.push('أساس الأجر بالساعة — أسعار الشفتات في الصف مش هتتحسب');
      if (monthly != null && monthly > 0) warnings.push('أساس الأجر بالساعة — الراتب الشهري في الصف مش هيتحسب');
      if (shiftRate != null && shiftRate > 0) warnings.push('أساس الأجر بالساعة — قيمة الشفت في الصف مش هتتحسب');
    }
    if (hourly != null && !(hourly > 0)) errors.push('سعر الساعة لازم يكون رقم أكبر من صفر');
    if (shiftRate != null && !(shiftRate > 0)) errors.push('قيمة الشفت لازم تكون رقم أكبر من صفر');
    if (monthly != null && !(monthly > 0)) errors.push('الراتب الشهري لازم يكون رقم أكبر من صفر');

    let managerId = null;
    if (row.manager_code) {
      const manager = get(db, 'SELECT id FROM employees WHERE employee_code = ?', [row.manager_code]);
      if (!manager) errors.push(`كود المدير غير موجود: ${row.manager_code}`);
      else managerId = manager.id;
    }

    let code = norm(row.employee_code).toUpperCase();
    const email = norm(row.email).toLowerCase();
    if (!code) {
      // No code typed: take the next free one, in file order.
      code = freeCode();
      row.employee_code = code;
      row.code_generated = true;
    }
    if (code) {
      if (seenCodes.has(code)) errors.push(`كود الموظف مكرر في الملف: ${code}`);
      seenCodes.add(code);
    }
    // Two rows with no address are not duplicates of each other.
    if (email) {
      if (seenEmails.has(email)) errors.push(`البريد الإلكتروني مكرر في الملف: ${email}`);
      seenEmails.add(email);
    }

    const existingByCode = code ? get(db, 'SELECT id, employee_code FROM employees WHERE upper(employee_code) = ?', [code]) : null;
    const existingByNid = row.national_id
      ? get(db, 'SELECT id, employee_code FROM employees WHERE national_id = ?', [row.national_id])
      : null;
    const emailTaken = email ? get(db, 'SELECT id FROM employees WHERE lower(email) = ?', [email]) : null;
    const existing = existingByCode || existingByNid;
    if (existing && !existingByCode) warnings.push(`الرقم القومي مسجل بالفعل للموظف ${existing.employee_code}`);
    if (email && emailTaken && (!existing || emailTaken.id !== existing.id)) errors.push(`البريد الإلكتروني مستخدم بالفعل: ${row.email}`);

    let status = 'new';
    if (existing) status = 'existing';
    if (errors.length) status = 'error';

    out.push({
      line: row.line,
      code,
      codeGenerated: row.code_generated === true,
      name_ar: `${row.first_name_ar} ${row.last_name_ar}`.trim(),
      name_en: `${row.first_name_en} ${row.last_name_en}`.trim(),
      department: row.department_code,
      pay_basis: payBasis,
      status,
      errors,
      warnings,
      employee_id: existing ? existing.id : null,
      record: {
        ...row,
        branch_id: branchId || null,
        department_id: departmentId || null,
        shift_id: shiftId || null,
        manager_id: managerId,
        pay_basis: payBasis,
        shift_rate: shiftRate,
        shift_rates: shiftRates,
        bank_name: row.bank_name || null,
        bank_account: normalizeAccount(row.bank_account) || null,
        monthly_salary: monthly,
        hourly_rate: hourly,
      },
    });
  }

  const summary = {
    total: out.length,
    new: out.filter((row) => row.status === 'new').length,
    existing: out.filter((row) => row.status === 'existing').length,
    errors: out.filter((row) => row.status === 'error').length,
  };
  return { summary, rows: out };
}
