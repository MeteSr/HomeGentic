/**
 * Phase 2, piece 1: a contractor connects their AI agent's web address (its
 * A2A Agent Card). The Worker checks that the domain lists the agent's key in
 * /.well-known/homegentic-agents.json and that the card names an https
 * service on the same domain, then records it on the contractor canister.
 * A weekly re-check drops addresses that stop passing.
 */
import { describe, it, expect, jest } from "@jest/globals";
import {
  connectAgentEndpoint,
  recheckAgentEndpoints,
  checkCardUrl,
  DomainHeldError,
  RECHECK_AFTER_MS,
  type EndpointDeps,
} from "../src/agentEndpoint";

const AGENT = "us466-uw5wk-jq6ob-mnvqz-mwdfl-3d6ru-ktmdr-seaeq-iluja-655mc-aqe";
const ME = "aaaaa-aa";
const CARD_URL = "https://acme.example/.well-known/agent-card.json";
const CARD = { name: "Acme front desk", url: "https://a2a.acme.example/v1", version: "1.0.0" };

function kv() {
  const m = new Map<string, string>();
  return {
    RATE_LIMIT: {
      get: async (k: string) => m.get(k) ?? null,
      put: async (k: string, v: string) => void m.set(k, v),
    } as unknown as KVNamespace,
  };
}

type Site = Record<string, { status?: number; body: unknown; headers?: Record<string, string> }>;
function site(pages: Site) {
  return jest.fn(async (u: any) => {
    const p = pages[String(u)];
    if (!p) return new Response("not found", { status: 404 });
    return new Response(typeof p.body === "string" ? p.body : JSON.stringify(p.body), {
      status: p.status ?? 200,
      headers: p.headers,
    });
  }) as unknown as typeof fetch & jest.Mock;
}
const good = () =>
  site({
    "https://acme.example/.well-known/homegentic-agents.json": { body: { agents: [AGENT] } },
    [CARD_URL]: { body: CARD },
  });

function deps(contractor: string | null = ME) {
  const recorded: any[] = [];
  const dropped: string[] = [];
  const d: EndpointDeps = {
    getRegistration: async () => (contractor ? { contractor } : null),
    record: async (c, e) => void recorded.push({ c, ...e }),
    list: async () => [],
    drop: async (a) => void dropped.push(a),
  };
  return { d, recorded, dropped };
}

describe("AEP.1 card address rules", () => {
  it("accepts only plain https addresses on a named host", () => {
    expect(checkCardUrl(CARD_URL)).toEqual({ ok: true, host: "acme.example" });
    for (const bad of [
      "http://acme.example/card.json",
      "https://user:pw@acme.example/card.json",
      "https://acme.example:8443/card.json",
      "https://127.0.0.1/card.json",
      "https://[::1]/card.json",
      "https://localhost/card.json",
      "not a url",
      "https://acme.example/" + "x".repeat(600),
    ])
      expect(checkCardUrl(bad).ok).toBe(false);
  });
});

