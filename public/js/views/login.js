import { api } from '../api.js';
import i18n from '../i18n.js';
import { h, icon, toast, field, input, brandMark } from '../ui.js';

const t = (key, fallback) => i18n.t(key, fallback);

const DEMO = [
  { labelAr: 'مدير النظام', labelEn: 'Super Admin', email: 'admin@smarthrm.local', password: 'Admin@12345' },
  { labelAr: 'مدير الموارد البشرية', labelEn: 'HR Manager', email: 'hr@smarthrm.local', password: 'Hr@12345' },
  { labelAr: 'مدير قسم', labelEn: 'Department Manager', email: 'manager@smarthrm.local', password: 'Manager@12345' },
  { labelAr: 'موظف', labelEn: 'Employee', email: 'employee@smarthrm.local', password: 'Employee@12345' },
];

/**
 * A first-time PIN (or one HR just reset) has to be replaced before the app
 * opens. The employee already proved the old PIN by signing in with it.
 */
/**
 * Forced password change.
 *
 * Bootstrap accounts start with a shared password, so the first thing that happens
 * when one signs in is choosing their own. The server refuses every other call
 * until this is done.
 */
export function renderPasswordChange({ user, onSuccess, onCancel }) {
  const currentInput = input({ type: 'password', name: 'current_password', autocomplete: 'current-password' });
  const nextInput = input({ type: 'password', name: 'new_password', autocomplete: 'new-password' });
  const confirmInput = input({ type: 'password', name: 'confirm_password', autocomplete: 'new-password' });
  const errorBox = h('div', { class: 'error-text', hidden: true });
  const submit = h('button', { class: 'btn primary block lg', type: 'submit' }, t('pwd.save'));

  const form = h(
    'form',
    {
      onsubmit: async (event) => {
        event.preventDefault();
        errorBox.hidden = true;
        if (nextInput.value !== confirmInput.value) {
          errorBox.hidden = false;
          errorBox.textContent = t('pwd.mismatch');
          return;
        }
        submit.disabled = true;
        submit.textContent = t('common.loading');
        try {
          await api.changePassword(currentInput.value, nextInput.value);
          toast(t('pwd.saved'), 'success', 2500);
          await onSuccess();
        } catch (error) {
          errorBox.hidden = false;
          errorBox.textContent = error.message || t('err.generic');
        } finally {
          submit.disabled = false;
          submit.textContent = t('pwd.save');
        }
      },
    },
    h('div', { class: 'sub', style: { marginBlockEnd: '14px' } }, t('pwd.forcedSub')),
    field(t('pwd.current'), currentInput),
    field(t('pwd.new'), nextInput),
    field(t('pwd.confirm'), confirmInput),
    h('div', { class: 'hint', style: { marginBlock: '8px' } }, t('pwd.rules')),
    errorBox,
    h('div', { style: { marginBlockStart: '16px' } }, submit),
    onCancel
      ? h(
          'button',
          { class: 'btn ghost block', type: 'button', style: { marginBlockStart: '8px' }, onclick: onCancel },
          t('common.cancel'),
        )
      : null,
  );

  return h(
    'div',
    { class: 'login-main' },
    h('div', { class: 'login-card' }, h('h2', {}, t('pwd.forcedTitle')), form),
  );
}

export function renderPinChange({ user, onSuccess, onCancel }) {
  const currentInput = input({ type: 'password', inputmode: 'numeric', name: 'current_pin', placeholder: '••••' });
  const nextInput = input({ type: 'password', inputmode: 'numeric', name: 'new_pin', placeholder: '••••' });
  const confirmInput = input({ type: 'password', inputmode: 'numeric', name: 'confirm_pin', placeholder: '••••' });
  const errorBox = h('div', { class: 'error-text', hidden: true });
  const submit = h('button', { class: 'btn primary block lg', type: 'submit' }, t('pin.save'));

  const form = h(
    'form',
    {
      onsubmit: async (event) => {
        event.preventDefault();
        errorBox.hidden = true;
        if (nextInput.value.trim() !== confirmInput.value.trim()) {
          errorBox.hidden = false;
          errorBox.textContent = t('pin.mismatch');
          return;
        }
        submit.disabled = true;
        submit.textContent = t('common.loading');
        try {
          await api.changePin(currentInput.value.trim(), nextInput.value.trim());
          toast(t('pin.saved'), 'success', 2500);
          await onSuccess();
        } catch (error) {
          errorBox.hidden = false;
          errorBox.textContent = error.message || t('err.generic');
        } finally {
          submit.disabled = false;
          submit.textContent = t('pin.save');
        }
      },
    },
    h('div', { class: 'sub', style: { marginBlockEnd: '14px' } }, t('pin.forcedSub')),
    field(t('pin.current'), currentInput),
    field(t('pin.new'), nextInput),
    field(t('pin.confirm'), confirmInput),
    h('div', { class: 'hint', style: { marginBlock: '8px' } }, t('pin.rules')),
    errorBox,
    h('div', { style: { marginBlockStart: '16px' } }, submit),
    onCancel
      ? h(
          'button',
          {
            class: 'btn ghost block',
            type: 'button',
            style: { marginBlockStart: '8px' },
            onclick: onCancel,
          },
          t('common.cancel'),
        )
      : null,
  );

  return h(
    'div',
    { class: 'login-main' },
    h(
      'div',
      { class: 'login-card' },
      h('h2', {}, t('pin.forcedTitle')),
      user?.employee
        ? h('div', { class: 'sub' }, `${user.employee.firstNameAr} ${user.employee.lastNameAr} · ${user.employee.code}`)
        : null,
      form,
    ),
  );
}

