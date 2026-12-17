/**
 * Display formatting shared by pages and components — no side effects.
 * Amounts are whole US dollars; canisters store money as integer cents.
 * The money and date formats live in @homegentic/shared/format, so the
 * mobile app and the assistant tools say amounts the same way.
 */
export { formatDollars, formatCents, formatCentsExact, formatIsoDate } from "@homegentic/shared/format";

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

