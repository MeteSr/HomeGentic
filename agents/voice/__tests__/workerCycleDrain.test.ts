/**
 * Cycle-drain audit 2026-12-16 (/mnt/project-files/audits/cycle-drain-2026-12-16.md), voice Worker.
 *
 * CD-22 the MCP/OAuth routes ran before every per-IP limit, and /oauth/register wrote a client record
 *       that never expired. Now: the browser-facing OAuth pages (/authorize, /mcp/callback) share the
 *       /api per-IP limit and backoff, /oauth/register takes 60 a hour per IP and 2,000 a day in all,
 *       and registered clients expire after 30 days unused.
 * CD-24 each new /api/errors fingerprint forced an update call to monitoring. Now the Worker flushes
 *       at most once a minute, and one IP adds at most 20 new fingerprints an hour.
 */
jest.mock("../monitoringCanister", () => ({
  recordFrontendError: jest.fn().mockResolvedValue(undefined),
  recordServiceError: jest.fn().mockResolvedValue(undefined),
}));

import { describe, it, expect, beforeEach, afterEach } from "@jest/globals";
import worker from "../src/index";
import { recordFrontendError } from "../monitoringCanister";

const recorded = recordFrontendError as unknown as jest.Mock<any>;
const ORIGIN = "https://worker.test";

function kv() {
  const m = new Map<string, string>();
  const puts: { key: string; opts?: any }[] = [];
  return {
    puts,
    get: async (k: string, o?: any) => {
      const v = m.get(k);
      return v === undefined ? null : (typeof o === "string" ? o : o?.type) === "json" ? JSON.parse(v) : v;
    },
    put: async (k: string, v: string, opts?: any) => {
      puts.push({ key: k, opts });
      m.set(k, v);
    },
    delete: async (k: string) => void m.delete(k),
    list: async () => ({ keys: [], list_complete: true, cursor: "" }),
  };
}

function makeEnv(over: Record<string, unknown> = {}): any {
  return {
    NODE_ENV: "development",
    FRONTEND_ORIGIN: "https://app.test",
    MCP_ORIGIN: ORIGIN,
    OAUTH_KV: kv(),
    RATE_LIMIT: kv(),
    ...over,
  };
}

let pending: Promise<unknown>[] = [];
const ctx: any = { waitUntil: (p: Promise<unknown>) => void pending.push(p), passThroughOnException: () => {} };
const settle = async () => {
  await Promise.all(pending);
  pending = [];
};
const req = (env: any, path: string, ip: string, init: RequestInit = {}) =>
  worker.fetch(
    new Request(ORIGIN + path, {
      redirect: "manual",
      ...init,
      headers: { "CF-Connecting-IP": ip, ...(init.headers as Record<string, string> | undefined) },
    }),
    env,
    ctx,
  );

let now = 1_800_000_000_000;
let spy: jest.SpiedFunction<typeof Date.now>;
beforeEach(() => {
  spy = jest.spyOn(Date, "now").mockImplementation(() => now);
});
afterEach(() => spy.mockRestore());

const register = (env: any, ip: string) =>
  req(env, "/oauth/register", ip, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      client_name: "Test assistant",
      redirect_uris: ["https://assistant.test/callback"],
      token_endpoint_auth_method: "none",
    }),
  });

describe("CD-22 MCP and OAuth routes", () => {
  it("/oauth/register takes 60 a hour from one IP", async () => {
    const env = makeEnv();
    for (let i = 0; i < 60; i++) expect((await register(env, "198.51.100.1")).status).not.toBe(429);
    expect((await register(env, "198.51.100.1")).status).toBe(429);
    expect((await register(env, "198.51.100.2")).status).not.toBe(429);
    now += 3_600_000 + 1_000;
    expect((await register(env, "198.51.100.1")).status).not.toBe(429);
  });

  it("/oauth/register takes 2,000 a day in all", async () => {
    const env = makeEnv();
    for (let i = 0; i < 2_000; i++) await register(env, `10.0.${i >> 6}.${i & 63}`);
    expect((await register(env, "203.0.113.9")).status).toBe(429);
  });

  it("registered clients expire after 30 days", async () => {
    const env = makeEnv();
    const r = await register(env, "198.51.100.3");
    expect(r.status).toBe(201);
    const put = env.OAUTH_KV.puts.find((p: any) => p.key.startsWith("client:"));
    expect(put?.opts?.expirationTtl).toBe(30 * 24 * 3600);
  });

  it("/authorize shares the per-IP limit of 30 a minute", async () => {
    const env = makeEnv();
    for (let i = 0; i < 30; i++) expect((await req(env, "/authorize", "198.51.100.4")).status).not.toBe(429);
    expect((await req(env, "/authorize", "198.51.100.4")).status).toBe(429);
  });

  it("leaves /mcp to its per-user limit (assistant servers share IPs)", async () => {
    const env = makeEnv();
    for (let i = 0; i < 40; i++)
      expect((await req(env, "/mcp", "198.51.100.5", { method: "POST", body: "{}" })).status).toBe(401);
  });
});

describe("CD-24 /api/errors", () => {
  const report = (env: any, ip: string, message: string) =>
    req(env, "/api/errors", ip, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ message, stack: "at f (https://app.test/src/x.ts:1:1)" }),
    });

  it("sends new errors to monitoring at most once a minute", async () => {
    const env = makeEnv();
    now += 120_000;
    recorded.mockClear();
    expect((await report(env, "192.0.2.1", "first")).status).toBe(204);
    await settle();
    expect(recorded).toHaveBeenCalledTimes(1);
    await report(env, "192.0.2.1", "second");
    await report(env, "192.0.2.1", "third");
    await settle();
    expect(recorded).toHaveBeenCalledTimes(1);
    now += 61_000;
    await report(env, "192.0.2.1", "fourth");
    await settle();
    expect(recorded).toHaveBeenCalledTimes(4);
  });

  it("one IP adds at most 20 new errors an hour", async () => {
    const env = makeEnv();
    now += 120_000;
    recorded.mockClear();
    for (let i = 0; i < 25; i++) expect((await report(env, "192.0.2.2", `junk ${i}`)).status).toBe(204);
    await settle();
    now += 61_000;
    await report(env, "192.0.2.3", "real");
    await settle();
    expect(recorded).toHaveBeenCalledTimes(21);
  });
});
