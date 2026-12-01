/**
 * Signing in to the HomeGentic app from ChatGPT or Claude (plans/homegentic-mcp-app-design.md): OAuth 2.1
 * with PKCE against the Worker, a consent page, then homegentic.app/connect, where Internet Identity
 * delegates to a key the Worker made for this grant. The key never leaves the Worker; the grant's key and
 * delegation are stored encrypted (workers-oauth-provider props). Mete chose: max 30 days, disconnect in
 * Settings (2026-12-01).
 *
 * AUTH.1 discovery: unauthenticated /mcp is a 401 pointing at the resource metadata; both metadata docs
 * AUTH.2 the whole flow: register, consent, connect page, callback, token, then a tool call as the user
 * AUTH.3 the callback refuses a delegation to another key, an expired one, one over 30 days, or no cookie
 * AUTH.4 deny and an II error both send access_denied back to the client
 * AUTH.5 Settings: list the user's connected assistants and disconnect one (its token stops working)
 * AUTH.6 the feature is off without MCP_ORIGIN
 */
import { describe, it, expect, beforeEach, beforeAll } from "@jest/globals";
import { Ed25519KeyIdentity, DelegationChain } from "@icp-sdk/core/identity";
import { webcrypto, createHash, randomBytes } from "crypto";
import { handleMcpRoutes, listMcpGrants, revokeMcpGrant, MAX_GRANT_MS, type McpRouteDeps } from "../src/mcp/oauth";

const ORIGIN = "https://agent.homegentic.example";
const FRONTEND = "https://homegentic.example";
const CLIENT_REDIRECT = "https://claude.example/api/mcp/auth_callback";
const NOW = Date.UTC(2026, 11, 1, 12);

// ── an in-memory Workers KV ─────────────────────────────────────────────────
function memoryKv() {
  const m = new Map<string, { value: string; metadata?: unknown }>();
  return {
    async get(key: string, opt?: any) {
      const v = m.get(key)?.value;
      if (v === undefined) return null;
      const type = typeof opt === "string" ? opt : opt?.type;
      return type === "json" ? JSON.parse(v) : v;
    },
    async put(key: string, value: string, opt?: any) {
      m.set(key, { value, metadata: opt?.metadata });
    },
    async delete(key: string) {
      m.delete(key);
    },
    async list(opt: any = {}) {
      const keys = [...m.keys()]
        .filter((k) => k.startsWith(opt.prefix ?? ""))
        .sort()
        .map((name) => ({ name, metadata: m.get(name)!.metadata }));
      return { keys, list_complete: true, cursor: "" };
    },
  } as unknown as KVNamespace;
}

let env: any;
let seenPrincipal: string | null;
const deps: McpRouteDeps = {
  actorsFor: (identity) => {
    seenPrincipal = identity.getPrincipal().toText();
    return {
      property: async () => ({ getMyProperties: async () => [] }) as any,
      quote: async () => ({}) as any,
      oql: async () => ({}) as any,
    };
  },
  now: () => NOW,
};

beforeEach(() => {
  env = { OAUTH_KV: memoryKv(), MCP_ORIGIN: ORIGIN, FRONTEND_ORIGIN: FRONTEND };
  seenPrincipal = null;
});

const ctx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;
const call = async (path: string, init: RequestInit = {}) =>
  (await handleMcpRoutes(new Request(ORIGIN + path, { redirect: "manual", ...init }), env, ctx, deps))!;

/** Cookies set by a response, as one Cookie header. */
const cookies = (r: Response, prev = "") =>
  [prev, ...r.headers.getSetCookie().map((c) => c.split(";")[0])].filter(Boolean).join("; ");

const b64url = (b: Buffer) => b.toString("base64url");

async function register() {
  const r = await call("/oauth/register", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      client_name: "Claude",
      redirect_uris: [CLIENT_REDIRECT],
      token_endpoint_auth_method: "none",
    }),
  });
  expect(r.status).toBe(201);
  return ((await r.json()) as any).client_id as string;
}

