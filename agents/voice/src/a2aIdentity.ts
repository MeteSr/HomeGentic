/**
 * HomeGentic's own agent identity (Phase 2, piece 2; docs/CONTRACTOR_AGENTS.md).
 *
 * When HomeGentic's assistant talks to a contractor's agent, the contractor
 * needs to know the request really came from HomeGentic. Two public things
 * let it check, both signed with one Ed25519 key (Worker secret
 * A2A_SIGNING_KEY, base64 PKCS#8):
 *
 *  - Web Bot Auth: every outbound request carries an HTTP Message Signature
 *    (RFC 9421) over @method, @authority, @path, a Content-Digest of the
 *    body and the Signature-Agent header, tag "web-bot-auth". Signature-Agent names our origin, whose key directory
 *    (/.well-known/http-message-signatures-directory) lists the public key.
 *  - A signed A2A Agent Card (/.well-known/agent-card.json): a JWS over the
 *    card's canonical JSON (RFC 8785), with jku pointing at the directory.
 *
 * Only WebCrypto is used, so this runs in the Worker and in Node.
 */

export interface PublicJwk {
  kty: "OKP";
  crv: "Ed25519";
  x: string;
}

export interface SigningKey {
  privateKey: CryptoKey;
  jwk: PublicJwk;
  /** RFC 7638 thumbprint of jwk. */
  kid: string;
}

export const DIRECTORY_PATH = "/.well-known/http-message-signatures-directory";
export const AGENT_CARD_PATH = "/.well-known/agent-card.json";
const DIRECTORY_TYPE = "application/http-message-signatures-directory+json";
/** Request signatures are good for one minute. */
const SIGNATURE_TTL_S = 60;

const enc = new TextEncoder();

function b64(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}
function b64url(bytes: Uint8Array): string {
  return b64(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
function fromB64(s: string): Uint8Array {
  const norm = s.replace(/-/g, "+").replace(/_/g, "/");
  const bin = atob(norm + "=".repeat((4 - (norm.length % 4)) % 4));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** RFC 8785 (JCS) for the JSON this module signs: sorted keys, no spaces. */
export function canonicalJson(v: unknown): string {
  if (v === null || typeof v !== "object") return JSON.stringify(v);
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(",")}]`;
  const o = v as Record<string, unknown>;
  return `{${Object.keys(o)
    .filter((k) => o[k] !== undefined)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`)
    .join(",")}}`;
}

/** RFC 7638 JWK thumbprint (SHA-256, base64url) of an Ed25519 public key. */
export async function jwkThumbprint(jwk: PublicJwk): Promise<string> {
  const json = `{"crv":"Ed25519","kty":"OKP","x":"${jwk.x}"}`;
  return b64url(new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(json))));
}

/** A fresh Ed25519 key as base64 PKCS#8 (the A2A_SIGNING_KEY format). */
export async function generateSigningKeyPkcs8(): Promise<string> {
  const pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
  return b64(new Uint8Array((await crypto.subtle.exportKey("pkcs8", pair.privateKey)) as ArrayBuffer));
}

export async function importSigningKey(pkcs8b64: string): Promise<SigningKey> {
  const der = fromB64(pkcs8b64.trim());
  const privateKey = await crypto.subtle.importKey("pkcs8", der, { name: "Ed25519" }, true, ["sign"]);
  const full = (await crypto.subtle.exportKey("jwk", privateKey)) as JsonWebKey;
  if (full.kty !== "OKP" || full.crv !== "Ed25519" || !full.x) throw new Error("A2A_SIGNING_KEY is not an Ed25519 key");
  const jwk: PublicJwk = { kty: "OKP", crv: "Ed25519", x: full.x };
  return { privateKey, jwk, kid: await jwkThumbprint(jwk) };
}

async function sign(k: SigningKey, data: string): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.sign({ name: "Ed25519" }, k.privateKey, enc.encode(data)));
}

async function verifyWith(jwk: PublicJwk, sig: Uint8Array, data: string): Promise<boolean> {
  try {
    const pub = await crypto.subtle.importKey("jwk", { ...jwk }, { name: "Ed25519" }, false, ["verify"]);
    return await crypto.subtle.verify({ name: "Ed25519" }, pub, sig, enc.encode(data));
  } catch {
    return false;
  }
}

function randomNonce(): string {
  return b64url(crypto.getRandomValues(new Uint8Array(32)));
}

// ── Web Bot Auth request signatures ──────────────────────────────────────────

export interface SignedRequest {
  method: string;
  /** Path (and query, if any) of the request URL. */
  path: string;
  body: string;
}

export interface SignRequestOptions {
  /** Host (and port, if any) of the request URL. */
  authority: string;
  /** Our origin; its key directory lists the signing key. */
  signatureAgent: string;
  /** Unix seconds. */
  now: number;
  nonce?: string;
  /**
   * The request itself. When given, the signature also covers @method,
   * @path and a Content-Digest of the body, so a captured signature can't
   * be replayed with other content (S-4, security audit 2026-11-30).
   */
  request?: SignedRequest;
}

