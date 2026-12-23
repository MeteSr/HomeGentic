/**
 * Notification email through Resend (https://resend.com/docs/api-reference/emails/send-email).
 *
 * Configured by RESEND_API_KEY and NOTIFY_EMAIL_FROM (e.g.
 * "HomeGentic <notifications@homegentic.app>"); APP_URL is the web app's
 * origin for links. Without RESEND_API_KEY email is off: emailConfigured()
 * is false and the Settings email rows are hidden.
 *
 * Every send carries an Idempotency-Key derived from the outbox event, so a
 * relay that crashes mid-poll and resends doesn't email anyone twice.
 */
import { REQUEST_TIMEOUT_MS } from "./deadline";
import type { PushPayload } from "./types";
import { webPathFor } from "./links";
import { withScamWarning } from "../../packages/shared/src/scamWarning";

export function emailConfigured(): boolean {
  return !!process.env.RESEND_API_KEY;
}

export function appUrl(): string {
  return (process.env.APP_URL ?? "https://homegentic.app").replace(/\/$/, "");
}

export const escapeHtml = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export interface EmailMessage {
  subject: string;
  text:    string;
  html:    string;
}

export function renderEmail(payload: PushPayload): EmailMessage {
  const link     = `${appUrl()}${webPathFor(payload.route)}`;
  const settings = `${appUrl()}/settings?tab=notifications`;
  // #724: successor-claim emails go out whatever the settings say.
  const footerText = payload.required
    ? "This is about a successor claim on a home record, so HomeGentic sends it whatever your notification settings are."
    : `You're getting this because of your notification settings. Change them: ${settings}`;
  const footerHtml = payload.required
    ? escapeHtml(footerText)
    : `You're getting this because of your notification settings.
<a href="${escapeHtml(settings)}" style="color:#6B6B6B">Change them</a>.`;
  const text = [
    payload.body,
    "",
    `Open HomeGentic: ${link}`,
    "",
    footerText,
  ].join("\n");
  const html = `<!doctype html><html><body style="font-family:system-ui,sans-serif;color:#141414;line-height:1.5">
<p style="font-size:16px;margin:0 0 16px">${escapeHtml(payload.body)}</p>
<p style="margin:0 0 24px"><a href="${escapeHtml(link)}" style="color:#2B34FF">Open HomeGentic</a></p>
<p style="font-size:12px;color:#6B6B6B;margin:0">${footerHtml}</p>
</body></html>`;
  return { subject: payload.title, text, html };
}

/** Send one notification email. Throws on a non-2xx response. */
export async function sendEmail(to: string, payload: PushPayload, idempotencyKey: string): Promise<void> {
  await sendRawEmail(to, renderEmail(payload), idempotencyKey);
}

/**
 * Send a rendered email, with any extra headers (e.g. List-Unsubscribe).
 * No-op without RESEND_API_KEY. Throws on a non-2xx response.
 */
export async function sendRawEmail(
  to: string, msg: EmailMessage, idempotencyKey: string, headers?: Record<string, string>,
): Promise<void> {
  const key = process.env.RESEND_API_KEY;
  if (!key) return;
  // ICPSwap audit F7: every email says what HomeGentic never asks for.
  msg = withScamWarning(msg);
  const res = await fetch("https://api.resend.com/emails", {
    method:  "POST",
    signal:  AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    headers: {
      Authorization:     `Bearer ${key}`,
      "Content-Type":    "application/json",
      "Idempotency-Key": idempotencyKey,
    },
    body: JSON.stringify({
      from:    process.env.NOTIFY_EMAIL_FROM ?? "HomeGentic <notifications@homegentic.app>",
      to:      [to],
      subject: msg.subject,
      text:    msg.text,
      html:    msg.html,
      ...(headers ? { headers } : {}),
    }),
  });
  if (!res.ok) {
    throw new Error(`Resend ${res.status}: ${(await res.text()).slice(0, 200)}`);
  }
}