describe("AEP.2 connecting an agent's address", () => {
  it("records the address when the domain lists the agent's key", async () => {
    const { d, recorded } = deps();
    const f = good();
    const r = await connectAgentEndpoint(ME, { agent: AGENT, cardUrl: CARD_URL }, kv(), d, f);
    expect(r.status).toBe(200);
    expect(r.body).toEqual({
      domain: "acme.example",
      cardName: "Acme front desk",
      serviceUrl: "https://a2a.acme.example/v1",
    });
    expect(recorded).toEqual([
      { c: ME, agent: AGENT, cardUrl: CARD_URL, serviceUrl: CARD.url, domain: "acme.example", cardName: CARD.name },
    ]);
    // Never follows redirects to somewhere else.
    for (const call of f.mock.calls) expect((call[1] as RequestInit).redirect).toBe("manual");
  });

  it("refuses an agent that isn't the caller's", async () => {
    expect(
      (await connectAgentEndpoint(ME, { agent: AGENT, cardUrl: CARD_URL }, kv(), deps("bbbbb-bb").d, good())).status,
    ).toBe(403);
    expect(
      (await connectAgentEndpoint(ME, { agent: AGENT, cardUrl: CARD_URL }, kv(), deps(null).d, good())).status,
    ).toBe(403);
  });

  it("refuses bad input before fetching anything", async () => {
    const f = good();
    expect((await connectAgentEndpoint(ME, { agent: "nope", cardUrl: CARD_URL }, kv(), deps().d, f)).status).toBe(400);
    expect(
      (await connectAgentEndpoint(ME, { agent: AGENT, cardUrl: "http://acme.example/c" }, kv(), deps().d, f)).status,
    ).toBe(400);
    expect(f).not.toHaveBeenCalled();
  });

  it("explains a missing or wrong agents file", async () => {
    const missing = site({ [CARD_URL]: { body: CARD } });
    const r = await connectAgentEndpoint(ME, { agent: AGENT, cardUrl: CARD_URL }, kv(), deps().d, missing);
    expect(r.status).toBe(422);
    expect(JSON.stringify(r.body)).toMatch(/homegentic-agents\.json/);
    const other = site({
      "https://acme.example/.well-known/homegentic-agents.json": { body: { agents: ["2vxsx-fae"] } },
      [CARD_URL]: { body: CARD },
    });
    expect((await connectAgentEndpoint(ME, { agent: AGENT, cardUrl: CARD_URL }, kv(), deps().d, other)).status).toBe(
      422,
    );
  });

  it("needs a card that names an https service on the same domain", async () => {
    const card = (body: unknown) =>
      site({
        "https://acme.example/.well-known/homegentic-agents.json": { body: { agents: [AGENT] } },
        [CARD_URL]: { body },
      });
    for (const bad of [
      { ...CARD, url: "https://evil.example/a2a" },
      { ...CARD, url: "http://acme.example/a2a" },
      { ...CARD, name: "" },
      "not json",
    ]) {
      const r = await connectAgentEndpoint(ME, { agent: AGENT, cardUrl: CARD_URL }, kv(), deps().d, card(bad));
      expect(r.status).toBe(422);
    }
  });

  it("refuses a redirect and an oversized file", async () => {
    const redirect = site({
      "https://acme.example/.well-known/homegentic-agents.json": {
        status: 302,
        body: "",
        headers: { location: "https://evil.example/" },
      },
    });
    expect((await connectAgentEndpoint(ME, { agent: AGENT, cardUrl: CARD_URL }, kv(), deps().d, redirect)).status).toBe(
      422,
    );
    const huge = site({
      "https://acme.example/.well-known/homegentic-agents.json": { body: { agents: [AGENT], pad: "x".repeat(70_000) } },
      [CARD_URL]: { body: CARD },
    });
    expect((await connectAgentEndpoint(ME, { agent: AGENT, cardUrl: CARD_URL }, kv(), deps().d, huge)).status).toBe(
      422,
    );
  });

  it("says when another business holds the domain", async () => {
    const { d } = deps();
    d.record = async () => {
      throw new DomainHeldError();
    };
    expect((await connectAgentEndpoint(ME, { agent: AGENT, cardUrl: CARD_URL }, kv(), d, good())).status).toBe(409);
  });

  it("limits checks per contractor", async () => {
    const env = kv();
    let last = 0;
    for (let i = 0; i < 11; i++)
      last = (await connectAgentEndpoint(ME, { agent: AGENT, cardUrl: CARD_URL }, env, deps().d, good())).status;
    expect(last).toBe(429);
  });
});

describe("AEP.3 weekly re-check", () => {
  const NOW = Date.UTC(2026, 11, 7);
  const ep = (over: Record<string, unknown> = {}) => ({
    agent: AGENT,
    contractor: ME,
    cardUrl: CARD_URL,
    serviceUrl: CARD.url,
    domain: "acme.example",
    cardName: CARD.name,
    checkedAt: BigInt(NOW - RECHECK_AFTER_MS - 1) * 1_000_000n,
    ...over,
  });

  it("refreshes addresses that still pass and drops those that don't", async () => {
    const { d, recorded, dropped } = deps();
    const fresh = ep({ agent: "fresh-agent", checkedAt: BigInt(NOW) * 1_000_000n });
    const gone = ep({ agent: "gone-agent", cardUrl: "https://gone.example/card.json", domain: "gone.example" });
    d.list = async (after) => (after === null ? [ep(), fresh, gone] : []);
    const r = await recheckAgentEndpoints(d, good(), NOW);
    expect(r).toEqual({ checked: 2, dropped: 1 });
    expect(recorded.map((x) => x.agent)).toEqual([AGENT]);
    expect(dropped).toEqual(["gone-agent"]);
  });

  it("C-9 (audit 2026-11-30): pages by the last agent seen, so dropping one doesn't skip the next", async () => {
    const { d } = deps();
    const all = Array.from({ length: 150 }, (_, i) =>
      ep({ agent: `a${String(i).padStart(3, "0")}`, checkedAt: BigInt(NOW) * 1_000_000n }),
    );
    all[120] = { ...all[120], checkedAt: BigInt(NOW - RECHECK_AFTER_MS - 1) * 1_000_000n };
    const asked: (string | null)[] = [];
    d.list = async (after) => {
      asked.push(after);
      const from = after === null ? 0 : all.findIndex((e) => e.agent === after) + 1;
      return all.slice(from, from + 100);
    };
    const r = await recheckAgentEndpoints(d, good(), NOW);
    expect(asked).toEqual([null, "a099"]);
    expect(r.checked).toBe(1);
  });
});