/** Runs the flow up to the connect page; returns what the browser and the client hold there. */
async function toConnectPage() {
  const clientId = await register();
  const verifier = b64url(randomBytes(32));
  const challenge = b64url(createHash("sha256").update(verifier).digest());
  const q = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: CLIENT_REDIRECT,
    code_challenge: challenge,
    code_challenge_method: "S256",
    state: "client-state",
    resource: `${ORIGIN}/mcp`,
  });
  const page = await call(`/authorize?${q}`);
  expect(page.status).toBe(200);
  const html = await page.text();
  const handle = /name="handle" value="([^"]+)"/.exec(html)![1];
  let jar = cookies(page);

  const approve = await call("/authorize", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", cookie: jar },
    body: new URLSearchParams({ handle, decision: "approve" }).toString(),
  });
  expect(approve.status).toBe(302);
  jar = cookies(approve, jar);
  const connect = new URL(approve.headers.get("location")!);
  return { clientId, verifier, html, jar, connect };
}

/** What II hands the connect page: the user's key delegating to the Worker's grant key. */
async function iiDelegation(pubkeyHex: string, ttlMs = 30 * 24 * 3600 * 1000) {
  const user = Ed25519KeyIdentity.generate();
  const target = { toDer: () => new Uint8Array(Buffer.from(pubkeyHex, "hex")) } as any;
  const chain = await DelegationChain.create(user, target, new Date(NOW + ttlMs));
  return { user, delegation: Buffer.from(JSON.stringify(chain.toJSON())).toString("base64") };
}

async function finish(jar: string, state: string, delegation: string) {
  return call(`/mcp/callback?${new URLSearchParams({ state, delegation })}`, { headers: { cookie: jar } });
}

async function token(clientId: string, code: string, verifier: string) {
  const r = await call("/oauth/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code,
      redirect_uri: CLIENT_REDIRECT,
      client_id: clientId,
      code_verifier: verifier,
      resource: `${ORIGIN}/mcp`,
    }).toString(),
  });
  expect(r.status).toBe(200);
  return (await r.json()) as any;
}

const listTools = (bearer?: string) =>
  call("/mcp", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      ...(bearer ? { authorization: `Bearer ${bearer}` } : {}),
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "list_my_homes", arguments: {} },
    }),
  });

beforeAll(() => {
  // jsdom-free Node: make sure WebCrypto is the global one the library expects.
  if (!(globalThis as any).crypto?.subtle) (globalThis as any).crypto = webcrypto;
});

describe("AUTH.1 discovery", () => {
  it("an unauthenticated /mcp call is a 401 that names the resource metadata", async () => {
    const r = await listTools();
    expect(r.status).toBe(401);
    expect(r.headers.get("www-authenticate")).toContain(`${ORIGIN}/.well-known/oauth-protected-resource/mcp`);
  });

  it("serves both metadata documents", async () => {
    const prm = (await (await call("/.well-known/oauth-protected-resource/mcp")).json()) as any;
    expect(prm.resource).toBe(`${ORIGIN}/mcp`);
    expect(prm.authorization_servers).toEqual([ORIGIN]);
    const as = (await (await call("/.well-known/oauth-authorization-server")).json()) as any;
    expect(as.authorization_endpoint).toBe(`${ORIGIN}/authorize`);
    expect(as.registration_endpoint).toBe(`${ORIGIN}/oauth/register`);
    expect(as.code_challenge_methods_supported).toEqual(["S256"]);
  });
});

