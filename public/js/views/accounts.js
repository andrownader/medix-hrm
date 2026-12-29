import { api } from '../api.js';
import i18n from '../i18n.js';
import { h, card, pageHead, emptyState, toast, input, select, field, icon, printLetterhead, printFootline } from '../ui.js';

const t = (key, fallback) => i18n.t(key, fallback);

const pageLabel = (page) => (i18n.lang === 'ar' ? page.labelAr : page.labelEn);
const roleLabel = (account) => (i18n.lang === 'ar' ? account.roleAr : account.roleEn);

function accountName(account) {
  const person = i18n.lang === 'ar' ? account.employeeNameAr : account.employeeNameEn;
  return person || account.username || account.email || `#${account.id}`;
}

/**
 * Accounts and the pages each one may open.
 *
 * One page: create an account at the top, then for each account tick the pages
 * it opens. The ticks are what the server enforces; the role is only a preset
 * that fills them in.
 */
export async function renderAccounts(ctx) {
  const container = h('div', {});
  let data = null;
  let catalogue = [];
  let groups = [];
  const openEditors = new Set();

  function buildGroups() {
    groups = [];
    for (const page of catalogue) {
      let group = groups.find((item) => item.key === page.group);
      if (!group) {
        group = { key: page.group, pages: [] };
        groups.push(group);
      }
      group.pages.push(page);
    }
  }

  function tickGrid(selected, onChange) {
    return h(
      'div',
      { class: 'page-groups' },
      groups.map((group) =>
        h(
          'div',
          { class: 'page-group' },
          h('div', { class: 'page-group-title' }, t(group.key)),
          h(
            'div',
            { class: 'page-ticks' },
            group.pages.map((page) =>
              h(
                'label',
                { class: 'page-tick' },
                h('input', {
                  type: 'checkbox',
                  checked: selected.has(page.key),
                  onchange: (event) => {
                    if (event.target.checked) selected.add(page.key);
                    else selected.delete(page.key);
                    onChange?.(selected);
                  },
                }),
                h('span', {}, pageLabel(page)),
              ),
            ),
          ),
        ),
      ),
    );
  }

  function accountRow(account) {
    const selected = new Set(account.pages || []);
    const editor = h('div', { class: 'page-editor', hidden: !openEditors.has(account.id) });
    const summary = h(
      'span',
      { class: 'muted' },
      `${t('acc.pagesCount')}: ${i18n.fmtNumber((account.pages || []).length)}`,
    );

    const saveButton = h(
      'button',
      { class: 'btn primary sm' },
      t('acc.savePages'),
    );
    saveButton.onclick = async () => {
      saveButton.disabled = true;
      try {
        await api.updateUserPages(account.id, [...selected]);
        toast(t('acc.saved'), 'success', 2500);
        await load();
      } catch (error) {
        toast(error.message || t('err.generic'), 'error', 5000);
      } finally {
        saveButton.disabled = false;
      }
    };

    const presetButton = h(
      'button',
      { class: 'btn ghost sm' },
      t('acc.applyRole'),
    );
    presetButton.onclick = () => {
      const preset = ((data.roles || []).find((item) => item.key === account.role) || {}).pages || [];
      selected.clear();
      for (const key of preset) selected.add(key);
      editor.replaceChildren(tickGrid(selected), actions());
      summary.textContent = `${t('acc.pagesCount')}: ${i18n.fmtNumber(selected.size)}`;
    };

    const actions = () =>
      h(
        'div',
        { class: 'btn-row', style: { marginBlockStart: '10px' } },
        saveButton,
        presetButton,
        h(
          'button',
          { class: 'btn ghost sm', onclick: () => { openEditors.delete(account.id); editor.hidden = true; } },
          t('common.cancel'),
        ),
      );

    editor.append(tickGrid(selected, () => {
      summary.textContent = `${t('acc.pagesCount')}: ${i18n.fmtNumber(selected.size)}`;
    }), actions());

    const toggle = h(
      'button',
      { class: 'btn ghost sm' },
      icon('shield', { size: 15 }),
      t('acc.editPages'),
    );
    toggle.onclick = () => {
      const next = editor.hidden;
      editor.hidden = !next;
      if (next) openEditors.add(account.id);
      else openEditors.delete(account.id);
    };

    return h(
      'div',
      { class: 'acc-row' },
      h(
        'div',
        { class: 'acc-head' },
        h('div', { class: 'acc-identity' },
          h('b', {}, accountName(account)),
          h('span', { class: 'muted' }, [account.employeeCode, account.username || account.email].filter(Boolean).join(' · ')),
        ),
        h('span', { class: 'badge' }, roleLabel(account)),
        account.isActive ? null : h('span', { class: 'badge muted' }, t('acc.disabled')),
        summary,
        toggle,
      ),
      editor,
    );
  }

  function createCard() {
    const username = input({ placeholder: t('acc.username'), autocomplete: 'off' });
    const email = input({ type: 'email', placeholder: t('acc.email'), autocomplete: 'off' });
    const role = select({
      options: (data.roles || []).map((item) => ({
        value: item.key,
        label: i18n.lang === 'ar' ? item.nameAr : item.nameEn,
      })),
      value: 'employee',
    });
    const slipHolder = h('div', {});
    const button = h('button', { class: 'btn primary sm' }, t('acc.create'));
    button.onclick = async () => {
      button.disabled = true;
      try {
        const result = await api.createUser({
          username: username.value.trim(),
          email: email.value.trim(),
          role: role.value,
        });
        username.value = '';
        email.value = '';
        if (result.password) {
          slipHolder.replaceChildren(
            h(
              'div',
              { class: 'print-slip' },
              printLetterhead({ title: t('acc.newAccount'), user: ctx.user, company: ctx.meta?.company }),
              h('div', { class: 'slip-title' }, i18n.pick(ctx.meta?.company || {}, 'name')),
              h('div', { class: 'slip-row' }, h('span', {}, t('acc.username')), h('b', {}, result.user.username || result.user.email || '')),
              h('div', { class: 'slip-row' }, h('span', {}, t('acc.password')), h('b', { class: 'slip-pin' }, result.password)),
              h('div', { class: 'slip-note' }, t('acc.passwordOnce')),
              printFootline({ user: ctx.user }),
              h('div', { class: 'btn-row no-print' },
                h('button', { class: 'btn ghost sm', onclick: () => window.print() }, t('common.print'))),
            ),
          );
        }
        toast(t('acc.created'), 'success', 2500);
        await load();
      } catch (error) {
        toast(error.message || t('err.generic'), 'error', 5000);
      } finally {
        button.disabled = false;
      }
    };

    return card({
      title: t('acc.newAccount'),
      body: h(
        'div',
        { class: 'grid', style: { gap: '10px' } },
        h('div', { class: 'grid', style: { gap: '10px', gridTemplateColumns: '1fr 1fr' } },
          field(t('acc.username'), username),
          field(t('acc.email'), email),
        ),
        field(t('acc.role'), role),
        h('div', { class: 'hint' }, t('acc.rolePresetHint')),
        h('div', { class: 'btn-row' }, button),
        slipHolder,
      ),
    });
  }

  /**
   * The sign-in sheet: one temporary password per employee, made in one pass.
   *
   * It is generated here, on the server, and shown once — the same rule as a new
   * account's slip. Pressing the button again makes a fresh set, so a sheet left
   * on a desk stops working the moment it is replaced.
   */
  function credentialsCard() {
    const holder = h('div', {});
    const button = h('button', { class: 'btn primary sm' }, t('acc.sheetButton'));
    button.onclick = async () => {
      button.disabled = true;
      try {
        const result = await api.credentialSheet();
        const items = result.items || [];
        if (!items.length) {
          toast(t('acc.sheetEmpty'), 'error', 4000);
          return;
        }
        holder.replaceChildren(
          h(
            'div',
            { class: 'print-slip' },
            printLetterhead({ title: t('acc.sheetTitle'), user: ctx.user, company: ctx.meta?.company }),
            h('div', { class: 'slip-title' }, t('acc.sheetTitle')),
            h('div', { class: 'slip-note' }, t('acc.sheetIntro')),
            h(
              'table',
              { class: 'sheet-table' },
              h('thead', {}, h('tr', {},
                h('th', {}, t('acc.colCode')),
                h('th', {}, t('acc.colName')),
                h('th', {}, t('acc.colUsername')),
                h('th', {}, t('acc.colPassword')))),
              h('tbody', {}, items.map((row) => h('tr', {},
                h('td', { class: 'mono' }, row.code),
                h('td', {}, row.nameAr || row.nameEn),
                h('td', { class: 'mono' }, row.username),
                h('td', { class: 'mono pw' }, row.password)))),
            ),
            h('div', { class: 'slip-note' }, t('acc.sheetFooter')),
            printFootline({ user: ctx.user }),
            h('div', { class: 'btn-row no-print' },
              h('button', { class: 'btn ghost sm', onclick: () => window.print() }, t('common.print'))),
          ),
        );
        toast(t('acc.sheetReady'), 'success', 4000);
      } catch (error) {
        toast(error.message || t('err.generic'), 'error', 5000);
      } finally {
        button.disabled = false;
      }
    };
    return card({
      title: t('acc.sheetCard'),
      body: h('div', { class: 'grid', style: { gap: '10px' } },
        h('div', { class: 'hint' }, t('acc.sheetHint')),
        h('div', { class: 'btn-row' }, button),
        holder),
    });
  }

  async function load() {
    data = await api.users();
    catalogue = data.catalogue || [];
    buildGroups();
    const rows = (data.items || []).map(accountRow);
    container.replaceChildren(
      card({
        title: t('acc.list'),
        body: rows.length ? h('div', { class: 'grid', style: { gap: '10px' } }, rows) : emptyState(t('acc.empty'), '', 'shield'),
      }),
    );
  }

  await load();

  return h(
    'div',
    {},
    pageHead({ title: t('acc.title'), sub: t('acc.sub') }),
    h('div', { class: 'grid', style: { gap: '16px' } }, createCard(), credentialsCard(), container),
  );
}
