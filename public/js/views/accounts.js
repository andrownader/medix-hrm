import { api } from '../api.js';
import i18n from '../i18n.js';
import { h, card, pageHead, emptyState, toast, input, select, field, icon, printLetterhead, printFootline, confirmDialog, employeePicker, pagination } from '../ui.js';

const t = (key, fallback) => i18n.t(key, fallback);

const pageLabel = (page) => (i18n.lang === 'ar' ? page.labelAr : page.labelEn);
const roleLabel = (account) => (i18n.lang === 'ar' ? account.roleAr : account.roleEn);

function accountName(account) {
  const person = i18n.lang === 'ar' ? account.employeeNameAr : account.employeeNameEn;
  return person || account.username || account.email || `#${account.id}`;
}

/** A name and a password on a slip, shown once. */
function passwordSlip(ctx, { title, name, login, password }) {
  return h(
    'div',
    { class: 'print-slip' },
    printLetterhead({ title, user: ctx.user, company: ctx.meta?.company }),
    h('div', { class: 'slip-title' }, i18n.pick(ctx.meta?.company || {}, 'name')),
    name ? h('div', { class: 'slip-name' }, name) : null,
    h('div', { class: 'slip-row' }, h('span', {}, t('acc.username')), h('b', {}, login || '')),
    h('div', { class: 'slip-row' }, h('span', {}, t('acc.password')), h('b', { class: 'slip-pin' }, password)),
    h('div', { class: 'slip-note' }, t('acc.passwordOnce')),
    printFootline({ user: ctx.user }),
    h('div', { class: 'btn-row no-print' }, h('button', { class: 'btn ghost sm', type: 'button', onclick: () => window.print() }, t('common.print'))),
  );
}

/**
 * Accounts: who signs in, as what, and what he opens.
 *
 * A manager's account comes from his employee file, so this page sends you to
 * «المنصب» on his card for one. Only an owner or a system manager is made here on
 * his own. The role brings the pages; ticks saved for one account are an exception,
 * and are marked as one.
 */