describe("AUTH.2 the whole flow", () => {
  it("consent page names the assistant, where access goes, what it can do, and 30 days", async () => {
    const { html } = await toConnectPage();
    expect(html).toMatch(/Claude/);
    expect(html).toMatch(/claude\.example/);
    expect(html).toMatch(/quote request/i);
    expect(html).toMatch(/30 days/);
  });

  it("sends the browser to the connect page with only a state and the grant key's public half", async () => {
    const { connect } = await toConnectPage();
    expect(connect.origin).toBe(FRONTEND);
    expect(connect.pathname).toBe("/connect");
    expect([...connect.searchParams.keys()].sort()).toEqual(["client", "pubkey", "state"]);
    expect(connect.searchParams.get("pubkey")).toMatch(/^302a300506032b6570032100[0-9a-f]{64}$/);
    expect(connect.searchParams.get("client")).toBe("Claude");
  });

  it("ends with a token whose tool calls run as the user's own principal", async () => {
    const { clientId, verifier, jar, connect } = await toConnectPage();
    const { user, delegation } = await iiDelegation(connect.searchParams.get("pubkey")!);
    const back = await finish(jar, connect.searchParams.get("state")!, delegation);
    expect(back.status).toBe(302);
    const to = new URL(back.headers.get("location")!);
    expect(to.origin + to.pathname).toBe(CLIENT_REDIRECT);
    expect(to.searchParams.get("state")).toBe("client-state");

    const t = await token(clientId, to.searchParams.get("code")!, verifier);
    expect(t.expires_in).toBe(3600);
    expect(t.refresh_token).toBeTruthy();
    const r = await listTools(t.access_token);
    expect(r.status).toBe(200);
    expect(((await r.json()) as any).result.content[0].text).toMatch(/No homes/);
    expect(seenPrincipal).toBe(user.getPrincipal().toText());
  });

  it("caps the token's life to a shorter delegation", async () => {
    const { clientId, verifier, jar, connect } = await toConnectPage();
    const { delegation } = await iiDelegation(connect.searchParams.get("pubkey")!, 20 * 60 * 1000);
    const back = await finish(jar, connect.searchParams.get("state")!, delegation);
    const to = new URL(back.headers.get("location")!);
    const t = await token(clientId, to.searchParams.get("code")!, verifier);
    expect(t.expires_in).toBeLessThanOrEqual(20 * 60);
    expect(t.expires_in).toBeGreaterThan(0);
  });

  it("never stores the grant key in the clear", async () => {
    const { jar, connect } = await toConnectPage();
    const { delegation } = await iiDelegation(connect.searchParams.get("pubkey")!);
    await finish(jar, connect.searchParams.get("state")!, delegation);
    const all = await (env.OAUTH_KV as any).list({});
    for (const k of all.keys) {
      const v = String(await env.OAUTH_KV.get(k.name));
      expect(v).not.toMatch(/secretKey|"sk"|privateKey/i);
      expect(v).not.toContain(connect.searchParams.get("pubkey")!.slice(24));
    }
  });
});

describe("AUTH.3 the callback refuses bad delegations", () => {
  const otherKey = () => Buffer.from(Ed25519KeyIdentity.generate().getPublicKey().toDer()).toString("hex");
  it.each([
    ["one to a different key", async (_k: string) => (await iiDelegation(otherKey())).delegation],
    ["an expired one", async (k: string) => (await iiDelegation(k, -1000)).delegation],
    ["one over 30 days", async (k: string) => (await iiDelegation(k, MAX_GRANT_MS + 60 * 60 * 1000)).delegation],
    ["garbage", async (_k: string) => "bm90IGpzb24="],
  ])("%s", async (_name, make) => {
    const { jar, connect } = await toConnectPage();
    const delegation = await make(connect.searchParams.get("pubkey")!);
    const r = await finish(jar, connect.searchParams.get("state")!, delegation);
    expect(r.status).toBe(400);
    expect(await r.text()).toMatch(/start again/i);
  });

  it("when no canister accepts it", async () => {
    const { jar, connect } = await toConnectPage();
    const { delegation } = await iiDelegation(connect.searchParams.get("pubkey")!);
    const r = await handleMcpRoutes(
      new Request(
        `${ORIGIN}/mcp/callback?${new URLSearchParams({ state: connect.searchParams.get("state")!, delegation })}`,
        {
          headers: { cookie: jar },
        },
      ),
      env,
      ctx,
      { ...deps, verify: async () => Promise.reject(new Error("rejected")) },
    );
    expect(r!.status).toBe(400);
    expect(await r!.text()).toMatch(/start again/i);
  });

  it("without the browser's cookie", async () => {
    const { connect } = await toConnectPage();
    const { delegation } = await iiDelegation(connect.searchParams.get("pubkey")!);
    const r = await finish("", connect.searchParams.get("state")!, delegation);
    expect(r.status).toBe(400);
  });
});

