/** CSV cell text: quote when needed, and keep spreadsheet formulas from running. */
export function csvEscape(value) {
  let str = value === null || value === undefined ? '' : String(value);
  const numeric = /^-?\d+(\.\d+)?$/.test(str);
  if (!numeric && /^[=+\-@\t]/.test(str)) str = `'${str}`;
  if (/[",\n\r]/.test(str)) return `"${str.replace(/"/g, '""')}"`;
  return str;
}
