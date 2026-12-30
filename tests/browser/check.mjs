/**
 * Opens every page as each of the six roles, on a phone and on a computer, over
 * made-up data, and fails on a script error, a server error, a broken screen or
 * anything that hangs off a phone's edge. Then it signs in, saves and approves
 * the way a person does.
 *
 *   node tests/browser/check.mjs            the code in this folder
 *   BASE=https://... node tests/browser/check.mjs   a copy that is already running
 *   BROWSER=chrome                          use the installed Chrome
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { DEMO_ACCOUNTS } from '../../src/seed.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const PORT = 4399;
const base = process.env.BASE || `http://127.0.0.1:${PORT}`;
const password = Object.fromEntries(DEMO_ACCOUNTS.map((account) => [account.email, account.password]));
const staff = password['employee@smarthrm.local'];
const ROLES = {
  owner: ['admin@smarthrm.local', password['admin@smarthrm.local']],
  hr: ['hr@smarthrm.local', password['hr@smarthrm.local']],
  finance: ['fin@smarthrm.local', staff],
  accounts: ['acc@smarthrm.local', staff],
  manager: ['manager@smarthrm.local', password['manager@smarthrm.local']],
  employee: ['employee@smarthrm.local', staff],
};
const PAGES = `dashboard approvals leaves permits loans deductions attendance attendance/missing attendance/me
  employees employees/2 employees/2/edit employees/new employees/import departments shifts announcements
  payroll payroll/readiness bulk-incentives advances payslips my-payslips reports settings accounts permissions
  approval-chains audit profile notifications`.split(/\s+/);

const failures = [];
const fail = (where, what) => failures.push(`${where}: ${what}`);

/** Runs in the page: what sits past the edge with no way to scroll to it. */
function offTheEdge() {
  const width = window.innerWidth;
  const lost = [];
  for (const el of document.querySelectorAll('#view input, #view select, #view button, #view td, #view h1, #view h3, .topbar button, .bottom-bar button')) {
    const box = el.getBoundingClientRect();
    if (!box.width || getComputedStyle(el).visibility === 'hidden') continue;
    if (box.left >= -1 && box.right <= width + 1) continue;
    let parent = el.parentElement;
    let scrolls = false;
    while (parent && parent !== document.body) {
      if (/auto|scroll/.test(getComputedStyle(parent).overflowX) && parent.scrollWidth > parent.clientWidth + 1) scrolls = true;
      parent = parent.parentElement;
    }
    if (!scrolls) lost.push(el.textContent.trim().slice(0, 24) || el.tagName);
  }
  return lost;
}

async function signIn(context, role) {
  const page = await context.newPage();
  await page.goto(base, { waitUntil: 'networkidle' });
  await page.click('.login-modes button:nth-child(2)');
  await page.fill('input[name=email]', ROLES[role][0]);
  await page.fill('input[name=password]', ROLES[role][1]);
  await page.click('.login-card button[type=submit]');
  await page.waitForSelector('.topbar', { timeout: 20000 });
  return page;
}

async function walk(browser, role, phone) {
  const where = `${role} ${phone ? 'phone' : 'computer'}`;
  const context = await browser.newContext(
    phone ? { viewport: { width: 375, height: 812 }, isMobile: true, hasTouch: true } : { viewport: { width: 1366, height: 860 } },
  );
  const page = await signIn(context, role);
  let at = '';
  page.on('pageerror', (error) => fail(`${where} ${at}`, `script error: ${error.message}`));
  page.on('response', (answer) => answer.status() >= 500 && fail(`${where} ${at}`, `server error ${answer.status()} ${new URL(answer.url()).pathname}`));
  for (const name of PAGES) {
    at = name;
    await page.evaluate((hash) => { location.hash = hash; }, `#/${name}`);
    await page.waitForLoadState('networkidle');
    await page.waitForFunction(() => !document.querySelector('#view .skeleton, #view.refreshing'), null, { timeout: 15000 }).catch(() => fail(`${where} ${name}`, 'never finished loading'));
    const text = await page.locator('#view').innerText();
    if (/الشاشة دي حصل فيها خطأ|This screen/.test(text)) fail(`${where} ${name}`, 'the screen broke');
    if (text.trim().length < 3) fail(`${where} ${name}`, 'the screen is empty');
    if (phone) {
      const lost = await page.evaluate(offTheEdge);
      if (lost.length) fail(`${where} ${name}`, `off the edge: ${lost.slice(0, 3).join(' | ')}`);
    }
  }
  await context.close();
}

