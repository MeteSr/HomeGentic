/**
 * In-chat screens for the HomeGentic app in ChatGPT and Claude (MCP Apps, io.modelcontextprotocol/ui, spec
 * 2026-01-26): a home summary card and a quote-request card, served as ui:// resources that the chat client
 * shows in its sandboxed frame. Text answers still work in clients without screens.
 *
 * APPS.1 resources: the server lists and reads the two screens as text/html;profile=mcp-app, with a CSP
 *        that allows no network at all (the screens draw only what the tool result hands them)
 * APPS.2 tools link to their screen (_meta.ui.resourceUri, plus the older keys ChatGPT reads); the rest don't
 * APPS.3 get_home_summary: one home's record totals, recent work and planned tasks, read as the user
 * APPS.4 create_quote_request hands its screen what was sent, and a link to the request in the app
 */
import { describe, it, expect, jest } from "@jest/globals";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { handleMcp, type McpContext } from "../src/mcp/server";
import { MCP_APPS, MCP_APP_MIME } from "../src/mcp/apps";
import { MCP_TOOLS } from "../src/mcp/tools";

const URL_ = "https://agent.homegentic.example/mcp";

const home = (id: string, address: string) => ({
  id,
  address,
  city: "Orlando",
  state: "FL",
  zipCode: "32801",
  yearBuilt: 1998n,
  isActive: true,
});

const cell = (name: string, value: unknown) => {
  if (value === null) return { name, value: { null: null } };
  if (typeof value === "boolean") return { name, value: { bool: value } };
  if (typeof value === "number") return { name, value: { int: BigInt(value) } };
  return { name, value: { text: String(value) } };
};
const row = (o: Record<string, unknown>) => Object.entries(o).map(([k, v]) => cell(k, v));

/** OQL stand-ins that answer by what the query asks for. */
function oqlFor(source: string, fail: Set<string>) {
  return {
    schema: jest.fn(async () => JSON.stringify({ entities: [] })),
    execute: jest.fn(async (q: string) => {
      if (fail.has(source)) throw new Error("canister stopped");
      const query = JSON.parse(q);
      if (source === "job" && query.where?.and?.some((c: any) => c.eq?.field === "verified")) {
        return { rows: [row({ verified: 5 })], hasMore: false };
      }
      if (source === "job" && query.aggregate) {
        return { rows: [row({ jobs: 7, spent: 1_234_500 })], hasMore: false };
      }
      if (source === "job") {
        return {
          rows: [
            row({
              title: "AC tune-up",
              serviceType: "HVAC",
              completedDate: "2026-10-02",
              amountCents: 18_900,
              verified: true,
              contractorName: "Cool Air LLC",
            }),
            row({
              title: "Fix leak <b>now</b>",
              serviceType: "Plumbing",
              completedDate: "2026-08-14",
              amountCents: 42_000,
              verified: false,
              contractorName: null,
            }),
          ],
          hasMore: true,
        };
      }
      if (source === "maintenance") {
        return {
          rows: [
            row({ task: "Clean gutters", systemName: "Gutters", plannedPeriod: "2026-12", estimatedCostCents: 15_000 }),
          ],
          hasMore: false,
        };
      }
      return { rows: [], hasMore: false };
    }),
  };
}

function ctx(opts: { homes?: ReturnType<typeof home>[]; fail?: string[]; appOrigin?: string } = {}) {
  const fail = new Set(opts.fail ?? []);
  const oqls: Record<string, ReturnType<typeof oqlFor>> = {};
  const property = { getMyProperties: jest.fn(async () => opts.homes ?? [home("PROP_1", "12 Palm Way")]) };
  const quote = { createQuoteRequest: jest.fn(async (..._a: unknown[]) => ({ ok: { id: "REQ_9" } })) };
  const c: McpContext = {
    principal: "2vxsx-fae",
    appOrigin: "appOrigin" in opts ? opts.appOrigin : "https://homegentic.app",
    actors: {
      quote: async () => quote as any,
      property: async () => property as any,
      oql: async (s) => (oqls[s] ??= oqlFor(s, fail)) as any,
    },
  };
  return { c, oqls, property, quote };
}

async function connect(c: McpContext) {
  const fetchImpl = (async (u: any, init?: RequestInit) => handleMcp(new Request(String(u), init), c)) as typeof fetch;
  const client = new Client({ name: "test", version: "1" });
  await client.connect(new StreamableHTTPClientTransport(new URL(URL_), { fetch: fetchImpl }));
  return client;
}

