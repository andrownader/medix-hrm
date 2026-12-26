import http from 'node:http';
import { openDatabase, get } from './src/db.js';
import { config, describeConfig, secureCookieFor } from './src/config.js';
import { applyStagedRestore } from './src/backup.js';
import { ensureReferenceData, isDemoInstall, needsSetup } from './src/install.js';
import { seedDatabase } from './src/seed.js';
import { ApiError, sendJson, serveStatic, readJsonBody, parseCookies, PUBLIC_DIR } from './src/http.js';
import { pageForPath } from './src/pages.js';
import { SESSION_COOKIE, userFromSession } from './src/auth.js';
import { runNotificationRules, deliverQueued } from './src/api/notifications.js';
import { grantLeaveYearIfDue } from './src/services/leave-grant.js';
import { leaveBalanceDrift } from './src/services/leave-reconcile.js';

// Reachable while a forced PIN change is outstanding.
const PIN_EXEMPT = new Set([
  '/api/auth/pin',
  '/api/auth/me',
  '/api/auth/logout',
  '/api/auth/preferences',
  '/api/health',
]);

// Reachable while a forced password change is outstanding.
const PASSWORD_EXEMPT = new Set([
  '/api/auth/change-password',
  '/api/auth/me',
  '/api/auth/logout',
  '/api/auth/preferences',
  '/api/health',
]);
import { buildRoutes } from './src/api/index.js';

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
  const result = seedDatabase(db);
  if (result.seeded) {
    console.log(`[hrm] demo data installed: ${result.employees} employees`);
    setupRequired = needsSetup(db);
  }
} else if (!config.demo && isDemoInstall(db)) {
  console.warn('[hrm] warning: demo accounts exist in this database while HRM_DEMO is off');
}

const router = buildRoutes();

/** Reachable before setup, so the setup screen can talk to the server. */
const SETUP_ALLOWED = new Set(['/api/health', '/api/setup/status', '/api/setup', '/api/setup/requirements', '/api/auth/me']);

const SECURITY_HEADERS = {
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'referrer-policy': 'same-origin',
  'content-security-policy':
    "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'",
};

function clientIp(req) {
  if (config.trustProxy) {
    const forwarded = req.headers['x-forwarded-for'];
    if (forwarded) return String(forwarded).split(',')[0].trim();
  }
  return req.socket.remoteAddress || null;
}

const server = http.createServer(async (req, res) => {
  for (const [key, value] of Object.entries(SECURITY_HEADERS)) res.setHeader(key, value);
  if (secureCookieFor(req)) {
    res.setHeader('strict-transport-security', 'max-age=15552000; includeSubDomains');
  }
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);

  try {
    if (url.pathname.startsWith('/api/')) {
      await handleApi(req, res, url);
      return;
    }
    if (req.method === 'GET' && serveStatic(req, res, url.pathname)) return;
    if (req.method === 'GET') {
      if (serveStatic(req, res, '/index.html')) return;
    }
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }).end('Not found');
  } catch (error) {
    handleError(res, error);
  }
});

async function handleApi(req, res, url) {
  if (setupRequired && !SETUP_ALLOWED.has(url.pathname)) {
    sendJson(res, 409, {
      error: {
        code: 'setup_required',
        message: 'This installation is not set up yet. Open the app to create the admin account.',
      },
    });
    return;
  }

  const matched = router.match(req.method, url.pathname);
  if (!matched) {
    sendJson(res, 404, { error: { code: 'not_found', message: 'Unknown endpoint' } });
    return;
  }

  const token = parseCookies(req)[SESSION_COOKIE];
  const user = userFromSession(db, token);

  const ctx = {
    req,
    res,
    db,
    url,
    params: matched.params,
    query: url.searchParams,
    user,
    token,
    ip: clientIp(req),
    userAgent: req.headers['user-agent'] || null,
    body: async () => readJsonBody(req),
  };

  // The kiosk authenticates with its device credential, not a user session.
  const deviceRoute = url.pathname === '/api/kiosk/token' || url.pathname === '/api/kiosk/whoami';
  if (
    !user &&
    !deviceRoute &&
    url.pathname !== '/api/auth/login' &&
    url.pathname !== '/api/health' &&
    !url.pathname.startsWith('/api/setup')
  ) {
    sendJson(res, 401, { error: { code: 'unauthorized', message: 'Authentication required' } });
    return;
  }

  // A first-time PIN (or a reset one) has to be changed before anything else.
  if (user && user.mustChangePin && !PIN_EXEMPT.has(url.pathname)) {
    sendJson(res, 403, {
      error: { code: 'pin_change_required', message: 'Set a new PIN to continue' },
    });
    return;
  }

  // A bootstrap password (12345) has to be replaced before anything else.
  if (user && user.mustChangePassword && !PASSWORD_EXEMPT.has(url.pathname)) {
    sendJson(res, 403, {
      error: { code: 'password_change_required', message: 'Set a new password to continue' },
    });
    return;
  }

  // A page that is not ticked for this account is refused here, whatever the
  // screen shows: typing the URL or calling the API directly gets the same 403.
  const gate = pageForPath(url.pathname);
  const readingOnly = gate && gate.writeOnly && req.method === 'GET';
  if (gate && !readingOnly && user && !canOpenPage(user, gate.page, url.pathname, req.method)) {
    sendJson(res, 403, {
      error: { code: 'page_forbidden', message: 'هذه الصفحة غير مفعّلة لهذا الحساب' },
    });
    return;
  }

  const result = await matched.handler(ctx);
  // The setup gate is cached for speed on cold start; refresh it after setup.
  if (setupRequired && url.pathname === '/api/setup' && !res.headersSent) setupRequired = needsSetup(db);
  if (res.headersSent) return;
  if (result === undefined) {
    sendJson(res, 204, null);
    return;
  }
  sendJson(res, 200, result);
}


/**
 * Whether this account may open a page. Two exceptions are deliberate: an
 * employee always reaches their own record, and an account that cannot open the
 * accounts page is still allowed to read its own sign-in state.
 */
function canOpenPage(user, page, pathname, method) {
  if ((user.pages || []).includes(page.key)) return true;
  if (page.key === 'employees' && method === 'GET') {
    // His own record, and the documents hanging off it: an employee always
    // reaches his own file, whatever the owner has ticked for him.
    const match = /^\/api\/employees\/(\d+)(\/|$)/.exec(pathname);
    if (match && Number(match[1]) === user.employeeId) return true;
  }
  return false;
}

function handleError(res, error) {
  if (res.headersSent) {
    try {
      res.end();
    } catch {
      /* ignore */
    }
    return;
  }
  if (error instanceof ApiError) {
    sendJson(res, error.status, {
      error: { code: error.code, message: error.message, details: error.details ?? null },
    });
    return;
  }
  console.error('[hrm] unhandled error:', error);
  sendJson(res, 500, {
    error: { code: 'internal_error', message: 'Something went wrong on the server' },
  });
}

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

