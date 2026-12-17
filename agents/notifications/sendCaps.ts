/**
 * Daily caps on the notification emails and texts the relay sends
 * (cycle-drain audit 2026-12-16, CD-16).
 *
 * Emails cost sender reputation and texts cost money, and several kinds can
 * be triggered by any account against another user (a homeowner linking a
 * contractor to a job, a new quote request reaching every matching
 * contractor). So each recipient gets at most a few of one kind a day, and
 * the relay as a whole has a daily ceiling. Push is free and isn't capped.
 *
 * Counters are in memory, like the SMS code limits in sms.ts: right for the
 * one Fly machine we run. A restart forgets them, which only ever lets a few
 * more through.
 */
import { reportFailure } from "./opsReport";

export type Channel = "email" | "sms";

/** Emails of one kind to one recipient per day. */
export const EMAIL_PER_RECIPIENT_KIND = 10;
/** new_lead emails per contractor per day (a busy area has many real leads). */
export const LEAD_EMAILS_PER_RECIPIENT = 25;
/** Texts of one kind to one recipient per day. */
export const SMS_PER_RECIPIENT_KIND = 5;

const DAY_MS = 24 * 3_600_000;
const MAX_TRACKED_KEYS = 100_000;

const envLimit = (v: string | undefined, fallback: number) => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
};
const relayDailyLimit = (channel: Channel) =>
  channel === "email"
    ? envLimit(process.env.NOTIFY_EMAIL_DAILY_LIMIT, 5_000)
    : envLimit(process.env.NOTIFY_SMS_DAILY_LIMIT, 300);

function recipientLimit(channel: Channel, kind: string): number {
  if (channel === "sms") return SMS_PER_RECIPIENT_KIND;
  return kind === "new_lead" ? LEAD_EMAILS_PER_RECIPIENT : EMAIL_PER_RECIPIENT_KIND;
}

const perKey = new Map<string, number[]>();
const relay: Record<Channel, number[]> = { email: [], sms: [] };
const reportedDay: Record<Channel, number> = { email: -1, sms: -1 };

/**
 * Counts one send of `kind` to `principal` on `channel` and returns true, or
 * returns false (counting nothing) when the recipient's or the relay's daily
 * cap is used.
 */
export function allowSend(channel: Channel, principal: string, kind: string, now = Date.now()): boolean {
  relay[channel] = relay[channel].filter((t) => now - t < DAY_MS);
  if (relay[channel].length >= relayDailyLimit(channel)) {
    const day = Math.floor(now / DAY_MS);
    if (reportedDay[channel] !== day) {
      reportedDay[channel] = day;
      void reportFailure(
        channel,
        `daily notification ${channel} cap reached (${relayDailyLimit(channel)}); later sends are skipped`,
        now,
      );
    }
    return false;
  }
  const key = `${channel}|${principal}|${kind}`;
  const recent = (perKey.get(key) ?? []).filter((t) => now - t < DAY_MS);
  if (recent.length >= recipientLimit(channel, kind)) {
    perKey.set(key, recent);
    return false;
  }
  if (perKey.size >= MAX_TRACKED_KEYS && !perKey.has(key)) {
    for (const [k, v] of perKey) if (!v.some((t) => now - t < DAY_MS)) perKey.delete(k);
  }
  recent.push(now);
  perKey.set(key, recent);
  relay[channel].push(now);
  return true;
}

export function resetSendCaps(): void {
  perKey.clear();
  relay.email = [];
  relay.sms = [];
  reportedDay.email = -1;
  reportedDay.sms = -1;
}
