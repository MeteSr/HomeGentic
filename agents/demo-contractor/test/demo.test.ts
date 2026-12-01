/**
 * Demo contractor agent (Phase 2): a small A2A agent standing in for a
 * contractor's own front-desk agent, so HomeGentic's assistant can be built
 * and demoed before a real contractor pilots it.
 *
 * DCA.1 publishes its Agent Card and the domain file HomeGentic checks
 * DCA.2 answers only requests HomeGentic signed (Web Bot Auth)
 * DCA.3 availability: open slots, inside the homeowner's preferred windows
 * DCA.4 estimate: a range labelled as an estimate, not a quote
 * DCA.5 request_visit: proposes times; never asks for the street address
 * DCA.6 rejects bad input and other JSON-RPC methods
 * DCA.7 request_visit on an accepted quote: offers times in HomeGentic with the agent's own key
 * DCA.8 S-4 (security audit 2026-11-30): the signature must cover the body,
 *       and a signature is used once (replayed nonce refused)
 *
 * Run: cd agents/demo-contractor && npm test  (Node's test runner)
 */
import { describe, it, before } from "node:test";
import assert from "node:assert/strict";
import demo, { handle, type Env, type Deps } from "../src/index.ts";
import {
  generateSigningKeyPkcs8,
  importSigningKey,
  signRequest,
  type SigningKey,
} from "../../voice/src/a2aIdentity.ts";

const HG = "https://agent.homegentic.example";
const HOST = "a2a.acme.example";
const AGENT = "us466-uw5wk-jq6ob-mnvqz-mwdfl-3d6ru-ktmdr-seaeq-iluja-655mc-aqe";
// 2026-12-01 is a Tuesday. 12:00 UTC.
const NOW_MS = Date.UTC(2026, 11, 1, 12);

let hgKey: SigningKey;
const env: Env = { HOMEGENTIC_ORIGIN: HG, AGENT_PRINCIPAL: AGENT, BUSINESS_NAME: "Acme Plumbing" };

/** Serves HomeGentic's key directory; counts fetches. */
let dirFetches = 0;
const fakeFetch = async (url: string | URL | Request) => {
  const u = String(url instanceof Request ? url.url : url);
  if (u === `${HG}/.well-known/http-message-signatures-directory`) {
    dirFetches++;
    return new Response(JSON.stringify({ keys: [hgKey.jwk] }), {
      headers: { "content-type": "application/http-message-signatures-directory+json" },
    });
  }
  return new Response("not found", { status: 404 });
};
const deps = (over: Partial<Deps> = {}): Deps => ({ fetch: fakeFetch as typeof fetch, now: () => NOW_MS, ...over });

before(async () => {
  hgKey = await importSigningKey(await generateSigningKeyPkcs8());
});

async function signedRequest(
  data: unknown,
  o: { key?: SigningKey; agent?: string; method?: string; host?: string; nonce?: string; hostOnly?: boolean } = {},
) {
  const body = JSON.stringify({
    jsonrpc: "2.0",
    id: "r1",
    method: o.method ?? "message/send",
    params: { message: { kind: "message", role: "user", messageId: "m1", parts: [{ kind: "data", data }] } },
  });
  const sig = await signRequest(o.key ?? hgKey, {
    authority: o.host ?? HOST,
    signatureAgent: o.agent ?? HG,
    now: Math.floor(NOW_MS / 1000),
    nonce: o.nonce,
    ...(o.hostOnly ? {} : { request: { method: "POST", path: "/a2a", body } }),
  });
  return { headers: { "content-type": "application/json", ...sig } as Record<string, string>, body };
}

async function rpc(data: unknown, o: Parameters<typeof signedRequest>[1] & { deps?: Partial<Deps> } = {}) {
  const { headers, body } = await signedRequest(data, o);
  return handle(new Request(`https://${HOST}/a2a`, { method: "POST", headers, body }), env, deps(o.deps));
}

/** The data part of a successful reply. */
async function dataOf(res: Response): Promise<any> {
  assert.equal(res.status, 200);
  const j: any = await res.json();
  assert.equal(j.jsonrpc, "2.0");
  assert.equal(j.id, "r1");
  assert.ok(!j.error, JSON.stringify(j.error));
  assert.equal(j.result.kind, "message");
  assert.equal(j.result.role, "agent");
  const part = j.result.parts.find((p: any) => p.kind === "data");
  assert.ok(j.result.parts.some((p: any) => p.kind === "text" && p.text.length > 0));
  return part.data;
}

