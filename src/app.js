import { demoLogins } from './demo.js';
import { config, secureCookieFor } from './config.js';
import { needsSetup } from './install.js';
import { ApiError, sendJson, readJsonBody, parseCookies } from './http.js';
import { pageForPath } from './pages.js';
import { SESSION_COOKIE, userFromSession } from './auth.js';
import { buildRoutes } from './api/index.js';
import { closedPageReason } from './services/representatives.js';

const PIN_EXEMPT = new Set([
  '/api/auth/pin',
  '/api/auth/change-password',
  '/api/auth/me',
  '/api/auth/logout',
  '/api/auth/preferences',
  '/api/health',
]);

const PASSWORD_EXEMPT = new Set([
  '/api/auth/change-password',
  '/api/auth/pin',
  // The first day is a scan and a code with a PIN: it must not stop on a
  // temporary password. The app still asks for the change at the first sign-in.
  '/api/attendance/check-in',
  '/api/attendance/check-out',
  '/api/auth/me',
  '/api/auth/logout',
  '/api/auth/preferences',
  '/api/health',
]);

const SETUP_ALLOWED = new Set(['/api/health', '/api/setup/status', '/api/setup', '/api/setup/requirements', '/api/auth/me']);

export const SECURITY_HEADERS = {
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

function canOpenPage(user, page, pathname, method) {
  if ((user.pages || []).includes(page.key)) return true;
  if (page.key === 'employees' && method === 'GET') {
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
    error: { code: 'internal_error', message: 'حصلت مشكلة عندنا. جرّب تاني، ولو اتكررت كلّم مدير النظام' },
  });
}

/**
 * The request handler both Node and the Durable Object use.
 * `setupAllowed: false` turns the first-run screen off, so a public address
 * cannot be claimed.
 */
export function createApi(db, { setupAllowed = true } = {}) {
  const router = buildRoutes();
  let setupRequired = setupAllowed ? needsSetup(db) : false;

  async function handleApi(req, res, url) {
    let rawPath = String(req.url || '');
    if (/^https?:\/\//i.test(rawPath)) {
      try {
        rawPath = new URL(rawPath).pathname;
      } catch {
        /* keep the raw value */
      }
    }
    rawPath = rawPath.split('?')[0];
    if (rawPath.includes('//') || String(url.pathname || '').includes('//')) {
      sendJson(res, 404, { error: { code: 'not_found', message: 'Unknown endpoint' } });
      return;
    }
    if (!setupAllowed && url.pathname === '/api/setup' && req.method === 'POST') {
      sendJson(res, 403, {
        error: { code: 'setup_disabled', message: 'التجهيز مقفول على النسخة دي' },
      });
      return;
    }
    if (!setupAllowed && url.pathname === '/api/setup/status' && req.method === 'GET') {
      sendJson(res, 200, {
        required: false,
        demoInstall: false,
        demoEnabled: config.demo,
        ...(config.demo ? { demoAccounts: demoLogins(db) } : {}),
        env: config.env,
        company: null,
      });
      return;
    }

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

    const deviceRoute = url.pathname === '/api/kiosk/token' || url.pathname === '/api/kiosk/whoami';
    if (
      !user &&
      !deviceRoute &&
      url.pathname !== '/api/auth/login' &&
      url.pathname !== '/api/health' &&
      !url.pathname.startsWith('/api/setup')
    ) {
      sendJson(res, 401, { error: { code: 'unauthorized', message: 'سجّل دخولك الأول' } });
      return;
    }

    if (user && user.mustChangePin && !PIN_EXEMPT.has(url.pathname)) {
      sendJson(res, 403, {
        error: { code: 'pin_change_required', message: 'اختار رقم سري جديد عشان تكمل' },
      });
      return;
    }

    if (user && user.mustChangePassword && !PASSWORD_EXEMPT.has(url.pathname)) {
      sendJson(res, 403, {
        error: { code: 'password_change_required', message: 'اختار كلمة سر جديدة عشان تكمل' },
      });
      return;
    }

    const gate = pageForPath(url.pathname);
    const readingOnly = gate && gate.writeOnly && req.method === 'GET';
    if (gate && !readingOnly && user && !canOpenPage(user, gate.page, url.pathname, req.method)) {
      sendJson(res, 403, {
        error: { code: 'page_forbidden', message: closedPageReason(user, gate.page.key) || 'هذه الصفحة غير مفعّلة لهذا الحساب' },
      });
      return;
    }

    const result = await matched.handler(ctx);
    if (setupRequired && url.pathname === '/api/setup' && !res.headersSent) setupRequired = needsSetup(db);
    if (res.headersSent) return;
    if (result === undefined) {
      sendJson(res, 204, null);
      return;
    }
    sendJson(res, 200, result);
  }

  const api = async (req, res) => {
    for (const [key, value] of Object.entries(SECURITY_HEADERS)) res.setHeader(key, value);
    if (secureCookieFor(req)) {
      res.setHeader('strict-transport-security', 'max-age=15552000; includeSubDomains');
    }
    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    try {
      await handleApi(req, res, url);
    } catch (error) {
      handleError(res, error);
    }
  };

  api.refresh = () => {
    setupRequired = setupAllowed ? needsSetup(db) : false;
  };

  return api;
}
