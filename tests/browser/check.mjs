/**
 * Opens every page as each of the eight roles, on a phone and on a computer, over
 * the made-up lab, and fails on a script error, a server error, a broken screen or
 * anything that hangs off a phone's edge. On the computer it opens the list of a field on
 * every page that has one and reads its words. Then it signs in, saves and approves the
 * way a person does, takes a new employee from HR to finance to a position, completes a
 * day with no check-out, tries the list under a field with the keys, fills the calendar
 * of a year, and sends the photo of a medical report.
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
  representative: login('rep.1'),
};
const PAGES = `dashboard approvals leaves permits loans fellowship deductions attendance attendance/missing attendance/me
  employees employees/17 employees/17/pay employees/17/edit employees/49 employees/49/edit employees/new employees/import departments shifts announcements
  payroll payroll/readiness payroll/cash bonuses bulk-incentives advances payslips my-payslips reports settings accounts permissions
  approval-chains audit pay-rules leave-rules holidays profile notifications`.split(/\s+/);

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

/** Runs in the page: what our own list shows, beside what its field holds. */
function listShown() {
  const panel = document.querySelector('.list-under');
  const field = document.querySelector('select.list-open');
  if (!panel || !field) return { open: false };
  const light = (color) => {
    const [r, g, b] = color.match(/[\d.]+/g).map((n) => Number(n) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const rows = [...panel.querySelectorAll('.list-option')].filter((row) => row.offsetHeight);
  const box = rows[0]?.getBoundingClientRect();
  const [ink, paper] = [getComputedStyle(rows[0] || panel).color, getComputedStyle(panel).backgroundColor].map(light);
  const frame = panel.getBoundingClientRect();
  return {
    open: true,
    words: rows.map((row) => row.innerText.trim()),
    wanted: [...field.options].map((option) => option.textContent.trim() || '—'),
    contrast: (Math.max(ink, paper) + 0.05) / (Math.min(ink, paper) + 0.05),
    onTop: Boolean(box) && panel.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)),
    inView: frame.left >= 0 && frame.top >= 0 && frame.right <= window.innerWidth && frame.bottom <= window.innerHeight,
    above: frame.bottom <= field.getBoundingClientRect().top + 1,
    active: panel.querySelector('.list-option.active')?.innerText.trim() ?? null,
  };
}

let listsRead = 0;
/** Opens the first list of a page as a person does, and reads it. */
async function readList(page, where) {
  const field = page.locator('#view select:not([disabled]):visible').first();
  if (!(await field.count())) return;
  await field.click({ timeout: 5000 });
  const seen = await page.evaluate(listShown);
  if (!seen.open) return void fail(where, 'the list under a field did not open');
  if (seen.words.join('|') !== seen.wanted.join('|')) fail(where, `the list shows "${seen.words.slice(0, 3).join(' | ')}" and the field holds "${seen.wanted.slice(0, 3).join(' | ')}"`);
  if (seen.contrast < 4.5) fail(where, `the words of the list cannot be read (${seen.contrast.toFixed(1)})`);
  if (!seen.onTop || !seen.inView) fail(where, 'the list is hidden behind something or past the edge');
  await page.keyboard.press('Escape');
  if (await page.locator('.list-under').count()) fail(where, 'the list stays open after Escape');
  listsRead += 1;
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
    } else {
      await readList(page, `${where} ${name}`);
    }
  }
  await context.close();
}