async function errorOf(res: Response): Promise<{ code: number; message: string }> {
  const j: any = await res.json();
  assert.ok(j.error, "expected a JSON-RPC error");
  return j.error;
}

const BASE = { serviceType: "Plumbing", zip: "32801", description: "Kitchen sink drains slowly" };

describe("DCA.1 discovery", () => {
  it("serves an A2A Agent Card whose service URL is on its own host", async () => {
    const res = await handle(new Request(`https://${HOST}/.well-known/agent-card.json`), env, deps());
    assert.equal(res.status, 200);
    const card: any = await res.json();
    assert.equal(card.name, "Acme Plumbing front desk (demo)");
    assert.equal(card.url, `https://${HOST}/a2a`);
    assert.equal(card.provider.organization, "Acme Plumbing");
    assert.deepEqual(
      card.skills.map((s: any) => s.id),
      ["availability", "estimate", "request_visit"],
    );
  });

  it("serves the domain file naming its agent key", async () => {
    const res = await handle(new Request(`https://${HOST}/.well-known/homegentic-agents.json`), env, deps());
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { agents: [AGENT] });
  });

  it("is 404 elsewhere, and the default export routes the same way", async () => {
    assert.equal((await handle(new Request(`https://${HOST}/nope`), env, deps())).status, 404);
    const res = await demo.fetch(new Request(`https://${HOST}/.well-known/homegentic-agents.json`), env);
    assert.equal(res.status, 200);
  });
});

describe("DCA.2 only HomeGentic's signed requests", () => {
  it("accepts a signed request and caches HomeGentic's key directory", async () => {
    dirFetches = 0;
    await dataOf(await rpc({ skill: "availability", ...BASE }));
    await dataOf(await rpc({ skill: "availability", ...BASE }));
    assert.equal(dirFetches, 1);
  });

  it("refuses unsigned requests, other signers, other agents and other hosts", async () => {
    const unsigned = await handle(
      new Request(`https://${HOST}/a2a`, {
        method: "POST",
        body: "{}",
        headers: { "content-type": "application/json" },
      }),
      env,
      deps(),
    );
    assert.equal(unsigned.status, 401);
    const stranger = await importSigningKey(await generateSigningKeyPkcs8());
    assert.equal((await rpc({ skill: "availability", ...BASE }, { key: stranger })).status, 401);
    assert.equal((await rpc({ skill: "availability", ...BASE }, { agent: "https://evil.example" })).status, 401);
    assert.equal((await rpc({ skill: "availability", ...BASE }, { host: "other.example" })).status, 401);
  });
});

describe("DCA.3 availability", () => {
  it("offers weekday two-hour slots after now", async () => {
    const d = await dataOf(await rpc({ skill: "availability", ...BASE }));
    assert.ok(d.windows.length >= 3);
    for (const w of d.windows) {
      const s = Date.parse(w.start);
      assert.ok(s > NOW_MS);
      assert.equal(Date.parse(w.end) - s, 2 * 3600_000);
      assert.ok(![0, 6].includes(new Date(s).getUTCDay()));
    }
  });

  it("keeps to the homeowner's preferred windows", async () => {
    const pref = { start: "2026-12-03T00:00:00Z", end: "2026-12-03T23:59:59Z" };
    const d = await dataOf(await rpc({ skill: "availability", ...BASE, preferredWindows: [pref] }));
    assert.ok(d.windows.length > 0);
    for (const w of d.windows) assert.ok(w.start.startsWith("2026-12-03"));
  });
});

describe("DCA.4 estimate", () => {
  it("gives a range labelled as an estimate, not a quote", async () => {
    const d = await dataOf(await rpc({ skill: "estimate", ...BASE }));
    assert.equal(d.kind, "estimate");
    assert.equal(d.currency, "USD");
    assert.ok(d.lowCents > 0 && d.highCents > d.lowCents);
    assert.match(d.note, /estimate/i);
    assert.match(d.note, /not a quote/i);
  });

  it("says when it doesn't do that kind of work", async () => {
    const d = await dataOf(await rpc({ skill: "estimate", ...BASE, serviceType: "Roofing" }));
    assert.equal(d.kind, "not_offered");
  });
});

