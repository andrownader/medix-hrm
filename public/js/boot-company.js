// The company name on the boot screen: one small request running alongside the
// module bundle, so it costs nothing on first paint. Kept as an external file
// because the page's CSP (script-src 'self') blocks inline scripts.
fetch('/api/setup/status')
  .then((r) => (r.ok ? r.json() : null))
  .then((s) => {
    const company = (s && s.company) || {};
    const name = document.documentElement.lang === 'ar' ? company.name_ar : company.name_en;
    if (!name) return;
    const el = document.getElementById('boot-company');
    if (!el) return;
    // The line is already in the layout, so filling it cannot move the lockup.
    el.textContent = name;
  })
  .catch(() => {});