const HOST_ONLY = `("@authority" "signature-agent")`;
const FULL = `("@method" "@authority" "@path" "content-digest" "signature-agent")`;

/** RFC 9530 Content-Digest (sha-256) of a body. */
export async function contentDigest(body: string): Promise<string> {
  return `sha-256=:${b64(new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(body))))}:`;
}

interface BaseParts {
  authority: string;
  signatureAgent: string;
  params: string;
  request?: { method: string; path: string; digest: string };
}

function signatureBase(p: BaseParts): string {
  const lines = p.request
    ? [
        `"@method": ${p.request.method.toUpperCase()}`,
        `"@authority": ${p.authority}`,
        `"@path": ${p.request.path}`,
        `"content-digest": ${p.request.digest}`,
        `"signature-agent": ${p.signatureAgent}`,
      ]
    : [`"@authority": ${p.authority}`, `"signature-agent": ${p.signatureAgent}`];
  return [...lines, `"@signature-params": ${p.params}`].join("\n");
}

export interface SignatureHeaders {
  "Signature-Agent": string;
  "Signature-Input": string;
  Signature: string;
  "Content-Digest"?: string;
}

/** Headers to add to an outbound request to a contractor's agent. */
export async function signRequest(k: SigningKey, o: SignRequestOptions): Promise<SignatureHeaders> {
  const agent = `"${o.signatureAgent}"`;
  const digest = o.request ? await contentDigest(o.request.body) : undefined;
  const params =
    `${o.request ? FULL : HOST_ONLY};created=${o.now};expires=${o.now + SIGNATURE_TTL_S};` +
    `keyid="${k.kid}";alg="ed25519";nonce="${o.nonce ?? randomNonce()}";tag="web-bot-auth"`;
  const base = signatureBase({
    authority: o.authority.toLowerCase(),
    signatureAgent: agent,
    params,
    request: o.request && digest ? { method: o.request.method, path: o.request.path, digest } : undefined,
  });
  const sig = await sign(k, base);
  const out: SignatureHeaders = {
    "Signature-Agent": agent,
    "Signature-Input": `sig1=${params}`,
    Signature: `sig1=:${b64(sig)}:`,
  };
  if (digest) out["Content-Digest"] = digest;
  return out;
}

export type VerifyResult = { ok: true; keyid: string } | { ok: false; reason: string };

/** The nonce a request's Signature-Input carries, for a replay cache. */
export function signatureNonce(headers: Headers): string | undefined {
  return /;nonce="([^"]*)"/.exec(headers.get("Signature-Input") ?? "")?.[1];
}

/**
 * Checks a Web Bot Auth signature as a contractor's agent would (the demo
 * agent uses it). `jwks` comes from the directory Signature-Agent names.
 * Pass `req` (the request as received) to require that the signature covers
 * its method, path and body; without it a host-only signature is accepted.
 */
export async function verifyRequest(
  headers: Headers,
  authority: string,
  jwks: PublicJwk[],
  nowSec: number,
  req?: SignedRequest,
): Promise<VerifyResult> {
  const input = headers.get("Signature-Input");
  const sigHeader = headers.get("Signature");
  const agent = headers.get("Signature-Agent");
  if (!input || !sigHeader || !agent) return { ok: false, reason: "missing signature headers" };
  const m = /^sig1=((\([^)]*\));.*)$/.exec(input.trim());
  const s = /^sig1=:([A-Za-z0-9+/]+=*):$/.exec(sigHeader.trim());
  if (!m || !s) return { ok: false, reason: "unsupported signature" };
  const params = m[1];
  const covered = m[2];
  if (covered !== FULL && covered !== HOST_ONLY) return { ok: false, reason: "unsupported signature" };
  if (req && covered !== FULL) return { ok: false, reason: "signature doesn't cover the request" };
  let request: BaseParts["request"];
  if (covered === FULL) {
    if (!req) return { ok: false, reason: "signature covers a request that wasn't given" };
    const digest = headers.get("Content-Digest")?.trim();
    if (!digest || digest !== (await contentDigest(req.body))) return { ok: false, reason: "body doesn't match" };
    request = { method: req.method, path: req.path, digest };
  }
  const param = (name: string) => new RegExp(`;${name}=("([^"]*)"|(\\d+))`).exec(params);
  const created = Number(param("created")?.[3]);
  const expires = Number(param("expires")?.[3]);
  const keyid = param("keyid")?.[2];
  if (param("tag")?.[2] !== "web-bot-auth" || param("alg")?.[2] !== "ed25519" || !keyid)
    return { ok: false, reason: "unsupported signature" };
  if (!Number.isFinite(created) || !Number.isFinite(expires) || nowSec > expires || created > nowSec + 60)
    return { ok: false, reason: "signature expired" };
  let found: PublicJwk | undefined;
  for (const j of jwks) if ((await jwkThumbprint(j)) === keyid) found = j;
  if (!found) return { ok: false, reason: "unknown key" };
  const base = signatureBase({ authority: authority.toLowerCase(), signatureAgent: agent.trim(), params, request });
  const good = await verifyWith(found, fromB64(s[1]), base);
  return good ? { ok: true, keyid } : { ok: false, reason: "bad signature" };
}

