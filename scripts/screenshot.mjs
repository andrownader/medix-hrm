/**
 * Dev utility: drives headless Chrome over CDP to screenshot the app as each role.
 * Usage: node scripts/screenshot.mjs [port]
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const PORT = Number(process.argv[2] || 4100);
const BASE = `http://localhost:${PORT}`;
const OUT = process.env.OUT_DIR || '/downloads/shots';

const CHROME =
  process.env.CHROME_PATH ||
  ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'].find((p) => fs.existsSync(p));

fs.mkdirSync(OUT, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitFor(url, timeout = 20000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    try {
      const res = await fetch(url);
      if (res.ok) return true;
    } catch {
      /* retry */
    }
    await sleep(200);
  }
  throw new Error(`timed out waiting for ${url}`);
}

async function login(email, password) {
  const res = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  const cookies = res.headers.getSetCookie();
  const raw = cookies.find((c) => c.startsWith('hrm_session='));
  if (!raw) throw new Error(`login failed for ${email}: ${res.status} ${await res.text()}`);
  return raw.split(';')[0].split('=')[1];
}

class Cdp {
  constructor(ws) {
    this.ws = ws;
    this.id = 0;
    this.pending = new Map();
    this.events = [];
    ws.addEventListener('message', (event) => {
      const msg = JSON.parse(event.data);
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(JSON.stringify(msg.error)));
        else resolve(msg.result);
      } else if (msg.method) {
        this.events.push(msg);
      }
    });
  }

  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
      setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          reject(new Error(`CDP timeout: ${method}`));
        }
      }, 20000);
    });
  }
}

async function connect() {
  const list = await (await fetch('http://127.0.0.1:9222/json/list')).json();
  const page = list.find((t) => t.type === 'page');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve);
    ws.addEventListener('error', reject);
  });
  const cdp = new Cdp(ws);
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  await cdp.send('Network.enable');
  await cdp.send('Log.enable');
  return cdp;
}

async function shot(cdp, name, { width = 1440, height = 900, wait = 1400, fullPage = false } = {}) {
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width,
    height,
    deviceScaleFactor: 1,
    mobile: width < 700,
  });
  await sleep(wait);
  const { data } = await cdp.send('Page.captureScreenshot', {
    format: 'png',
    captureBeyondViewport: fullPage,
  });
  const file = path.join(OUT, `${name}.png`);
  fs.writeFileSync(file, Buffer.from(data, 'base64'));
  console.log(`  saved ${file}`);
}

