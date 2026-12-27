/// <reference types="@cloudflare/workers-types" />
/**
 * Jobber import: a contractor connects their Jobber account, and HomeGentic lists the jobs they've
 * completed there. Each one they pick goes to the homeowner as a job proposal, which the browser sends
 * with the contractor's own identity (frontend services/jobber.ts → contractorJobProposal.ts); this
 * Worker only reads Jobber, and never signs anything on HomeGentic for the contractor.
 *
 *   POST   /api/jobber/connect  (session) Jobber's authorize URL, with a one-time state tied to the caller
 *   POST   /api/jobber/finish   (session) {code, state} from the import page Jobber returns to; the state
 *                               must be the caller's own, so nobody can link their Jobber to someone else
 *   GET    /api/jobber/jobs     (session) completed jobs, newest first
 *   DELETE /api/jobber          (session) forget the tokens
 *
 * Tokens are stored AES-GCM encrypted under a key derived from JOBBER_CLIENT_SECRET, so the store alone
 * can't read anyone's Jobber. Off until JOBBER_CLIENT_ID, JOBBER_CLIENT_SECRET and JOBBER_KV are set.
 *
 * Jobber rotates refresh tokens: the old one stops working the moment a new one is issued. So when the
 * RATE_LIMITER Durable Object is bound (always in production) the tokens live there, never in KV, whose
 * copies can be a minute old, and a refresh runs under a per-account lock; a request that finds the lock
 * taken waits for the new tokens. Only Jobber refusing the refresh disconnects; an outage doesn't
 * (race-conditions audit R-2, 2026-12-27).
 */

import { doGetValue, doCasValue, doHit, doRelease, type CounterNamespace } from "./rateLimiterDO";

export const JOBBER_AUTHORIZE_URL = "https://api.getjobber.com/api/oauth/authorize";
export const JOBBER_TOKEN_URL = "https://api.getjobber.com/api/oauth/token";
export const JOBBER_GRAPHQL_URL = "https://api.getjobber.com/api/graphql";
/** Jobber's API is versioned by date; each version is supported for at least 12 months. */
export const JOBBER_API_VERSION = "2025-04-16";

const STATE_TTL_S = 600;
/** Used when Jobber's token answer carries no lifetime and the token isn't a readable JWT. */
const DEFAULT_TOKEN_MS = 55 * 60 * 1000;
const MAX_JOBS = 50;

export interface JobberEnv {
  JOBBER_CLIENT_ID?: string;
  JOBBER_CLIENT_SECRET?: string;
  JOBBER_KV?: Pick<KVNamespace, "get" | "put" | "delete">;
  /** Holds the tokens and the refresh lock when bound (see the header). */
  RATE_LIMITER?: CounterNamespace | DurableObjectNamespace;
  FRONTEND_ORIGIN: string;
}

export interface JobberDeps {
  fetch?: typeof fetch;
  now?: () => number;
  /** How a request waiting on another's refresh pauses between looks. */
  sleep?: (ms: number) => Promise<void>;
}

export interface JobberJob {
  id: string;
  jobNumber: number;
  title: string;
  completedAt: string;
  totalCents: number;
  address: string;
}

interface Tokens {
  access: string;
  refresh: string;
  expiresAt: number;
}

type On = JobberEnv & Required<Pick<JobberEnv, "JOBBER_CLIENT_ID" | "JOBBER_CLIENT_SECRET" | "JOBBER_KV">>;

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } });

const redirectUri = (env: JobberEnv) => `${env.FRONTEND_ORIGIN}/contractor/jobber`;
const tokenKey = (principal: string) => `jobber:tok:${principal}`;
const refreshLockKey = (principal: string) => `jobber:refresh:${principal}`;
/** Longer than a token call takes; a lock left by a Worker that died lapses after this. */
const REFRESH_LOCK_S = 30;
const WAIT_STEP_MS = 250;
const WAIT_STEPS = 20;
const stateKey = (state: string) => `jobber:state:${state}`;

