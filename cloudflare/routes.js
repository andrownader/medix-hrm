import { exportDatabase, importDatabase } from '../src/portable.js';
import { SESSION_COOKIE, userFromSession } from '../src/auth.js';
import { parseCookies } from '../src/http.js';
import { run } from '../src/db.js';

function json(status, payload, headers = {}) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers },
  });
}

function keyState(request, env) {
  const expected = env.IMPORT_KEY;
  if (!expected) return 'missing';
  const given = request.headers.get('x-import-key') || '';
  if (given.length !== expected.length) return 'wrong';
  let diff = 0;
  for (let i = 0; i < expected.length; i += 1) diff |= given.charCodeAt(i) ^ expected.charCodeAt(i);
  return diff === 0 ? 'ok' : 'wrong';
}

async function readDump(request) {
  // Three 7 MB documents become about 28 MB once they are base64 in the dump.
  const limit = 50 * 1024 * 1024;
  const buffer = Buffer.from(await request.arrayBuffer());
  if (buffer.length > limit) {
    const error = new Error('body too large');
    error.status = 413;
    throw error;
  }
  return JSON.parse(buffer.toString('utf8') || 'null');
}

export async function handleCloudRoutes(request, { db, env, api, ctx }) {
  const url = new URL(request.url);
  const path = url.pathname;

  if (path === '/api/admin/import' && request.method === 'POST') {
    const state = keyState(request, env);
    if (state === 'missing') return json(404, { error: { code: 'not_found', message: 'Unknown endpoint' } });
    if (state !== 'ok') return json(403, { error: { code: 'forbidden', message: 'Wrong import key' } });
    try {
      const dump = await readDump(request);
      const result = importDatabase(db, dump);
      api.refresh();
      return json(200, result);
    } catch (error) {
      if (error.status === 413) return json(413, { error: { code: 'too_large', message: 'Body too large' } });
      if (/users already exist/.test(error.message)) {
        return json(409, { error: { code: 'conflict', message: error.message } });
      }
      return json(400, { error: { code: 'bad_request', message: error.message } });
    }
  }

  if (path === '/api/admin/recover' && request.method === 'POST') {
    const state = keyState(request, env);
    if (state === 'missing') return json(404, { error: { code: 'not_found', message: 'Unknown endpoint' } });
    if (state !== 'ok') return json(403, { error: { code: 'forbidden', message: 'Wrong import key' } });
    try {
      const body = await request.json();
      // Either the `undo` value an earlier recovery returned, or a moment in time.
      let bookmark = typeof body.bookmark === 'string' ? body.bookmark : null;
      if (!bookmark) {
        const at = new Date(body.time);
        if (Number.isNaN(at.getTime())) return json(400, { error: { code: 'bad_request', message: 'time must be a date' } });
        bookmark = await ctx.storage.getBookmarkForTime(at);
      }
      const undo = await ctx.storage.onNextSessionRestoreBookmark(bookmark);
      // The restore happens at the next start. Answer first: the undo bookmark is the way back.
      setTimeout(() => ctx.abort('restoring an earlier moment'), 1000);
      return json(200, { undo });
    } catch (error) {
      return json(400, { error: { code: 'recover_failed', message: error.message } });
    }
  }

  if (path === '/api/admin/restore') {
    return json(410, { error: { code: 'gone', message: 'Restore is not available on this install.' } });
  }

  if (path === '/api/admin/backup' && request.method === 'GET') {
    const token = parseCookies({ headers: { cookie: request.headers.get('cookie') || '' } })[SESSION_COOKIE];
    const user = userFromSession(db, token);
    if (!user) return json(401, { error: { code: 'unauthorized', message: 'Authentication required' } });
    if (user.role !== 'super_admin') {
      return json(403, { error: { code: 'forbidden', message: 'Only the super admin can download a backup' } });
    }
    const dump = exportDatabase(db);
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    run(
      db,
      `INSERT INTO audit_logs (company_id, actor_user_id, action, entity_type, entity_id, after_json, ip)
       VALUES (?, ?, 'backup.download', 'database', ?, ?, ?)`,
      [user.companyId, user.id, stamp, JSON.stringify({ tables: Object.keys(dump.tables).length }), request.headers.get('CF-Connecting-IP')],
    );
    return new Response(JSON.stringify(dump), {
      status: 200,
      headers: {
        'content-type': 'application/json; charset=utf-8',
        'content-disposition': `attachment; filename="medix-backup-${stamp}.json"`,
        'cache-control': 'no-store',
      },
    });
  }

  return null;
}
