/**
 * CSV cell sanitizer for client-side exports.
 *
 * Beyond quoting, a cell whose text begins with = + - @ (or a tab/CR) is
 * interpreted as a formula by Excel/LibreOffice when the file opens —
 * the classic CSV injection vector. Prefixing a single quote is the
 * standard mitigation (OWASP CSV Injection).
 */
export function csvCell(value: unknown): string {
  let s = value === null || value === undefined ? '' : String(value);
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return `"${s.replace(/"/g, '""')}"`;
}
