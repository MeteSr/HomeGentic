/**
 * Jobber import (src/jobber.ts): a contractor connects their Jobber account, and HomeGentic lists the
 * jobs they've completed there so they can send each one to the homeowner as a job proposal. The browser
 * sends the proposal with the contractor's own identity; the Worker only reads Jobber.
 *
 * JB.1 off without JOBBER_CLIENT_ID / _SECRET / JOBBER_KV: listing says not available; connect is 503
 * JB.2 connect needs a session and returns Jobber's authorize URL with a one-time state
 * JB.3 Jobber sends the browser back to the app's import page, which posts the code and state with
 *      the session: the state must be the caller's own and unused (so nobody can link their Jobber
 *      to someone else's account); the tokens are stored encrypted
 * JB.4 jobs: only completed ones, newest first, with the address and the total in cents
 * JB.5 an expired access token is refreshed (and the new refresh token kept); a refused refresh
 *      disconnects
 * JB.6 disconnect forgets the tokens
 * JB.7 race-conditions audit R-2 (2026-12-27): Jobber rotates refresh tokens, so with the Durable
 *      Object bound the tokens live there (never a stale KV copy) and one refresh runs at a time;
 *      parallel requests all stay connected, and only Jobber refusing the token disconnects
 */
import { describe, it, expect, beforeEach } from "@jest/globals";
import { webcrypto } from "node:crypto";
import { handleJobberRoutes, JOBBER_AUTHORIZE_URL, JOBBER_TOKEN_URL, JOBBER_GRAPHQL_URL } from "../src/jobber";
import { RateLimiterDO, type CounterNamespace, type CounterStorage } from "../src/rateLimiterDO";

if (!(globalThis as any).crypto?.subtle) (globalThis as any).crypto = webcrypto;

const WORKER = "https://worker.test";
const APP = "https://app.test";
const ME = "contractor-principal";
let NOW = Date.UTC(2026, 11, 1);

function memoryKv() {
  const m = new Map<string, string>();
  return {
    m,
    get: async (k: string) => m.get(k) ?? null,
    put: async (k: string, v: string) => void m.set(k, v),
    delete: async (k: string) => void m.delete(k),
  };
}

let kv: ReturnType<typeof memoryKv>;
let env: any;
let calls: { url: string; init: RequestInit }[];
let replies: ((url: string, init: RequestInit) => Response)[];

const fakeFetch = async (url: RequestInfo | URL, init: RequestInit = {}) => {
  calls.push({ url: String(url), init });
  const next = replies.shift();
  if (!next) throw new Error(`unexpected fetch ${url}`);
  return next(String(url), init);
};

beforeEach(() => {
  kv = memoryKv();
  env = { JOBBER_CLIENT_ID: "cid", JOBBER_CLIENT_SECRET: "csecret", JOBBER_KV: kv, FRONTEND_ORIGIN: APP };
  calls = [];
  replies = [];
  NOW = Date.UTC(2026, 11, 1);
});

const route = (path: string, init: RequestInit = {}, principal: string | null = ME) =>
  handleJobberRoutes(new Request(WORKER + path, { redirect: "manual", ...init }), env, async () => principal, {
    fetch: fakeFetch as typeof fetch,
    now: () => NOW,
  });

const tokens =
  (access = "at1", refresh = "rt1", expiresIn = 3600) =>
  () =>
    new Response(JSON.stringify({ access_token: access, refresh_token: refresh, expires_in: expiresIn }));

const finish = (code: string, state: string | null, principal: string | null = ME) =>
  route("/api/jobber/finish", { method: "POST", body: JSON.stringify({ code, state }) }, principal);

async function startState(principal = ME) {
  const r = (await route("/api/jobber/connect", { method: "POST" }, principal))!;
  return new URL(((await r.json()) as any).url).searchParams.get("state");
}

async function connect() {
  const state = await startState();
  replies.push(tokens());
  const back = (await finish("c1", state))!;
  return { back };
}

const stored = () => [...kv.m.keys()].some((k) => k.startsWith("jobber:tok:"));

const job = (over: Record<string, unknown>) => ({
  id: "j",
  jobNumber: 1,
  title: "Job",
  completedAt: null,
  total: 0,
  property: { address: { street1: "1 Main St", street2: "", city: "Tampa", province: "FL", postalCode: "33601" } },
  ...over,
});
const jobsReply = (nodes: unknown[]) => () => new Response(JSON.stringify({ data: { jobs: { nodes } } }));

