/**
 * Display formatting shared by the web app, the mobile app and the assistant
 * tools: no side effects. Amounts are whole US dollars or integer cents, as
 * the canisters store them.
 */

/** 1234.4 → "$1,234" */
export function formatDollars(dollars: number): string {
  return "$" + Math.round(dollars).toLocaleString("en-US");
}

/** 123_456 cents → "$1,235" */
export function formatCents(cents: number): string {
  return formatDollars(cents / 100);
}

/** 123_456 cents → "$1,234.56" (bills, fees, payments: amounts shown to the cent) */
export function formatCentsExact(cents: number): string {
  return "$" + (cents / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "2024-06-01" → "Jun 1, 2024". Parsed as text, so no timezone shift. "" → "". */
export function formatIsoDate(iso: string): string {
  if (!iso) return "";
  const [y, m, d] = iso.split("-");
  return `${MONTHS[parseInt(m, 10) - 1]} ${parseInt(d, 10)}, ${y}`;
}

/** UTC midnight of a real "YYYY-MM-DD" date, or null. */
export function isoDateMs(date: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!m) return null;
  const ms = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return new Date(ms).toISOString().startsWith(date) ? ms : null;
}
