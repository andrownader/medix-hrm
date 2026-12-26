import { DurableObject } from 'cloudflare:workers';
import { createSqliteAdapter } from './sqlite-adapter.js';
import { createApi } from '../src/app.js';
import { runNodeHandler } from './node-bridge.js';
import { CLOUD_SCHEMA, provideBundledFiles } from './files.js';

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
    this.db = createSqliteAdapter(ctx.storage);
    this.api = null;
    ctx.blockConcurrencyWhile(async () => {
      const row = this.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'app_meta'").get();
      if (!row) this.db.exec(CLOUD_SCHEMA);
      this.api = createApi(this.db, { setupAllowed: false });
    });
  }

  async fetch(request) {
    const ip = request.headers.get('CF-Connecting-IP') || '0.0.0.0';
    return runNodeHandler(this.api, request, { ip });
  }
}