async function actions(browser) {
  const check = (name, ok) => ok || fail('actions', name);
  const context = await browser.newContext({ viewport: { width: 1366, height: 860 } });
  const page = await signIn(context, 'system');
  const ask = (method, url, body) => page.evaluate(async ([how, where, what]) => {
    const answer = await fetch(where, { method: how, headers: { 'x-requested-with': 'fetch', 'content-type': 'application/json' }, body: what && JSON.stringify(what) });
    return answer.json();
  }, [method, url, body]);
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

  // Ctrl+P on the month's sheet and the payroll report: upright paper, and a browser that
  // does not know named pages or zoom. Every column still has to be on the page.
  await page.emulateMedia({ media: 'screen' });
  await page.setViewportSize({ width: 1366, height: 860 });
  // This month by name: a month that is already prepared is answered as it is.
  const made = await ask('POST', '/api/payroll/runs', { year: new Date().getFullYear(), month: new Date().getMonth() + 1 });
  const onPaper = async (sheet) => {
    await page.emulateMedia({ media: 'print' });
    await page.addStyleTag({ content: '@media print { body { page: auto !important; } * { zoom: 1 !important; } }' });
    const cut = [];
    for (const width of [720, 1047]) {
      await page.setViewportSize({ width, height: 900 });
      cut.push(...(await page.evaluate((name) => [...document.querySelectorAll(`${name} table th, ${name} table td`)].filter((cell) => {
        const box = cell.getBoundingClientRect();
        return box.width && (box.left < -1 || box.right > window.innerWidth + 1 || cell.scrollWidth > cell.clientWidth + 1);
      }).map((cell) => cell.textContent.trim().slice(0, 20)), sheet)));
    }
    await page.emulateMedia({ media: 'screen' });
    await page.setViewportSize({ width: 1366, height: 860 });
    return cut;
  };
  await page.evaluate((hash) => { location.hash = hash; }, `#/payroll/${made.run.id}`);
  await page.waitForSelector('.payroll-run-sheet td');
  const lost = await onPaper('.payroll-run-sheet');
  check(`no column of the month's sheet is lost on upright paper: ${lost.slice(0, 3).join(' | ')}`, lost.length === 0);
  const print = page.locator('a[href*="/sheet.pdf"]');
  check('«طباعة» of the sheet opens a PDF in a new tab', (await print.getAttribute('target')) === '_blank' && (await print.getAttribute('href')).includes('open=1'));

  // The totals of the payroll report stand under their own columns, on screen and on paper.
  await page.evaluate(() => { location.hash = '#/reports'; });
  await page.locator('.tab', { hasText: 'Payroll report' }).click();
  await page.waitForSelector('.report-payroll tfoot td');
  const totals = await page.evaluate(() => {
    const table = document.querySelector('.report-payroll table');
    const heads = [...table.querySelectorAll('thead th')];
    return [...table.querySelectorAll('tfoot td')].map((cell, i) => ({
      inTable: cell.closest('table') === table, aligned: Math.abs(cell.getBoundingClientRect().left - heads[i].getBoundingClientRect().left) < 1, head: heads[i].textContent, text: cell.textContent.trim(),
    }));
  });
  check('each total stands under its own column', totals.length > 10 && totals.every((cell) => cell.inTable && cell.aligned));
  check('and the net has one', /\d/.test(totals.find((cell) => cell.head === 'Net')?.text || ''));
  check('no column of the payroll report is lost on upright paper', (await onPaper('.report-payroll')).length === 0);

  // HR hands a colleague a new PIN and a new password, for the sign-in page below.
  const colleague = DEMO_ACCOUNTS.find((account) => account.email === 'colleague@smarthrm.local');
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

/** The owner gives, finance prices a share of the work, and the cash sheet is one press away. */
async function payPages(browser) {
  const check = (name, ok) => ok || fail('pay pages', name);
  const open = async (role) => {
    const context = await browser.newContext({ viewport: { width: 1366, height: 860 } });
    const page = await signIn(context, role);
    page.on('pageerror', (error) => fail(`pay pages ${role}`, error.message));
    page.go = async (hash) => {
      await page.evaluate((to) => { location.hash = to; }, hash);
      await page.waitForLoadState('networkidle');
    };
    return page;
  };
  const owner = await open('owner');
  await owner.go('#/bonuses');
  // A month of its own, which nothing else in this check prepares or approves.
  await owner.locator('.month-picker select').last().selectOption(String(new Date().getFullYear() + 1));
  await owner.waitForLoadState('networkidle');
  await owner.locator('.type-chip', { hasText: 'معايدة' }).click();
  await owner.locator('.field', { hasText: 'المناسبة أو السبب' }).locator('input').fill('عيد المتصفح');
  await owner.locator('.type-chip', { hasText: 'كل المديرين' }).click();
  await owner.locator('.field', { hasText: 'المبلغ لكل واحد' }).locator('input').fill('100');
  const people = await owner.locator('.give-list .give-row').count();
  await owner.locator('.give-list .give-row input').first().fill('250');
  const total = new Intl.NumberFormat('en-US').format(people * 100 + 150);
  check('the owner sees the list and the total before he saves', people > 3 && (await owner.locator('.give-total').innerText()).includes(total));
  await owner.locator('.give-foot .btn.primary').click();
  check('and again in the question', (await owner.locator('.modal').innerText()).includes(total) && (await owner.locator('.give-review > span').count()) === people);
  await owner.locator('.modal .btn.primary').click();
  await owner.waitForSelector('.occasion');
  check('then it is on the month', (await owner.locator('.occasion').innerText()).includes('عيد المتصفح') && (await owner.locator('.occasion .give-row').count()) === people);
  await owner.locator('.occasion .give-row').first().locator('.btn', { hasText: 'رجّعها' }).click();
  await owner.locator('.modal .btn.danger').click();
  await owner.waitForFunction((left) => document.querySelectorAll('.occasion .give-row').length === left, people - 1, { timeout: 15000 }).catch(() => fail('pay pages', 'one person was not taken back'));

  const finance = await open('finance');
  await finance.go('#/employees/30/pay');
  await finance.locator('.type-chip', { hasText: 'نسبة من الشغل' }).click();
  await finance.locator('.btn.primary', { hasText: 'حفظ المرتب' }).click();
  await finance.waitForSelector('.toast.error');
  check('a share with nothing written is not saved', true);
  await finance.locator('.field:visible', { hasText: 'نسبته من قيمة شغله' }).locator('input').fill('10');
  await finance.locator('.btn.primary', { hasText: 'حفظ المرتب' }).click();
  await finance.waitForSelector('.toast.success');
  await finance.go('#/payroll');
  await finance.locator('.tab', { hasText: 'شغل المناديب' }).click();
  const his = finance.locator('.work-row', { hasText: 'EMP-0030' });
  check('finance is told whose work is missing', await finance.locator('.people-note.warning', { hasText: 'ناقص قيمة شغل' }).isVisible());
  for (const box of await finance.locator('.work-row input').all()) await box.fill('5000');
  check('the share is worked out while he types', (await his.locator('.work-share b').innerText()).includes('500'));
  await finance.locator('.btn.primary', { hasText: 'احفظ القيم' }).click();
  await finance.locator('.hint', { hasText: 'كل القيم مكتوبة' }).waitFor({ timeout: 15000 });
  await finance.go('#/payroll/cash/2020-01');
  check('a month that is not prepared says so', await finance.locator('.empty', { hasText: 'لسه ما اتجهزش' }).waitFor({ timeout: 15000 }).then(() => true, () => false));
  for (const page of [owner, finance]) await page.context().close();
}

/** A day with no check-out: finance reads it on the month, HR writes the time, and the warning is gone. */
async function openDay(browser) {
  const check = (name, ok) => ok || fail('open day', name);
  const open = async (role, size) => {
    const context = await browser.newContext(size || { viewport: { width: 1366, height: 860 } });
    const page = await signIn(context, role);
    page.on('pageerror', (error) => fail(`open day ${role}`, error.message));
    page.go = async (hash) => {
      await page.evaluate((to) => { location.hash = to; }, hash);
      await page.waitForLoadState('networkidle');
    };
    page.post = (url, body) => page.evaluate(async ([where, what]) => {
      const answer = await fetch(where, { method: 'POST', headers: { 'x-requested-with': 'fetch', 'content-type': 'application/json' }, body: JSON.stringify(what) });
      return answer.json();
    }, [url, body]);
    return page;
  };
  // A month of its own, long past, which nothing else in this check prepares.
  const hr = await open('hr');
  await hr.post('/api/attendance/records', { employee_id: 17, work_date: '2026-03-10', check_in_time: '07:00', reason: 'يوم للمتصفح' });
  const finance = await open('finance', { viewport: { width: 375, height: 812 }, isMobile: true, hasTouch: true });
  const { run } = await finance.post('/api/payroll/runs', { year: 2026, month: 3 });
  await finance.go(`#/payroll/${run.id}`);
  const note = finance.locator('.open-days');
  check('finance reads whose day it is', await note.locator('li', { hasText: 'EMP-0017' }).waitFor({ timeout: 15000 }).then(() => true, () => false));
  check('and who writes the time, with no way in that is closed to him', (await note.innerText()).includes('الموارد البشرية') && (await note.locator('button').count()) === 0);

  await hr.go('#/attendance/missing/2026-03');
  const row = hr.locator('#view tbody tr', { hasText: 'EMP-0017' });
  await row.waitFor({ timeout: 15000 });
  check('HR reads that the day is not paid', (await row.innerText()).includes('مش محسوب لحد ما يكتمل'));
  await row.locator('.btn.soft').click();
  await hr.locator('.modal input[type=time]').last().fill('15:00');
  await hr.locator('.modal textarea').fill('نسي يبصم انصراف');
  await hr.locator('.modal .btn.primary').click();
  check('once the time is written the day leaves the page', await row.waitFor({ state: 'detached', timeout: 15000 }).then(() => true, () => false));
  await finance.go('#/payroll');
  await finance.go(`#/payroll/${run.id}`);
  await finance.waitForSelector('.payroll-run-sheet td');
  check('and the month no longer warns of it', (await note.count()) === 0);
  for (const page of [hr, finance]) await page.context().close();
}

/** HR adds a representative and fixes somebody's day off; the representative signs in and finds only what is his. */
async function representative(browser) {
  const check = (name, ok) => ok || fail('representative', name);
  const context = await browser.newContext({ viewport: { width: 1366, height: 860 } });
  const hr = await signIn(context, 'hr');
  hr.on('pageerror', (error) => fail('representative hr', error.message));
  const go = async (hash) => {
    await hr.evaluate((to) => { location.hash = to; }, hash);
    await hr.waitForLoadState('networkidle');
  };
  await go('#/employees/new');
  const box = (label) => hr.locator('.field', { hasText: label }).locator('input, select').first();
  await box('الاسم الأول (عربي)').fill('زياد');
  await box('اسم العائلة (عربي)').fill('الخارجي');
  await box('الاسم الأول (إنجليزي)').fill('Ziad');
  await box('اسم العائلة (إنجليزي)').fill('Outside');
  await box('القسم').selectOption({ label: 'سحب عينات' });
  await box('الفرع').selectOption({ index: 1 });
  await box('تاريخ التعيين').fill('2026-12-28');
  const asked = () => hr.locator('.type-chip:visible', { hasText: /شفت A|الجمعة/ }).count();
  check('an employee is asked for his shift and his day off', (await asked()) === 2);
  await hr.locator('.type-chip', { hasText: 'مندوب' }).click();
  check('a representative is asked for neither', (await asked()) === 0);
  await hr.locator('#view .btn.primary').last().click();
  const pin = await hr.locator('.print-slip .slip-pin').innerText({ timeout: 20000 });
  const code = await hr.locator('.print-slip .slip-row b').first().innerText();
  await hr.locator('.print-slip .btn.primary').click();
  await hr.waitForSelector('.chip:has-text("مندوب")');
  const tabs = (await hr.locator('.tab').allInnerTexts()).join(' ');
  check('his card has no attendance and no leave on it', !/الحضور|الإجازات/.test(tabs));

  await go('#/employees/18');
  await hr.locator('.tab', { hasText: 'الشغل والشفتات' }).click();
  await hr.locator('.weekly-off .type-chip', { hasText: 'الثلاثاء' }).click();
  await hr.locator('.card', { has: hr.locator('.weekly-off') }).locator('.btn.primary').click();
  await hr.waitForFunction(() => [...document.querySelectorAll('.kv .v')].some((el) => el.textContent.trim() === 'الثلاثاء'), null, { timeout: 15000 })
    .catch(() => fail('representative', 'the card does not say the day off that was saved'));
  await context.close();

  const phone = await browser.newContext({ viewport: { width: 375, height: 812 }, isMobile: true, hasTouch: true });
  const his = await phone.newPage();
  his.on('pageerror', (error) => fail('representative', error.message));
  await his.goto(base, { waitUntil: 'networkidle' });
  await his.fill('input[name=employee_code]', code);
  await his.fill('input[name=pin]', pin);
  await his.click('.login-card button[type=submit]');
  for (const [name, value] of [['current_pin', pin], ['new_pin', '739158'], ['confirm_pin', '739158']]) await his.fill(`input[name=${name}]`, value, { timeout: 20000 });
  await his.click('.login-card button[type=submit]');
  await his.waitForSelector('.own-card', { timeout: 20000 });
  check('his home has his loan, the fund and his payslip, and no check-in', (await his.locator('.own-card').count()) === 3 && (await his.locator('.punch-card').count()) === 0);
  const places = (await his.locator('.bottom-bar button').allInnerTexts()).map((text) => text.trim());
  check(`his menu is home, requests and pay (${places.join('، ')})`, places.length === 3 && !places.includes('حضوري'));
  await his.locator('.own-card .btn', { hasText: 'اطلب سلفة' }).click();
  await his.waitForFunction(() => location.hash === '#/loans' && document.querySelector('#view h1'), null, { timeout: 15000 }).catch(() => fail('representative', 'the loan button opens nothing'));
  await phone.close();
}

/** Our own list: the mouse, the keys, in a window, in a table that scrolls, and a phone. */
async function lists(browser) {
  const check = (name, ok, detail = '') => ok || fail('the list under a field', `${name} ${detail && JSON.stringify(detail)}`);
  const context = await browser.newContext({ viewport: { width: 1366, height: 860 } });
  const page = await signIn(context, 'hr');
  page.on('pageerror', (error) => fail('the list under a field', error.message));
  const shown = () => page.evaluate(listShown);
  // A field of its own on the page, so the check does not depend on what a screen offers.
  const put = (names, css = '') => page.evaluate(async ([options, style]) => {
    const { select } = await import('/js/ui.js');
    window.heard = [];
    document.getElementById('tried')?.remove();
    const field = select({ options: options.map((label, value) => ({ label, value })), value: 1, onChange: (value) => window.heard.push(value) });
    const holder = document.createElement('div');
    holder.id = 'tried';
    holder.style.cssText = `position:fixed;z-index:80;width:220px;${style || 'top:200px;left:300px'}`;
    holder.append(field);
    document.body.append(holder);
  }, [names, css]);
  const field = page.locator('#tried select');
  const value = () => field.inputValue();
  const heard = () => page.evaluate(() => window.heard.join());
  const key = (name) => page.keyboard.press(name);
  // The robot's keyboard has no Arabic letters; a person's sends them like this.
  const letter = (one) => page.evaluate((pressed) => document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: pressed, bubbles: true, cancelable: true })), one);

  await put(['أحمر', 'أخضر', 'أزرق', 'بني', 'بنفسجي']);
  await field.click();
  let now = await shown();
  check('opens under the field with what is chosen marked', now.open && !now.above && now.active === 'أخضر', now);
  await page.locator('.list-option', { hasText: 'بني' }).click();
  check('a press chooses, and the field tells whoever listens once', (await value()) === '3' && (await heard()) === '3' && !(await shown()).open);
  check('and the keys are back in the field', await field.evaluate((el) => el === document.activeElement));
  await key('ArrowDown');
  await key('ArrowUp');
  await key('Enter');
  check('arrows and Enter', (await value()) === '2' && (await heard()) === '3,2', await heard());
  await key('Enter');
  await key('End');
  check('End', (await shown()).active === 'بنفسجي');
  await key('Home');
  check('Home', (await shown()).active === 'أحمر');
  await key('Escape');
  check('Escape leaves things as they were', (await value()) === '2' && (await heard()) === '3,2' && !(await shown()).open);
  await letter('ب');
  await letter('ن');
  check('the first letters go to the choice', (await shown()).active === 'بني', await shown());
  await page.waitForTimeout(900);
  await letter('ب');
  check('and the same letter again to the next one', (await shown()).active === 'بنفسجي', await shown());
  await key('Tab');
  check('Tab takes it', (await value()) === '4' && !(await shown()).open);
  await field.click();
  await field.click();
  check('a second press on the field shuts it', !(await shown()).open);
  await field.click();
  await page.mouse.click(700, 700);
  check('and so does a press anywhere else', !(await shown()).open && (await value()) === '4');
  const roles = await field.click().then(() => page.evaluate(() => {
    const list = document.activeElement;
    return [list.getAttribute('role'), Boolean(list.getAttribute('aria-label')), document.getElementById(list.getAttribute('aria-activedescendant'))?.getAttribute('aria-selected')].join();
  }));
  check('a screen reader is told it is a list, its name, and the choice it stands on', roles === 'listbox,true,true', roles);
  await key('Escape');

  // Firefox acts on a cancelled key unless the field is disabled (Mozilla bug 1019630).
  await field.focus();
  const held = await field.evaluate((el) => {
    const press = new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true });
    el.dispatchEvent(press);
    return [press.defaultPrevented, el.disabled, Boolean(document.querySelector('.list-under'))].join();
  });
  await page.waitForTimeout(60);
  check('a key never reaches the list of the browser itself', held === 'true,true,true' && (await field.isEnabled()), held);
  await key('Escape');

  await put(['واحد', 'اتنين', 'تلاتة'], 'bottom:10px;left:300px');
  await field.click();
  now = await shown();
  check('opens upwards when there is no room under it', now.above && now.inView, now);
  await key('Escape');

  const many = ['الإدارة', 'كيمياء', 'مناعة', 'هرمونات', 'مزارع', 'مخازن', 'خدمات', 'سحب عينات', 'كول سنتر', 'PCR', 'إدخال بيانات', 'هيماتولوجي', 'غير محدد'];
  await put(many.slice(0, 12));
  await field.click();
  check('twelve choices have no search box', (await page.locator('.list-under input').count()) === 0);
  await key('Escape');
  await put(many);
  await field.click();
  check('thirteen do, and it is ready to type in', await page.locator('.list-under input').evaluate((el) => el === document.activeElement));
  await page.keyboard.type('ادخال');
  now = await shown();
  check('searching finds a word whatever its hamza', now.words.join() === 'إدخال بيانات' && now.active === 'إدخال بيانات', now);
  await page.locator('.list-under input').fill('xyz');
  check('and says when there is nothing', await page.locator('.list-none').isVisible());
  await page.locator('.list-under input').fill('pcr');
  await key('Enter');
  check('Enter takes the only one left', (await value()) === '9');

  await page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
  await field.click();
  now = await shown();
  check('it can be read in the dark theme', now.contrast >= 4.5, now.contrast);
  await key('Escape');
  await page.evaluate(() => { document.getElementById('tried').remove(); document.documentElement.dataset.theme = 'light'; });

  await page.evaluate(() => { location.hash = '#/holidays'; });
  await page.locator('.page-head .btn.ghost').click();
  await page.locator('.modal select').click();
  now = await shown();
  check('inside a window it is above the window', now.open && now.onTop && now.words.length === 3, now);
  await key('Escape');
  check('and Escape shuts the list, not the window', !(await shown()).open && (await page.locator('.modal').count()) === 1);
  await key('Escape');
  await page.waitForSelector('.modal', { state: 'detached' });

  // A wide table that scrolls sideways: the list follows its field, and goes when the field does.
  await page.evaluate(async () => {
    const { select, h } = await import('/js/ui.js');
    const cell = (child) => h('td', { style: { minWidth: '400px' } }, child);
    const wrap = h('div', { class: 'table-wrap', id: 'tried', style: { position: 'fixed', top: '150px', left: '200px', width: '500px', zIndex: '80', background: '#fff' } },
      h('table', { class: 'table' }, h('tbody', {}, h('tr', {}, cell(select({ options: [{ value: 1, label: 'واحد' }, { value: 2, label: 'اتنين' }], value: 1 })), cell('ب'), cell('ج')))));
    document.body.append(wrap);
  });
  await field.click();
  now = await shown();
  check('in a table that scrolls it is not cut off', now.onTop && now.inView, now);
  const gap = () => page.evaluate(() => Math.round(document.querySelector('.list-under').getBoundingClientRect().top - document.querySelector('select.list-open').getBoundingClientRect().bottom));
  const before = await gap();
  await page.evaluate(() => { document.getElementById('tried').scrollLeft -= 30; });
  await page.waitForTimeout(100);
  check('it stays with its field while the table scrolls', (await shown()).open && (await gap()) === before);
  await page.evaluate(() => { document.getElementById('tried').scrollLeft -= 700; });
  await page.waitForTimeout(100);
  check('and goes when the field is out of sight', !(await shown()).open);
  await context.close();

  const phone = await browser.newContext({ viewport: { width: 375, height: 812 }, isMobile: true, hasTouch: true });
  const small = await signIn(phone, 'employee');
  await small.evaluate(() => { location.hash = '#/leaves'; });
  await small.locator('#view select').first().tap();
  check("on a phone the phone's own list is left alone", (await small.locator('.list-under').count()) === 0);
  await phone.close();
}