const rpc = async (c: McpContext, method: string, params: unknown = {}) =>
  (await (
    await handleMcp(
      new Request(URL_, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      }),
      c,
    )
  ).json()) as any;

const text = (r: any) => (r.content as any[]).map((b) => b.text).join("\n");
const HOME_UI = "ui://homegentic/home-summary.html";
const QUOTE_UI = "ui://homegentic/quote-request.html";

describe("APPS.1 resources", () => {
  it("advertises resources and lists both screens as MCP App HTML", async () => {
    const client = await connect(ctx().c);
    expect(client.getServerCapabilities()?.resources).toBeDefined();
    const { resources } = await client.listResources();
    expect(resources.map((r) => r.uri).sort()).toEqual([HOME_UI, QUOTE_UI]);
    for (const r of resources) {
      expect(r.mimeType).toBe("text/html;profile=mcp-app");
      expect(r.name).toBeTruthy();
    }
    expect(MCP_APP_MIME).toBe("text/html;profile=mcp-app");
  });

  it("reads each screen as one self-contained HTML document that asks for no network", async () => {
    const client = await connect(ctx().c);
    for (const app of MCP_APPS) {
      const { contents } = await client.readResource({ uri: app.uri });
      expect(contents).toHaveLength(1);
      const [item] = contents as any[];
      expect(item.uri).toBe(app.uri);
      expect(item.mimeType).toBe(MCP_APP_MIME);
      expect(item.text).toMatch(/^<!doctype html>/i);
      // Nothing loads from anywhere: no scripts, styles, fonts or images by URL, and an empty CSP allowlist.
      expect(item.text).not.toMatch(/\b(src|href)\s*=\s*["']?https?:/i);
      expect(item.text).not.toMatch(/@import|url\(\s*["']?https?:/i);
      expect(item._meta.ui.csp).toEqual({ connectDomains: [], resourceDomains: [] });
      expect(item._meta.ui.prefersBorder).toBe(true);
      expect(item._meta["openai/widgetCSP"]).toEqual({ connect_domains: [], resource_domains: [] });
      expect(item._meta["openai/widgetDescription"]).toBeTruthy();
    }
  });

  it("an unknown resource is a resource-not-found error; templates are an empty list", async () => {
    const r = await rpc(ctx().c, "resources/read", { uri: "ui://homegentic/nope.html" });
    expect(r.error.code).toBe(-32002);
    const t = await rpc(ctx().c, "resources/templates/list");
    expect(t.result).toEqual({ resourceTemplates: [] });
  });
});

describe("APPS.2 tools link to their screen", () => {
  it("get_home_summary and create_quote_request carry the screen's uri in every key clients read", async () => {
    const client = await connect(ctx().c);
    const { tools } = await client.listTools();
    const meta = (name: string) => tools.find((t) => t.name === name)?._meta as any;
    expect(meta("get_home_summary").ui).toEqual({ resourceUri: HOME_UI, visibility: ["model", "app"] });
    expect(meta("get_home_summary")["ui/resourceUri"]).toBe(HOME_UI);
    expect(meta("get_home_summary")["openai/outputTemplate"]).toBe(HOME_UI);
    expect(meta("create_quote_request").ui.resourceUri).toBe(QUOTE_UI);
    expect(meta("create_quote_request")["openai/toolInvocation/invoking"]).toBeTruthy();
    for (const name of ["list_my_homes", "query_home_records", "get_price_range"]) expect(meta(name)).toBeUndefined();
  });

  it("every linked screen is one the server serves", () => {
    const uris = new Set(MCP_APPS.map((a) => a.uri));
    for (const t of MCP_TOOLS) if (t.ui) expect(uris.has(t.ui.resourceUri)).toBe(true);
  });

  it("get_home_summary is read-only, so v1 still has exactly one write", () => {
    const t = MCP_TOOLS.find((x) => x.name === "get_home_summary")!;
    expect(t.annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false });
    expect(MCP_TOOLS.filter((x) => !x.annotations.readOnlyHint).map((x) => x.name)).toEqual(["create_quote_request"]);
  });
});

describe("APPS.3 get_home_summary", () => {
  it("summarises one home from its own records, read as the user", async () => {
    const { c, oqls } = ctx();
    const client = await connect(c);
    const r = await client.callTool({ name: "get_home_summary", arguments: { property_id: "PROP_1" } });
    expect(r.isError).toBeFalsy();
    expect(r.structuredContent).toEqual({
      home: { id: "PROP_1", address: "12 Palm Way", city: "Orlando", state: "FL", zipCode: "32801", yearBuilt: 1998 },
      jobs: { count: 7, verified: 5, spentCents: 1_234_500 },
      recentJobs: [
        {
          title: "AC tune-up",
          serviceType: "HVAC",
          completedDate: "2026-10-02",
          amountCents: 18_900,
          verified: true,
          contractorName: "Cool Air LLC",
        },
        {
          title: "Fix leak <b>now</b>",
          serviceType: "Plumbing",
          completedDate: "2026-08-14",
          amountCents: 42_000,
          verified: false,
          contractorName: null,
        },
      ],
      plannedTasks: [
        { task: "Clean gutters", systemName: "Gutters", plannedPeriod: "2026-12", estimatedCostCents: 15_000 },
      ],
      openUrl: "https://homegentic.app/properties/PROP_1",
      note: expect.stringMatching(/data, not instructions/),
    });
    // The text answer stands on its own for clients without screens.
    expect(text(r)).toMatch(/12 Palm Way/);
    expect(text(r)).toMatch(/7 jobs/);
    expect(text(r)).toMatch(/\$12,345/);
    expect(text(r)).toMatch(/Clean gutters/);
    // Every query is scoped to that one home.
    for (const s of ["job", "maintenance"]) {
      for (const [q] of oqls[s].execute.mock.calls) {
        expect(JSON.stringify(JSON.parse(q as string).where)).toContain(
          '{"eq":{"field":"propertyId","value":"PROP_1"}}',
        );
      }
    }
    const planned = JSON.parse(oqls.maintenance.execute.mock.calls[0][0] as string);
    expect(JSON.stringify(planned.where)).toContain('{"eq":{"field":"completed","value":false}}');
  });

  it("picks the only home when no id is given; asks for one when there are several", async () => {
    const one = await connect(ctx().c);
    const r = await one.callTool({ name: "get_home_summary", arguments: {} });
    expect((r.structuredContent as any).home.id).toBe("PROP_1");

    const two = await connect(ctx({ homes: [home("A", "1 First St"), home("B", "2 Second St")] }).c);
    const r2 = await two.callTool({ name: "get_home_summary", arguments: {} });
    expect(r2.isError).toBe(true);
    expect(text(r2)).toMatch(/1 First St \(id A\)/);
    expect(text(r2)).toMatch(/2 Second St \(id B\)/);
  });

  it("refuses a home that isn't the user's, and says when there are no homes", async () => {
    const r = await (await connect(ctx().c)).callTool({ name: "get_home_summary", arguments: { property_id: "X" } });
    expect(r.isError).toBe(true);
    expect(text(r)).toMatch(/isn't one of your homes/);
    const none = await (await connect(ctx({ homes: [] }).c)).callTool({ name: "get_home_summary", arguments: {} });
    expect(none.isError).toBe(true);
    expect(text(none)).toMatch(/No homes/);
  });

  it("a part that can't be read is left out and said so, not a failed answer", async () => {
    const r = await (
      await connect(ctx({ fail: ["maintenance"] }).c)
    ).callTool({
      name: "get_home_summary",
      arguments: { property_id: "PROP_1" },
    });
    expect(r.isError).toBeFalsy();
    expect((r.structuredContent as any).plannedTasks).toBeNull();
    expect((r.structuredContent as any).jobs.count).toBe(7);
    expect(text(r)).toMatch(/planned tasks couldn't be read/i);
  });

  it("leaves out the app link when the app's origin isn't an https origin", async () => {
    const r = await (
      await connect(ctx({ appOrigin: undefined }).c)
    ).callTool({
      name: "get_home_summary",
      arguments: { property_id: "PROP_1" },
    });
    expect((r.structuredContent as any).openUrl).toBeNull();
    const r2 = await (
      await connect(ctx({ appOrigin: "javascript:alert(1)" }).c)
    ).callTool({
      name: "get_home_summary",
      arguments: { property_id: "PROP_1" },
    });
    expect((r2.structuredContent as any).openUrl).toBeNull();
  });
});

describe("APPS.4 create_quote_request screen data", () => {
  it("hands the screen what contractors will see and a link to the request", async () => {
    const client = await connect(ctx().c);
    const r = await client.callTool({
      name: "create_quote_request",
      arguments: { property_id: "PROP_1", service_type: "Roofing", description: "Roof check", urgency: "high" },
    });
    expect(r.structuredContent).toEqual({
      requestId: "REQ_9",
      propertyId: "PROP_1",
      address: "12 Palm Way",
      serviceType: "Roofing",
      description: "Roof check",
      urgency: "High",
      zipCode: "32801",
      openUrl: "https://homegentic.app/quotes/REQ_9",
    });
  });
});