function randomState(): string {
  const b = crypto.getRandomValues(new Uint8Array(24));
  return btoa(String.fromCharCode(...b))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

// ── Token encryption ─────────────────────────────────────────────────────────

async function aesKey(secret: string): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), "HKDF", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: new Uint8Array(0),
      info: new TextEncoder().encode("homegentic-jobber-tokens"),
    },
    base,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

const b64 = (b: Uint8Array) => btoa(String.fromCharCode(...b));
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

async function sealTokens(env: On, principal: string, t: Tokens): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: new TextEncoder().encode(principal) },
    await aesKey(env.JOBBER_CLIENT_SECRET),
    new TextEncoder().encode(JSON.stringify(t)),
  );
  return `${b64(iv)}.${b64(new Uint8Array(data))}`;
}

async function openTokens(env: On, principal: string, row: string | null): Promise<Tokens | null> {
  if (!row) return null;
  try {
    const [iv, data] = row.split(".");
    const plain = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: unb64(iv), additionalData: new TextEncoder().encode(principal) },
      await aesKey(env.JOBBER_CLIENT_SECRET),
      unb64(data),
    );
    return JSON.parse(new TextDecoder().decode(plain)) as Tokens;
  } catch {
    return null; // a rotated client secret: they connect again
  }
}

/** Where one account's sealed tokens live: the Durable Object when bound, else KV (local runs, tests). */
interface TokenStore {
  read(): Promise<string | null>;
  /** Replace the row if it is still `expect`; null forgets it. KV can't compare, so it always writes. */
  swap(expect: string | null, next: string | null): Promise<boolean>;
  /** Replace the row whatever it is (a new connection, a disconnect). */
  set(next: string | null): Promise<void>;
  /** Take the per-account refresh lock; false when another request holds it. */
  lock(): Promise<boolean>;
  unlock(): Promise<void>;
}

function tokenStore(env: On, principal: string): TokenStore {
  const kv = env.JOBBER_KV;
  const key = tokenKey(principal);
  const ns = env.RATE_LIMITER as CounterNamespace | undefined;
  if (!ns) {
    return {
      read: () => kv.get(key),
      swap: async (_expect, next) => {
        if (next === null) await kv.delete(key);
        else await kv.put(key, next);
        return true;
      },
      set: async (next) => { if (next === null) await kv.delete(key); else await kv.put(key, next); },
      lock: async () => true,
      unlock: async () => {},
    };
  }
  const set = async (next: string | null) => {
    for (;;) {
      const cur = await doGetValue(ns, key);
      if (await doCasValue(ns, key, cur, next)) return;
    }
  };
  return {
    read: async () => {
      const row = await doGetValue(ns, key);
      if (row) return row;
      // Saved before the tokens moved off KV: move them once.
      const legacy = await kv.get(key);
      if (!legacy) return null;
      await doCasValue(ns, key, null, legacy);
      await kv.delete(key);
      return doGetValue(ns, key);
    },
    swap: (expect, next) => doCasValue(ns, key, expect, next),
    set: async (next) => { await set(next); await kv.delete(key); },
    lock: async () => (await doHit(ns, refreshLockKey(principal), 1, REFRESH_LOCK_S)).allowed,
    unlock: () => doRelease(ns, refreshLockKey(principal)),
  };
}

// ── Jobber calls ─────────────────────────────────────────────────────────────

function expiresAt(access: string, expiresIn: unknown, now: number): number {
  if (typeof expiresIn === "number" && expiresIn > 0) return now + expiresIn * 1000;
  try {
    const exp = JSON.parse(atob(access.split(".")[1].replace(/-/g, "+").replace(/_/g, "/"))).exp;
    if (typeof exp === "number") return exp * 1000;
  } catch {
    // not a JWT
  }
  return now + DEFAULT_TOKEN_MS;
}

type TokenAnswer = { ok: Tokens } | { refused: true } | { down: true };