/** A year filled in one press, a day pressed, and the page on a phone. */
async function calendar(browser) {
  const check = (name, ok, detail = '') => ok || fail('the calendar', `${name} ${detail && JSON.stringify(detail)}`);
  const context = await browser.newContext({ viewport: { width: 1366, height: 860 } });
  const page = await signIn(context, 'hr');
  page.on('pageerror', (error) => fail('the calendar', error.message));
  const settled = async () => {
    await page.waitForLoadState('networkidle');
    await page.waitForFunction(() => !document.querySelector('#view.refreshing') && !document.querySelector('.modal'));
  };
  await page.evaluate(() => { location.hash = '#/holidays'; });
  await page.waitForSelector('.cal-year');
  // Always the same year, whatever today is.
  for (let i = 0; i < 40 && (await page.locator('.cal-years h2').innerText()) !== '2028'; i += 1) {
    const year = Number(await page.locator('.cal-years h2').innerText());
    await page.locator('.cal-years .icon-btn').nth(year < 2028 ? 1 : 0).click();
    await page.waitForFunction((was) => document.querySelector('.cal-years h2')?.textContent !== String(was), year);
    await settled();
  }
  check('twelve months', (await page.locator('.cal-month').count()) === 12);
  const held = await page.locator('button.cal-day.holiday').count();
  await page.locator('.page-head .btn.primary').click();
  await page.waitForSelector('.cal-fill-row');
  const row = (name) => page.locator('.cal-fill-row', { hasText: name });
  await row('أحد الزعف').locator('input[type=checkbox]').uncheck();
  await row('المولد النبوي').locator('input[type=date]').fill('2028-08-04');
  const ticked = await page.locator('.cal-fill-row input[type=checkbox]:checked').count();
  await page.locator('.modal-foot .btn.primary').click();
  await page.waitForSelector('.toast.success');
  await settled();
  const day = (date) => page.locator(`button.cal-day[aria-label*="${date}"]`);
  check('what was ticked is on the calendar', (await page.locator('button.cal-day.holiday').count()) === held + ticked, { held, ticked });
  check('what was not is not, and a changed date is where it was put', (await page.locator('.cal-row', { hasText: 'أحد الزعف' }).count()) === 0 && (await page.locator('.cal-row', { hasText: 'المولد' }).innerText()).match(/4\s*أغسطس/));
  check('a moon day is marked until it is confirmed', (await page.locator('.cal-row', { hasText: 'وقفة عرفات' }).innerText()).includes('متوقع'));
  const colours = await page.evaluate(() => ['all', 'christian'].map((scope) => getComputedStyle(document.querySelector(`.cal-year button.cal-day.is-${scope}`)).getPropertyValue('--cal-own')).join());
  check('each group has its colour', new Set(colours.split(',')).size === 2, colours);

  // Eid al-Adha moves a day, all of it, then is confirmed.
  await page.locator('.cal-row', { hasText: 'وقفة عرفات' }).getByText('تعديل').click();
  await page.locator('.modal input[type=date]').first().fill('2028-05-05');
  await page.locator('.modal-foot .btn.primary').click();
  await settled();
  check('a feast moves together', (await page.locator('.cal-row', { hasText: 'عيد الأضحى: تاني يوم' }).innerText()).match(/7\s*مايو/));
  await page.locator('.cal-row', { hasText: 'وقفة عرفات' }).getByText('أكّد أيام العيد').click();
  await page.locator('.modal .btn.primary').click();
  await settled();
  check('and is confirmed together', !(await page.locator('.cal-row', { hasText: 'عيد الأضحى' }).first().innerText()).includes('متوقع'));

  // An empty day is pressed: a holiday of three days, for one group.
  await page.locator('.cal-month').nth(10).locator('button.cal-day', { hasText: /^20$/ }).click();
  await page.locator('.modal input').first().fill('يوم المعمل');
  check('the form opens on the day that was pressed', (await page.locator('.modal input[type=date]').first().inputValue()) === '2028-11-20');
  await page.locator('.modal input[type=date]').nth(1).fill('2028-11-22');
  await page.locator('.modal select').selectOption('muslim');
  await page.locator('.modal-foot .btn.primary').click();
  await settled();
  check('three days of the Muslims', (await page.locator('.cal-month').nth(10).locator('button.cal-day.is-muslim').count()) === 3);
  await page.locator('.cal-month').nth(10).locator('button.cal-day', { hasText: /^21$/ }).click();
  await page.locator('.modal').getByText('حذف').click();
  await page.locator('.modal .btn.danger').click();
  await settled();
  check('and one of them deleted', (await page.locator('.cal-month').nth(10).locator('button.cal-day.is-muslim').count()) === 2);
  await context.close();

  const door = await browser.newContext({ viewport: { width: 375, height: 812 }, isMobile: true, hasTouch: true });
  const phone = await signIn(door, 'employee');
  await phone.evaluate(() => { location.hash = '#/holidays'; });
  await phone.waitForSelector('.cal-year');
  const sides = await phone.evaluate(() => new Set([...document.querySelectorAll('.cal-month')].map((month) => Math.round(month.getBoundingClientRect().left))).size);
  check('on a phone the months are one under the other', sides === 1);
  check('an employee has nothing to change', (await phone.locator('.page-head .btn, .cal-row .btn').count()) === 0);
  check('and reads which holidays are his', (await phone.locator('.people-note').innerText()).length > 20);
  await door.close();

  // The windows of whoever keeps the calendar, on a phone and in the longer language.
  const pocket = await browser.newContext({ viewport: { width: 375, height: 812 }, isMobile: true, hasTouch: true });
  const keeper = await signIn(pocket, 'system');
  await keeper.click('.topbar .lang-toggle button[lang=en]');
  await keeper.waitForFunction(() => document.documentElement.dir === 'ltr');
  await keeper.evaluate(() => { location.hash = '#/holidays'; });
  const cut = () => keeper.evaluate(() => [...document.querySelectorAll('.modal button, .modal input, .modal select')].filter((el) => {
    const box = el.getBoundingClientRect();
    return box.width && (box.left < 0 || box.right > window.innerWidth || el.scrollWidth > el.clientWidth + 1);
  }).map((el) => el.textContent.trim().slice(0, 30)).join(' | '));
  for (const [name, press] of [['the day', 'button.cal-day.holiday'], ['the form', '.page-head .btn.ghost'], ['the year', '.page-head .btn.primary']]) {
    await keeper.locator(press).first().click();
    await keeper.waitForSelector('.modal');
    await keeper.waitForTimeout(350);
    const lost = await cut();
    check(`nothing is cut off in the window of ${name}`, !lost, lost);
    await keeper.keyboard.press('Escape');
    await keeper.waitForSelector('.modal', { state: 'detached' });
  }
  await pocket.close();
}