// ── Signed Agent Card ────────────────────────────────────────────────────────

export interface AgentCardSignature {
  protected: string;
  signature: string;
}

interface AgentCardBody {
  protocolVersion: string;
  name: string;
  description: string;
  url: string;
  version: string;
  provider: { organization: string; url: string };
  capabilities: Record<string, boolean>;
  defaultInputModes: string[];
  defaultOutputModes: string[];
  skills: unknown[];
}

export interface HomeGenticAgentCard extends AgentCardBody {
  signatures: AgentCardSignature[];
}

function cardBody(origin: string): AgentCardBody {
  return {
    protocolVersion: "0.3.0",
    name: "HomeGentic",
    description:
      "HomeGentic's assistant, acting for homeowners signed in to HomeGentic. It contacts contractors' " +
      "agents only when the homeowner asks and approves what is shared. Its requests are signed (Web Bot " +
      "Auth) with the key listed at " +
      DIRECTORY_PATH +
      ". It doesn't take tasks from other agents.",
    url: origin,
    version: "1.0.0",
    provider: { organization: "HomeGentic, Inc.", url: "https://homegentic.com" },
    capabilities: { streaming: false, pushNotifications: false },
    defaultInputModes: ["application/json"],
    defaultOutputModes: ["application/json"],
    skills: [],
  };
}

function signingInput(protectedB64: string, card: object): string {
  const { signatures: _omit, ...body } = card as Record<string, unknown>;
  return `${protectedB64}.${b64url(enc.encode(canonicalJson(body)))}`;
}

export async function signedAgentCard(k: SigningKey, origin: string): Promise<HomeGenticAgentCard> {
  const body = cardBody(origin);
  const prot = b64url(
    enc.encode(JSON.stringify({ alg: "EdDSA", kid: k.kid, typ: "JOSE", jku: `${origin}${DIRECTORY_PATH}` })),
  );
  const sig = await sign(k, signingInput(prot, body));
  return { ...body, signatures: [{ protected: prot, signature: b64url(sig) }] };
}

/** True when one of the card's signatures verifies with `jwk`. */
export async function verifyAgentCard(card: object, jwk: PublicJwk): Promise<boolean> {
  const raw = (card as { signatures?: unknown }).signatures;
  const sigs = Array.isArray(raw) ? (raw as AgentCardSignature[]) : [];
  for (const s of sigs) {
    if (typeof s?.protected !== "string" || typeof s?.signature !== "string") continue;
    if (await verifyWith(jwk, fromB64(s.signature), signingInput(s.protected, card))) return true;
  }
  return false;
}

// ── Public routes ────────────────────────────────────────────────────────────

/**
 * Serves the key directory and the signed Agent Card. Returns null for any
 * other path, and 503 when A2A_SIGNING_KEY isn't set.
 */
export async function handleA2aIdentity(
  request: Request,
  env: { A2A_SIGNING_KEY?: string },
  nowSec: number = Math.floor(Date.now() / 1000),
): Promise<Response | null> {
  const url = new URL(request.url);
  if (url.pathname !== DIRECTORY_PATH && url.pathname !== AGENT_CARD_PATH) return null;
  if (request.method !== "GET" && request.method !== "HEAD") return new Response(null, { status: 405 });
  if (!env.A2A_SIGNING_KEY) return new Response("Agent identity isn't set up.", { status: 503 });
  const k = await importSigningKey(env.A2A_SIGNING_KEY);
  const cache = { "Cache-Control": "public, max-age=300", "Access-Control-Allow-Origin": "*" };

  if (url.pathname === AGENT_CARD_PATH) {
    return new Response(JSON.stringify(await signedAgentCard(k, url.origin)), {
      headers: { "content-type": "application/json", ...cache },
    });
  }

  // The directory response is itself signed (web-bot-auth directory draft).
  const params =
    `("@authority";req);created=${nowSec};expires=${nowSec + 300};keyid="${k.kid}";` +
    `alg="ed25519";tag="http-message-signatures-directory"`;
  const sig = await sign(k, [`"@authority";req: ${url.host}`, `"@signature-params": ${params}`].join("\n"));
  return new Response(JSON.stringify({ keys: [k.jwk] }), {
    headers: {
      "content-type": DIRECTORY_TYPE,
      "Signature-Input": `sig1=${params}`,
      Signature: `sig1=:${b64(sig)}:`,
      ...cache,
    },
  });
}
