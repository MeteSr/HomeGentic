/**
 * Jobber import wired into the Worker (src/jobber.ts in src/index.ts).
 *
 * WJB.1 /api/jobber/* is served with the caller's session principal
 * WJB.2 without a session it is 401
 */
import { describe, it, expect } from "@jest/globals";
import worker from "../src/index";

const ORIGIN = "https://worker.test";
function kv() {
  const m = new Map<string, string>();
  return {
    get: async (k: string) => m.get(k) ?? null,
    put: async (k: string, v: string) => void m.set(k, v),
    delete: async (k: string) => void m.delete(k),
    list: async () => ({ keys: [], list_complete: true, cursor: "" }),
  };
}
const env = (): any => ({ NODE_ENV: "development", FRONTEND_ORIGIN: "https://app.test", RATE_LIMIT: kv() });
const ctx: any = { waitUntil: () => {}, passThroughOnException: () => {} };
const req = (e: any, path: string, init: RequestInit = {}) => worker.fetch(new Request(ORIGIN + path, init), e, ctx);

describe("WJB.1 served", () => {
  it("lists for a signed-in caller (not available until configured)", async () => {
    const r = await req(env(), "/api/jobber/jobs", { headers: { "x-icp-principal": "2vxsx-fae" } });
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ available: false, connected: false, jobs: [] });
  });
});

describe("WJB.2 session", () => {
  it("is 401 without one", async () => {
    const r = await req(env(), "/api/jobber/jobs");
    expect(r.status).toBe(401);
  });
});
