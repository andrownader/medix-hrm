/**
 * A document survives a full backup and restore.
 *
 * The owner's backup is a single database file, so the document has to travel
 * inside it. This test uploads a dummy file, takes the backup the way the owner
 * does, throws the database away, restores the backup the way the app does, and
 * then asks for the document again: the record must be there and the bytes must
 * be the same bytes.
 *
 * Run with: node tests/document-backup.test.js
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const PORT = Number(process.env.TEST_PORT_DOCBACKUP || 4250);
const BASE = `http://127.0.0.1:${PORT}`;
const DB_FILE = process.env.TEST_DB_DOCBACKUP || path.join(ROOT, 'data', 'test-doc-backup.sqlite');
const BACKUP_FILE = path.join(ROOT, 'data', 'test-doc-backup-copy.sqlite');

let passed = 0;
let failed = 0;
function check(name, condition, detail) {
  if (condition) {
    passed += 1;
    console.log(`  \x1b[32m✓\x1b[0m ${name}`);
  } else {
    failed += 1;
    console.log(`  \x1b[31m✗\x1b[0m ${name}${detail ? ` — ${JSON.stringify(detail).slice(0, 400)}` : ''}`);
  }
}

async function waitForServer(timeoutMs = 20000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      const response = await fetch(`${BASE}/api/health`);
      if (response.ok) return true;
    } catch {
      /* not up yet */
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  return false;
}

class Client {
  constructor() {
    this.cookie = null;
  }

