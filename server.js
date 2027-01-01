import http from 'node:http';
import { openDatabase, get } from './src/db.js';
import { config, describeConfig } from './src/config.js';
import { applyStagedRestore } from './src/backup.js';
import { ensureReferenceData, isDemoInstall, needsSetup } from './src/install.js';
import { fillDemo } from './src/demo.js';
import { serveStatic, PUBLIC_DIR } from './src/http.js';
import { createApi, SECURITY_HEADERS } from './src/app.js';
import { secureCookieFor } from './src/config.js';
import { runNotificationRules, deliverQueued } from './src/api/notifications.js';
import { grantLeaveYearIfDue } from './src/services/leave-grant.js';
import { dropOldPhotos } from './src/services/photos.js';
import { leaveBalanceDrift } from './src/services/leave-reconcile.js';

// A staged restore (uploaded from the admin page) is applied before the
// database is opened, so a restore is never a half-written live file.
const restored = applyStagedRestore(config.dbPath);

const db = openDatabase(config.dbPath);
ensureReferenceData(db);

/**
 * A fresh install is empty and opens the setup screen. Demo data only loads when
 * the demo flag is on (default: development only), and only into an empty install.
 */
let setupRequired = needsSetup(db);

if (config.demo && setupRequired) {
  const result = fillDemo(db, { lab: process.argv.includes('--lab') });
  if (result.seeded) {
    console.log(`[hrm] demo data installed: ${result.employees} employees`);
    setupRequired = needsSetup(db);
  }
} else if (!config.demo && isDemoInstall(db)) {
  console.warn('[hrm] warning: demo accounts exist in this database while HRM_DEMO is off');
}

const api = createApi(db);

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    if (url.pathname.startsWith('/api/')) {
      await api(req, res);
      return;
    }
    for (const [key, value] of Object.entries(SECURITY_HEADERS)) res.setHeader(key, value);
    if (secureCookieFor(req)) {
      res.setHeader('strict-transport-security', 'max-age=15552000; includeSubDomains');
    }
    if (req.method === 'GET' && serveStatic(req, res, url.pathname)) return;
    if (req.method === 'GET') {
      if (serveStatic(req, res, '/index.html')) return;
    }
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }).end('Not found');
  } catch (error) {
    console.error('[hrm] unhandled error:', error);
    if (!res.headersSent) {
      res.writeHead(500, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: { code: 'internal_error', message: 'Something went wrong on the server' } }));
    }
  }
});

server.listen(config.port, config.host, () => {
  console.log(`[hrm] MEDIX listening on ${config.host}:${config.port}`);
  console.log(`[hrm] ${describeConfig()}`);
  if (restored) console.log('[hrm] database restored from a staged backup');
  if (setupRequired) {
    console.log('[hrm] no admin account yet: open the app to run first-time setup');
  } else {
    const company = get(db, 'SELECT name_ar FROM companies ORDER BY id LIMIT 1');
    console.log(`[hrm] company: ${company?.name_ar || '-'}`);
  }
  if (!config.isProduction) console.log(`[hrm] static: ${PUBLIC_DIR}`);
  // A balance that disagrees with the leaves approved against it gives away days
  // nobody granted, and no screen would show it. Say it once at every start.
  try {
    const drift = leaveBalanceDrift(db, {});
    if (!drift.ok) {
      console.warn(
        `[hrm] leave balance drift: ${drift.rows.length} row(s) disagree with approved leaves ` +
          `(${drift.rows.filter((r) => r.kind === 'missing_balance').length} missing, ` +
          `${drift.rows.filter((r) => r.kind === 'over_used').length} over-used, ` +
          `${drift.rows.filter((r) => r.kind === 'under_used').length} under-used). ` +
          'Open the leave balances screen, balance check, for the detail.',
      );
    }
  } catch (error) {
    console.warn('[hrm] leave balance check skipped:', error.message);
  }
  // The notification rules on a timer. There is no cron here: this process is the
  // scheduler. In-app messages are delivered at once; email and WhatsApp only when
  // the owner has given us an account for them.
  const NOTIFY_INTERVAL_MS = Number(process.env.HRM_NOTIFY_INTERVAL_MS || 30 * 60 * 1000);
  if (NOTIFY_INTERVAL_MS > 0) {
    const tick = async () => {
      try {
        await runNotificationRules(db);
        await deliverQueued(db, 'email');
        await deliverQueued(db, 'whatsapp');
      } catch (error) {
        console.error('[hrm] notification tick failed:', error.message);
      }
      // The yearly leave grant: every employee starts the year with the same
      // entitlement, plus whatever they did not use last year. The first tick of
      // a new year does the work; later ticks that day find nothing to add.
      try {
        dropOldPhotos(db);
        const granted = grantLeaveYearIfDue(db);
        if (granted.created) {
          console.log(
            `[hrm] leave grant ${granted.year}: ${granted.created} balances for ${granted.employees} employees`,
          );
        }
      } catch (error) {
        console.error('[hrm] leave grant failed:', error.message);
      }
    };
    setTimeout(tick, 60 * 1000);
    setInterval(tick, NOTIFY_INTERVAL_MS);
    console.log(`[hrm] notification rules every ${Math.round(NOTIFY_INTERVAL_MS / 60000)} min`);
  }
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    console.log(`\n[hrm] ${signal} received, shutting down`);
    server.close(() => {
      db.close();
      process.exit(0);
    });
  });
}

export { server, db };