describe("JB.0 routing", () => {
  it("ignores other paths", async () => {
    expect(await route("/api/chat")).toBeNull();
  });
});

describe("JB.1 off", () => {
  it("says it isn't available without the app's settings", async () => {
    env = { FRONTEND_ORIGIN: APP };
    const l = (await route("/api/jobber/jobs"))!;
    expect(await l.json()).toEqual({ available: false, connected: false, jobs: [] });
    expect((await route("/api/jobber/connect", { method: "POST" }))!.status).toBe(503);
  });
});

describe("JB.2 connect", () => {
  it("needs a session", async () => {
    expect((await route("/api/jobber/connect", { method: "POST" }, null))!.status).toBe(401);
    expect((await route("/api/jobber/connect", { method: "POST" }, "anon"))!.status).toBe(401);
  });

  it("returns Jobber's authorize URL with our client, callback and a fresh state", async () => {
    const r = (await route("/api/jobber/connect", { method: "POST" }))!;
    expect(r.status).toBe(200);
    const url = new URL(((await r.json()) as any).url);
    expect(url.origin + url.pathname).toBe(JOBBER_AUTHORIZE_URL);
    expect(url.searchParams.get("client_id")).toBe("cid");
    expect(url.searchParams.get("response_type")).toBe("code");
    expect(url.searchParams.get("redirect_uri")).toBe(`${APP}/contractor/jobber`);
    expect(url.searchParams.get("state")).toMatch(/^[A-Za-z0-9_-]{32,}$/);
  });
});

describe("JB.3 finish", () => {
  it("swaps the code for tokens and stores them encrypted", async () => {
    const { back } = await connect();
    expect(back.status).toBe(200);
    expect(await back.json()).toEqual({ connected: true });
    const call = calls[0];
    expect(call.url).toBe(JOBBER_TOKEN_URL);
    expect(Object.fromEntries(new URLSearchParams(String(call.init.body)))).toEqual({
      client_id: "cid",
      client_secret: "csecret",
      grant_type: "authorization_code",
      code: "c1",
      redirect_uri: `${APP}/contractor/jobber`,
    });
    const rows = [...kv.m.entries()].filter(([k]) => k.startsWith("jobber:tok:"));
    expect(rows).toHaveLength(1);
    expect(rows[0][1]).not.toMatch(/at1|rt1/);
  });

  it("needs a session", async () => {
    const state = await startState();
    expect((await finish("c1", state, null))!.status).toBe(401);
  });

  it("refuses someone else's state, without a token swap", async () => {
    const state = await startState("attacker");
    const r = (await finish("c1", state, ME))!;
    expect(r.status).toBe(400);
    expect(calls).toHaveLength(0);
    expect(stored()).toBe(false);
  });

  it("a state works once", async () => {
    const state = await startState();
    replies.push(tokens());
    await finish("c1", state);
    expect((await finish("c1", state))!.status).toBe(400);
    expect(calls).toHaveLength(1);
  });

  it("refuses an unknown state or a missing code", async () => {
    expect((await finish("c1", "nope"))!.status).toBe(400);
    expect((await finish("", await startState()))!.status).toBe(400);
    expect(calls).toHaveLength(0);
  });

  it("a failed token swap stores nothing", async () => {
    const state = await startState();
    replies.push(() => new Response("{}", { status: 400 }));
    expect((await finish("c1", state))!.status).toBe(502);
    expect(stored()).toBe(false);
  });
});

