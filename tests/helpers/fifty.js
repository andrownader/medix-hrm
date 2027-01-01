/** The made-up lab grown to fifty-two people, three of them with very long names. */
export const LONG_NAMES = [
  ['عبدالرحمن محمد', 'عبداللطيف إبراهيم الدسوقي عبدالمنعم'],
  ['فاطمة الزهراء', 'عبدالحميد مصطفى السيد البحيري'],
  ['محمد نور الدين', 'عبدالعزيز أبوالفتوح الشرقاوي'],
];

export function growLab(db, count = 52) {
  const ids = db.prepare('SELECT id FROM employees ORDER BY id').all().map((row) => row.id);
  LONG_NAMES.forEach(([first, last], i) => db.prepare('UPDATE employees SET first_name_ar = ?, last_name_ar = ? WHERE id = ?').run(first, last, ids[i * 7 + 3]));
  const columns = db.prepare('PRAGMA table_info(employees)').all().map((row) => row.name).filter((name) => !['id', 'employee_code', 'email', 'national_id'].includes(name));
  for (let n = ids.length; n < count; n += 1) {
    db.prepare(`INSERT INTO employees (employee_code, ${columns.join(', ')}) SELECT ?, ${columns.join(', ')} FROM employees WHERE id = ?`).run(`EMP-${900 + n}`, ids[(n % 20) + 5]);
  }
  // Nobody is left without a price, so the month can be approved.
  db.prepare('INSERT OR IGNORE INTO employee_shift_rates (employee_id, shift_id, rate) SELECT employee_id, shift_id, 400 FROM employee_shifts').run();
  db.prepare("UPDATE employees SET shift_rate = 400 WHERE pay_basis = 'per_shift' AND shift_rate IS NULL").run();
  return db.prepare('SELECT id FROM employees ORDER BY id').all().map((row) => row.id);
}

/** What the month's work of everybody paid a share came to, so that none of them holds the month back. */
export const typeWork = (db, { year, month }) =>
  db.prepare('INSERT OR IGNORE INTO employee_month_work (employee_id, period_year, period_month, work_amount) SELECT id, ?, ?, 50000 FROM employees WHERE pay_by_percent = 1').run(year, month);