describe("DCA.5 request_visit", () => {
  it("proposes times for the homeowner to pick in HomeGentic, without asking for the address", async () => {
    const d = await dataOf(await rpc({ skill: "request_visit", ...BASE }));
    assert.equal(d.kind, "visit_proposed");
    assert.ok(d.windows.length > 0 && d.windows.length <= 3);
    assert.doesNotMatch(JSON.stringify(d), /address/i);
  });
});

describe("DCA.6 input checks", () => {
  for (const [name, data] of [
    ["unknown skill", { ...BASE, skill: "pay" }],
    ["bad ZIP", { ...BASE, skill: "availability", zip: "3280" }],
    ["unknown service", { ...BASE, skill: "availability", serviceType: "Moat" }],
    ["long description", { ...BASE, skill: "availability", description: "x".repeat(1001) }],
    [
      "too many windows",
      {
        ...BASE,
        skill: "availability",
        preferredWindows: Array(6).fill({ start: "2026-12-03T00:00:00Z", end: "2026-12-03T10:00:00Z" }),
      },
    ],
    ["bad window", { ...BASE, skill: "availability", preferredWindows: [{ start: "later", end: "soon" }] }],
  ] as const) {
    it(`rejects ${name}`, async () => {
      const e = await errorOf(await rpc(data));
      assert.equal(e.code, -32602);
    });
  }

  it("rejects other methods", async () => {
    const e = await errorOf(await rpc({ skill: "availability", ...BASE }, { method: "tasks/cancel" }));
    assert.equal(e.code, -32601);
  });
});

describe("DCA.7 request_visit on an accepted quote", () => {
  it("offers up to three times on the quote with the agent's own key", async () => {
    const calls: any[] = [];
    const offerVisitTimes = async (quoteId: string, windows: { start: string; end: string }[], note: string) => {
      calls.push({ quoteId, windows, note });
    };
    const d = await dataOf(await rpc({ skill: "request_visit", quoteId: "QUOTE_7" }, { deps: { offerVisitTimes } }));
    assert.equal(d.kind, "visit_times_offered");
    assert.equal(calls.length, 1);
    assert.equal(calls[0].quoteId, "QUOTE_7");
    assert.ok(calls[0].windows.length > 0 && calls[0].windows.length <= 3);
    assert.deepEqual(d.windows, calls[0].windows);
    assert.match(calls[0].note, /Acme Plumbing/);
  });

  it("declines, saying why, when HomeGentic refuses the offer", async () => {
    const offerVisitTimes = async () => {
      throw new Error("That quote isn't accepted");
    };
    const d = await dataOf(await rpc({ skill: "request_visit", quoteId: "QUOTE_7" }, { deps: { offerVisitTimes } }));
    assert.equal(d.kind, "declined");
  });

  it("only proposes times when it has no HomeGentic key configured", async () => {
    const d = await dataOf(await rpc({ skill: "request_visit", quoteId: "QUOTE_7" }));
    assert.equal(d.kind, "visit_proposed");
  });

  it("needs no service or ZIP for a quote, and rejects a bad quote id", async () => {
    const e = await errorOf(await rpc({ skill: "request_visit", quoteId: "x y" }));
    assert.equal(e.code, -32602);
  });
});

describe("DCA.8 the signature covers the request, once", () => {
  const ask = { skill: "availability", serviceType: "HVAC", zip: "32801", description: "AC out", preferredWindows: [] };

  it("refuses a host-only signature", async () => {
    const res = await rpc(ask, { hostOnly: true, nonce: "dca8-a" });
    assert.equal(res.status, 401);
  });

  it("refuses a signed request whose body was changed", async () => {
    const { headers } = await signedRequest(ask, { nonce: "dca8-b" });
    const other = JSON.stringify({ jsonrpc: "2.0", id: "x", method: "message/send", params: {} });
    const res = await handle(new Request(`https://${HOST}/a2a`, { method: "POST", headers, body: other }), env, deps());
    assert.equal(res.status, 401);
  });

  it("refuses the same signature twice", async () => {
    const { headers, body } = await signedRequest(ask, { nonce: "dca8-c" });
    const send = () => handle(new Request(`https://${HOST}/a2a`, { method: "POST", headers, body }), env, deps());
    assert.equal((await send()).status, 200);
    assert.equal((await send()).status, 401);
  });
});
