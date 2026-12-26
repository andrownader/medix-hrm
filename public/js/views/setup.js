import { api } from '../api.js';
import i18n from '../i18n.js';
import { h, icon, field, input, select, toast, brandMark } from '../ui.js';

const t = (key, fallback) => i18n.t(key, fallback);

/**
 * First run: the owner creates the admin account themselves. No password is
 * shipped with the app, and nothing here is prefilled.
 */
export function renderSetup({ onSuccess }) {
  const companyAr = input({ name: 'companyAr', placeholder: 'شركة النيل للتقنية' });
  const companyEn = input({ name: 'companyEn', placeholder: 'Nile Technology' });
  const fullName = input({ name: 'fullName', placeholder: 'اسمك الكامل' });
  const email = input({ type: 'email', name: 'email', placeholder: 'you@company.com' });
  const phone = input({ name: 'phone', placeholder: '01xxxxxxxxx' });
  const password = input({ type: 'password', name: 'password', placeholder: '••••••••••' });
  const confirm = input({ type: 'password', name: 'confirm', placeholder: '••••••••••' });
  const timezone = select({
    value: 'Africa/Cairo',
    options: ['Africa/Cairo', 'Asia/Riyadh', 'Asia/Dubai', 'Europe/London', 'UTC'].map((zone) => ({
      value: zone,
      label: zone,
    })),
  });
  const errorBox = h('div', { class: 'error-text', hidden: true });
  const submit = h('button', { class: 'btn primary block lg', type: 'submit' }, 'إنشاء الحساب وبدء التشغيل');

  const form = h(
    'form',
    {
      onsubmit: async (event) => {
        event.preventDefault();
        errorBox.hidden = true;
        if (password.value !== confirm.value) {
          errorBox.hidden = false;
          errorBox.textContent = 'كلمتا المرور غير متطابقتين';
          return;
        }
        if (password.value.length < 10) {
          errorBox.hidden = false;
          errorBox.textContent = 'كلمة المرور يجب أن تكون ١٠ أحرف على الأقل، وتحتوي حروفاً وأرقاماً';
          return;
        }
        submit.disabled = true;
        submit.textContent = 'جارٍ الإنشاء…';
        try {
          const result = await api.setup({
            companyNameAr: companyAr.value.trim(),
            companyNameEn: companyEn.value.trim() || companyAr.value.trim(),
            fullName: fullName.value.trim(),
            email: email.value.trim(),
            phone: phone.value.trim(),
            password: password.value,
            timezone: timezone.value,
          });
          toast('تم إنشاء الحساب. هذه بياناتك الحقيقية الآن.', 'success', 5000);
          await onSuccess(result.user);
        } catch (error) {
          errorBox.hidden = false;
          errorBox.textContent = error.message || 'تعذّر إكمال الإعداد';
        } finally {
          submit.disabled = false;
          submit.textContent = 'إنشاء الحساب وبدء التشغيل';
        }
      },
    },
    h(
      'div',
      { class: 'field-row' },
      field('اسم الشركة (بالعربية)', companyAr),
      field('اسم الشركة (بالإنجليزية)', companyEn),
    ),
    h('div', { class: 'field-row' }, field('اسمك', fullName), field('الهاتف', phone)),
    field('البريد الإلكتروني — سيكون اسم الدخول', email),
    h('div', { class: 'field-row' }, field('كلمة المرور', password), field('تأكيد كلمة المرور', confirm)),
    field('المنطقة الزمنية', timezone),
    h(
      'div',
      { class: 'hint', style: { marginBlockEnd: '10px' } },
      'كلمة المرور: ١٠ أحرف على الأقل، حروف وأرقام. لا نرسل كلمات المرور في المحادثات، ولا توجد كلمة مرور افتراضية في هذا النظام.',
    ),
    errorBox,
    submit,
  );

  return h(
    'div',
    { class: 'login-wrap' },
    h(
      'aside',
      { class: 'login-aside' },
      h(
        'div',
        {},
        h(
          'div',
          { style: { display: 'flex', alignItems: 'center', gap: '12px', fontWeight: '800', fontSize: '18px' } },
          brandMark({ size: 44, light: true }),
        ),
        h('h1', { style: { fontSize: '30px' } }, 'أول تشغيل — أنشئ حساب المدير'),
        h('p', {}, 'قاعدة البيانات جديدة وفارغة. الحساب الذي تنشئه هنا هو مدير النظام، ومنه تضيف الفروع والأقسام والموظفين.'),
        h(
          'div',
          { class: 'login-features' },
          [
            ['لا كلمة مرور افتراضية', 'أنت من يختار البريد وكلمة المرور، ولا تُرسل عبر المحادثات.'],
            ['بيانات فارغة', 'لا موظفين ولا سجلات حضور. تبدأ بشركتك الحقيقية.'],
            ['النسخ الاحتياطي', 'قاعدة البيانات ملف واحد، وله نسخ احتياطي يومي — التفاصيل في دليل النشر.'],
          ].map(([title, text]) =>
            h(
              'div',
              { class: 'login-feature' },
              h('span', { class: 'tick' }, '✓'),
              h('span', {}, h('b', {}, title), h('div', { style: { fontSize: '12.5px', color: '#93a7cd' } }, text)),
            ),
          ),
        ),
      ),
      h('div', { style: { fontSize: '12.5px', color: '#7e92b8' } }, 'MEDIX — تثبيت جديد'),
    ),
    h(
      'div',
      { class: 'login-main' },
      h(
        'div',
        { class: 'login-card' },
        h('h2', {}, 'إعداد أول مرة'),
        h('div', { class: 'sub' }, 'هذه البيانات تُحفظ في قاعدة البيانات على السيرفر، وليست في المتصفح.'),
        form,
      ),
    ),
  );
}
