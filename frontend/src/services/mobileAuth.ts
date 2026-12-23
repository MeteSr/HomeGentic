/**
 * Sign-in bridge for the mobile app (/mobile-auth).
 *
 * Internet Identity only talks to web pages, so the app opens this page in the
 * system's auth browser with the public half of a session key it generated.
 * The page asks II for a delegation to that key (II never sees the private
 * key, and neither does this page), then hands the chain back to the app by
 * redirecting to it. Because the request comes from this origin, the app's
 * principal is the same one the person has on the website.
 *
 * A URL parameter can't choose where the delegation goes, and any app may open
 * this page with its own key, so the return address is what keeps a session
 * from another app: iOS and Android open MOBILE_RETURN_LINK only in the app
 * that homegentic.app vouches for (scripts/appLinks.mjs), while any app can
 * claim the homegentic:// scheme (SA-14, security audit 2026-12-23).
 */
import type { DelegationChain } from "@icp-sdk/core/identity";

const APP_LINK_ORIGIN = "https://homegentic.app";
export const MOBILE_RETURN_LINK = `${APP_LINK_ORIGIN}/mobile-auth/return`;
export const MOBILE_RETURN_SCHEME = "homegentic://auth";

/** Longest session the app may ask for (II's own cap is 30 days). */
export const MAX_MOBILE_TTL_NS = BigInt(30 * 24 * 60 * 60) * BigInt(1_000_000_000);
const DEFAULT_MOBILE_TTL_NS = BigInt(8 * 60 * 60) * BigInt(1_000_000_000);

export interface MobileAuthRequest {
  /** DER-encoded Ed25519 public key of the app's session key. */
  publicKeyDer:  Uint8Array;
  maxTimeToLive: bigint;
}

// DER prefix of an Ed25519 SubjectPublicKeyInfo: SEQUENCE, AlgorithmIdentifier(1.3.101.112), BIT STRING.
const ED25519_DER_PREFIX = "302a300506032b6570032100";

/** Reads ?pubkey=<hex DER>&maxTimeToLive=<ns>; null when the key isn't an Ed25519 key. */
export function parseMobileAuthRequest(search: string): MobileAuthRequest | null {
  const params = new URLSearchParams(search);
  const hex = (params.get("pubkey") ?? "").trim().toLowerCase();
  if (!/^[0-9a-f]+$/.test(hex) || hex.length !== 88 || !hex.startsWith(ED25519_DER_PREFIX)) return null;
  const publicKeyDer = new Uint8Array(hex.match(/../g)!.map((b) => parseInt(b, 16)));

  let maxTimeToLive = DEFAULT_MOBILE_TTL_NS;
  const ttl = params.get("maxTimeToLive");
  if (ttl && /^\d+$/.test(ttl)) {
    const n = BigInt(ttl);
    if (n > BigInt(0)) maxTimeToLive = n < MAX_MOBILE_TTL_NS ? n : MAX_MOBILE_TTL_NS;
  }
  return { publicKeyDer, maxTimeToLive };
}

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

/** iOS gained https return addresses in 17.4; its auth browser names that version. */
function isSafariBefore17_4(userAgent: string): boolean {
  if (userAgent.includes("Android")) return false;
  const v = /Version\/(\d+)\.(\d+)/.exec(userAgent);
  return v !== null && (Number(v[1]) < 17 || (Number(v[1]) === 17 && Number(v[2]) < 4));
}

/**
 * Where a sign-in goes back to. `principalOrigin` is the origin the account
 * belongs to: a test deployment's accounts are separate, and the app has no
 * verified link for it, so those keep the scheme. The app works out the same
 * answer (signInReturnUri in mobile/src/auth/authUtils.ts).
 */
export function mobileReturnUri(principalOrigin: string, userAgent: string): string {
  return principalOrigin !== APP_LINK_ORIGIN || isSafariBefore17_4(userAgent) ? MOBILE_RETURN_SCHEME : MOBILE_RETURN_LINK;
}

/**
 * `returnUri` carrying the chain: base64 of DelegationChain.toJSON(), plus the
 * user's public key. On the https link it goes in the fragment, which no server
 * sees if a browser opens the link instead of the app.
 */
export function mobileRedirectUrl(chain: Pick<DelegationChain, "toJSON" | "publicKey">, returnUri: string): string {
  const params = new URLSearchParams({
    delegation: btoa(JSON.stringify(chain.toJSON())),
    pubkey: toHex(new Uint8Array(chain.publicKey)),
  });
  return `${returnUri}${returnUri === MOBILE_RETURN_LINK ? "#" : "?"}${params}`;
}
