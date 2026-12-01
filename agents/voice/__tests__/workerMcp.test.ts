/**
 * The HomeGentic app's routes in the Worker (src/mcp/oauth.ts wired into src/index.ts).
 *
 * WMCP.1 with MCP_ORIGIN and OAUTH_KV set, the OAuth and MCP routes are served, without the /api key
 * WMCP.2 without them, those paths are not found
 * WMCP.3 GET /api/mcp/grants lists the session user's connected assistants (session required)
 * WMCP.3b without OAUTH_KV, nobody has connected assistants (no crash)
 * WMCP.4 DELETE /api/mcp/grants/<id> disconnects one of them; another user's id is 404; a bad id is 400
 */
jest.mock("../src/mcp/oauth", () => {
  const actual = jest.requireActual("../src/mcp/oauth") as object;
  return { ...actual, listMcpGrants: jest.fn(), revokeMcpGrant: jest.fn() };
});

import { describe, it, expect, beforeEach } from "@jest/globals";
import worker from "../src/index";
import { listMcpGrants, revokeMcpGrant } from "../src/mcp/oauth";

const list = listMcpGrants as unknown as jest.Mock<any>;
const revoke = revokeMcpGrant as unknown as jest.Mock<any>;
const ORIGIN = "https://worker.test";
const ME = "2vxsx-fae";

function kv() {
  const m = new Map<string, string>();
  return {
    get: async (k: string, o?: any) => {
      const v = m.get(k);
      return v === undefined ? null : (typeof o === "string" ? o : o?.type) === "json" ? JSON.parse(v) : v;
    },
    put: async (k: string, v: string) => void m.set(k, v),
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
const ctx: any = { waitUntil: () => {}, passThroughOnException: () => {} };
const req = (env: any, path: string, init: RequestInit = {}) =>
  worker.fetch(new Request(ORIGIN + path, { redirect: "manual", ...init }), env, ctx);

beforeEach(() => {
  list.mockReset();
  revoke.mockReset();
});

describe("WMCP.1 served", () => {
  it("publishes the resource metadata and refuses /mcp without a token", async () => {
    const env = makeEnv({ VOICE_AGENT_API_KEY: "pubkey" });
    const prm = await req(env, "/.well-known/oauth-protected-resource/mcp");
    expect(prm.status).toBe(200);
    expect(((await prm.json()) as any).resource).toBe(`${ORIGIN}/mcp`);
    const mcp = await req(env, "/mcp", { method: "POST", body: "{}" });
    expect(mcp.status).toBe(401);
  });
});

describe("WMCP.2 off", () => {
  it("is not found without MCP_ORIGIN", async () => {
    const r = await req(makeEnv({ MCP_ORIGIN: undefined }), "/.well-known/oauth-authorization-server");
    expect(r.status).toBe(404);
  });
});

describe("WMCP.3 list", () => {
  it("needs a session", async () => {
    const r = await req(makeEnv(), "/api/mcp/grants");
    expect(r.status).toBe(401);
    expect(list).not.toHaveBeenCalled();
  });

  it("lists the caller's grants", async () => {
    list.mockResolvedValue([{ id: "g1", clientName: "Claude", createdAt: 1, expiresAt: 2 }]);
    const r = await req(makeEnv(), "/api/mcp/grants", { headers: { "x-icp-principal": ME } });
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ grants: [{ id: "g1", clientName: "Claude", createdAt: 1, expiresAt: 2 }] });
    expect(list.mock.calls[0][1]).toBe(ME);
  });
});

describe("WMCP.3b off", () => {
  it("lists none and disconnects nothing without OAUTH_KV", async () => {
    const env = makeEnv({ OAUTH_KV: undefined });
    const l = await req(env, "/api/mcp/grants", { headers: { "x-icp-principal": ME } });
    expect(l.status).toBe(200);
    expect(await l.json()).toEqual({ grants: [] });
    const d = await req(env, "/api/mcp/grants/g1", { method: "DELETE", headers: { "x-icp-principal": ME } });
    expect(d.status).toBe(404);
    expect(list).not.toHaveBeenCalled();
    expect(revoke).not.toHaveBeenCalled();
  });
});

describe("WMCP.4 disconnect", () => {
  it("revokes the caller's grant", async () => {
    revoke.mockResolvedValue(true);
    const r = await req(makeEnv(), "/api/mcp/grants/g1", { method: "DELETE", headers: { "x-icp-principal": ME } });
    expect(r.status).toBe(200);
    expect(revoke.mock.calls[0].slice(1)).toEqual([ME, "g1"]);
  });

  it("404 for a grant that isn't theirs", async () => {
    revoke.mockResolvedValue(false);
    const r = await req(makeEnv(), "/api/mcp/grants/g2", { method: "DELETE", headers: { "x-icp-principal": ME } });
    expect(r.status).toBe(404);
  });

  it("400 for a malformed id, without a lookup", async () => {
    const r = await req(makeEnv(), "/api/mcp/grants/%3Cx%3E", { method: "DELETE", headers: { "x-icp-principal": ME } });
    expect(r.status).toBe(400);
    expect(revoke).not.toHaveBeenCalled();
  });
});
