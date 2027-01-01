import { api } from '../api.js';
import i18n from '../i18n.js';
import { h, clear, icon, toast } from '../ui.js';

const t = (key, fallback) => i18n.t(key, fallback);

/**
 * Bulk employee import: upload the sheet, see exactly what it would do, decide
 * row by row, then commit the records. Logins are a separate, explicit second
 * step so a data load never creates 130 accounts by accident.
 */
export async function renderImportEmployees(ctx) {
  const writesPay = (ctx.user?.permissions || []).includes('employees.pay_manage');
  const container = h('div', {});
  let preview = null;
  let decisions = {};

  const fileName = h('span', { class: 'hint' }, t('imp.noFile', 'مفيش ملف مختار'));
  const fileInput = h('input', {
    type: 'file',
    accept: '.xlsx',
    style: { display: 'none' },
    onchange: () => {
      const file = fileInput.files && fileInput.files[0];
      fileName.textContent = file ? file.name : t('imp.noFile', 'مفيش ملف مختار');
      fileName.style.color = file ? 'var(--text)' : 'var(--muted)';
    },
  });
  const pickBtn = h(
    'button',
    { class: 'btn ghost', type: 'button', onclick: () => fileInput.click() },
    icon('download', { size: 16 }),
    t('imp.pick', 'اختار الملف'),
  );
  const previewBtn = h('button', { class: 'btn primary', type: 'button' }, t('imp.preview', 'معاينة الملف'));

  const results = h('div', {});

  // The template is a download, not a page. A plain link to an .xlsx works on a
  // desktop browser but not on a phone: some mobile browsers open an unknown
  // binary in a blank tab instead of saving it. So the click fetches the file and
  // saves it with a real filename, and the href stays as the fallback for any
  // browser that blocks the fetch.
  const TEMPLATE_URL = '/api/imports/employees/template';
  const TEMPLATE_NAME = 'MEDIX-employee-import-template.xlsx';
  const templateLink = h('a', { href: TEMPLATE_URL, download: TEMPLATE_NAME }, t('imp.template', 'تحميل القالب'));
  // The codes the sheet asks for, so nobody hunts for them screen by screen.
  const codesLink = h(
    'a',
    { href: '/api/imports/employees/codes.xlsx', download: 'MEDIX-import-codes.xlsx', class: 'btn ghost sm' },
    t('imp.codes', 'أكواد الفروع والأقسام والشفتات'),
  );
  templateLink.addEventListener('click', async (event) => {
    event.preventDefault();
    try {
      const response = await fetch(TEMPLATE_URL, { credentials: 'same-origin' });
      if (!response.ok) throw new Error(`status ${response.status}`);
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const save = document.createElement('a');
      save.href = url;
      save.download = TEMPLATE_NAME;
      document.body.appendChild(save);
      save.click();
      save.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
      toast(t('imp.templateSaved', 'القالب نزل على جهازك'), 'success');
    } catch {
      window.location.href = TEMPLATE_URL;
    }
  });

  const card = h(
    'div',
    { class: 'card' },
    h(
      'div',
      { class: 'card-body' },
      h(
        'div',
        { class: 'hint', style: { marginBlockEnd: '4px' } },
        t('imp.hint', 'الملف لازم يكون بنفس أعمدة القالب. الصفوف اللي فيها مشكلة مش هتتنفذ، وهتظهر لك بأسبابها.'),
      ),
      h(
        'div',
        { class: 'hint', style: { marginBlockEnd: '14px' } },
        `${t('imp.needTemplate', 'محتاج القالب؟')} `,
        templateLink,
        ' · ',
        codesLink,
      ),
      h('div', { class: 'people-note', style: { marginBlockEnd: '14px' } }, icon('wallet', { size: 18 }), h('span', {}, t(writesPay ? 'impPay.optional' : 'impPay.none'))),
      h('div', { class: 'toolbar' }, fileInput, pickBtn, fileName, previewBtn),
      results,
    ),
  );

  const head = h(
    'div',
    { class: 'page-head' },
    h(
      'div',
      {},
      h('h1', {}, t('imp.title', 'استيراد الموظفين من إكسل')),
      h('p', { class: 'page-sub' }, t('imp.sub', 'ارفع القالب، راجع كل صف، وبعدها نفّذ')),
    ),
  );

  async function readFile(file) {
    const buffer = await file.arrayBuffer();
    let binary = '';
    const bytes = new Uint8Array(buffer);
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    }
    return btoa(binary);
  }

  previewBtn.addEventListener('click', async () => {
    const file = fileInput.files && fileInput.files[0];
    if (!file) {
      toast(t('imp.pickFile', 'اختار ملف الإكسل الأول'), 'error');
      return;
    }
    previewBtn.disabled = true;
    previewBtn.textContent = t('common.loading', '...');
    try {
      const file64 = await readFile(file);
      preview = await api.importPreview({ file: file64, filename: file.name });
      decisions = {};
      drawPreview();
    } catch (error) {
      toast(error.message || t('err.generic', 'حصل خطأ'), 'error');
    } finally {
      previewBtn.disabled = false;
      previewBtn.textContent = t('imp.preview', 'معاينة الملف');
    }
  });

  function statusCell(row) {
    if (row.status === 'error') return h('span', { class: 'pill danger' }, t('imp.bad', 'فيه مشكلة'));
    if (row.status === 'existing') return h('span', { class: 'pill' }, t('imp.exists', 'موجود بالفعل — هيتخطى'));
    return h('span', { class: 'pill ok' }, t('imp.newRow', 'جديد'));
  }

  function drawPreview() {
    clear(results);
    const { summary, rows } = preview;

    const stats = h(
      'div',
      { class: 'grid cols-4', style: { marginBlockStart: '16px', marginBlockEnd: '4px' } },
      ...[
        [t('imp.total', 'صفوف'), summary.total, 'var(--text)'],
        [t('imp.newRow', 'جديد'), summary.new, 'var(--ok, #1a7f5a)'],
        [t('imp.exists', 'موجود بالفعل'), summary.existing, 'var(--muted)'],
        [t('imp.bad', 'فيه مشكلة'), summary.errors, 'var(--danger)'],
      ].map(([label, value, color]) =>
        h(
          'div',
          { class: 'card card-pad', style: { background: 'var(--bg-soft)' } },
          h('div', { class: 'hint' }, label),
          h('div', { style: { fontSize: '22px', fontWeight: '800', color } }, String(value)),
        ),
      ),
    );

    const body = rows.map((row) =>
      h(
        'tr',
        {},
        h('td', {}, String(row.line)),
        h(
          'td',
          {},
          row.code
            ? `${row.code}${row.codeGenerated ? ` (${t('imp.codeAuto', 'تلقائي')})` : ''}`
            : '—',
        ),
        h('td', {}, i18n.lang === 'ar' ? row.name_ar || '—' : row.name_en || '—'),
        h('td', {}, row.department || '—'),
        h('td', {}, statusCell(row)),
        h(
          'td',
          {},
          row.errors && row.errors.length
            ? h('div', { class: 'hint', style: { color: 'var(--danger)' } }, row.errors.join(' · '))
            : row.warnings && row.warnings.length
              ? h('div', { class: 'hint', style: { color: 'var(--warn, #b54708)' } }, row.warnings.join(' · '))
              : row.status === 'existing'
              ? h(
                  'select',
                  {
                    class: 'select',
                    onchange: (event) => {
                      decisions[row.code] = event.target.value;
                    },
                  },
                  h('option', { value: 'skip' }, t('imp.skip', 'تخطي')),
                  h('option', { value: 'update' }, t('imp.update', 'تحديث بياناته')),
                )
              : h('span', { class: 'hint' }, '—'),
        ),
      ),
    );

    const table = h(
      'div',
      { class: 'table-wrap', style: { marginBlockStart: '12px' } },
      h(
        'table',
        { class: 'table' },
        h(
          'thead',
          {},
          h(
            'tr',
            {},
            ...['#', t('imp.code', 'الكود'), t('imp.name', 'الاسم'), t('imp.dept', 'القسم'), t('imp.status', 'الحالة'), t('imp.decision', 'القرار')].map((label) =>
              h('th', {}, label),
            ),
          ),
        ),
        h('tbody', {}, ...body),
      ),
    );

    const commitBtn = h('button', { class: 'btn primary', type: 'button' }, t('imp.commit', 'تنفيذ الاستيراد'));
    commitBtn.addEventListener('click', async () => {
      commitBtn.disabled = true;
      commitBtn.textContent = t('common.loading', '...');
      try {
        const runnable = rows.filter(
          (row) => row.status === 'new' || (row.status === 'existing' && decisions[row.code] === 'update'),
        );
        const commit = await api.importCommit({ rows: runnable, decisions });
        drawCommit(commit);
      } catch (error) {
        toast(error.message || t('err.generic', 'حصل خطأ'), 'error');
        commitBtn.disabled = false;
        commitBtn.textContent = t('imp.commit', 'تنفيذ الاستيراد');
      }
    });

    const runnableCount = rows.filter(
      (row) => row.status === 'new' || (row.status === 'existing' && decisions[row.code] === 'update'),
    ).length;
    // nothing to run means nothing to press: no red toast for a button that would do nothing
    if (!runnableCount) commitBtn.disabled = true;

    results.append(
      stats,
      table,
      h(
        'div',
        { class: 'toolbar', style: { marginBlockStart: '14px' } },
        commitBtn,
        h(
          'span',
          { class: 'hint' },
          `${t('imp.willCreate', 'هيتنفذ')}: ${runnableCount} · ${t('imp.accountsNote', 'الحسابات خطوة منفصلة بعد كده')}`,
        ),
      ),
    );
  }

  function drawCommit(commit) {
    clear(results);
    const { created, skipped, failed } = commit;
    results.append(
      h(
        'div',
        { class: 'card card-pad', style: { marginBlockStart: '16px' } },
        h('h3', {}, t('imp.done', 'خلص التنفيذ')),
        h(
          'div',
          { class: 'hint' },
          `${t('imp.created', 'اتضاف')}: ${created.length} · ${t('imp.skipped', 'اتخطى')}: ${skipped.length} · ${t('imp.failed', 'فشل')}: ${failed.length}`,
        ),
        created.some((row) => !row.updated) ? h('div', { class: 'people-note', style: { marginBlockStart: '12px' } }, icon('check', { size: 18 }), h('span', {}, t('impPay.told'))) : null,
        failed.length
          ? h('ul', { class: 'hint' }, ...failed.map((row) => h('li', {}, `${row.code}: ${(row.errors || []).join(' · ')}`)))
          : null,
        created.length
          ? h(
              'div',
              { style: { marginBlockStart: '12px' } },
              h(
                'div',
                { class: 'hint' },
                t(
                  'imp.accountsHint',
                  'الحسابات بتتعمل في خطوة تانية لوحدها، بكلمة سر مؤقتة لازم تتغير أول دخول.',
                ),
              ),
              h(
                'div',
                { style: { marginBlockStart: '10px' } },
                (() => {
                  const btn = h(
                    'button',
                    { class: 'btn primary', type: 'button' },
                    `${t('imp.makeAccounts', 'إنشاء حسابات الدخول')} (${created.length})`,
                  );
                  btn.addEventListener('click', async () => {
                    btn.disabled = true;
                    btn.textContent = t('common.loading', '...');
                    try {
                      const res = await api.importAccounts({ employee_ids: created.map((row) => row.employee_id) });
                      toast(`${t('imp.accountsDone', 'اتعملت حسابات')}: ${res.createdCount}`, 'success');
                      // the toast goes away; leave the count on the screen so it is still there later
                      const done = h(
                        'div',
                        { class: 'hint', style: { color: 'var(--ok, #1a7f5a)' } },
                        `${t('imp.accountsDone', 'اتعملت حسابات')}: ${res.createdCount} · ${t('imp.accountsTemp', 'كلمة السر المؤقتة لازم تتغير أول دخول')}`,
                      );
                      const shown = (res.created || []).filter((row) => row.password);
                      if (shown.length) {
                        const list = h(
                          'ul',
                          { class: 'hint' },
                          shown.map((row) => h('li', {}, `${row.username}: ${row.password}`)),
                        );
                        btn.replaceWith(done, list);
                      } else {
                        btn.replaceWith(done);
                      }
                    } catch (error) {
                      toast(error.message || t('err.generic', 'حصل خطأ'), 'error');
                      btn.disabled = false;
                      btn.textContent = t('imp.makeAccounts', 'إنشاء حسابات الدخول');
                    }
                  });
                  return btn;
                })(),
              ),
            )
          : null,
      ),
    );
  }

  container.append(head, card);
  return container;
}
