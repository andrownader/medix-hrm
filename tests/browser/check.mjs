/**
 * Opens every page as each of the eight roles, on a phone and on a computer, over
 * the made-up lab, and fails on a script error, a server error, a broken screen or
 * anything that hangs off a phone's edge. Then it signs in, saves and approves
 * the way a person does, and takes a new employee from HR to finance to a position.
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
import { DEMO_LOGINS, DEMO_LOGINS as DEMO_ACCOUNTS } from '../../src/demo.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const PORT = 4399;
const base = process.env.BASE || `http://127.0.0.1:${PORT}`;
const login = (name) => {
  const row = DEMO_LOGINS.find((item) => item.username === name);
  return [row.email, row.password];
};
const ROLES = {
  owner: login('owner'),
  system: login('admin'),
  administrative: login('admin.manager'),
  hr: login('hr'),
  finance: login('fin'),
  accounts: login('acc'),
  manager: login('chem.a'),
  employee: login('employee'),
};
const PAGES = `dashboard approvals leaves permits loans deductions attendance attendance/missing attendance/me
  employees employees/17 employees/17/pay employees/17/edit employees/new employees/import departments shifts announcements
  payroll payroll/readiness bulk-incentives advances payslips my-payslips reports settings accounts permissions
  approval-chains audit pay-rules leave-rules profile notifications`.split(/\s+/);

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
  await page.fill('input[name=employee_code]', ROLES[role][0]);
  await page.fill('input[name=pin]', ROLES[role][1]);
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
    const stray = /\b(null|undefined|NaN)\b|\[object \w+\]/.exec(text);
    if (stray) fail(`${where} ${name}`, `the screen says "${stray[0]}"`);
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
  const page = await signIn(context, 'system');
  check('the system manager has seven places', (await page.locator('.nav-item').count()) === 7);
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

  // HR hands a colleague a new PIN and a new password, for the sign-in page below.
  const colleague = DEMO_ACCOUNTS.find((account) => account.email === 'colleague@smarthrm.local');
  const ask = (method, url, body) => page.evaluate(async ([how, where, what]) => {
    const answer = await fetch(where, { method: how, headers: { 'x-requested-with': 'fetch', 'content-type': 'application/json' }, body: what && JSON.stringify(what) });
    return answer.json();
  }, [method, url, body]);
  const colleagueId = (await ask('GET', `/api/employees?search=${colleague.employeeCode}`)).items[0].id;
  const accountId = (await ask('GET', '/api/users')).items.find((user) => user.email === colleague.email).id;

  // The sign-in page: one form for everybody.
  const door = await browser.newContext({ viewport: { width: 375, height: 812 } });
  const phone = await door.newPage();
  await phone.goto(base, { waitUntil: 'networkidle' });
  const nameBox = phone.locator('input[name=employee_code]');
  const secretBox = phone.locator('input[name=pin]');
  check('the sign-in page has one form with two boxes, and no sides to pick', (await phone.locator('.login-card input').count()) === 2 && (await phone.locator('.login-card [aria-pressed]').count()) === 0);
  await phone.click('.login-tools .icon-btn');
  await phone.click('.login-forgot');
  check('the forgotten password hint opens', await phone.locator('.login-forgot-hint').isVisible());
  const manager = DEMO_ACCOUNTS.find((account) => account.role === 'department_manager');
  await nameBox.fill(manager.employeeCode);
  await secretBox.fill(manager.password);
  await phone.click('.login-card button[type=submit]');
  const refusal = phone.locator('.login-card .error-text');
  await refusal.waitFor({ timeout: 20000 });
  check("a manager's code with a password is refused, and the page suggests the username", (await refusal.innerText()).includes('اسم الدخول'));
  await phone.click('.login-tools .lang-toggle button:nth-child(2)');
  await phone.waitForFunction(() => document.documentElement.dir === 'ltr');
  check('what was typed survives a language switch', (await nameBox.inputValue()) === manager.employeeCode && (await secretBox.inputValue()) === manager.password);
  check('and so do the error, in the new language, and the theme', /username/i.test(await refusal.innerText()) && (await phone.evaluate(() => document.documentElement.dataset.theme)) === 'dark');
  await nameBox.fill('');
  await secretBox.fill('');
  await phone.locator('.demo-chip', { hasText: manager.email }).click();
  check('a demo account fills both boxes', (await nameBox.inputValue()) === manager.email && (await secretBox.inputValue()) === manager.password);
  check('and leaves the cursor in the first', await nameBox.evaluate((el) => el === document.activeElement));
  const employee = DEMO_ACCOUNTS.find((account) => account.role === 'employee');
  await nameBox.fill(employee.employeeCode);
  await secretBox.fill(employee.password);
  await phone.click('.login-card button[type=submit]');
  check('an employee signs in with the code', await phone.waitForSelector('.topbar', { timeout: 20000 }).then(() => true, () => false));
  await door.close();

  // Details HR has just handed out lead to choosing one's own, then into the app.
  const firstTime = async (secret, fields) => {
    const visit = await browser.newContext({ viewport: { width: 375, height: 812 } });
    const first = await visit.newPage();
    await first.goto(base, { waitUntil: 'networkidle' });
    await first.fill('input[name=employee_code]', colleague.employeeCode);
    await first.fill('input[name=pin]', secret);
    await first.click('.login-card button[type=submit]');
    for (const [field, value] of Object.entries(fields)) await first.fill(`input[name=${field}]`, value, { timeout: 20000 });
    await first.click('.login-card button[type=submit]');
    const inside = await first.waitForSelector('.topbar', { timeout: 20000 }).then(() => true, () => false);
    await visit.close();
    return inside;
  };
  await ask('POST', `/api/employees/${colleagueId}/account/pin`, { pin: '482915' });
  check('a new PIN is changed at the first sign-in', await firstTime('482915', { current_pin: '482915', new_pin: '739158', confirm_pin: '739158' }));
  const temporary = (await ask('POST', `/api/users/${accountId}/reset-password`)).password;
  check('and so is a temporary password', await firstTime(temporary, { current_password: temporary, new_password: 'Own@Door2468', confirm_password: 'Own@Door2468' }));
  await context.close();
}

/** A new employee: HR adds him, finance writes his pay, the owner makes him a manager. */
async function newEmployee(browser) {
  const check = (name, ok) => ok || fail('new employee', name);
  const open = async (role) => {
    const context = await browser.newContext({ viewport: { width: 1366, height: 860 } });
    const page = await signIn(context, role);
    page.on('pageerror', (error) => fail(`new employee ${role}`, error.message));
    return page;
  };
  const go = async (page, hash) => {
    await page.evaluate((to) => { location.hash = to; }, hash);
    await page.waitForLoadState('networkidle');
  };
  const hr = await open('hr');
  await go(hr, '#/employees/new');
  const box = (label) => hr.locator('.field', { hasText: label }).locator('input, select').first();
  await box('الاسم الأول (عربي)').fill('ليلى');
  await box('اسم العائلة (عربي)').fill('المتصفح');
  await box('الاسم الأول (إنجليزي)').fill('Laila');
  await box('اسم العائلة (إنجليزي)').fill('Browser');
  await box('القسم').selectOption({ label: 'كول سنتر' });
  await box('الفرع').selectOption({ index: 1 });
  await box('تاريخ التعيين').fill('2026-12-28');
  await hr.locator('.type-chip', { hasText: 'شفت A' }).click();
  check('HR has no pay field on the form', (await hr.locator('#view', { hasText: 'رقم الحساب' }).count()) === 0);
  await hr.locator('#view .btn.primary').last().click();
  await hr.waitForSelector('.print-slip .slip-pin');
  check('HR reads that finance was told', (await hr.locator('.people-note', { hasText: 'اتبلّغ' }).count()) === 1);

  const finance = await open('finance');
  await finance.click('#bell');
  await finance.locator('.dropdown .notif', { hasText: 'ليلى المتصفح' }).click();
  await finance.waitForSelector('.tab.active:has-text("المرتب")');
  await finance.locator('.type-chip', { hasText: 'بالشهر' }).click();
  await finance.locator('.field:not([hidden]) input[type=number]:visible').first().fill('6300');
  await finance.locator('.btn.primary', { hasText: 'حفظ المرتب' }).click();
  await finance.waitForSelector('.toast.success');
  await finance.waitForFunction(() => !document.querySelector('#view.refreshing') && !document.querySelector('.badge.orange'), null, { timeout: 15000 }).catch(() => fail('new employee', 'still waiting for pay after it was written'));
  const card = finance.url().match(/employees\/(\d+)/)[1];

  const owner = await open('owner');
  await go(owner, `#/employees/${card}`);
  await owner.locator('.tab', { hasText: 'المنصب' }).click();
  await owner.locator('.type-chip', { hasText: 'مدير قسم' }).click();
  await owner.locator('.seat-row', { hasText: 'كول سنتر' }).locator('.type-chip').click();
  await owner.locator('.btn.primary', { hasText: 'حفظ المنصب' }).click();
  await owner.waitForSelector('.modal');
  check('the owner is told who holds the place', (await owner.locator('.modal').innerText()).includes('غادة عوف'));
  await owner.locator('.modal .btn.primary').click();
  await owner.waitForSelector('.chip:has-text("كول سنتر")');
  await go(owner, '#/departments');
  check('and the departments page names him at once', (await owner.locator('tr', { hasText: 'كول سنتر' }).innerText()).includes('ليلى المتصفح'));
  for (const page of [hr, finance, owner]) await page.context().close();
}

let server = null;
let folder = null;
if (!process.env.BASE) {
  folder = fs.mkdtempSync(path.join(os.tmpdir(), 'medix-browser-'));
  server = spawn(process.execPath, ['server.js', '--lab'], {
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
  // A few at a time: enough to be quick, few enough to stay reliable.
  // ONLY=actions leaves the walk through every page out, while working on this file.
  const jobs = (process.env.ONLY === 'actions' ? [] : Object.keys(ROLES)).flatMap((role) => [() => walk(browser, role, true), () => walk(browser, role, false)]);
  jobs.push(() => actions(browser), () => newEmployee(browser));
  await Promise.all(
    Array.from({ length: Number(process.env.AT_ONCE || 6) }, async () => {
      while (jobs.length) await jobs.shift()().catch((error) => fail('check', `${error.message.split('\n')[0]} (${/check\.mjs:\d+/.exec(error.stack)?.[0]})`));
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
console.log(`Eight roles, ${PAGES.length} pages, phone and computer: no errors, nothing cut off.`);