export async function renderAccounts(ctx) {
  const container = h('div', {});
  let data = null;
  let catalogue = [];
  let groups = [];
  const openEditors = new Set();
  const slips = new Map();
  const state = { search: '', role: '', page: 1 };
  const PAGE = 12;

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
        openEditors.delete(account.id);
        toast(t('acc.saved'), 'success', 2500);
        await load();
      } catch (error) {
        toast(error.message || t('err.generic'), 'error', 5000);
      } finally {
        saveButton.disabled = false;
      }
    };

    // One step back to what the role opens; from then on he follows it again.
    const presetButton = h('button', { class: 'btn ghost sm', type: 'button' }, t('acc.followRole'));
    presetButton.onclick = async () => {
      presetButton.disabled = true;
      try {
        await api.patch(`/api/users/${account.id}/pages`, { role: true });
        openEditors.delete(account.id);
        toast(t('acc.followsRole'), 'success', 2500);
        await load();
      } catch (error) {
        toast(error.message || t('err.generic'), 'error', 5000);
        presetButton.disabled = false;
      }
    };

    const actions = () =>
      h(
        'div',
        { class: 'btn-row', style: { marginBlockStart: '10px' } },
        saveButton,
        account.custom ? presetButton : null,
        h(
          'button',
          { class: 'btn ghost sm', onclick: () => { openEditors.delete(account.id); editor.hidden = true; } },
          t('common.cancel'),
        ),
      );

    editor.append(h('div', { class: 'people-note' }, icon('shield', { size: 18 }), h('span', {}, t('acc.exceptionHint'))), tickGrid(selected, () => {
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

    const act = async (button, work, done) => {
      button.disabled = true;
      try {
        await work();
        if (done) toast(done, 'success', 2500);
        await load();
      } catch (error) {
        toast(error.message || t('err.generic'), 'error', 6000);
        button.disabled = false;
      }
    };
    const actionButton = (label, onclick) => h('button', { class: 'btn ghost sm', type: 'button', onclick: (event) => onclick(event.currentTarget) }, label);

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
        h('span', { class: 'badge navy plain' }, roleLabel(account)),
        account.isActive ? null : h('span', { class: 'badge red' }, t('acc.disabled')),
        account.custom ? h('span', { class: 'badge orange' }, t('acc.exception')) : null,
        account.mismatch ? h('span', { class: 'badge red' }, t(`acc.mismatch.${account.mismatch}`)) : null,
        summary,
      ),
      h(
        'div',
        { class: 'btn-row', style: { marginBlockStart: '10px' } },
        account.employeeId ? actionButton(t('acc.position'), () => openPosition(account.employeeId)) : null,
        toggle,
        // A forgotten password locks a manager out for good. This hands him a
        // temporary one, shown once, and he changes it at the next sign-in.
        actionButton(t('set.resetPassword'), async (button) => {
          const ok = await confirmDialog({ title: t('set.resetPassword'), text: `${accountName(account)} — ${t('set.resetPasswordConfirm')}`, confirmLabel: t('set.resetPassword') });
          if (!ok) return;
          await act(button, async () => {
            const result = await api.resetUserPassword(account.id);
            slips.set(account.id, passwordSlip(ctx, { title: t('set.resetPassword'), name: accountName(account), login: result.username || result.email, password: result.password }));
          }, t('set.resetPasswordDone'));
        }),
        actionButton(account.isActive ? t('set.disable') : t('set.enable'), async (button) => {
          if (account.isActive) {
            const ok = await confirmDialog({ title: t('acc.disableTitle'), text: `${accountName(account)} — ${t('acc.disableText')}`, confirmLabel: t('set.disable'), danger: true });
            if (!ok) return;
          }
          await act(button, () => api.updateUser(account.id, { is_active: !account.isActive }), t('common.saved'));
        }),
        account.isActive
          ? null
          : actionButton(t('acc.delete'), async (button) => {
              const ok = await confirmDialog({ title: t('acc.delete'), text: `${accountName(account)} — ${t('acc.deleteText')}`, confirmLabel: t('acc.delete'), danger: true });
              if (ok) await act(button, () => api.del(`/api/users/${account.id}`), t('acc.deleted'));
            }),
      ),
      slips.get(account.id) || null,
      editor,
    );
  }

  /** «المنصب» on his card: the one place that makes a manager. */
  function openPosition(employeeId) {
    sessionStorage.setItem('hrm.tab.employee', 'position');
    ctx.navigate(`#/employees/${employeeId}`);
  }

  function managerCard(people) {
    const picker = employeePicker({
      value: '',
      searchPlaceholder: t('common.searchEmployee'),
      options: [{ value: '', label: t('common.selectEmployee') }].concat(people.map((person) => ({ value: person.id, label: `${i18n.pick(person, 'name')} · ${person.code}` }))),
    });
    return card({
      title: t('acc.managerTitle'),
      sub: t('acc.managerSub'),
      body: h(
        'div',
        { class: 'grid', style: { gap: '10px' } },
        field(t('common.employee'), picker.wrap),
        h('div', { class: 'btn-row' }, h('button', {
          class: 'btn primary sm',
          type: 'button',
          onclick: () => {
            if (picker.value()) openPosition(picker.value());
            else toast(t('common.selectEmployee'), 'error');
          },
        }, t('acc.openPosition'))),
      ),
    });
  }

  function createCard() {
    const username = input({ placeholder: t('acc.username'), autocomplete: 'off' });
    const email = input({ type: 'email', placeholder: t('acc.email'), autocomplete: 'off' });
    const role = select({
      options: (data.roles || []).filter((item) => item.standsAlone).map((item) => ({ value: item.key, label: i18n.pick(item, 'name') })),
      value: 'owner',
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
          slipHolder.replaceChildren(passwordSlip(ctx, { title: t('acc.standAlone'), login: result.user.username || result.user.email, password: result.password }));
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
      title: t('acc.standAlone'),
      sub: t('acc.standAloneSub'),
      body: h(
        'div',
        { class: 'grid', style: { gap: '10px' } },
        h('div', { class: 'grid cols-2', style: { gap: '10px' } },
          field(t('acc.username'), username),
          field(t('acc.email'), email),
        ),
        field(t('position.title'), role),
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
    drawList();
  }

  const pager = h('div', {});
  const listBox = h('div', { class: 'grid', style: { gap: '10px' } });
  function drawList() {
    const wanted = state.search.trim().toLowerCase();
    const items = (data.items || []).filter(
      (account) =>
        (!state.role || account.role === state.role) &&
        (!wanted || [account.employeeNameAr, account.employeeNameEn, account.employeeCode, account.username, account.email].filter(Boolean).join(' ').toLowerCase().includes(wanted)),
    );
    state.page = Math.min(state.page, Math.max(1, Math.ceil(items.length / PAGE)));
    pager.replaceChildren(...(items.length > PAGE ? [pagination({ page: state.page, pageSize: PAGE, total: items.length, onChange: (page) => { state.page = page; drawList(); } })] : []));
    listBox.replaceChildren(...(items.length ? items.slice((state.page - 1) * PAGE, state.page * PAGE).map(accountRow) : [emptyState(t(data.items.length ? 'common.noMatches' : 'acc.empty'), '', 'shield')]));
  }

  await load();
  const count = (key) => (data.items || []).filter((account) => account.role === key).length;
  container.append(
    card({
      title: `${t('acc.list')} · ${i18n.fmtNumber((data.items || []).length)}`,
      body: h(
        'div',
        { class: 'grid', style: { gap: '14px' } },
        h(
          'div',
          { class: 'toolbar' },
          h('div', { class: 'search-wrap' }, icon('search'), h('input', { class: 'input', type: 'search', placeholder: t('common.searchEmployee'), 'aria-label': t('common.searchEmployee'), oninput: (event) => { state.search = event.target.value; state.page = 1; drawList(); } })),
          select({
            'aria-label': t('position.title'),
            options: [{ value: '', label: `${t('position.title')}: ${t('common.all')}` }].concat((data.roles || []).map((item) => ({ value: item.key, label: `${i18n.pick(item, 'name')} (${i18n.fmtNumber(count(item.key))})` }))),
            onChange: (value) => { state.role = value; state.page = 1; drawList(); },
          }),
        ),
        listBox,
        pager,
      ),
    }),
  );
  const people = (await api.employees({ pageSize: 200 }).catch(() => ({ items: [] }))).items || [];

  return h(
    'div',
    {},
    pageHead({ title: t('acc.title'), sub: t('acc.pageSub') }),
    h('div', { class: 'grid', style: { gap: '16px' } }, container, h('div', { class: 'grid cols-2' }, managerCard(people), createCard()), credentialsCard()),
  );
}
