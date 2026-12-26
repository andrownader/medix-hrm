/**
 * Who can download an employee's documents.
 *
 * Run against the real role and page combinations with dummy files only: an
 * employee's own record, a manager of his own department, a manager of another
 * department, HR, the accounts side, and the owner. The report prints what each
 * of them actually got, not what was intended.
 *
 * Run with: node tests/document-access.test.js
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const PORT = Number(process.env.TEST_PORT_DOCACCESS || 4248);
const BASE = `http://127.0.0.1:${PORT}`;
const DB_FILE = process.env.TEST_DB_DOCACCESS || path.join(ROOT, 'data', 'test-doc-access.sqlite');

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
  const { server, log } = startServer();
  if (!(await waitForServer())) {
    console.error('Server did not start:\n', log());
    server.kill();
    process.exit(1);
  }

  const rows = [];
  try {
    console.log('\n\x1b[1mDocument access matrix\x1b[0m');
    const owner = new Client();
    await owner.login('admin@smarthrm.local', 'Admin@12345');

    const users = await owner.get('/api/users');
    const employees = await owner.get('/api/employees?pageSize=100');
    const subject = (employees.body.items || []).find((item) => item.code === 'EMP-0002');
    check('the subject employee is in the demo data', Boolean(subject), subject?.code);

    const accountByEmail = (email) => (users.body.items || []).find((item) => item.email === email);
    const employeeById = (id) => (employees.body.items || []).find((item) => item.id === id);

    // A manager inside the subject's department, and one outside it.
    const managerAccounts = (users.body.items || []).filter((item) => item.role === 'department_manager');
    const managerInside = managerAccounts.find(
      (item) => employeeById(item.employeeId)?.departmentId === subject.departmentId,
    );
    const managerOutside = managerAccounts.find(
      (item) => employeeById(item.employeeId)?.departmentId !== subject.departmentId,
    );
    check('there is a manager inside his department', Boolean(managerInside), managerInside?.email);
    check('there is a manager outside his department', Boolean(managerOutside), managerOutside?.email);

    // A dummy document: a tiny PDF that says nothing and belongs to nobody.
    const dummy = Buffer.from('%PDF-1.4\n% dummy document for an access test\n%%EOF\n', 'utf8');
    const upload = await owner.post(`/api/employees/${subject.id}/documents`, {
      docType: 'other',
      title: 'مستند تجريبي',
      filename: 'dummy.pdf',
      mimeType: 'application/pdf',
      data: dummy.toString('base64'),
    });
    check('the owner uploads a dummy document', upload.status === 200, upload.body);
    const documentId = upload.body?.document?.id;

    // The demo data has no accountant login, so the test makes one: the accounts
    // side is a real role, not a stand-in.
    const created = await owner.post('/api/users', {
      username: 'accounts.test',
      role: 'accountant',
    });
    const accountantPassword = created.body?.password;
    check('an accountant account is created for the matrix', Boolean(accountantPassword), created.body?.user?.role);

    const actors = [
      ['الموظف نفسه', 'employee@smarthrm.local', 'Employee@12345'],
      ['مدير قسمه', managerInside?.email, 'Manager@12345'],
      ['مدير قسم تاني', managerOutside?.email, 'Manager@12345'],
      ['الموارد البشرية', 'hr@smarthrm.local', 'Hr@12345'],
      ['الحسابات', 'accounts.test', accountantPassword],
      ['مدير النظام', 'admin@smarthrm.local', 'Admin@12345'],
    ];

    for (const [label, email, password] of actors) {
      if (!email) continue;
      const client = new Client();
      const signIn = await client.login(email, password);
      const record = await client.get(`/api/employees/${subject.id}`);
      const download = await client.request('GET', `/api/employees/${subject.id}/documents/${documentId}/file`);
      const bytes = Buffer.from(await download.arrayBuffer());
      const identical = download.status === 200 && bytes.length === dummy.length && bytes.equals(dummy);
      rows.push({
        actor: label,
        login: email,
        signIn: signIn.status,
        record: record.status,
        download: download.status,
        identical,
      });
      check(
        `${label} — record ${record.status}, document ${download.status}${download.status === 200 ? (identical ? ' (same bytes)' : ' (different bytes!)') : ''}`,
        signIn.status === 200,
        { record: record.status, download: download.status },
      );
    }

    // The employee's own record must be reachable; a document he can open must be
    // his own file, byte for byte.
    const self = rows.find((row) => row.login === 'employee@smarthrm.local');
    check('the employee opens his own record', self.record === 200, self);
    check('and the file he gets is the file that was uploaded', self.download === 200 && self.identical, self);

    // Today the accounts role cannot open an employee record at all, so the
    // document behind it is closed to it as well. That is the behaviour found,
    // not a rule this test introduced.
    const accountant = rows.find((row) => row.actor === 'الحسابات');
    check(
      'the accounts side cannot open the record, so the document is closed too',
      accountant.record === 403 && accountant.download === 403,
      accountant,
    );

    // The owner's rule on the two personal kinds: national ID scans and medical
    // reports are for HR, the owner and the employee himself; contracts and the
    // rest stay as they were.
    const restrictedDummy = Buffer.from('%PDF-1.4\n% restricted dummy\n%%EOF\n', 'utf8');
    const uploadOf = async (docType, title) => {
      const created = await owner.post(`/api/employees/${subject.id}/documents`, {
        docType,
        title,
        filename: `${docType}.pdf`,
        mimeType: 'application/pdf',
        data: restrictedDummy.toString('base64'),
      });
      return created.body?.document?.id;
    };
    const nationalId = await uploadOf('national_id', 'بطاقة الرقم القومي');
    const medical = await uploadOf('medical', 'تقرير طبي');
    const contract = await uploadOf('contract', 'عقد العمل');
    check('the three typed documents are uploaded', Boolean(nationalId && medical && contract));

    const signInAs = async (email, password) => {
      const client = new Client();
      await client.login(email, password);
      return client;
    };
    const managerClient = await signInAs(managerInside?.email, 'Manager@12345');
    const hrClient = await signInAs('hr@smarthrm.local', 'Hr@12345');
    const selfClient = await signInAs('employee@smarthrm.local', 'Employee@12345');

    const downloadStatus = async (client, documentId) => {
      const response = await client.request('GET', `/api/employees/${subject.id}/documents/${documentId}/file`);
      await response.arrayBuffer();
      return response.status;
    };

    const matrix = [];
    for (const [who, client] of [
      ['الموظف نفسه', selfClient],
      ['مدير قسمه', managerClient],
      ['الموارد البشرية', hrClient],
      ['مدير النظام', owner],
    ]) {
      const line = {
        who,
        contract: await downloadStatus(client, contract),
        national_id: await downloadStatus(client, nationalId),
        medical: await downloadStatus(client, medical),
      };
      matrix.push(line);
    }

    const lineOf = (who) => matrix.find((item) => item.who === who);
    check('the employee opens his own contract, ID and medical report', Object.entries(lineOf('الموظف نفسه')).slice(1).every(([, status]) => status === 200), lineOf('الموظف نفسه'));
    check(
      'his manager opens the contract but is refused the ID and the medical report',
      lineOf('مدير قسمه').contract === 200 && lineOf('مدير قسمه').national_id === 403 && lineOf('مدير قسمه').medical === 403,
      lineOf('مدير قسمه'),
    );
    check(
      'HR opens all three',
      lineOf('الموارد البشرية').contract === 200 && lineOf('الموارد البشرية').national_id === 200 && lineOf('الموارد البشرية').medical === 200,
      lineOf('الموارد البشرية'),
    );
    check(
      'the owner opens all three',
      lineOf('مدير النظام').contract === 200 && lineOf('مدير النظام').national_id === 200 && lineOf('مدير النظام').medical === 200,
      lineOf('مدير النظام'),
    );

    const managerRecord = await managerClient.get(`/api/employees/${subject.id}`);
    const managerTypes = (managerRecord.body?.documents || []).map((doc) => doc.docType);
    check(
      'the manager does not even see the two restricted rows on the record',
      !managerTypes.includes('national_id') && !managerTypes.includes('medical') && managerTypes.includes('contract'),
      managerTypes,
    );
    const hrRecord = await hrClient.get(`/api/employees/${subject.id}`);
    const hrTypes = (hrRecord.body?.documents || []).map((doc) => doc.docType);
    check(
      'HR sees every row',
      hrTypes.includes('national_id') && hrTypes.includes('medical') && hrTypes.includes('contract'),
      hrTypes,
    );

    console.log('\n\x1b[1mRestricted types\x1b[0m');
    console.log('  who                 contract  national_id  medical');
    for (const line of matrix) {
      console.log(`  ${line.who.padEnd(18)}  ${String(line.contract).padEnd(8)}  ${String(line.national_id).padEnd(11)}  ${line.medical}`);
    }

    const stranger = rows.find((row) => row.actor === 'مدير قسم تاني');
    if (stranger) {
      check(
        'a manager of another department is refused the record and the document',
        stranger.record === 403 && stranger.download === 403,
        stranger,
      );
    }
  } finally {
    server.kill();
    await new Promise((resolve) => server.once('exit', resolve));
  }

  console.log('\n\x1b[1mActual results\x1b[0m');
  for (const row of rows) {
    console.log(
      `  ${row.actor.padEnd(18)} ${String(row.login).padEnd(34)} record ${row.record}  document ${row.download}${row.identical ? '  same bytes' : ''}`,
    );
  }
  console.log(`\nResult: ${passed} passed, ${failed} failed\n`);
  process.exit(failed ? 1 : 0);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
