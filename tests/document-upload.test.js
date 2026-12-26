/**
 * Uploading an employee document.
 *
 * The access matrix (who may open a file) is tested next door; this file tests
 * the upload itself: who may write, what the server refuses and with which
 * Arabic message, what a stored document looks like on the record, that the
 * download returns the very bytes that went up, and that the bytes live in the
 * database rather than on disk, so they survive a restart and travel with a
 * backup.
 *
 * Run with: node tests/document-upload.test.js
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const PORT = Number(process.env.TEST_PORT_DOCUPLOAD || 4249);
const BASE = `http://127.0.0.1:${PORT}`;
const DB_FILE = process.env.TEST_DB_DOCUPLOAD || path.join(ROOT, 'data', 'test-doc-upload.sqlite');
const DOCS_DIR = path.join(path.dirname(DB_FILE), 'documents');
const MAX_BYTES = 10 * 1024 * 1024;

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

/** The Arabic sentence a refused request came back with. */
function errorMessage(body) {
  const error = body?.error;
  if (typeof error === 'string') return error;
  return String(error?.message || '');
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

  del(url) {
    return this.json('DELETE', url);
  }

  async login(email, password) {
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

async function main() {
  for (const suffix of ['', '-wal', '-shm']) {
    const file = `${DB_FILE}${suffix}`;
    if (fs.existsSync(file)) fs.rmSync(file);
  }
  let running = startServer();
  if (!(await waitForServer())) {
    console.error('Server did not start:\n', running.log());
    running.server.kill();
    process.exit(1);
  }

  try {
    console.log('\n\x1b[1mUploading an employee document\x1b[0m');
    const owner = new Client();
    await owner.login('admin@smarthrm.local', 'Admin@12345');
    const hr = new Client();
    await hr.login('hr@smarthrm.local', 'Hr@12345');

    const users = await owner.get('/api/users');
    const employees = await owner.get('/api/employees?pageSize=100');
    const items = employees.body.items || [];
    const subject = items.find((item) => item.code === 'EMP-0002');
    const other = items.find((item) => item.id !== subject?.id);
    check('the subject employee is in the demo data', Boolean(subject), subject?.code);

    const managerAccount = (users.body.items || []).find((item) => item.role === 'department_manager');
    const manager = new Client();
    await manager.login(managerAccount?.email, 'Manager@12345');
    const employee = new Client();
    await employee.login('employee@smarthrm.local', 'Employee@12345');

    const uploadUrl = `/api/employees/${subject.id}/documents`;
    const pdf = Buffer.from(
      '%PDF-1.4\n% a dummy document written by the upload test\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF\n',
      'utf8',
    );
    const asPayload = (extra = {}) => ({
      docType: 'contract',
      title: 'عقد العمل',
      filename: 'contract.pdf',
      mimeType: 'application/pdf',
      data: pdf.toString('base64'),
      ...extra,
    });

    /* Who may write. */
    const anonymous = await fetch(`${BASE}${uploadUrl}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-requested-with': 'fetch' },
      body: JSON.stringify(asPayload()),
    });
    await anonymous.text();
    check('without signing in the upload is refused', anonymous.status === 401, anonymous.status);

    const asEmployee = await employee.post(uploadUrl, asPayload());
    check('the employee cannot upload to his own record', asEmployee.status === 403, asEmployee.body);
    const asManager = await manager.post(uploadUrl, asPayload());
    check('a department manager cannot upload', asManager.status === 403, asManager.body);

    const missingEmployee = await owner.post('/api/employees/999999/documents', asPayload());
    check(
      'an employee that does not exist is refused with its own message',
      missingEmployee.status === 404 && errorMessage(missingEmployee.body).includes('الموظف غير موجود'),
      missingEmployee.body,
    );

    /* What the server refuses, and the Arabic it answers with. */
    const unknownType = await owner.post(uploadUrl, asPayload({ docType: 'passport' }));
    check(
      'an unknown document type is refused',
      unknownType.status === 400 && errorMessage(unknownType.body).includes('نوع المستند غير معروف'),
      unknownType.body,
    );

    const noFile = await owner.post(uploadUrl, asPayload({ data: undefined }));
    check(
      'an upload with no file is refused',
      noFile.status === 400 && errorMessage(noFile.body).includes('الملف مطلوب'),
      noFile.body,
    );

    const emptyFile = await owner.post(uploadUrl, asPayload({ data: '====' }));
    check(
      'an empty file is refused',
      emptyFile.status === 400 && errorMessage(emptyFile.body).includes('الملف فارغ'),
      emptyFile.body,
    );

    const oversized = Buffer.alloc(MAX_BYTES + 1, 0x41);
    const tooBig = await owner.post(uploadUrl, asPayload({ data: oversized.toString('base64'), filename: 'big.pdf' }));
    check(
      'a file over 10 MB is refused with the limit in the message',
      tooBig.status === 400 && errorMessage(tooBig.body).includes('10 ميجابايت'),
      tooBig.body,
    );

    /* A real upload. */
    const uploaded = await owner.post(uploadUrl, asPayload());
    const documentId = uploaded.body?.document?.id;
    check('the owner uploads a document', uploaded.status === 200 && Boolean(documentId), uploaded.body);
    const shaped = uploaded.body?.document || {};
    check(
      'the answer carries type, title, size, mime type and time',
      shaped.docType === 'contract' &&
        shaped.title === 'عقد العمل' &&
        shaped.byteSize === pdf.length &&
        shaped.mimeType === 'application/pdf' &&
        Boolean(shaped.uploadedAt),
      shaped,
    );
    check(
      'the stored name is generated and keeps only the extension',
      /^doc-[0-9a-f]{16}\.pdf$/.test(String(shaped.storedName || '')),
      shaped.storedName,
    );

    const traversal = await owner.post(
      uploadUrl,
      asPayload({ filename: '../../../etc/passwd.pdf', title: '' }),
    );
    const traversalDoc = traversal.body?.document || {};
    check(
      'a filename with path parts is reduced to its own name',
      traversal.status === 200 && !String(traversalDoc.storedName || '').includes('/'),
      traversalDoc.storedName,
    );
    check(
      'with no title given, the file name is the title',
      traversalDoc.title === 'passwd.pdf',
      traversalDoc.title,
    );

    const dataUrl = `data:application/pdf;base64,${pdf.toString('base64')}`;
    const fromDataUrl = await owner.post(
      uploadUrl,
      asPayload({ docType: 'certificate', title: 'شهادة', filename: 'cert.pdf', data: dataUrl }),
    );
    check('a data-URL payload is accepted', fromDataUrl.status === 200, fromDataUrl.body);
    const dataUrlId = fromDataUrl.body?.document?.id;
    const dataUrlBytes = Buffer.from(
      await (await owner.request('GET', `/api/employees/${subject.id}/documents/${dataUrlId}/file`)).arrayBuffer(),
    );
    check('and its bytes come back exactly as they went in', dataUrlBytes.equals(pdf), {
      expected: pdf.length,
      got: dataUrlBytes.length,
    });

    /* What the record shows. */
    const record = await owner.get(`/api/employees/${subject.id}`);
    const listed = (record.body?.documents || []).find((doc) => doc.id === documentId);
    check(
      'the record lists the new document with its type, title and size',
      Boolean(listed) && listed.docType === 'contract' && listed.title === 'عقد العمل' && listed.byteSize === pdf.length,
      listed,
    );
    check(
      'the newest document comes first on the record',
      (record.body?.documents || [])[0]?.id === traversalDoc.id || (record.body?.documents || [])[0]?.id === dataUrlId,
      (record.body?.documents || []).slice(0, 3).map((doc) => doc.id),
    );

    /* The download. */
    const download = await owner.request('GET', `/api/employees/${subject.id}/documents/${documentId}/file`);
    const bytes = Buffer.from(await download.arrayBuffer());
    check(
      'the download returns the same bytes',
      download.status === 200 && bytes.length === pdf.length && bytes.equals(pdf),
      { status: download.status, length: bytes.length },
    );
    check(
      'the download keeps the mime type that was uploaded',
      String(download.headers.get('content-type') || '').startsWith('application/pdf'),
      download.headers.get('content-type'),
    );
    const disposition = String(download.headers.get('content-disposition') || '');
    check(
      'the download carries the Arabic title as its file name',
      disposition.includes(encodeURIComponent('عقد العمل')) && disposition.includes('filename*=UTF-8'),
      disposition,
    );

    /* HR, not only the owner, may upload. */
    const byHr = await hr.post(uploadUrl, asPayload({ docType: 'insurance', title: 'تأمين', filename: 'ins.pdf' }));
    check('HR may upload too', byHr.status === 200, byHr.body);

    /* The bytes live in the database, not on disk. */
    const onDisk = fs.existsSync(path.join(DOCS_DIR, String(shaped.storedName)));
    check(
      'no file is written to the documents folder for a new upload',
      !onDisk,
      { dir: DOCS_DIR, storedName: shaped.storedName },
    );

    /* A document of one employee is not reachable through another employee. */
    const crossEmployee = await owner.request(
      'GET',
      `/api/employees/${other.id}/documents/${documentId}/file`,
    );
    await crossEmployee.arrayBuffer();
    check('a document is not reachable through another employee', crossEmployee.status === 404, crossEmployee.status);

    /* Restart: the bytes come back from the database. */
    running.server.kill();
    await new Promise((resolve) => running.server.once('exit', resolve));
    running = startServer();
    const restarted = await waitForServer();
    check('the server starts again on the same database', restarted);
    const afterRestart = new Client();
    await afterRestart.login('admin@smarthrm.local', 'Admin@12345');
    const again = await afterRestart.request('GET', `/api/employees/${subject.id}/documents/${documentId}/file`);
    const againBytes = Buffer.from(await again.arrayBuffer());
    check(
      'after a restart the document still downloads, byte for byte',
      again.status === 200 && againBytes.equals(pdf),
      { status: again.status, length: againBytes.length },
    );

    /* Deleting takes the row and the download with it. */
    const removed = await afterRestart.del(`/api/employees/${subject.id}/documents/${documentId}`);
    check('the document is deleted', removed.status === 200 && removed.body?.deleted === true, removed.body);
    const afterDelete = await afterRestart.get(`/api/employees/${subject.id}`);
    check(
      'and it is gone from the record',
      !(afterDelete.body?.documents || []).some((doc) => doc.id === documentId),
      (afterDelete.body?.documents || []).map((doc) => doc.id),
    );
    const gone = await afterRestart.request('GET', `/api/employees/${subject.id}/documents/${documentId}/file`);
    await gone.arrayBuffer();
    check('and its file no longer opens', gone.status === 404, gone.status);
    const deleteTwice = await afterRestart.del(`/api/employees/${subject.id}/documents/${documentId}`);
    check('deleting it a second time is refused', deleteTwice.status === 404, deleteTwice.status);

    /* Every upload and delete is in the audit log. */
    const audit = await afterRestart.get('/api/audit?limit=200');
    const actions = (audit.body?.items || []).map((row) => `${row.action}:${row.entity_id}`);
    check(
      'the upload is recorded in the audit log',
      actions.filter((entry) => entry === `employee.document.upload:${subject.id}`).length >= 3,
      actions.filter((entry) => entry.startsWith('employee.document')),
    );
    check(
      'and so is the delete',
      actions.includes(`employee.document.delete:${subject.id}`),
      actions.filter((entry) => entry.startsWith('employee.document')),
    );
  } finally {
    running.server.kill();
    await new Promise((resolve) => running.server.once('exit', resolve));
  }

  console.log(`\nResult: ${passed} passed, ${failed} failed\n`);
  process.exit(failed ? 1 : 0);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