/** The photo of a medical report: made small, sent, and seen by HR. */
async function report(browser) {
  const check = (name, ok, detail = '') => ok || fail('the medical report', `${name} ${detail && JSON.stringify(detail)}`);
  const context = await browser.newContext({ viewport: { width: 375, height: 812 }, isMobile: true, hasTouch: true });
  const page = await signIn(context, 'employee');
  page.on('pageerror', (error) => fail('the medical report', error.message));

  // Photos as they come: lines like those of writing, over the grain of a camera.
  const sizes = await page.evaluate(async () => {
    const { shrinkPhoto } = await import('/js/photo-field.js');
    const make = (width, height, type, { grain = 0, paper = true, stroke = 4 } = {}) => new Promise((resolve) => {
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const pen = canvas.getContext('2d');
      if (paper) { pen.fillStyle = '#f4f1ea'; pen.fillRect(0, 0, width, height); }
      if (grain) {
        const image = pen.getImageData(0, 0, width, height);
        let seed = 7;
        for (let i = 0; i < image.data.length; i += 4) {
          seed = (seed * 16807) % 2147483647;
          const shift = (seed % grain) - grain / 2;
          for (let c = 0; c < 3; c += 1) image.data[i + c] += shift;
        }
        pen.putImageData(image, 0, 0);
      }
      pen.fillStyle = '#16213a';
      for (let x = 0; x < width; x += stroke * 4) pen.fillRect(x, height / 2 - 40, stroke, 80);
      canvas.toBlob(resolve, type, 0.97);
    });
    /** Opens what came out: its size, its corner, and how far its lines stand from its paper. */
    const read = async (data) => {
      const image = new Image();
      image.src = data;
      await image.decode();
      const canvas = document.createElement('canvas');
      canvas.width = image.naturalWidth;
      canvas.height = image.naturalHeight;
      const pen = canvas.getContext('2d');
      pen.drawImage(image, 0, 0);
      const row = pen.getImageData(0, Math.round(canvas.height / 2), canvas.width, 1).data;
      const light = Array.from({ length: canvas.width }, (_, x) => row[x * 4]);
      return { width: canvas.width, height: canvas.height, corner: pen.getImageData(1, 1, 1, 1).data[0], apart: Math.max(...light) - Math.min(...light) };
    };
    const out = {};
    for (const [name, blob] of [
      ['phone', await make(4032, 3024, 'image/jpeg', { grain: 90, stroke: 8 })],
      ['tall', await make(1080, 9000, 'image/png', { grain: 20 })],
      ['clear', await make(3000, 2000, 'image/png', { paper: false, stroke: 8 })],
      ['small', await make(800, 600, 'image/jpeg')],
    ]) {
      const data = await shrinkPhoto(blob);
      out[name] = { was: blob.size, bytes: Math.round((data.length - data.indexOf(',') - 1) * 0.75), ...(await read(data)) };
    }
    return out;
  });
  check("the phone's photo was a real one, of 5 to 10 MB", sizes.phone.was > 5e6 && sizes.phone.was < 10.5e6, sizes.phone);
  for (const [name, photo] of Object.entries(sizes)) {
    check(`${name}: under 600 KB`, photo.bytes < 600 * 1024, photo);
    check(`${name}: its lines can still be read`, photo.apart > 110, photo);
  }
  check('a photo of a page keeps its length', Math.max(sizes.phone.width, sizes.phone.height) >= 1200, sizes.phone);
  check('a tall one keeps its width', sizes.tall.width >= 600, sizes.tall);
  check('what was see-through is white paper, not black', sizes.clear.corner > 240, sizes.clear);
  check('a small one is not made bigger', sizes.small.width === 800, sizes.small);

  // The whole way: an employee sends it from a phone, and HR opens it.
  await page.evaluate(() => { location.hash = '#/leaves'; });
  const types = page.locator('#view select').first();
  await types.waitFor();
  check('a regular leave asks for no photo', !(await page.locator('.photo-field').isVisible()));
  await types.selectOption({ label: 'إجازة مرضية' });
  check('a sick one does', await page.locator('.photo-field').isVisible());
  const picture = await page.evaluate(async () => {
    const canvas = document.createElement('canvas');
    canvas.width = 2000;
    canvas.height = 2600;
    const pen = canvas.getContext('2d');
    pen.fillStyle = '#fff';
    pen.fillRect(0, 0, 2000, 2600);
    pen.fillStyle = '#123';
    pen.font = '90px sans-serif';
    pen.fillText('REPORT 5521', 300, 500);
    return canvas.toDataURL('image/png').split(',')[1];
  });
  await page.locator('.photo-field input[type=file]').setInputFiles({ name: 'report.png', mimeType: 'image/png', buffer: Buffer.from(picture, 'base64') });
  await page.locator('.photo-field .photo-item img').waitFor();
  const start = await page.evaluate(async () => {
    const { items } = await fetch('/api/leaves').then((answer) => answer.json());
    const used = items.map((item) => item.endDate).sort().at(-1) || '';
    // A Sunday after everything he asked for, far from the days other checks use.
    const day = new Date(Math.max(Date.parse(used) || 0, Date.now()) + 40 * 86400000);
    while (day.getUTCDay() !== 0) day.setUTCDate(day.getUTCDate() + 1);
    return day.toISOString().slice(0, 10);
  });
  await page.locator('#view input[type=date]').first().fill(start);
  await page.locator('#view input[type=date]').nth(1).fill(start);
  const substitute = page.locator('#view select').nth(1);
  if (await substitute.count()) await substitute.selectOption({ index: 1 });
  await page.waitForLoadState('networkidle');
  await page.locator('#view .btn.primary', { hasText: /إرسال|تقديم|ارسال/ }).last().click();
  await page.waitForSelector('.toast.success');
  const own = page.locator('.own-request', { hasText: 'مرضية' }).first();
  await own.locator('.photo-item img').waitFor();
  check('he sees it on his request', await own.locator('.photo-item img').evaluate(async (image) => { await image.decode(); return image.naturalWidth > 500; }));
  check('and may add two more', (await own.getByText('ضيف صورة التقرير').count()) === 1);
  await context.close();

  const office = await browser.newContext({ viewport: { width: 1366, height: 860 } });
  const hr = await signIn(office, 'hr');
  await hr.evaluate(() => { location.hash = '#/leaves'; });
  await hr.getByText('شوف التقرير').first().click();
  check('HR opens it from the list', await hr.locator('.modal .photo-item img').first().evaluate(async (image) => { await image.decode(); return image.naturalWidth > 500; }));
  await office.close();

  const desk = await browser.newContext({ viewport: { width: 1366, height: 860 } });
  const system = await signIn(desk, 'system');
  await system.evaluate(() => { location.hash = '#/settings'; });
  await system.locator('.tab', { hasText: 'الإجازات' }).click();
  const box = system.locator('.card', { hasText: 'صور التقارير' });
  check('the settings say how many photos there are, and how big out of how much', /: \d+ صورة.*\d+ [KM]B.*300 MB/.test(await box.getByText('الموجود دلوقتي').innerText()), await box.getByText('الموجود دلوقتي').innerText());
  await box.locator('select').click();
  await system.locator('.list-option', { hasText: '30' }).click();
  await system.waitForSelector('.toast.success');
  check('and keep the days that were chosen', (await box.locator('select').inputValue()) === '30');
  await desk.close();
}