// The status the caller fetched (company name, demo flag). Kept so a language
// switch can rebuild the page without another round trip, and so the card is
// never built twice inside one load.
let setupStatusCache = null;

export function renderLogin({ onSuccess, prefill, status } = {}) {
  const codeInput = input({ name: 'employee_code', placeholder: 'EMP-0000', autocomplete: 'username' });
  const pinInput = input({ type: 'password', inputmode: 'numeric', name: 'pin', placeholder: '••••', autocomplete: 'current-password' });
  const emailInput = input({ type: 'text', name: 'email', placeholder: 'username', autocomplete: 'username' });
  const passwordInput = input({ type: 'password', name: 'password', placeholder: '••••••••' });
  // Switching language rebuilds the page, so whatever was typed (and any error
  // already showing) comes back with it instead of being wiped.
  let mode = prefill?.mode === 'email' ? 'email' : 'code';
  let errorKey = prefill?.error || null;
  if (status) setupStatusCache = status;
  const setupInfo = setupStatusCache || {};
  const setupCompany = setupInfo.company || {};
  const companyName =
    i18n.lang === 'ar'
      ? setupCompany.name_ar || setupCompany.name_en
      : setupCompany.name_en || setupCompany.name_ar;
  const isDemo = Boolean(setupInfo.demoInstall || setupInfo.demoEnabled);
  if (prefill) {
    if (prefill.code) codeInput.value = prefill.code;
    if (prefill.pin) pinInput.value = prefill.pin;
    if (prefill.email) emailInput.value = prefill.email;
    if (prefill.password) passwordInput.value = prefill.password;
  }
  // Demo chips and the demo footer belong on a demo install only. On a real one
  // they advertise accounts that do not exist. Everything here is known before
  // the first paint: fetching it afterwards and re-building the card re-created
  // the logo element and moved the lockup while the page was already on screen.
  const footerNote = h('div', { hidden: !isDemo, style: { fontSize: '12.5px', color: '#7e92b8' } }, t('login.footer'));
  const companyLine = h('div', { class: 'login-company' }, companyName || '');
  // The lab's own mark, on the start side of its name: right in Arabic, and
  // mirrored to the left in English because the row follows the direction.
  const cardCompany = h(
    'div',
    { class: 'login-brand-company', hidden: !companyName },
    companyName
      ? h('img', { class: 'login-lab-mark', src: '/assets/lab-mark.png', alt: '', decoding: 'sync' })
      : '',
    h('span', { class: 'login-brand-company-name' }, companyName || ''),
  );
  const footLine = h(
    'div',
    { class: 'login-foot', hidden: !companyName },
    companyName ? `${companyName} · MEDIX` : '',
  );
  const card = h('div', { class: 'login-card' });

  // One form is built per paint, with its own submit button, error box and
  // links. Building both forms and picking one left the shared nodes attached to
  // the form that was thrown away, so the employee form had no submit button.
  function buildForm() {
    const errorBox = h('div', { class: 'error-text', hidden: true });
    if (errorKey) {
      errorBox.hidden = false;
      errorBox.textContent = t(errorKey);
    }
    const submit = h('button', { class: 'btn primary block lg', type: 'submit' }, t('login.submit'));
    const forgotHint = h('div', { class: 'login-forgot-hint', hidden: true }, t('login.forgotHint'));
    const forgotLink = h(
      'button',
      {
        class: 'login-forgot',
        type: 'button',
        onclick: () => {
          forgotHint.hidden = !forgotHint.hidden;
        },
      },
      mode === 'code' ? t('login.forgotPin') : t('login.forgot'),
    );
    const toggle = h(
      'button',
      {
        class: 'btn ghost block login-mode',
        type: 'button',
        style: { marginBlockStart: '8px' },
        onclick: () => {
          mode = mode === 'code' ? 'email' : 'code';
          paint();
        },
      },
      mode === 'code' ? t('login.useEmail') : t('login.useCode'),
    );

    async function send(request) {
      errorBox.hidden = true;
      submit.disabled = true;
      submit.textContent = t('common.loading');
      try {
        const result = await request();
        errorKey = null;
        await finish(result.user);
      } catch (error) {
        errorKey =
          error.status === 401 ? (mode === 'code' ? 'err.unauthorizedPin' : 'err.unauthorized') : null;
        errorBox.hidden = false;
        errorBox.textContent = errorKey ? t(errorKey) : error.message || t('err.generic');
      } finally {
        submit.disabled = false;
        submit.textContent = t('login.submit');
      }
    }

    const fields =
      mode === 'code'
        ? [field(t('login.code'), codeInput), field(t('login.pin'), pinInput)]
        : [field(t('login.identifier'), emailInput), field(t('login.password'), passwordInput)];

    return h(
      'form',
      {
        onsubmit: (event) => {
          event.preventDefault();
          send(() =>
            mode === 'code'
              ? api.loginWithCode(codeInput.value.trim(), pinInput.value.trim())
              : api.login(emailInput.value.trim(), passwordInput.value),
          );
        },
      },
      ...fields,
      errorBox,
      h('div', { style: { marginBlockStart: '18px' } }, submit),
      toggle,
      forgotLink,
      forgotHint,
    );
  }

  function paint() {
    const demos =
      mode === 'email' && isDemo
        ? h(
            'div',
            { class: 'demo-accounts' },
            h('div', { class: 'title' }, t('login.demo')),
            h(
              'div',
              { class: 'demo-grid' },
              DEMO.map((account) =>
                h(
                  'button',
                  {
                    type: 'button',
                    class: 'demo-chip',
                    onclick: () => {
                      emailInput.value = account.email;
                      passwordInput.value = account.password;
                      emailInput.focus();
                    },
                  },
                  h('b', {}, i18n.lang === 'ar' ? account.labelAr : account.labelEn),
                  h('span', {}, account.email),
                ),
              ),
            ),
          )
        : null;

    card.replaceChildren(
      h('div', { class: 'login-brand' }, brandMark({ size: 46, subtitle: true }), cardCompany),
      h('h2', {}, t('login.title')),
      h('div', { class: 'sub' }, mode === 'code' ? t('login.subCode') : t('login.sub')),
      buildForm(),
      demos || '',
    );
  }

  async function finish(user) {
    // The language picked here is the person's preference from now on, so the
    // app opens in it and the server copy is updated for their next sign-in.
    try {
      await api.prefs({ locale: i18n.lang });
    } catch {
      /* the app still opens in the chosen language; the stored copy can lag */
    }
    if (user?.mustChangePin) {
      const holder = card.parentElement;
      holder.replaceChildren(renderPinChange({ user, onSuccess: () => onSuccess(user) }));
      return;
    }
    await onSuccess(user);
  }

  paint();

  // The same toggle the signed-in app uses, so a person can read the sign-in
  // screen in their own language before they have an account session.
  const langSwitch = h(
    'div',
    { class: 'lang-toggle', role: 'group', 'aria-label': t('common.language') },
    ...['ar', 'en'].map((lang) =>
      h(
        'button',
        {
          type: 'button',
          class: i18n.lang === lang ? 'active' : '',
          'aria-pressed': i18n.lang === lang ? 'true' : 'false',
          onclick: () => {
            if (i18n.lang === lang) return;
            i18n.setLang(lang);
            rerender();
          },
        },
        lang === 'ar' ? 'ع' : 'EN',
      ),
    ),
  );

  const wrap = h(
    'div',
    { class: 'login-wrap' },
    h('div', { class: 'login-lang' }, langSwitch),
    h(
      'aside',
      { class: 'login-aside' },
      h(
        'div',
        {},
        brandMark({ size: 46, light: true }),
        companyLine,
        h('h1', {}, t('login.heroTitle')),
        h('p', {}, t('login.heroText')),
        h(
          'div',
          { class: 'login-features' },
          ['login.f1', 'login.f2', 'login.f3', 'login.f4'].map((key) =>
            h('div', { class: 'login-feature' }, h('span', { class: 'tick' }, '✓'), h('span', {}, t(key))),
          ),
        ),
      ),
      footerNote,
    ),
    h('div', { class: 'login-main' }, card, footLine),
  );

  // A language switch rebuilds the whole page from scratch, which is the only
  // way every string on it (card, panel, footer, hints) changes together and
  // the document direction flips with it.
  function rerender() {
    wrap.replaceWith(
      renderLogin({
        onSuccess,
        prefill: {
          mode,
          code: codeInput.value,
          pin: pinInput.value,
          email: emailInput.value,
          password: passwordInput.value,
          error: errorKey,
        },
      }),
    );
  }

  return wrap;
}

export { toast, icon };
