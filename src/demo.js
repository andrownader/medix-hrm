import { all, get, run } from './db.js';
import { hashPassword } from './auth.js';
import { DEMO_ACCOUNTS, seedDatabase } from './seed.js';
import { LAB_LOGINS, buildLab, isLab } from './demo-lab.js';

const PASSWORDS = Object.fromEntries(DEMO_ACCOUNTS.map((account) => [account.email, account.password]));
/** One made-up password for everybody in the lab. It is in the open here, and a real install refuses it. */
const STAFF = PASSWORDS['employee@smarthrm.local'];

/** One account for each kind of person in the lab, for the sign-in page of a copy to try. Never sent by a real install. */
export const DEMO_LOGINS = LAB_LOGINS.map(({ labelAr, labelEn, email, name, role, employeeCode }) => ({ labelAr, labelEn, email, username: name, employeeCode, role, password: STAFF }));

/** The two roles the plain seed has no account for. */
const EXTRA = [
  ['fin@smarthrm.local', 'finance_manager'],
  ['acc@smarthrm.local', 'accountant'],
];
const PLAIN_LOGINS = [
  ['مدير النظام', 'System manager', 'admin@smarthrm.local'],
  ['مدير الموارد البشرية', 'HR Manager', 'hr@smarthrm.local'],
  ['مدير قسم', 'Department Manager', 'manager@smarthrm.local'],
  ['المدير المالي', 'Finance Manager', 'fin@smarthrm.local'],
  ['مدير الحسابات', 'Accounts Manager', 'acc@smarthrm.local'],
  ['موظف', 'Employee', 'employee@smarthrm.local'],
].map(([labelAr, labelEn, email]) => ({ labelAr, labelEn, email, password: PASSWORDS[email] || STAFF }));

/** The sign-ins that work on this database: the lab's, or the plain seed's. */
export const demoLogins = (db) => (isLab(db) ? DEMO_LOGINS : PLAIN_LOGINS);

/**
 * Made-up people in an empty database; nothing where anybody already exists. A
 * copy to try gets the lab. The automated tests count on the plain people of
 * `seed.js`, so a local server starts with those unless it is asked for the lab
 * (`npm run demo`).
 */
export function fillDemo(db, { lab = true } = {}) {
  if (!lab) return fillPlain(db);
  if (Number(get(db, 'SELECT COUNT(*) AS c FROM users').c) > 0) return { seeded: false, reason: 'database already contains users' };
  return buildLab(db, hashPassword(STAFF));
}

function fillPlain(db) {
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