describe("AUTH.4 declining", () => {
  it("deny on the consent page sends access_denied to the client", async () => {
    const clientId = await register();
    const q = new URLSearchParams({
      response_type: "code",
      client_id: clientId,
      redirect_uri: CLIENT_REDIRECT,
      code_challenge: b64url(createHash("sha256").update("v".repeat(43)).digest()),
      code_challenge_method: "S256",
      state: "s",
    });
    const page = await call(`/authorize?${q}`);
    const handle = /name="handle" value="([^"]+)"/.exec(await page.text())![1];
    const r = await call("/authorize", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", cookie: cookies(page) },
      body: new URLSearchParams({ handle, decision: "deny" }).toString(),
    });
    expect(r.status).toBe(302);
    expect(new URL(r.headers.get("location")!).searchParams.get("error")).toBe("access_denied");
  });

  it("an error from the connect page sends access_denied to the client", async () => {
    const { jar, connect } = await toConnectPage();
    const r = await call(
      `/mcp/callback?${new URLSearchParams({ state: connect.searchParams.get("state")!, error: "cancelled" })}`,
      {
        headers: { cookie: jar },
      },
    );
    expect(r.status).toBe(302);
    expect(new URL(r.headers.get("location")!).searchParams.get("error")).toBe("access_denied");
  });
});

describe("AUTH.5 Settings: connected assistants", () => {
  it("lists the user's grants and disconnecting one stops its token", async () => {
    const { clientId, verifier, jar, connect } = await toConnectPage();
    const { user, delegation } = await iiDelegation(connect.searchParams.get("pubkey")!);
    const back = await finish(jar, connect.searchParams.get("state")!, delegation);
    const t = await token(clientId, new URL(back.headers.get("location")!).searchParams.get("code")!, verifier);
    const me = user.getPrincipal().toText();

    const grants = await listMcpGrants(env, me);
    expect(grants).toHaveLength(1);
    expect(grants[0]).toMatchObject({ clientName: "Claude" });
    expect(grants[0].expiresAt).toBeGreaterThan(NOW);
    expect(await listMcpGrants(env, "aaaaa-aa")).toHaveLength(0);

    // Someone else can't revoke it.
    expect(await revokeMcpGrant(env, "aaaaa-aa", grants[0].id)).toBe(false);
    expect((await listTools(t.access_token)).status).toBe(200);

    expect(await revokeMcpGrant(env, me, grants[0].id)).toBe(true);
    expect(await listMcpGrants(env, me)).toHaveLength(0);
    expect((await listTools(t.access_token)).status).toBe(401);
  });
});

describe("AUTH.6 off switch", () => {
  it("does nothing without MCP_ORIGIN", async () => {
    delete env.MCP_ORIGIN;
    expect(await handleMcpRoutes(new Request(`${ORIGIN}/mcp`, { method: "POST" }), env, ctx, deps)).toBeNull();
  });

  it("ignores paths that aren't its own", async () => {
    expect(await handleMcpRoutes(new Request(`${ORIGIN}/api/chat`, { method: "POST" }), env, ctx, deps)).toBeNull();
  });
});

describe("AUTH.7 per-user rate limit", () => {
  it("answers 429 once the user's limit is used up", async () => {
    const { clientId, verifier, jar, connect } = await toConnectPage();
    const { delegation } = await iiDelegation(connect.searchParams.get("pubkey")!);
    const back = await finish(jar, connect.searchParams.get("state")!, delegation);
    const t = await token(clientId, new URL(back.headers.get("location")!).searchParams.get("code")!, verifier);
    let left = 1;
    const asked: string[] = [];
    deps.allow = async (p) => {
      asked.push(p);
      return left-- > 0;
    };
    try {
      expect((await listTools(t.access_token)).status).toBe(200);
      const r = await listTools(t.access_token);
      expect(r.status).toBe(429);
      expect(r.headers.get("retry-after")).toBe("60");
      expect(asked[0]).toBe(seenPrincipal);
    } finally {
      delete deps.allow;
    }
  });
});
