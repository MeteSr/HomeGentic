/**
 * Invite codes for the pilot's free trial: 90 days of Pro (homeowners) or
 * ContractorPro (contractors) as a Stripe trial on the normal price, with no
 * card up front. Only people the owner invites get one; there is no public
 * trial.
 *
 * A code is `hgt2-<p|c>-<id>-<yyyymmdd>-<signature>`: the plan (p = Pro, c =
 * ContractorPro), an id the owner picks for the person (6-24 lowercase
 * letters and digits), the last day (UTC) the code can start a trial, and
 * the first 128 bits of HMAC-SHA-256 over the rest with the voice Worker's
 * TRIAL_INVITE_SECRET, in hex. The Worker checks the signature and the date,
 * refuses ids listed in TRIAL_REVOKED_IDS, and lets each code start one
 * trial, for one account. The owner makes codes with
 * `node scripts/ops/trial-invites.mjs` (30 days by default). Codes from
 * before the expiry date (`hgt1-…`) are no longer accepted.
 *
 * Uses Web Crypto only, so it runs in the browser, Workers and Node.
 */

export const TRIAL_DAYS = 90;

export type TrialTier = "Pro" | "ContractorPro";
export interface TrialInvite {
  tier: TrialTier;
  id: string;
  /** The last day (UTC, YYYY-MM-DD) the code can start a trial. */
  expiresOn: string;
}

/** How long a new code lasts unless the owner says otherwise. */
export const INVITE_DAYS = 30;

const PREFIX = "hgt2";
const MIN_SECRET = 32;
const DAY_MS = 86_400_000;
const ID_RE = /^[a-z0-9]{6,24}$/;
const CODE_RE = /^hgt2-([pc])-([a-z0-9]{6,24})-(\d{8})-([0-9a-f]{32})$/;
const LETTER: Record<TrialTier, string> = { Pro: "p", ContractorPro: "c" };

/** "YYYY-MM-DD" for a real calendar day, else null. */
function realDay(y: string, m: string, d: string): string | null {
  const t = Date.UTC(Number(y), Number(m) - 1, Number(d));
  const iso = new Date(t).toISOString().slice(0, 10);
  return iso === `${y}-${m}-${d}` ? iso : null;
}

/** The plan, id and last day in a well-formed code, without checking its signature. */
export function parseTrialInvite(code: unknown): TrialInvite | null {
  if (typeof code !== "string" || code.length > 100) return null;
  const m = CODE_RE.exec(code.trim().toLowerCase());
  if (!m) return null;
  const expiresOn = realDay(m[3].slice(0, 4), m[3].slice(4, 6), m[3].slice(6, 8));
  if (!expiresOn) return null;
  return { tier: m[1] === "p" ? "Pro" : "ContractorPro", id: m[2], expiresOn };
}

/** True once the invite's last day (UTC) has passed. */
export function trialInviteExpired(invite: TrialInvite, now = Date.now()): boolean {
  return now >= Date.parse(`${invite.expiresOn}T00:00:00Z`) + DAY_MS;
}

/** The ids in TRIAL_REVOKED_IDS (comma or space separated). */
export function revokedTrialIds(list: string | undefined): Set<string> {
  return new Set((list ?? "").toLowerCase().split(/[\s,]+/).filter(Boolean));
}

async function sign(body: string, secret: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, [
    "sign",
  ]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(body)));
  return Array.from(mac.slice(0, 16), (b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Make the code for one invited person (the owner's script). `expiresOn` is
 * the last day it can be used (YYYY-MM-DD, UTC); by default INVITE_DAYS from `now`.
 */
export async function makeTrialInvite(
  tier: TrialTier,
  id: string,
  secret: string,
  expiresOn?: string,
  now = Date.now(),
): Promise<string> {
  if (!secret || secret.length < MIN_SECRET)
    throw new Error(`TRIAL_INVITE_SECRET must be at least ${MIN_SECRET} characters`);
  if (!ID_RE.test(id)) throw new Error("id must be 6 to 24 lowercase letters and digits");
  if (!LETTER[tier]) throw new Error("tier must be Pro or ContractorPro");
  const last = expiresOn ?? new Date(now + INVITE_DAYS * DAY_MS).toISOString().slice(0, 10);
  const parts = /^(\d{4})-(\d{2})-(\d{2})$/.exec(last);
  const day = parts && realDay(parts[1], parts[2], parts[3]);
  if (!day) throw new Error("expiry must be a real date, YYYY-MM-DD");
  if (trialInviteExpired({ tier, id, expiresOn: day }, now)) throw new Error("expiry must not be in the past");
  const body = `${PREFIX}-${LETTER[tier]}-${id}-${day.replace(/-/g, "")}`;
  return `${body}-${await sign(body, secret)}`;
}

/** The invite in `code` when its signature is right for `secret`, else null. */
export async function verifyTrialInvite(code: unknown, secret: string | undefined): Promise<TrialInvite | null> {
  if (!secret || secret.length < MIN_SECRET) return null;
  const invite = parseTrialInvite(code);
  if (!invite) return null;
  const normal = (code as string).trim().toLowerCase();
  const body = normal.slice(0, normal.lastIndexOf("-"));
  const given = normal.slice(normal.lastIndexOf("-") + 1);
  const want = await sign(body, secret);
  // Compare every character, so the time taken says nothing about the match.
  let diff = 0;
  for (let i = 0; i < want.length; i++) diff |= want.charCodeAt(i) ^ given.charCodeAt(i);
  return diff === 0 ? invite : null;
}

/** The link to send an invited person. */
export function trialInviteLink(appOrigin: string, code: string): string {
  return `${appOrigin.replace(/\/+$/, "")}/trial?code=${encodeURIComponent(code)}`;
}