/** A loan from the request to a postponed month and cash paid back, and a gift from the fund, each as its own person does it. */
async function loansAndFund(browser) {
  const check = (name, ok) => ok || fail('loans and fund', name);
  const open = async (role, phone) => {
    const context = await browser.newContext(phone ? { viewport: { width: 375, height: 812 }, isMobile: true, hasTouch: true } : { viewport: { width: 1366, height: 860 } });
    const page = await signIn(context, role);
    page.on('pageerror', (error) => fail(`loans and fund ${role}`, error.message));
    page.on('response', (answer) => answer.status() >= 500 && fail(`loans and fund ${role}`, `server error ${new URL(answer.url()).pathname}`));
    return page;
  };
  const go = async (page, hash) => {
    await page.evaluate((to) => { location.hash = to; }, hash);
    await page.waitForLoadState('networkidle');
    await page.waitForFunction(() => !document.querySelector('#view .skeleton, #view.refreshing'));
  };
  const ask = (page, method, url, body) => page.evaluate(async ([how, where, what]) => {
    const answer = await fetch(where, { method: how, headers: { 'x-requested-with': 'fetch', 'content-type': 'application/json' }, body: what && JSON.stringify(what) });
    return answer.json();
  }, [method, url, body]);
  const fits = async (page, name) => {
    const lost = await page.evaluate(offTheEdge);
    check(`${name} fits a phone${lost.length ? `: ${lost.slice(0, 3).join(' | ')}` : ''}`, lost.length === 0);
  };
  const [employee, owner, finance, accounts] = await Promise.all([open('employee', true), open('owner'), open('finance'), open('accounts', true)]);

  await go(employee, '#/loans');
  await employee.locator('#view input[type=number]').first().fill('6000');
  await employee.locator('.btn.primary', { hasText: 'إرسال الطلب' }).click();
  await employee.waitForSelector('.toast.success');
  const loan = (await ask(employee, 'GET', '/api/loans/mine')).items[0];
  for (const page of [owner, finance, accounts]) await ask(page, 'POST', `/api/approvals/${loan.approvalRequestId}/decide`, { decision: 'approve' });

  await go(finance, `#/loans/${loan.id}`);
  const ends = finance.locator('.card .sub', { hasText: 'آخر قسط' });
  const before = await ends.innerText();
  await finance.locator('tbody tr').nth(1).locator('.btn', { hasText: 'رحّل' }).click();
  await finance.waitForSelector('.loan-plan li.is-off');
  await finance.locator('.modal textarea').fill('ظروف الموظف');
  await finance.locator('.modal .btn.primary').click();
  await finance.waitForSelector('tbody .badge.orange');
  check('a postponed month is marked, and the loan ends a month later', (await finance.locator('tbody tr').count()) === 7 && (await ends.innerText()) !== before);

  await go(accounts, `#/loans/${loan.id}`);
  check('accounts do not change the table', (await accounts.locator('tbody .btn').count()) === 0);
  await accounts.locator('.btn', { hasText: 'سجّل سداد' }).click();
  await accounts.locator('.modal input[type=number]').fill('1500');
  await accounts.locator('.modal .btn.primary').click();
  await accounts.waitForSelector('.loan-payment');
  const [paper] = await Promise.all([accounts.waitForEvent('download'), accounts.locator('.loan-payment .btn', { hasText: 'الإيصال' }).click()]);
  check('the receipt comes as a PDF', paper.suggestedFilename().endsWith('.pdf'));
  await fits(accounts, 'the page of a loan');
  await go(employee, '#/dashboard');
  await go(employee, '#/loans');
  check('the person reads what he paid and may ask again', (await employee.locator('.loan-item').first().innerText()).includes('1,500') && (await employee.locator('.loan-owes').innerText()).includes('4,500'));

  // A month with no work yet takes nothing; one whose pay leaves 400 takes 400. Finance reads both before the month is sent.
  const first = (await ask(finance, 'GET', `/api/loans/${loan.id}`)).loan.table.find((row) => row.state === 'due');
  const [year, month] = first.period.split('-').map(Number);
  const draft = async () => {
    const { run } = await ask(finance, 'POST', '/api/payroll/runs', { year, month });
    const { lines } = await ask(finance, 'GET', `/api/payroll/runs/${run.id}`);
    return { id: run.id, line: lines.find((row) => row.employeeId === loan.employeeId) };
  };
  const warning = async (id) => {
    await go(finance, '#/payroll');
    await go(finance, `#/payroll/${id}`);
    return finance.locator('.loan-short').innerText();
  };
  const none = await draft();
  check('finance reads that nothing was taken', none.line.breakdown.loanAmount === 0 && (await warning(none.id)).includes('ما اتخصمش منه حاجة'));
  await ask(owner, 'POST', '/api/bonuses', { year, month, kind: 'bonus', reason: 'شغل إضافي', items: [{ employee_id: loan.employeeId, amount: 400 - none.line.breakdown.rawNet }] });
  const part = await draft();
  const warned = await warning(part.id);
  check('the month takes what the pay left and no more', part.line.breakdown.loanAmount === 400 && part.line.breakdown.loanDue === first.amount && part.line.breakdown.net === 0);
  check('finance reads who does not cover his instalment', warned.includes(part.line.employeeCode) && warned.includes('اتخصم منه 400'));
  await go(finance, `#/loans/${loan.id}`);
  check('the loan shows the part that was taken', (await finance.locator('#view').innerText()).includes('اتخصم منه 400'));

  await go(employee, '#/fellowship');
  await employee.locator('#view select').first().selectOption('newborn');
  await employee.locator('#view input[type=number]').fill('900');
  await employee.locator('.btn.primary', { hasText: 'ابعت الطلب' }).click();
  await employee.waitForSelector('.own-request');
  const gift = (await ask(employee, 'GET', '/api/fellowship/mine')).items[0];
  await go(accounts, `#/approvals/${gift.approvalRequestId}`);
  // Typed and not saved apart: his signature carries it.
  await accounts.locator('.fund-give input').fill('700');
  await accounts.locator('.btn.success').click();
  await accounts.waitForFunction(() => location.hash === '#/approvals');
  await go(accounts, '#/fellowship');
  await accounts.locator('tr .btn', { hasText: 'اتصرفت كاش' }).first().click();
  await accounts.locator('.modal .btn.primary').click();
  await accounts.waitForSelector('tbody .badge.green');
  await fits(accounts, 'the fund');
  await go(employee, '#/dashboard');
  await go(employee, '#/fellowship');
  const told = await employee.locator('.own-request').first().innerText();
  check('the person reads both figures and the day it was paid', told.includes('700') && told.includes('900') && told.includes('اتصرف كاش'));
  for (const page of [employee, owner, finance, accounts]) await page.context().close();
}

