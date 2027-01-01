/** The moment a paper was made, as its foot says it. */
export function printedAt() {
  const stamp = new Intl.DateTimeFormat('ar-EG-u-nu-latn', {
    day: '2-digit',
    month: 'long',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    timeZone: 'Africa/Cairo',
  }).format(new Date());
  return stamp.replace('،', ' ·');
}

/**
 * A PDF as an answer. «طباعة» asks with `?open=1` and the browser shows it in its own
 * tab, ready to print; without it the same file is saved.
 */
export function sendPdf(ctx, buffer, filename) {
  ctx.res.writeHead(200, {
    'content-type': 'application/pdf',
    'content-disposition': `${ctx.query.get('open') ? 'inline' : 'attachment'}; filename="${filename}"`,
    'content-length': buffer.length,
    'cache-control': 'no-store',
  });
  ctx.res.end(buffer);
  return undefined;
}