describe("JB.4 jobs", () => {
  it("is not connected before connect", async () => {
    expect(await (await route("/api/jobber/jobs"))!.json()).toEqual({ available: true, connected: false, jobs: [] });
  });

  it("lists completed jobs, newest first, with address and cents", async () => {
    await connect();
    replies.push(
      jobsReply([
        job({ id: "a", title: "Open job" }),
        job({ id: "b", jobNumber: 7, title: "Water heater swap", completedAt: "2026-11-02T15:00:00Z", total: 1450.5 }),
        job({ id: "c", jobNumber: 9, title: "AC tune-up", completedAt: "2026-11-20T15:00:00Z", total: 129 }),
      ]),
    );
    const r = (await route("/api/jobber/jobs"))!;
    const body = (await r.json()) as any;
    expect(body.connected).toBe(true);
    expect(body.jobs.map((j: any) => j.id)).toEqual(["c", "b"]);
    expect(body.jobs[1]).toEqual({
      id: "b",
      jobNumber: 7,
      title: "Water heater swap",
      completedAt: "2026-11-02T15:00:00Z",
      totalCents: 145050,
      address: "1 Main St, Tampa, FL 33601",
    });
    const gql = calls[1];
    expect(gql.url).toBe(JOBBER_GRAPHQL_URL);
    const h = new Headers(gql.init.headers);
    expect(h.get("authorization")).toBe("Bearer at1");
    expect(h.get("x-jobber-graphql-version")).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it("needs a session", async () => {
    expect((await route("/api/jobber/jobs", {}, null))!.status).toBe(401);
  });

  it("reports Jobber being down as 502", async () => {
    await connect();
    replies.push(() => new Response("oops", { status: 500 }));
    expect((await route("/api/jobber/jobs"))!.status).toBe(502);
  });
});

describe("JB.5 refresh", () => {
  it("refreshes an expired token and keeps the new refresh token", async () => {
    await connect();
    NOW += 2 * 3600 * 1000;
    replies.push(tokens("at2", "rt2"), jobsReply([]));
    await route("/api/jobber/jobs");
    expect(new URLSearchParams(String(calls[1].init.body)).get("refresh_token")).toBe("rt1");
    expect(new Headers(calls[2].init.headers).get("authorization")).toBe("Bearer at2");

    NOW += 2 * 3600 * 1000;
    replies.push(tokens("at3", "rt3"), jobsReply([]));
    await route("/api/jobber/jobs");
    expect(new URLSearchParams(String(calls[3].init.body)).get("refresh_token")).toBe("rt2");
  });

  it("a 401 from Jobber refreshes once and retries", async () => {
    await connect();
    replies.push(() => new Response("{}", { status: 401 }), tokens("at2", "rt2"), jobsReply([]));
    const r = (await route("/api/jobber/jobs"))!;
    expect(r.status).toBe(200);
    expect(new Headers(calls[3].init.headers).get("authorization")).toBe("Bearer at2");
  });

  it("a refused refresh disconnects", async () => {
    await connect();
    NOW += 2 * 3600 * 1000;
    replies.push(() => new Response("{}", { status: 400 }));
    const r = (await route("/api/jobber/jobs"))!;
    expect(await r.json()).toEqual({ available: true, connected: false, jobs: [] });
    expect(stored()).toBe(false);
  });
});

describe("JB.6 disconnect", () => {
  it("forgets the tokens", async () => {
    await connect();
    const r = (await route("/api/jobber", { method: "DELETE" }))!;
    expect(r.status).toBe(200);
    expect(stored()).toBe(false);
  });
});

// ── JB.7 ─────────────────────────────────────────────────────────────────────

/** DO storage whose ops yield to the event loop, so racy code would interleave. */
function doStorage(): CounterStorage {
  const data = new Map<string, unknown>();
  const tick = () => new Promise((r) => setImmediate(r));
  return {
    async get<T>(k: string) { await tick(); return data.get(k) as T | undefined; },
    async put<T>(k: string, v: T) { await tick(); data.set(k, v); },
    async deleteAll() { await tick(); data.clear(); },
    async setAlarm() {},
  };
}

function doNamespace() {
  const objects = new Map<string, RateLimiterDO>();
  const ns: CounterNamespace = {
    idFromName: (name: string) => name,
    get: (id: string) => {
      if (!objects.has(id)) objects.set(id, new RateLimiterDO({ storage: doStorage() }));
      const obj = objects.get(id)!;
      return { fetch: (_url: string, init?: RequestInit) => obj.fetch(new Request("https://do/", init)) };
    },
  };
  return ns;
}

/** A Jobber that rotates refresh tokens: the old one stops working the moment a new one is issued. */
function rotatingJobber(opts: { refreshStatus?: number } = {}) {
  let live = "rt1";
  let n = 1;
  let refreshes = 0;
  const fetchFn = async (url: RequestInfo | URL, init: RequestInit = {}) => {
    const u = String(url);
    await new Promise((r) => setImmediate(r));
    if (u === JOBBER_TOKEN_URL) {
      const body = new URLSearchParams(String(init.body));
      if (body.get("grant_type") === "authorization_code") {
        return new Response(JSON.stringify({ access_token: "at1", refresh_token: "rt1", expires_in: 3600 }));
      }
      refreshes += 1;
      if (opts.refreshStatus) return new Response("{}", { status: opts.refreshStatus });
      if (body.get("refresh_token") !== live) return new Response(JSON.stringify({ error: "invalid_grant" }), { status: 400 });
      n += 1;
      live = `rt${n}`;
      return new Response(JSON.stringify({ access_token: `at${n}`, refresh_token: live, expires_in: 3600 }));
    }
    if (u === JOBBER_GRAPHQL_URL) return jobsReply([])();
    throw new Error(`unexpected fetch ${u}`);
  };
  return { fetchFn: fetchFn as typeof fetch, refreshes: () => refreshes };
}

describe("JB.7 one refresh at a time (R-2)", () => {
  const routeWith = (f: typeof fetch, path: string, init: RequestInit = {}) =>
    handleJobberRoutes(new Request(WORKER + path, { redirect: "manual", ...init }), env, async () => ME, {
      fetch: f,
      now: () => NOW,
      sleep: () => new Promise((r) => setImmediate(r)),
    });

  async function connectWith(f: typeof fetch) {
    const s = new URL(((await (await routeWith(f, "/api/jobber/connect", { method: "POST" }))!.json()) as any).url)
      .searchParams.get("state");
    const r = (await routeWith(f, "/api/jobber/finish", { method: "POST", body: JSON.stringify({ code: "c1", state: s }) }))!;
    expect(r.status).toBe(200);
  }

  beforeEach(() => {
    env.RATE_LIMITER = doNamespace();
  });

  it("stores the tokens in the Durable Object, not KV", async () => {
    const jobber = rotatingJobber();
    await connectWith(jobber.fetchFn);
    expect(stored()).toBe(false);
    const r = (await routeWith(jobber.fetchFn, "/api/jobber/jobs"))!;
    expect(((await r.json()) as any).connected).toBe(true);
  });

  it("parallel requests with an expired token refresh once and all stay connected", async () => {
    const jobber = rotatingJobber();
    await connectWith(jobber.fetchFn);
    NOW += 2 * 3600 * 1000;
    const results = await Promise.all([1, 2, 3, 4].map(() => routeWith(jobber.fetchFn, "/api/jobber/jobs")));
    for (const r of results) {
      expect(r!.status).toBe(200);
      expect(((await r!.json()) as any).connected).toBe(true);
    }
    expect(jobber.refreshes()).toBe(1);
    // and the kept refresh token is the live one
    NOW += 2 * 3600 * 1000;
    const again = (await routeWith(jobber.fetchFn, "/api/jobber/jobs"))!;
    expect(((await again.json()) as any).connected).toBe(true);
    expect(jobber.refreshes()).toBe(2);
  });

  it("a Jobber outage during a refresh keeps the connection", async () => {
    const ok = rotatingJobber();
    await connectWith(ok.fetchFn);
    NOW += 2 * 3600 * 1000;
    const down = rotatingJobber({ refreshStatus: 503 });
    expect((await routeWith(down.fetchFn, "/api/jobber/jobs"))!.status).toBe(502);
    const r = (await routeWith(ok.fetchFn, "/api/jobber/jobs"))!;
    expect(((await r.json()) as any).connected).toBe(true);
  });

  it("a refused refresh still disconnects", async () => {
    const ok = rotatingJobber();
    await connectWith(ok.fetchFn);
    NOW += 2 * 3600 * 1000;
    const refused = rotatingJobber({ refreshStatus: 400 });
    const r = (await routeWith(refused.fetchFn, "/api/jobber/jobs"))!;
    expect(await r.json()).toEqual({ available: true, connected: false, jobs: [] });
    const after = (await routeWith(ok.fetchFn, "/api/jobber/jobs"))!;
    expect(((await after.json()) as any).connected).toBe(false);
  });

  it("moves tokens saved in KV before the change into the Durable Object", async () => {
    const jobber = rotatingJobber();
    const ns = env.RATE_LIMITER;
    delete env.RATE_LIMITER;
    await connectWith(jobber.fetchFn);
    expect(stored()).toBe(true);
    env.RATE_LIMITER = ns;
    const r = (await routeWith(jobber.fetchFn, "/api/jobber/jobs"))!;
    expect(((await r.json()) as any).connected).toBe(true);
    expect(stored()).toBe(false);
  });

  it("disconnect forgets the tokens in the Durable Object", async () => {
    const jobber = rotatingJobber();
    await connectWith(jobber.fetchFn);
    expect((await routeWith(jobber.fetchFn, "/api/jobber", { method: "DELETE" }))!.status).toBe(200);
    const r = (await routeWith(jobber.fetchFn, "/api/jobber/jobs"))!;
    expect(((await r.json()) as any).connected).toBe(false);
  });
});