/** Five wrong tries: the page says to wait, and not that the name or the password is wrong. */
async function locked(browser) {
  const context = await browser.newContext({ viewport: { width: 375, height: 812 }, isMobile: true, hasTouch: true });
  const page = await context.newPage();
  await page.goto(base, { waitUntil: 'networkidle' });
  let said = '';
  for (let i = 0; i < 6; i += 1) {
    // Nobody else in this check signs in as her: the account stays locked for a while.
    await page.fill('input[name=employee_code]', 'samples');
    await page.fill('input[name=pin]', 'not-it-at-all');
    await Promise.all([page.waitForResponse((answer) => answer.url().endsWith('/api/auth/login') || answer.url().endsWith('/api/auth/pin')), page.click('.login-card button[type=submit]')]);
    await page.waitForTimeout(150);
    said = await page.locator('.login-card .error-text').innerText();
  }
  if (!/استنى ربع ساعة/.test(said)) fail('sign-in', `a locked account reads «${said}»`);
  await context.close();
}

/** A message to one department is really sent: written, confirmed, in the log and in somebody's bell. */
async function announcement(browser) {
  const check = (name, ok) => ok || fail('announcement', name);
  const context = await browser.newContext({ viewport: { width: 1366, height: 860 } });
  const page = await signIn(context, 'system');
  page.on('pageerror', (error) => fail('announcement', error.message));
  await page.evaluate(() => { location.hash = '#/announcements'; });
  await page.locator('#view textarea').fill('اجتماع القسم الساعة عشرة');
  await page.locator('#view select').first().selectOption({ label: 'كيمياء' });
  const write = async (answer) => {
    await page.locator('#view .btn.primary').first().click();
    await page.locator('.modal .btn', { hasText: answer }).click();
  };
  await write('إلغاء');
  await page.waitForTimeout(400);
  check('cancelling sends nothing', (await page.locator('#view tbody tr', { hasText: 'اجتماع القسم' }).count()) === 0);
  await write('إرسال');
  check('confirming sends it', await page.locator('#view tbody tr', { hasText: 'اجتماع القسم' }).waitFor({ timeout: 15000 }).then(() => true, () => false));
  await context.close();
  const other = await browser.newContext({ viewport: { width: 375, height: 812 }, isMobile: true, hasTouch: true });
  const employee = await signIn(other, 'employee');
  await employee.evaluate(() => { location.hash = '#/notifications'; });
  check('and a person of that department reads it', await employee.getByText('اجتماع القسم الساعة عشرة').first().waitFor({ timeout: 15000 }).then(() => true, () => false));
  await other.close();
}

