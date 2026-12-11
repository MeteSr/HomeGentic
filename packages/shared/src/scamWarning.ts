/**
 * What HomeGentic never asks for, said in every email and on the Support
 * page (ICPSwap audit 2026-12-11, F7: after an incident, attackers send fake
 * refund, recovery and "migration" messages).
 */
export const SCAM_WARNING =
  "HomeGentic will never ask for your recovery phrase or passkey, and never sends refund, account recovery or migration links by direct message. Payment links only go to checkout.stripe.com or invoice.stripe.com. If a message asks for any of these, don't click it and tell us at support@homegentic.app.";

/** `msg` with SCAM_WARNING at the end of its text and inside its HTML body. Idempotent. */
export function withScamWarning<T extends { text: string; html: string }>(msg: T): T {
  if (msg.text.includes(SCAM_WARNING)) return msg;
  const line = `<p style="font-size:12px;color:#6B6B6B;margin:16px 0 0">${SCAM_WARNING}</p>`;
  const i = msg.html.lastIndexOf("</body>");
  const html = i >= 0 ? msg.html.slice(0, i) + line + msg.html.slice(i) : msg.html + line;
  return { ...msg, text: msg.text ? `${msg.text}\n\n${SCAM_WARNING}` : SCAM_WARNING, html };
}
