/**
 * Display formatting shared by pages and components — no side effects.
 * Amounts are whole US dollars; canisters store money as integer cents.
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

/** How long ago `ms` was: "Just now", "5m ago", "3h ago", "2d ago", "2mo ago". */
export function relativeTime(ms: number, now: number = Date.now()): string {
  const mins = Math.floor((now - ms) / 60_000);
  if (mins < 1) return "Just now";
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days}d ago`;
  return `${Math.floor(days / 30)}mo ago`;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "2024-06-01" → "Jun 1, 2024". Parsed as text, so no timezone shift. "" → "". */
export function formatIsoDate(iso: string): string {
  if (!iso) return "";
  const [y, m, d] = iso.split("-");
  return `${MONTHS[parseInt(m, 10) - 1]} ${parseInt(d, 10)}, ${y}`;
}