/** A holiday inside an approved leave gives its day back, and HR sets a person's free leave days. */
async function giveBack(browser) {
  const check = (name, ok, detail = '') => ok || fail('give back', `${name} ${detail && JSON.stringify(detail)}`);
  const open = async (role, phone) => {
    const context = await browser.newContext(phone ? { viewport: { width: 375, height: 812 }, isMobile: true, hasTouch: true } : { viewport: { width: 1366, height: 860 } });
    const page = await signIn(context, role);
    page.on('pageerror', (error) => fail(`give back ${role}`, error.message));
    page.ask = (method, url, body) => page.evaluate(async ([how, where, what]) => {
      const answer = await fetch(where, { method: how, headers: { 'x-requested-with': 'fetch', 'content-type': 'application/json' }, body: what && JSON.stringify(what) });
      return answer.json();
    }, [method, url, body]);
    page.go = async (hash) => {
      await page.evaluate((to) => { location.hash = to; }, hash);
      await page.waitForLoadState('networkidle');
      await page.waitForFunction(() => !document.querySelector('#view .skeleton, #view.refreshing'));
    };
    return page;
  };
  const [manager, system, hr] = [await open('manager', true), await open('system'), await open('hr')];
  // Sunday to Tuesday of a week far from what the other checks use.
  const day = new Date(Date.now() + 150 * 86400000);
  while (day.getUTCDay() !== 0) day.setUTCDate(day.getUTCDate() + 1);
  const at = (n) => new Date(day.getTime() + n * 86400000).toISOString().slice(0, 10);
  const regular = (await hr.ask('GET', '/api/meta')).leaveTypes.find((type) => type.key === 'regular').id;
  const sent = await manager.ask('POST', '/api/leaves', { leave_type_id: regular, start_date: at(0), end_date: at(2), reason: 'سفر' });
  check('the manager asks for three days', sent.days === 3, sent);
  for (let i = 0; i < 4; i += 1) if ((await system.ask('POST', `/api/approvals/${sent.approvalRequestId}/decide`, { decision: 'approve' })).status !== 'pending') break;
  const his = async () => (await manager.ask('GET', '/api/leaves')).items.find((item) => item.id === sent.id);
  const before = await his();
  check('and they are approved', before.status === 'approved', before);

  await hr.go('#/holidays');
  const year = at(1).slice(0, 4);
  while ((await hr.locator('.cal-years h2').innerText()) !== year) {
    await hr.locator('.cal-years .icon-btn').nth(1).click();
    await hr.waitForFunction((to) => document.querySelector('.cal-years h2')?.textContent === to, year);
  }
  const cell = hr.locator('.cal-month').nth(Number(at(1).slice(5, 7)) - 1).locator('button.cal-day', { hasText: new RegExp(`^${Number(at(1).slice(8))}$`) });
  await cell.click();
  const note = hr.locator('.modal .cal-touch');
  await note.waitFor();
  const name = `${before.employee.nameAr}`;
  check('before saving, HR reads how many people and whose leave', /يخصهم: \d+/.test(await note.innerText()) && (await note.innerText()).includes(name), await note.innerText());
  check('and nothing was saved by reading', (await his()).days === 3);
  await hr.locator('.modal input').first().fill('عيد المتصفح');
  await hr.locator('.modal-foot .btn.primary').click();
  await hr.locator('.toast.success', { hasText: 'إجازات اتحسبت من جديد: 1' }).waitFor({ timeout: 15000 }).catch(() => fail('give back', 'saving does not say whose leave changed'));
  check('the leave is two days', (await his()).days === 2, await his());
  await manager.go('#/notifications');
  check('the manager reads it on his phone, in plain words', (await manager.locator('#view').innerText()).includes('بقى إجازة رسمية، فرجعلك يوم في رصيدك'), (await manager.locator('#view').innerText()).slice(0, 300));
  await hr.waitForFunction(() => !document.querySelector('#view.refreshing') && !document.querySelector('.modal'));
  await hr.locator('.cal-row', { hasText: 'عيد المتصفح' }).getByText('حذف').click();
  const question = hr.locator('.modal');
  await question.waitFor();
  check('deleting it says so before', (await question.innerText()).includes(name), await question.innerText());
  await question.locator('.btn.danger').click();
  await hr.waitForFunction(() => !document.querySelector('.modal'));
  await hr.waitForLoadState('networkidle');
  check('and the third day is his leave again', (await his()).days === 3);

  // The free leave days: on the form, and on the card in one step.
  await hr.go('#/employees/new');
  const field = hr.locator('.field', { hasText: 'أيام إجازة من غير خصم' }).filter({ has: hr.locator('select') });
  const first = () => field.locator('option').first().innerText();
  const department = hr.locator('.field', { hasText: 'القسم *' }).locator('select');
  check('with no department yet, the form does not guess a number', (await first()) === 'الرقم العام: حسب القسم', await first());
  await department.selectOption({ label: 'كيمياء' });
  const chemists = await first();
  await department.selectOption({ label: 'كول سنتر' });
  check('the form shows the general number of his department, with its period', /الرقم العام: يوم في الأسبوع/.test(chemists) && /الرقم العام: ولا يوم في الأسبوع/.test(await first()), [chemists, await first()]);
  await hr.locator('.type-chip', { hasText: 'مندوب' }).click();
  check('and asks nothing of the kind of a representative', !(await field.isVisible()));
  await hr.go('#/employees/20');
  await hr.locator('.tab', { hasText: 'الإجازات' }).click();
  const list = hr.locator('.card', { hasText: 'أيام إجازة من غير خصم' }).locator('select');
  await list.click();
  await hr.locator('.list-option', { hasText: /^يومين في الأسبوع$/ }).click();
  await hr.waitForSelector('.toast.success');
  await hr.waitForFunction(() => [...document.querySelectorAll('.free-leave b')].some((el) => el.textContent === 'يومين في الأسبوع'), null, { timeout: 15000 }).catch(() => fail('give back', 'the card does not show the number that was chosen'));
  check('one choice on the card saves it', (await hr.ask('GET', '/api/employees/20')).employee.freeLeave.own === 2);
  await hr.go('#/employees/20/edit');
  check('and the edit form has it', (await field.locator('select').inputValue()) === '2');
  for (const page of [manager, system, hr]) await page.context().close();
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
  // ONLY=actions leaves the walk through every page out, while working on this file; ONLY=lists runs that one alone.
  const jobs = (process.env.ONLY ? [] : Object.keys(ROLES)).flatMap((role) => [() => walk(browser, role, true), () => walk(browser, role, false)]);
  const flows = { actions, newEmployee, payPages, openDay, representative, loansAndFund, announcement, locked, lists, calendar, report, giveBack };
  for (const [name, flow] of Object.entries(flows)) if (!process.env.ONLY || process.env.ONLY === 'actions' || process.env.ONLY === name) jobs.push(() => flow(browser));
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
console.log(`${Object.keys(ROLES).length} roles, ${PAGES.length} pages, phone and computer: no errors, nothing cut off.`);
console.log(`The list under a field was opened and read ${listsRead} times.`);
