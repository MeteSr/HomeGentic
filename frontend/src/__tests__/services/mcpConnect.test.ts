/**
 * /connect: the page an assistant's sign-in lands on (agents/voice/src/mcp/oauth.ts). Internet Identity
 * delegates to the Worker's key for this grant, and the page hands the chain back to the Worker.
 *
 * MC.1 parseConnectRequest: an Ed25519 key, a state and the assistant's name; anything else is refused
 * MC.2 the callback goes to the Worker's own /mcp/callback only, carrying the chain; or an error
 * MC.3 30 days, II's cap
 * MC.4 Settings: list connected assistants and disconnect one, with the session
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/services/voiceAgentHeaders", () => ({ voiceAgentFetch: vi.fn() }));

import { voiceAgentFetch } from "@/services/voiceAgentHeaders";
import {
  parseConnectRequest,
  connectCallbackUrl,
  connectErrorUrl,
  CONNECT_TTL_NS,
  listConnectedAssistants,
  disconnectAssistant,
} from "@/services/mcpConnect";

const KEY = "302a300506032b6570032100" + "ab".repeat(32);
const fetchMock = voiceAgentFetch as unknown as ReturnType<typeof vi.fn>;

beforeEach(() => fetchMock.mockReset());

describe("MC.1 parseConnectRequest", () => {
  it("reads the key, state and assistant name", () => {
    const r = parseConnectRequest(`?state=abc_DEF-1&pubkey=${KEY}&client=Claude`)!;
    expect(r.state).toBe("abc_DEF-1");
    expect(r.publicKeyDer).toHaveLength(44);
    expect(r.client).toBe("Claude");
  });

  it("defaults and caps the name", () => {
    expect(parseConnectRequest(`?state=s&pubkey=${KEY}`)!.client).toBe("An AI assistant");
    expect(parseConnectRequest(`?state=s&pubkey=${KEY}&client=${"x".repeat(200)}`)!.client).toHaveLength(80);
  });

  it.each([
    ["no state", `?pubkey=${KEY}`],
    ["a bad state", `?state=a%20b&pubkey=${KEY}`],
    ["no key", "?state=s"],
    ["a non-Ed25519 key", `?state=s&pubkey=${"ab".repeat(44)}`],
  ])("refuses %s", (_n, q) => {
    expect(parseConnectRequest(q)).toBeNull();
  });
});

describe("MC.2 callback", () => {
  it("goes to the Worker's /mcp/callback with the state and the chain", () => {
    const chain = { toJSON: () => ({ delegations: [], publicKey: "00" }) } as any;
    const u = new URL(connectCallbackUrl(chain, "s1"));
    expect(u.pathname).toBe("/mcp/callback");
    expect(u.searchParams.get("state")).toBe("s1");
    expect(JSON.parse(atob(u.searchParams.get("delegation")!))).toEqual({ delegations: [], publicKey: "00" });
  });

  it("an error return carries no chain", () => {
    const u = new URL(connectErrorUrl("s1"));
    expect(u.pathname).toBe("/mcp/callback");
    expect(u.searchParams.get("error")).toBe("access_denied");
    expect(u.searchParams.has("delegation")).toBe(false);
  });
});

describe("MC.3 lifetime", () => {
  it("asks for 30 days", () => {
    expect(CONNECT_TTL_NS).toBe(BigInt(30 * 24 * 3600) * 1_000_000_000n);
  });
});

describe("MC.4 connected assistants", () => {
  it("lists them", async () => {
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ grants: [{ id: "g1", clientName: "Claude", createdAt: 1 }] })),
    );
    expect(await listConnectedAssistants()).toEqual([{ id: "g1", clientName: "Claude", createdAt: 1 }]);
    expect(String(fetchMock.mock.calls[0][0])).toMatch(/\/api\/mcp\/grants$/);
  });

  it("throws on a failed list", async () => {
    fetchMock.mockResolvedValue(new Response("{}", { status: 500 }));
    await expect(listConnectedAssistants()).rejects.toThrow();
  });

  it("disconnects one by id", async () => {
    fetchMock.mockResolvedValue(new Response("{}", { status: 200 }));
    await disconnectAssistant("g/1");
    expect(String(fetchMock.mock.calls[0][0])).toMatch(/\/api\/mcp\/grants\/g%2F1$/);
    expect(fetchMock.mock.calls[0][1]).toMatchObject({ method: "DELETE" });
  });

  it("throws when disconnecting fails", async () => {
    fetchMock.mockResolvedValue(new Response("{}", { status: 404 }));
    await expect(disconnectAssistant("g1")).rejects.toThrow();
  });
});
