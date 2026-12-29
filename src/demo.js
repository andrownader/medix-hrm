import { all, get, run } from './db.js';
import { DEMO_ACCOUNTS, seedDatabase } from './seed.js';

/** The two roles the demo seed has no account for. They share the demo employee's password. */
const EXTRA = [
  ['fin@smarthrm.local', 'finance_manager'],
  ['acc@smarthrm.local', 'accountant'],
];

const PASSWORDS = Object.fromEntries(DEMO_ACCOUNTS.map((account) => [account.email, account.password]));

/** One account per role, for the sign-in page of a copy with made-up people. Never sent by a real install. */
export const DEMO_LOGINS = [
  ['مدير النظام', 'Super Admin', 'admin@smarthrm.local'],
  ['مدير الموارد البشرية', 'HR Manager', 'hr@smarthrm.local'],
  ['مدير قسم', 'Department Manager', 'manager@smarthrm.local'],
  ['المدير المالي', 'Finance Manager', 'fin@smarthrm.local'],
  ['مدير الحسابات', 'Accounts Manager', 'acc@smarthrm.local'],
  ['موظف', 'Employee', 'employee@smarthrm.local'],
].map(([labelAr, labelEn, email]) => ({
  labelAr,
  labelEn,
  email,
  password: PASSWORDS[email] || PASSWORDS['employee@smarthrm.local'],
}));

/**
 * Made-up people, and an account for each of the six roles, in an empty
 * database. Does nothing where anybody already exists.
 */
export function fillDemo(db) {
  const result = seedDatabase(db);
  // A test about an empty finance seat asks for one.
  if (!result.seeded || process.env.HRM_DEMO_FINANCE === '0') return result;
  const source = get(db, "SELECT password_hash FROM users WHERE email = 'employee@smarthrm.local'");
  const free = all(
    db,
    `SELECT id, phone FROM employees e
     WHERE NOT EXISTS (SELECT 1 FROM users u WHERE u.employee_id = e.id) ORDER BY id LIMIT ${EXTRA.length}`,
  );
  EXTRA.forEach(([email, role], i) => {
    run(
      db,
      `INSERT INTO users (company_id, email, phone, password_hash, role_id, employee_id, locale, theme)
       VALUES (1, ?, ?, ?, (SELECT id FROM roles WHERE key = ?), ?, 'ar', 'light')`,
      [email, free[i].phone, source.password_hash, role, free[i].id],
    );
  });
  return result;
}

/** Only a copy made for trying things may fill itself, and never the live object. */
export function mayFillDemo(env) {
  return String(env.HRM_DEMO || '') === '1' && Boolean(env.HRM_OBJECT_NAME) && env.HRM_OBJECT_NAME !== 'main';
}