/** Swaps a code or refresh token. Jobber answering 400/401 is a refusal; anything else failing is an outage. */
async function tokenCall(
  env: On,
  f: typeof fetch,
  now: number,
  params: Record<string, string>,
): Promise<TokenAnswer> {
  let r: Response;
  try {
    r = await f(JOBBER_TOKEN_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: env.JOBBER_CLIENT_ID,
        client_secret: env.JOBBER_CLIENT_SECRET,
        ...params,
      }).toString(),
    });
  } catch {
    return { down: true };
  }
  if (r.status === 400 || r.status === 401) return { refused: true };
  if (!r.ok) return { down: true };
  const body = (await r.json().catch(() => ({}))) as Record<string, unknown>;
  if (typeof body.access_token !== "string" || typeof body.refresh_token !== "string") return { down: true };
  return {
    ok: {
      access: body.access_token,
      refresh: body.refresh_token,
      expiresAt: expiresAt(body.access_token, body.expires_in, now),
    },
  };
}

type Fresh = { tokens: Tokens; row: string } | { gone: true } | { down: true };

/**
 * New tokens for the account whose stored row was `seen` when its access token stopped working.
 * One refresh at a time: the lock holder re-reads the row (someone may have just refreshed), swaps the
 * refresh token, and stores the answer; a request that finds the lock taken waits for the row to change.
 */
async function refreshTokens(
  env: On,
  store: TokenStore,
  principal: string,
  seen: string,
  f: typeof fetch,
  now: number,
  sleep: (ms: number) => Promise<void>,
): Promise<Fresh> {
  const fromRow = async (row: string | null): Promise<Fresh> => {
    const tokens = await openTokens(env, principal, row);
    return tokens && row ? { tokens, row } : { gone: true };
  };
  if (!(await store.lock())) {
    for (let i = 0; i < WAIT_STEPS; i++) {
      await sleep(WAIT_STEP_MS);
      const row = await store.read();
      if (row !== seen) return fromRow(row);
    }
    return { down: true };
  }
  try {
    const row = await store.read();
    if (row !== seen) return fromRow(row);
    const old = await openTokens(env, principal, row);
    if (!old) return { gone: true };
    const answer = await tokenCall(env, f, now, { grant_type: "refresh_token", refresh_token: old.refresh });
    if ("down" in answer) return { down: true };
    if ("refused" in answer) {
      await store.swap(row, null);
      return { gone: true };
    }
    const next = await sealTokens(env, principal, answer.ok);
    if (!(await store.swap(row, next))) return fromRow(await store.read());
    return { tokens: answer.ok, row: next };
  } finally {
    await store.unlock();
  }
}

const JOBS_QUERY = `query HomeGenticCompletedJobs($first: Int!) {
  jobs(first: $first) {
    nodes {
      id jobNumber title completedAt total
      property { address { street1 street2 city province postalCode } }
    }
  }
}`;

