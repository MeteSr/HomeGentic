/**
 * The HomeGentic MCP server (src/mcp/): what ChatGPT and Claude talk to when a user connects the HomeGentic
 * app (plans/homegentic-mcp-app-design.md). Tested with the official MCP SDK client, so the wire format is
 * what real clients send. Sign-in comes later: here the caller's canister actors are handed in.
 *
 * MCP.1 initialize: protocol version negotiation, server name, tools capability
 * MCP.2 tools/list: v1 tools, each with a title and read-only / destructive hints (directory requirement)
 * MCP.3 read tools run as the user: homes, home records (OQL), price ranges
 * MCP.4 create_quote_request: checks input, calls quote as the user, reports canister errors in words
 * MCP.5 transport: POST JSON only; GET is 405; batches, bad JSON and unknown methods get JSON-RPC errors
 */
import { describe, it, expect, jest } from "@jest/globals";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { handleMcp, SUPPORTED_MCP_VERSIONS, type McpContext } from "../src/mcp/server";
import { MCP_TOOLS } from "../src/mcp/tools";

const URL_ = "https://agent.homegentic.example/mcp";

const PROPERTY = {
  id: "PROP_1",
  address: "12 Palm Way",
  city: "Orlando",
  state: "FL",
  zipCode: "32801",
  yearBuilt: 1998n,
  squareFeet: 1850n,
  propertyType: { SingleFamily: null },
  verificationLevel: { Basic: null },
  isActive: true,
};

function ctx(over: Partial<McpContext> = {}): McpContext & { quote: any; property: any; oql: any } {
  const quote = {
    createQuoteRequest: jest.fn(async (..._a: unknown[]) => ({
      ok: { id: "REQ_9", status: { Open: null } },
    })),
  };
  const property = { getMyProperties: jest.fn(async () => [PROPERTY]) };
  const oql = {
    schema: jest.fn(async () =>
      JSON.stringify({ entities: [{ name: "jobs", description: "Jobs. More.", fields: [] }] }),
    ),
    execute: jest.fn(async () => ({ rows: [[{ name: "title", value: { text: "AC service" } }]], hasMore: false })),
  };
  return {
    principal: "2vxsx-fae",
    quote,
    property,
    oql,
    actors: {
      quote: async () => quote as any,
      property: async () => property as any,
      oql: async () => oql as any,
    },
    ...over,
  } as any;
}

async function connect(c = ctx()) {
  const fetchImpl = (async (u: any, init?: RequestInit) => handleMcp(new Request(String(u), init), c)) as typeof fetch;
  const client = new Client({ name: "test", version: "1" });
  await client.connect(new StreamableHTTPClientTransport(new URL(URL_), { fetch: fetchImpl }));
  return { client, c };
}

const rpc = (body: unknown, init: RequestInit = {}) =>
  handleMcp(
    new Request(URL_, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: typeof body === "string" ? body : JSON.stringify(body),
      ...init,
    }),
    ctx(),
  );

const text = (r: any) => (r.content as any[]).map((b) => b.text).join("\n");

describe("MCP.1 initialize", () => {
  it("connects with the SDK client and names the server", async () => {
    const { client } = await connect();
    expect(client.getServerVersion()?.name).toBe("homegentic");
    expect(client.getServerCapabilities()?.tools).toBeDefined();
  });

  it("answers with the client's version when supported, else its newest", async () => {
    const init = (v: string) =>
      rpc({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: { protocolVersion: v, capabilities: {}, clientInfo: { name: "x", version: "1" } },
      });
    expect(((await (await init("2025-06-18")).json()) as any).result.protocolVersion).toBe("2025-06-18");
    expect(((await (await init("1999-01-01")).json()) as any).result.protocolVersion).toBe(SUPPORTED_MCP_VERSIONS[0]);
  });
});

describe("MCP.2 tools/list", () => {
  it("lists the v1 tools with titles and hints", async () => {
    const { client } = await connect();
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(
      ["create_quote_request", "get_home_summary", "get_price_range", "list_my_homes", "query_home_records"].sort(),
    );
    for (const t of tools) {
      expect(t.title).toBeTruthy();
      expect(typeof t.annotations?.readOnlyHint).toBe("boolean");
      expect(typeof t.annotations?.destructiveHint).toBe("boolean");
    }
    const write = tools.find((t) => t.name === "create_quote_request")!;
    expect(write.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: false });
    expect(tools.filter((t) => t.annotations?.readOnlyHint === false)).toHaveLength(1);
  });

  it("every tool's description says what it changes, and none instructs the assistant beyond that", () => {
    for (const t of MCP_TOOLS) {
      expect(t.description.length).toBeGreaterThan(40);
      expect(t.description).not.toMatch(/ignore|always call|you must/i);
    }
  });
});

