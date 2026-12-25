/**
 * Invite codes for the pilot's free trial: 90 days of Pro (homeowners) or
 * ContractorPro (contractors) as a Stripe trial on the normal price, with no
 * card up front. Only people the owner invites get one; there is no public
 * trial.
 *
 * A code is `hgt1-<p|c>-<id>-<signature>`: the plan (p = Pro, c =
 * ContractorPro), an id the owner picks for the person (6-24 lowercase
 * letters and digits), and the first 128 bits of HMAC-SHA-256 over the rest
 * with the voice Worker's TRIAL_INVITE_SECRET, in hex. The Worker checks the
 * signature and lets each code start one trial, for one account. The owner
 * makes codes with `node scripts/ops/trial-invites.mjs`.
 *
 * Uses Web Crypto only, so it runs in the browser, Workers and Node.
 */

export const TRIAL_DAYS = 90;

export type TrialTier = "Pro" | "ContractorPro";
export interface TrialInvite {
  tier: TrialTier;
  id: string;
}

const PREFIX = "hgt1";
const MIN_SECRET = 32;
const ID_RE = /^[a-z0-9]{6,24}$/;
const CODE_RE = /^hgt1-([pc])-([a-z0-9]{6,24})-([0-9a-f]{32})$/;
const LETTER: Record<TrialTier, string> = { Pro: "p", ContractorPro: "c" };

/** The plan and id in a well-formed code, without checking its signature. */
export function parseTrialInvite(code: unknown): TrialInvite | null {
  if (typeof code !== "string" || code.length > 100) return null;
  const m = CODE_RE.exec(code.trim().toLowerCase());
  if (!m) return null;
  return { tier: m[1] === "p" ? "Pro" : "ContractorPro", id: m[2] };
}

async function sign(body: string, secret: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, [
    "sign",
  ]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(body)));
  return Array.from(mac.slice(0, 16), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** Make the code for one invited person (the owner's script). */
export async function makeTrialInvite(tier: TrialTier, id: string, secret: string): Promise<string> {
  if (!secret || secret.length < MIN_SECRET)
    throw new Error(`TRIAL_INVITE_SECRET must be at least ${MIN_SECRET} characters`);
  if (!ID_RE.test(id)) throw new Error("id must be 6 to 24 lowercase letters and digits");
  if (!LETTER[tier]) throw new Error("tier must be Pro or ContractorPro");
  const body = `${PREFIX}-${LETTER[tier]}-${id}`;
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
