import { get, run } from '../src/db.js';

export function ensureLoginFailures(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS login_failures (
    ip TEXT NOT NULL,
    failed_at INTEGER NOT NULL
  )`);
}

/**
 * A whole office shares one address, so the limit leaves room for a morning of
 * mistyped passwords. Each account still locks itself after five.
 */
export function createLoginLimiter(db, { max = 60, windowMs = 900000, now = Date.now } = {}) {
  return {
    blocked(ip) {
      const since = now() - windowMs;
      run(db, 'DELETE FROM login_failures WHERE failed_at < ?', [since]);
      const row = get(db, 'SELECT COUNT(*) AS n FROM login_failures WHERE ip = ? AND failed_at >= ?', [ip, since]);
      return Number(row?.n || 0) >= max;
    },
    recordFailure(ip) {
      run(db, 'INSERT INTO login_failures (ip, failed_at) VALUES (?, ?)', [ip, now()]);
    },
  };
}