  async request(method, url, body, headers = {}) {
    const merged = { 'x-requested-with': 'fetch', ...headers };
    if (this.cookie) merged.cookie = this.cookie;
    if (body !== undefined) merged['content-type'] = 'application/json';
    const response = await fetch(`${BASE}${url}`, {
      method,
      headers: merged,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    for (const cookie of response.headers.getSetCookie?.() || []) {
      const pair = cookie.split(';')[0];
      if (pair.startsWith('hrm_session=')) this.cookie = pair;
    }
    return response;
  }

  async json(method, url, body) {
    const response = await this.request(method, url, body);
    const text = await response.text();
    let parsed = null;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      parsed = { raw: text };
    }
    return { status: response.status, body: parsed };
  }

  get(url) {
    return this.json('GET', url);
  }

  post(url, body = {}) {
    return this.json('POST', url, body);
  }

  login(email, password) {
    return this.post('/api/auth/login', { email, password });
  }
}

function startServer() {
  const server = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(PORT), HRM_DB: DB_FILE, HRM_DEMO: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  server.stdout.on('data', (chunk) => (log += chunk.toString()));
  server.stderr.on('data', (chunk) => (log += chunk.toString()));
  return { server, log: () => log };
}

async function stop(server) {
  server.kill();
  await new Promise((resolve) => server.once('exit', resolve));
}

async function boot() {
  const { server, log } = startServer();
  if (!(await waitForServer())) {
    console.error('Server did not start:\n', log());
    server.kill();
    process.exit(1);
  }
  return server;
}

function wipeDatabase() {
  for (const suffix of ['', '-wal', '-shm']) {
    const file = `${DB_FILE}${suffix}`;
    if (fs.existsSync(file)) fs.rmSync(file);
  }
  // The old on-disk document folder must not be what saves the day.
  const folder = path.join(ROOT, 'data', 'documents');
  if (fs.existsSync(folder)) fs.rmSync(folder, { recursive: true, force: true });
}

async function main() {
  wipeDatabase();
  if (fs.existsSync(BACKUP_FILE)) fs.rmSync(BACKUP_FILE, { force: true });

  console.log('\n\x1b[1mDocument backup and restore\x1b[0m');

  // 1. Upload a dummy document on a fresh install.
  let server = await boot();
  const dummy = Buffer.from(
    '%PDF-1.4\n% dummy document for a backup test, no real data\n1 0 obj<</Type/Catalog>>endobj\n%%EOF\n',
    'utf8',
  );
  let documentId = null;
  try {
    const owner = new Client();
    await owner.login('admin@smarthrm.local', 'Admin@12345');
    const employees = await owner.get('/api/employees?pageSize=100');
    const subject = (employees.body.items || []).find((item) => item.code === 'EMP-0002');
    const upload = await owner.post(`/api/employees/${subject.id}/documents`, {
      docType: 'contract',
      title: 'مستند تجريبي للنسخ الاحتياطي',
      filename: 'backup-dummy.pdf',
      mimeType: 'application/pdf',
      data: dummy.toString('base64'),
    });
    documentId = upload.body?.document?.id;
    check('the dummy document is uploaded', upload.status === 200 && Boolean(documentId), upload.body);

    // 2. Take the backup the way the owner does.
    const backup = await owner.request('GET', '/api/admin/backup');
    const backupBytes = Buffer.from(await backup.arrayBuffer());
    fs.writeFileSync(BACKUP_FILE, backupBytes);
    check('the backup downloads as one database file', backup.status === 200 && backupBytes.length > 0, {
      status: backup.status,
      bytes: backupBytes.length,
    });
    check('the backup is a valid database', backupBytes.subarray(0, 15).toString() === 'SQLite format 3', {
      head: backupBytes.subarray(0, 15).toString(),
    });
  } finally {
    await stop(server);
  }

  // 3. Lose the database completely: file gone, document folder gone.
  wipeDatabase();
  check('the database and its document folder are gone', !fs.existsSync(DB_FILE));

  // 4. Start clean, then restore the backup the way the app does.
  server = await boot();
  try {
    const owner = new Client();
    await owner.login('admin@smarthrm.local', 'Admin@12345');
    const beforeRestore = await owner.get('/api/employees?pageSize=100');
    const subject = (beforeRestore.body.items || []).find((item) => item.code === 'EMP-0002');
    const emptyDocuments = (await owner.get(`/api/employees/${subject.id}`)).body?.documents || [];
    check('the fresh install carries no documents', emptyDocuments.length === 0, emptyDocuments.length);

    const restored = await fetch(`${BASE}/api/admin/restore`, {
      method: 'POST',
      headers: {
        cookie: owner.cookie,
        'x-confirm-restore': 'RESTORE',
        'content-type': 'application/octet-stream',
      },
      body: fs.readFileSync(BACKUP_FILE),
    });
    check('the backup is accepted for restore', restored.status === 200, await restored.text());
  } finally {
    await stop(server);
  }

  // 5. Restart applies the staged restore, then the document must be back.
  server = await boot();
  try {
    const owner = new Client();
    await owner.login('admin@smarthrm.local', 'Admin@12345');
    const employees = await owner.get('/api/employees?pageSize=100');
    const subject = (employees.body.items || []).find((item) => item.code === 'EMP-0002');
    const record = await owner.get(`/api/employees/${subject.id}`);
    const documents = record.body?.documents || [];
    const restoredDoc = documents.find((doc) => doc.id === documentId);
    check('the document record came back', Boolean(restoredDoc), documents);
    check(
      'and it kept its title, type and size',
      restoredDoc?.title === 'مستند تجريبي للنسخ الاحتياطي' &&
        restoredDoc?.docType === 'contract' &&
        restoredDoc?.byteSize === dummy.length,
      restoredDoc,
    );

    const file = await owner.request('GET', `/api/employees/${subject.id}/documents/${documentId}/file`);
    const bytes = Buffer.from(await file.arrayBuffer());
    check(
      'the file downloads again, byte for byte',
      file.status === 200 && bytes.length === dummy.length && bytes.equals(dummy),
      { status: file.status, bytes: bytes.length },
    );
  } finally {
    await stop(server);
  }

  if (fs.existsSync(BACKUP_FILE)) fs.rmSync(BACKUP_FILE, { force: true });
  console.log(`\nResult: ${passed} passed, ${failed} failed\n`);
  process.exit(failed ? 1 : 0);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
