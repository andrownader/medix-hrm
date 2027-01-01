import { DurableObject } from 'cloudflare:workers';
import { createSqliteAdapter } from './sqlite-adapter.js';
import { createApi } from '../src/app.js';
import { runNodeHandler } from './node-bridge.js';
import { CLOUD_SCHEMA, provideBundledFiles } from './files.js';
import { handleCloudRoutes } from './routes.js';
import { createLoginLimiter, ensureLoginFailures } from './login-limit.js';
import { runTick } from './tick.js';
import { applyUpdate20261229, applyUpdate20261230, applyUpdate20270102 } from '../src/migrations.js';
import { fillDemo, mayFillDemo } from '../src/demo.js';

const TICK_MS = 30 * 60 * 1000;

function applyEnv(env) {
  for (const [key, value] of Object.entries(env)) {
    if (typeof value === 'string' && process.env[key] === undefined) process.env[key] = value;
  }
}

export class Hrm extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    applyEnv(env);
    provideBundledFiles();
    this.ctx = ctx;
    this.env = env;
    this.db = createSqliteAdapter(ctx.storage);
    this.api = null;
    this.limiter = null;
    ctx.blockConcurrencyWhile(async () => {
      const row = this.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'app_meta'").get();
      if (!row) this.db.exec(CLOUD_SCHEMA);
      // An object created by an earlier version gets what this one adds, all of it or none.
      else {
        this.db.transaction(() => {
          applyUpdate20261229(this.db);
          applyUpdate20261230(this.db);
          applyUpdate20270102(this.db);
        });
      }
      // A branch's own copy starts with made-up people. The live object never does.
      if (mayFillDemo(env)) fillDemo(this.db);
      ensureLoginFailures(this.db);
      this.limiter = createLoginLimiter(this.db);
      this.api = createApi(this.db, { setupAllowed: false });
      if ((await ctx.storage.getAlarm()) === null) {
        await ctx.storage.setAlarm(Date.now() + TICK_MS);
      }
    });
  }

  async alarm() {
    try {
      await runTick(this.db);
    } finally {
      await this.ctx.storage.setAlarm(Date.now() + TICK_MS);
    }
  }

  async fetch(request) {
    const ip = request.headers.get('CF-Connecting-IP') || '0.0.0.0';
    const url = new URL(request.url);

    // Without its own secret the object would invent one at every start and sign everybody out.
    if (!(String(this.env.SESSION_SECRET || '').length >= 32)) {
      return new Response(JSON.stringify({ error: { code: 'not_configured', message: 'SESSION_SECRET is missing or too short' } }), {
        status: 503,
        headers: { 'content-type': 'application/json; charset=utf-8' },
      });
    }

    const routed = await handleCloudRoutes(request, {
      db: this.db,
      env: this.env,
      api: this.api,
      ctx: this.ctx,
    });
    if (routed) return routed;

    if (url.pathname === '/api/auth/login' && request.method === 'POST' && this.limiter.blocked(ip)) {
      return new Response(JSON.stringify({ error: { code: 'too_many_attempts', message: 'محاولات غلط كتير. جرّب تاني بعد شوية' } }), {
        status: 429,
        headers: { 'content-type': 'application/json; charset=utf-8' },
      });
    }

    const response = await runNodeHandler(this.api, request, { ip });
    if (url.pathname === '/api/auth/login' && request.method === 'POST' && response.status === 401) {
      this.limiter.recordFailure(ip);
    }
    return response;
  }
}