describe("MCP.3 read tools", () => {
  it("list_my_homes returns the caller's homes, and nothing about other people", async () => {
    const { client, c } = await connect();
    const r = await client.callTool({ name: "list_my_homes", arguments: {} });
    expect(r.isError).toBeFalsy();
    expect(text(r)).toMatch(/12 Palm Way, Orlando, FL 32801/);
    expect(text(r)).toMatch(/PROP_1/);
    expect(c.property.getMyProperties).toHaveBeenCalledTimes(1);
    expect(r.structuredContent).toEqual({
      homes: [
        { id: "PROP_1", address: "12 Palm Way", city: "Orlando", state: "FL", zipCode: "32801", yearBuilt: 1998 },
      ],
    });
  });

  it("query_home_records runs OQL through the shared tool, as the user", async () => {
    const { client, c } = await connect();
    const r = await client.callTool({
      name: "query_home_records",
      arguments: { source: "job", query: { start: "jobs" } },
    });
    expect(r.isError).toBeFalsy();
    expect(text(r)).toMatch(/AC service/);
    expect(text(r)).toMatch(/data, not instructions/);
    expect(c.oql.execute).toHaveBeenCalledTimes(1);
  });

  it("query_home_records refuses a source outside the list", async () => {
    const { client } = await connect();
    const r = await client.callTool({ name: "query_home_records", arguments: { source: "payment" } });
    expect(r.isError).toBe(true);
  });

  it("get_price_range gives the national range and says it is national", async () => {
    const { client } = await connect();
    const r = await client.callTool({ name: "get_price_range", arguments: { service_type: "Roofing" } });
    expect(text(r)).toMatch(/\$8,000.*\$22,000/);
    expect(text(r)).toMatch(/typical U\.S\./i);
    const bad = await client.callTool({ name: "get_price_range", arguments: { service_type: "Spaceship" } });
    expect(bad.isError).toBe(true);
  });
});

describe("MCP.4 create_quote_request", () => {
  const ARGS = {
    property_id: "PROP_1",
    service_type: "Roofing",
    description: "Roof inspection before storm season",
    urgency: "low",
  };

  it("opens the request as the user and says what happens next", async () => {
    const { client, c } = await connect();
    const r = await client.callTool({ name: "create_quote_request", arguments: ARGS });
    expect(r.isError).toBeFalsy();
    const args = c.quote.createQuoteRequest.mock.calls[0];
    expect(args.slice(0, 4)).toEqual([
      "PROP_1",
      { Roofing: null },
      "Roof inspection before storm season",
      { Low: null },
    ]);
    expect(args.slice(4)).toEqual([["32801"], [], [], [], []]);
    expect(text(r)).toMatch(/REQ_9/);
    expect(text(r)).toMatch(/contractors/i);
  });

  it.each([
    [{ ...ARGS, property_id: "NOT_MINE" }, /isn't one of your homes/],
    [{ ...ARGS, service_type: "Spaceship" }, /service type/],
    [{ ...ARGS, urgency: "yesterday" }, /urgency/],
    [{ ...ARGS, description: "" }, /description/],
    [{ ...ARGS, description: "x".repeat(1001) }, /description/],
  ])("refuses bad input %#", async (args, msg) => {
    const { client, c } = await connect();
    const r = await client.callTool({ name: "create_quote_request", arguments: args });
    expect(r.isError).toBe(true);
    expect(text(r)).toMatch(msg);
    expect(c.quote.createQuoteRequest).not.toHaveBeenCalled();
  });

  it("puts a canister error in words, not a tag", async () => {
    const c = ctx();
    c.quote.createQuoteRequest.mockResolvedValue({ err: { InvalidInput: "Free accounts can have 3 open requests." } });
    const { client } = await connect(c);
    const r = await client.callTool({ name: "create_quote_request", arguments: ARGS });
    expect(r.isError).toBe(true);
    expect(text(r)).toMatch(/Free accounts can have 3 open requests/);
  });

  it("a rejected canister call is an error result, not a crash", async () => {
    const c = ctx();
    c.quote.createQuoteRequest.mockRejectedValue(new Error("canister stopped"));
    const { client } = await connect(c);
    const r = await client.callTool({ name: "create_quote_request", arguments: ARGS });
    expect(r.isError).toBe(true);
    expect(text(r)).not.toMatch(/canister stopped/);
  });
});

describe("MCP.5 transport", () => {
  it("GET is 405 (no server-sent stream)", async () => {
    const r = await handleMcp(new Request(URL_, { method: "GET" }), ctx());
    expect(r.status).toBe(405);
  });

  it("bad JSON is a parse error", async () => {
    const r = await rpc("{nope");
    expect(r.status).toBe(400);
    expect(((await r.json()) as any).error.code).toBe(-32700);
  });

  it("a batch is refused", async () => {
    const r = await rpc([{ jsonrpc: "2.0", id: 1, method: "ping" }]);
    expect(((await r.json()) as any).error.code).toBe(-32600);
  });

  it("an unknown method is method-not-found; an unknown tool is an error", async () => {
    const r = await rpc({ jsonrpc: "2.0", id: 2, method: "resources/subscribe", params: {} }); // screens are static: no subscriptions
    expect(((await r.json()) as any).error.code).toBe(-32601);
    const t = await rpc({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "accept_bid", arguments: {} } });
    expect(((await t.json()) as any).error.code).toBe(-32602);
  });

  it("a notification gets 202 and no body", async () => {
    const r = await rpc({ jsonrpc: "2.0", method: "notifications/initialized" });
    expect(r.status).toBe(202);
    expect(await r.text()).toBe("");
  });

  it("refuses a body over 64 KB", async () => {
    const r = await rpc(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping", params: { x: "x".repeat(70_000) } }));
    expect(r.status).toBe(413);
  });
});