async function actions(browser) {
  const check = (name, ok) => ok || fail('actions', name);
  const context = await browser.newContext({ viewport: { width: 1366, height: 860 } });
  const page = await signIn(context, 'owner');
  check('the owner has seven places', (await page.locator('.nav-item').count()) === 7);
  await page.evaluate(() => { location.hash = '#/bulk-incentives'; });
  await page.waitForSelector('td .btn');
  const month = String(new Date().getMonth() === 0 ? 2 : 1);
  await page.locator('#view select').first().selectOption(month);
  await page.waitForLoadState('networkidle');
  await page.waitForTimeout(300);
  const [saved] = await Promise.all([
    page.waitForRequest((request) => request.method() === 'PATCH'),
    page.locator('td .btn').first().click(),
  ]);
  check('a bonus is saved to the month picked', String(saved.postDataJSON().month) === month);
  await page.waitForSelector('.toast');
  await page.click('.topbar .lang-toggle button[lang=en]');
  await page.waitForFunction(() => document.documentElement.dir === 'ltr');
  await page.click('.topbar .theme-btn');
  check('the dark theme turns on', (await page.evaluate(() => document.documentElement.dataset.theme)) === 'dark');
  await page.click('#bell');
  await page.waitForSelector('.dropdown .notif .t');
  check('the bell shows titles', (await page.locator('.dropdown .notif .t').allInnerTexts()).every((text) => text.trim()));

  await page.evaluate(() => { location.hash = '#/settings'; });
  await page.waitForSelector('input[name=branch_name_ar]');
  const name = `فرع ${Date.now()}`;
  await page.fill('input[name=branch_name_ar]', name);
  await page.fill('input[name=branch_lat]', '30.0982732');
  await page.fill('input[name=branch_lng]', '31.3398222');
  const card = page.locator('.card:has(input[name=branch_lat])');
  await card.locator('.btn.primary').click();
  await card.locator('.bar-row', { hasText: name }).waitFor({ timeout: 15000 });
  check('a new branch is offered to the door screens at once', (await page.locator('option', { hasText: name }).count()) > 0);
  check('the menu carries the lab logo', await page.evaluate(() => document.querySelector('.sidebar-lab')?.naturalWidth > 0));

  // On paper a long name wraps; it never runs over the column beside it.
  await page.evaluate(() => { location.hash = '#/reports'; });
  await page.waitForSelector('.report-sheet td');
  await page.emulateMedia({ media: 'print' });
  await page.setViewportSize({ width: 1047, height: 718 });
  const spilled = await page.evaluate(() => {
    const rows = [...document.querySelectorAll('.report-sheet tbody tr')].slice(0, 20);
    for (const row of rows) row.cells[2].textContent = 'عبدالرحمن محمد عبداللطيف إبراهيم الدسوقي عبدالمنعم';
    return rows.flatMap((row) => [...row.cells]).filter((cell) => {
      const range = document.createRange();
      range.selectNodeContents(cell);
      const text = range.getBoundingClientRect();
      const box = cell.getBoundingClientRect();
      return text.width && (text.left < box.left - 1.5 || text.right > box.right + 1.5);
    }).length;
  });
  check('nothing overlaps on the printed attendance report', spilled === 0);
  await context.close();

  // The staff side of the sign-in page, with a name and a password.
  const door = await browser.newContext({ viewport: { width: 375, height: 812 } });
  const phone = await door.newPage();
  await phone.goto(base, { waitUntil: 'networkidle' });
  await phone.fill('input[name=employee_code]', ROLES.employee[0]);
  await phone.fill('input[name=pin]', ROLES.employee[1]);
  await phone.click('.login-card button[type=submit]');
  check('an employee signs in from the staff side', await phone.waitForSelector('.topbar', { timeout: 20000 }).then(() => true, () => false));
  await door.close();
}

let server = null;
let folder = null;
if (!process.env.BASE) {
  folder = fs.mkdtempSync(path.join(os.tmpdir(), 'medix-browser-'));
  server = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env: { ...process.env, HRM_DEMO: '1', HRM_DB: path.join(folder, 'demo.sqlite'), PORT: String(PORT), HOST: '127.0.0.1' },
    stdio: 'ignore',
  });
  for (let i = 0; i < 80; i += 1) {
    if (await fetch(`${base}/api/health`).then((r) => r.ok).catch(() => false)) break;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
}

const browser = await chromium.launch(process.env.BROWSER ? { channel: process.env.BROWSER } : {});
try {
  // Three at a time: enough to be quick, few enough to stay reliable.
  const jobs = Object.keys(ROLES).flatMap((role) => [() => walk(browser, role, true), () => walk(browser, role, false)]);
  jobs.push(() => actions(browser));
  await Promise.all(
    Array.from({ length: Number(process.env.AT_ONCE || 3) }, async () => {
      while (jobs.length) await jobs.shift()().catch((error) => fail('check', error.message.split('\n')[0]));
    }),
  );
} finally {
  await browser.close();
  if (server) {
    server.kill();
    await new Promise((resolve) => server.once('exit', resolve));
    fs.rmSync(folder, { recursive: true, force: true });
  }
}

if (failures.length) {
  console.error(failures.join('\n'));
  console.error(`\n${failures.length} problems`);
  process.exit(1);
}
console.log(`Six roles, ${PAGES.length} pages, phone and computer: no errors, nothing cut off.`);