async function main() {
  const dbFile = process.env.HRM_DB || path.join(ROOT, 'data', 'shots.sqlite');
  for (const suffix of ['', '-wal', '-shm']) {
    if (fs.existsSync(dbFile + suffix)) fs.rmSync(dbFile + suffix);
  }

  const server = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(PORT), HRM_DB: dbFile },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let serverLog = '';
  server.stdout.on('data', (c) => (serverLog += c));
  server.stderr.on('data', (c) => (serverLog += c));

  const chrome = spawn(
    CHROME,
    [
      '--headless=new',
      '--remote-debugging-port=9222',
      '--no-sandbox',
      '--disable-gpu',
      '--disable-dev-shm-usage',
      '--hide-scrollbars',
      '--force-device-scale-factor=1',
      '--user-data-dir=/tmp/chrome-hrm-shots',
      '--window-size=1440,900',
      'about:blank',
    ],
    { stdio: ['ignore', 'pipe', 'pipe'] },
  );

  try {
    await waitFor(`${BASE}/api/health`);
    await waitFor('http://127.0.0.1:9222/json/version');
    const cdp = await connect();
    const errors = [];
    const origSend = cdp.send.bind(cdp);
    cdp.send = origSend;

    // Collect console errors while we drive the app.
    cdp.ws.addEventListener('message', (event) => {
      const msg = JSON.parse(event.data);
      if (msg.method === 'Runtime.exceptionThrown') {
        errors.push(msg.params.exceptionDetails?.exception?.description || 'exception');
      }
      if (msg.method === 'Log.entryAdded' && msg.params.entry.level === 'error') {
        errors.push(msg.params.entry.text);
      }
    });

    const setSession = async (token) => {
      await cdp.send('Network.deleteCookies', { name: 'hrm_session', url: `${BASE}/` });
      const result = await cdp.send('Network.setCookie', {
        name: 'hrm_session',
        value: token,
        url: `${BASE}/`,
        path: '/',
        httpOnly: true,
        sameSite: 'Lax',
      });
      if (!result.success) console.log('  ! cookie rejected', JSON.stringify(result));
    };

    let navCount = 0;
    const go = async (hash) => {
      // Unique query string forces a full document load: the SPA boots once per
      // page load, so hash-only navigation would leave a stale (logged-out) shell.
      navCount += 1;
      await cdp.send('Page.navigate', { url: `${BASE}/?n=${navCount}${hash}` });
      await sleep(1200);
      const probe = await cdp.send('Runtime.evaluate', {
        expression: 'document.querySelectorAll(".stat, .card").length',
        returnByValue: true,
      });
      if (!probe.result.value) console.log(`  ! ${hash} rendered no cards`);
    };

    console.log('login screen');
    await setSession('invalid');
    await go('');
    await shot(cdp, '01-login', { wait: 800 });

    const employeeToken = await login('employee@smarthrm.local', 'Employee@12345');
    const managerToken = await login('manager@smarthrm.local', 'Manager@12345');
    const hrToken = await login('hr@smarthrm.local', 'Hr@12345');
    const adminToken = await login('admin@smarthrm.local', 'Admin@12345');

    console.log('employee');
    await setSession(employeeToken);
    await go('#/dashboard');
    await shot(cdp, '02-employee-dashboard');
    await go('#/attendance/me');
    await shot(cdp, '03-employee-attendance');
    await go('#/leaves');
    await shot(cdp, '04-employee-leaves');

    console.log('manager');
    await setSession(managerToken);
    await go('#/dashboard');
    await shot(cdp, '05-manager-dashboard');
    await go('#/approvals');
    await shot(cdp, '06-manager-approvals');
    const inbox = await (await fetch(`${BASE}/api/approvals/inbox`, { headers: { cookie: `hrm_session=${managerToken}` } })).json();
    if (inbox.items?.length) {
      await go(`#/approvals/${inbox.items[0].id}`);
      await shot(cdp, '07-approval-detail');
    }
    await go('#/employees');
    await shot(cdp, '08-manager-employees');
    await go('#/reports');
    await shot(cdp, '09-manager-reports');

    console.log('hr');
    await setSession(hrToken);
    await go('#/attendance');
    await shot(cdp, '10-hr-attendance-records');
    await go('#/employees/2');
    await shot(cdp, '11-employee-profile');

    console.log('admin');
    await setSession(adminToken);
    await go('#/dashboard');
    await shot(cdp, '12-admin-dashboard');
    await go('#/settings');
    await shot(cdp, '13-admin-settings');

    console.log('dark mode + english + mobile');
    await cdp.send('Runtime.evaluate', {
      expression: "localStorage.setItem('hrm.theme','dark'); localStorage.setItem('hrm.lang','ar');",
    });
    await go('#/dashboard');
    await shot(cdp, '14-dark-dashboard');

    await cdp.send('Runtime.evaluate', { expression: "localStorage.setItem('hrm.lang','en');" });
    await go('#/dashboard');
    await shot(cdp, '15-english-dashboard');
    await shot(cdp, '16-mobile-dashboard', { width: 390, height: 844 });

    await cdp.send('Runtime.evaluate', {
      expression: "localStorage.setItem('hrm.lang','ar'); localStorage.setItem('hrm.theme','light');",
    });
    await setSession(employeeToken);
    await go('#/attendance/me');
    await shot(cdp, '17-mobile-attendance', { width: 390, height: 844 });

    if (errors.length) {
      console.log('\nBrowser errors:');
      for (const error of [...new Set(errors)]) console.log(' -', error.split('\n')[0]);
    } else {
      console.log('\nNo browser console errors.');
    }
  } catch (error) {
    console.error('Screenshot run failed:', error.message);
    console.error(serverLog.slice(-2000));
  } finally {
    chrome.kill('SIGKILL');
    server.kill('SIGTERM');
    await sleep(300);
  }
}

main();