function graphql(f: typeof fetch, access: string) {
  return f(JOBBER_GRAPHQL_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${access}`,
      "X-JOBBER-GRAPHQL-VERSION": JOBBER_API_VERSION,
    },
    body: JSON.stringify({ query: JOBS_QUERY, variables: { first: 100 } }),
  });
}

function addressText(a: any): string {
  if (!a) return "";
  const street = [a.street1, a.street2].filter((s: unknown) => typeof s === "string" && s.trim()).join(" ");
  const tail = [a.province, a.postalCode].filter((s: unknown) => typeof s === "string" && s.trim()).join(" ");
  return [street, a.city, tail].filter((s) => typeof s === "string" && s.trim()).join(", ");
}

function completedJobs(body: any): JobberJob[] {
  const nodes: any[] = body?.data?.jobs?.nodes ?? [];
  return nodes
    .filter((n) => n && typeof n.completedAt === "string" && n.completedAt)
    .map((n) => ({
      id: String(n.id),
      jobNumber: Number(n.jobNumber) || 0,
      title: String(n.title ?? "").slice(0, 200),
      completedAt: n.completedAt as string,
      totalCents: Math.max(0, Math.round(Number(n.total ?? 0) * 100)),
      address: addressText(n.property?.address),
    }))
    .sort((a, b) => b.completedAt.localeCompare(a.completedAt))
    .slice(0, MAX_JOBS);
}

// ── Routes ───────────────────────────────────────────────────────────────────

export async function handleJobberRoutes(
  request: Request,
  env: JobberEnv,
  principalOf: () => Promise<string | null>,
  deps: JobberDeps = {},
): Promise<Response | null> {
  const url = new URL(request.url);
  const path = url.pathname;
  if (path !== "/api/jobber" && !path.startsWith("/api/jobber/")) return null;
  const f = deps.fetch ?? fetch;
  const now = (deps.now ?? Date.now)();
  const method = request.method;

  const principal = await principalOf();
  if (!principal || principal === "anon") return json({ error: "session_required" }, 401);

  const on = env.JOBBER_CLIENT_ID && env.JOBBER_CLIENT_SECRET && env.JOBBER_KV ? (env as On) : null;

  if (path === "/api/jobber/jobs" && method === "GET") {
    if (!on) return json({ available: false, connected: false, jobs: [] });
    const store = tokenStore(on, principal);
    const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
    const notConnected = json({ available: true, connected: false, jobs: [] });
    const unavailable = json({ error: "jobber_unavailable" }, 502);
    let row = await store.read();
    let t = await openTokens(on, principal, row);
    if (!t || !row) return notConnected;
    const refresh = async (): Promise<Response | null> => {
      const fresh = await refreshTokens(on, store, principal, row!, f, now, sleep);
      if ("gone" in fresh) return notConnected;
      if ("down" in fresh) return unavailable;
      t = fresh.tokens;
      row = fresh.row;
      return null;
    };
    if (t.expiresAt <= now + 30_000) {
      const stop = await refresh();
      if (stop) return stop;
    }
    let r = await graphql(f, t.access);
    if (r.status === 401) {
      const stop = await refresh();
      if (stop) return stop;
      r = await graphql(f, t.access);
    }
    if (!r.ok) return unavailable;
    const body = await r.json().catch(() => null);
    if (!body || (body as any).errors) return unavailable;
    return json({ available: true, connected: true, jobs: completedJobs(body) });
  }

  if (!on) return json({ error: "jobber_not_configured" }, 503);

  if (path === "/api/jobber/connect" && method === "POST") {
    const state = randomState();
    await on.JOBBER_KV.put(stateKey(state), principal, { expirationTtl: STATE_TTL_S });
    const to = new URL(JOBBER_AUTHORIZE_URL);
    to.searchParams.set("response_type", "code");
    to.searchParams.set("client_id", on.JOBBER_CLIENT_ID);
    to.searchParams.set("redirect_uri", redirectUri(on));
    to.searchParams.set("state", state);
    return json({ url: to.toString() });
  }

  if (path === "/api/jobber/finish" && method === "POST") {
    const body = (await request.json().catch(() => ({}))) as { code?: unknown; state?: unknown };
    const code = typeof body.code === "string" ? body.code : "";
    const state = typeof body.state === "string" ? body.state : "";
    if (!code || code.length > 2048 || !/^[A-Za-z0-9_-]{16,128}$/.test(state))
      return json({ error: "bad_request" }, 400);
    const owner = await on.JOBBER_KV.get(stateKey(state));
    if (owner !== principal) return json({ error: "start_again" }, 400);
    await on.JOBBER_KV.delete(stateKey(state));
    const answer = await tokenCall(on, f, now, { grant_type: "authorization_code", code, redirect_uri: redirectUri(on) });
    if (!("ok" in answer)) return json({ error: "jobber_refused" }, 502);
    await tokenStore(on, principal).set(await sealTokens(on, principal, answer.ok));
    return json({ connected: true });
  }

  if (path === "/api/jobber" && method === "DELETE") {
    await tokenStore(on, principal).set(null);
    return json({ ok: true });
  }

  return json({ error: "not_found" }, 404);
}
