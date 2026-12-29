// The stored language has to settle the direction before anything paints,
// otherwise an English reader sees the Arabic layout for a moment.
try {
  if (localStorage.getItem('hrm.lang') === 'en') {
    document.documentElement.lang = 'en';
    document.documentElement.dir = 'ltr';
  }
  // And the theme, or a dark reader is shown a white page first.
  if (localStorage.getItem('hrm.theme') === 'dark') document.documentElement.dataset.theme = 'dark';
} catch (e) {}
