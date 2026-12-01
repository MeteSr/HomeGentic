/**
 * Contractor agent keys: the service against mocked contractor and quote
 * actors (encoding, decoding, errors), the client-side checks that mirror
 * the canister's, the homeowner-facing label, and the in-memory e2e mode.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.hoisted(() => {
  process.env.CONTRACTOR_CANISTER_ID = "rrkah-fqaaa-aaaaa-aaaaq-cai";
  process.env.QUOTE_CANISTER_ID = "ryjl3-tyaaa-aaaaa-aaaba-cai";
});

const a = {
  linkAgent: vi.fn(),
  revokeAgent: vi.fn(),
  getMyAgents: vi.fn(),
  getMyPendingAgents: vi.fn(),
  getAgentActivity: vi.fn(),
  getAgentOffersAllowed: vi.fn(),
  setAgentOffersAllowed: vi.fn(),
  getAgentRegistration: vi.fn(),
  getAgentEndpoint: vi.fn(),
  getContractorAgentEndpoints: vi.fn(),
  removeAgentEndpoint: vi.fn(),
};
const voiceAgentFetch = vi.hoisted(() => vi.fn());
vi.mock("@/services/voiceAgentHeaders", () => ({ voiceAgentFetch }));
vi.mock("@/services/actor", () => ({ getAgent: vi.fn().mockResolvedValue({}) }));
vi.mock("@icp-sdk/core/agent", () => ({ Actor: { createActor: vi.fn(() => a) }, HttpAgent: vi.fn() }));

import { Principal } from "@icp-sdk/core/principal";
import {
  agentLinkProblem,
  agentSentLabel,
  agentCheckUrl,
  checkAgent,
  connectAgentEndpoint,
  getAgentEndpoint,
  getContractorAgents,
  askContractorAgent,
  removeAgentEndpoint,
  getAgentActivity,
  getAgentOffersAllowed,
  getMyAgents,
  linkAgent,
  revokeAgent,
  setAgentOffersAllowed,
  type AgentLinkInput,
} from "@/services/contractorAgents";

const NS = 1_000_000n;
const NOW = Date.UTC(2026, 10, 30, 12);
const DAY = 86_400_000;
// A self-authenticating principal (Ed25519 key) and a canister id.
const KEY = "rrkah-fqaaa-aaaaa-aaaaq-cai";
const AGENT_TEXT = Principal.selfAuthenticating(new Uint8Array(32).fill(7)).toText();

const input = (over: Partial<AgentLinkInput> = {}): AgentLinkInput => ({
  agent: AGENT_TEXT,
  name: "Front desk",
  scopes: ["readLeads", "offerVisitTimes", "submitQuote"],
  maxQuoteCents: 500_000,
  days: 30,
  ...over,
});

const rawLink = (over: Record<string, unknown> = {}) => ({
  agent: Principal.fromText(AGENT_TEXT),
  contractor: Principal.fromText("aaaaa-aa"),
  name: "Front desk",
  scopes: [{ ReadLeads: null }, { SubmitQuote: null }],
  maxQuoteCents: [500_000n],
  createdAt: BigInt(NOW) * NS,
  expiresAt: BigInt(NOW + 30 * DAY) * NS,
  ...over,
});

beforeEach(() => {
  Object.values(a).forEach((f) => f.mockReset());
  voiceAgentFetch.mockReset();
  a.getAgentEndpoint.mockResolvedValue([]);
  delete (window as any).__e2e_agents;
});
afterEach(() => {
  delete (window as any).__e2e_agents;
});

describe("agentLinkProblem", () => {
  it("accepts a good link and names the first problem otherwise", () => {
    expect(agentLinkProblem(input())).toBeNull();
    expect(agentLinkProblem(input({ agent: "not a principal" }))).toMatch(/key/i);
    expect(agentLinkProblem(input({ agent: KEY }))).toMatch(/public-key/i);
    expect(agentLinkProblem(input({ agent: "2vxsx-fae" }))).toMatch(/public-key/i);
    expect(agentLinkProblem(input({ name: " " }))).toBe("Give the agent a name.");
    expect(agentLinkProblem(input({ name: "x".repeat(61) }))).toMatch(/60/);
    expect(agentLinkProblem(input({ scopes: [] }))).toMatch(/at least one/);
    expect(agentLinkProblem(input({ days: 0 }))).toMatch(/1 to 90/);
    expect(agentLinkProblem(input({ days: 91 }))).toMatch(/1 to 90/);
    expect(agentLinkProblem(input({ maxQuoteCents: null }))).toMatch(/largest quote/);
    expect(agentLinkProblem(input({ maxQuoteCents: 0 }))).toMatch(/largest quote/);
    expect(agentLinkProblem(input({ scopes: ["readLeads"], maxQuoteCents: null }))).toBeNull();
  });
});

describe("contractor agent service", () => {
  it("links an agent with the canister's encoding and decodes the result", async () => {
    a.linkAgent.mockResolvedValue({ ok: rawLink() });
    const l = await linkAgent(input());
    const arg = a.linkAgent.mock.calls[0][0];
    expect(arg.agent.toText()).toBe(AGENT_TEXT);
    expect(arg.name).toBe("Front desk");
    expect(arg.scopes).toEqual([{ ReadLeads: null }, { OfferVisitTimes: null }, { SubmitQuote: null }]);
    expect(arg.maxQuoteCents).toEqual([500_000n]);
    expect(arg.days).toBe(30n);
    expect(l).toEqual({
      agent: AGENT_TEXT,
      name: "Front desk",
      scopes: ["readLeads", "submitQuote"],
      maxQuoteCents: 500_000,
      createdAt: NOW,
      expiresAt: NOW + 30 * DAY,
      pending: true,
    });
  });

  it("drops the cap when the agent can't quote", async () => {
    a.linkAgent.mockResolvedValue({ ok: rawLink({ scopes: [{ ReadLeads: null }], maxQuoteCents: [] }) });
    await linkAgent(input({ scopes: ["readLeads"], maxQuoteCents: 900 }));
    expect(a.linkAgent.mock.calls[0][0].maxQuoteCents).toEqual([]);
  });

  it("refuses bad input before calling, and turns canister errors into messages", async () => {
    await expect(linkAgent(input({ days: 0 }))).rejects.toThrow(/1 to 90/);
    expect(a.linkAgent).not.toHaveBeenCalled();
    a.linkAgent.mockResolvedValue({ err: { NotAuthorized: null } });
    await expect(linkAgent(input())).rejects.toThrow(/verif/i);
    a.linkAgent.mockResolvedValue({ err: { AlreadyExists: null } });
    await expect(linkAgent(input())).rejects.toThrow(/another business/i);
    a.linkAgent.mockResolvedValue({ err: { InvalidInput: "You can have at most 5 agents. Revoke one first." } });
    await expect(linkAgent(input())).rejects.toThrow("You can have at most 5 agents. Revoke one first.");
  });

  it("lists and revokes agents", async () => {
    a.getMyAgents.mockResolvedValue([rawLink()]);
    a.getMyPendingAgents.mockResolvedValue([]);
    expect((await getMyAgents()).map((l) => l.agent)).toEqual([AGENT_TEXT]);
    a.revokeAgent.mockResolvedValue({ ok: null });
    await revokeAgent(AGENT_TEXT);
    expect(a.revokeAgent.mock.calls[0][0].toText()).toBe(AGENT_TEXT);
    a.revokeAgent.mockResolvedValue({ err: { NotFound: null } });
    await expect(revokeAgent(AGENT_TEXT)).rejects.toThrow();
  });

  it("reads agent activity on quotes, keyed by quote id", async () => {
    expect(await getAgentActivity([])).toEqual({});
    expect(a.getAgentActivity).not.toHaveBeenCalled();
    a.getAgentActivity.mockResolvedValue([
      {
        quoteId: "q1",
        quoteSentBy: [{ agent: Principal.fromText(AGENT_TEXT), name: "Front desk", at: BigInt(NOW) * NS }],
        visitOfferedBy: [],
      },
    ]);
    const act = await getAgentActivity(["q1", "q2"]);
    expect(a.getAgentActivity).toHaveBeenCalledWith(["q1", "q2"]);
    expect(act).toEqual({
      q1: { quoteSentBy: { agent: AGENT_TEXT, name: "Front desk", at: NOW }, visitOfferedBy: null },
    });
  });

  it("reads and sets the homeowner's agent-offers switch", async () => {
    a.getAgentOffersAllowed.mockResolvedValue(false);
    expect(await getAgentOffersAllowed()).toBe(false);
    a.setAgentOffersAllowed.mockResolvedValue({ ok: null });
    await setAgentOffersAllowed(true);
    expect(a.setAgentOffersAllowed).toHaveBeenCalledWith(true);
    a.setAgentOffersAllowed.mockResolvedValue({ err: { RateLimited: null } });
    await expect(setAgentOffersAllowed(true)).rejects.toThrow();
  });
});

describe("checkAgent (public)", () => {
  const rawReg = (over: Record<string, unknown> = {}) => ({
    agent: Principal.fromText(AGENT_TEXT),
    contractor: Principal.fromText("aaaaa-aa"),
    businessName: "Acme Plumbing",
    name: "Front desk",
    scopes: [{ ReadLeads: null }, { SubmitQuote: null }],
    maxQuoteCents: [],
    expiresAt: BigInt(NOW + 30 * DAY) * NS,
    verifiedBy: { License: "CGC1234567" },
    ...over,
  });

  it("decodes a live registration", async () => {
    a.getAgentRegistration.mockResolvedValue([rawReg()]);
    const r = await checkAgent(` ${AGENT_TEXT} `);
    expect(a.getAgentRegistration.mock.calls[0][0].toText()).toBe(AGENT_TEXT);
    expect(r).toEqual({
      agent: AGENT_TEXT,
      contractor: "aaaaa-aa",
      businessName: "Acme Plumbing",
      name: "Front desk",
      scopes: ["readLeads", "submitQuote"],
      maxQuoteCents: null,
      expiresAt: NOW + 30 * DAY,
      verifiedBy: { kind: "license", licenseNumber: "CGC1234567" },
      endpoint: null,
    });
    a.getAgentRegistration.mockResolvedValue([rawReg({ verifiedBy: { Admin: null }, maxQuoteCents: [900n] })]);
    const admin = await checkAgent(AGENT_TEXT);
    expect(admin?.verifiedBy).toEqual({ kind: "admin" });
    expect(admin?.maxQuoteCents).toBe(900);
  });

  it("returns null for an unknown, expired or revoked key, and refuses text that isn't a key", async () => {
    a.getAgentRegistration.mockResolvedValue([]);
    expect(await checkAgent(AGENT_TEXT)).toBeNull();
    await expect(checkAgent("not a key")).rejects.toThrow(/isn't a valid agent key/);
    expect(a.getAgentRegistration).toHaveBeenCalledTimes(1);
  });

  it("reads registrations from the e2e store", async () => {
    (window as any).__e2e_agents = {
      links: [],
      activity: {},
      offersAllowed: true,
      registrations: {
        [AGENT_TEXT]: {
          agent: AGENT_TEXT,
          contractor: "aaaaa-aa",
          businessName: "Acme Plumbing",
          name: "Front desk",
          scopes: ["readLeads"],
          maxQuoteCents: null,
          expiresAt: NOW,
          verifiedBy: { kind: "admin" },
        },
      },
    };
    expect((await checkAgent(AGENT_TEXT))?.businessName).toBe("Acme Plumbing");
    expect(await checkAgent(Principal.selfAuthenticating(new Uint8Array(32).fill(9)).toText())).toBeNull();
    expect(a.getAgentRegistration).not.toHaveBeenCalled();
  });

  it("builds the public check link for a key", () => {
    expect(agentCheckUrl(AGENT_TEXT, "https://homegentic.app")).toBe(
      `https://homegentic.app/verify-agent?key=${AGENT_TEXT}`,
    );
  });
});

describe("agent web address (Phase 2)", () => {
  const rawEp = {
    agent: Principal.fromText(AGENT_TEXT),
    contractor: Principal.fromText("aaaaa-aa"),
    cardUrl: "https://acme.example/.well-known/agent-card.json",
    serviceUrl: "https://a2a.acme.example/v1",
    domain: "acme.example",
    cardName: "Acme front desk",
    checkedAt: BigInt(NOW) * NS,
  };
  const EP = {
    cardUrl: rawEp.cardUrl,
    serviceUrl: rawEp.serviceUrl,
    domain: "acme.example",
    cardName: "Acme front desk",
    checkedAt: NOW,
  };

  it("reads an agent's checked address", async () => {
    a.getAgentEndpoint.mockResolvedValue([rawEp]);
    expect(await getAgentEndpoint(AGENT_TEXT)).toEqual(EP);
    expect(a.getAgentEndpoint.mock.calls[0][0].toText()).toBe(AGENT_TEXT);
    a.getAgentEndpoint.mockResolvedValue([]);
    expect(await getAgentEndpoint(AGENT_TEXT)).toBeNull();
  });

  it("includes the address in the public check", async () => {
    a.getAgentRegistration.mockResolvedValue([
      {
        agent: Principal.fromText(AGENT_TEXT),
        contractor: Principal.fromText("aaaaa-aa"),
        businessName: "Acme Plumbing",
        name: "Front desk",
        scopes: [{ ReadLeads: null }],
        maxQuoteCents: [],
        expiresAt: BigInt(NOW) * NS,
        verifiedBy: { Admin: null },
      },
    ]);
    a.getAgentEndpoint.mockResolvedValue([rawEp]);
    expect((await checkAgent(AGENT_TEXT))?.endpoint).toEqual(EP);
  });

  it("asks the Worker to check and record an address, and shows its refusal", async () => {
    voiceAgentFetch.mockResolvedValue(
      new Response(JSON.stringify({ domain: "acme.example", cardName: "Acme front desk", serviceUrl: EP.serviceUrl }), {
        status: 200,
      }),
    );
    expect(await connectAgentEndpoint(AGENT_TEXT, ` ${EP.cardUrl} `)).toEqual({
      domain: "acme.example",
      cardName: "Acme front desk",
      serviceUrl: EP.serviceUrl,
    });
    const [url, init] = voiceAgentFetch.mock.calls[0] as [string, RequestInit];
    expect(url).toMatch(/\/api\/agents\/endpoint$/);
    expect(JSON.parse(init.body as string)).toEqual({ agent: AGENT_TEXT, cardUrl: EP.cardUrl });

    voiceAgentFetch.mockResolvedValue(new Response(JSON.stringify({ error: "Publish the file" }), { status: 422 }));
    await expect(connectAgentEndpoint(AGENT_TEXT, EP.cardUrl)).rejects.toThrow("Publish the file");
  });

  it("removes an address", async () => {
    a.removeAgentEndpoint.mockResolvedValue({ ok: null });
    await removeAgentEndpoint(AGENT_TEXT);
    expect(a.removeAgentEndpoint.mock.calls[0][0].toText()).toBe(AGENT_TEXT);
    a.removeAgentEndpoint.mockResolvedValue({ err: { NotFound: null } });
    await expect(removeAgentEndpoint(AGENT_TEXT)).rejects.toThrow();
  });

  it("keeps addresses in the e2e store", async () => {
    (window as any).__e2e_agents = { links: [], activity: {}, offersAllowed: true, endpoints: {} };
    expect(await connectAgentEndpoint(AGENT_TEXT, EP.cardUrl)).toMatchObject({ domain: "acme.example" });
    expect((await getAgentEndpoint(AGENT_TEXT))?.domain).toBe("acme.example");
    await removeAgentEndpoint(AGENT_TEXT);
    expect(await getAgentEndpoint(AGENT_TEXT)).toBeNull();
    expect(voiceAgentFetch).not.toHaveBeenCalled();
  });
});

describe("agentSentLabel", () => {
  it("names the business and the agent", () => {
    expect(agentSentLabel("Acme Plumbing", { agent: AGENT_TEXT, name: "Front desk", at: NOW })).toBe(
      "Sent by Acme Plumbing's assistant (Front desk)",
    );
    expect(agentSentLabel(undefined, { agent: AGENT_TEXT, name: "Front desk", at: NOW })).toBe(
      "Sent by the contractor's assistant (Front desk)",
    );
  });
});

describe("S-3 (security audit 2026-11-30): a link waits for the agent to accept", () => {
  it("marks agents whose key hasn't accepted yet as pending", async () => {
    const other = Principal.selfAuthenticating(new Uint8Array(32).fill(9));
    a.getMyAgents.mockResolvedValue([rawLink(), rawLink({ agent: other, name: "Night desk" })]);
    a.getMyPendingAgents.mockResolvedValue([other]);
    const links = await getMyAgents();
    expect(links.map((l) => [l.name, l.pending])).toEqual([
      ["Front desk", false],
      ["Night desk", true],
    ]);
  });

  it("a new link is pending, in e2e mode too, and stays pending when renewed", async () => {
    a.linkAgent.mockResolvedValue({ ok: rawLink() });
    expect((await linkAgent(input())).pending).toBe(true);
    (window as any).__e2e_agents = { links: [], activity: {}, offersAllowed: true };
    expect((await linkAgent(input())).pending).toBe(true);
    expect((await getMyAgents())[0].pending).toBe(true);
    (window as any).__e2e_agents.links[0].pending = false;
    expect((await linkAgent(input({ name: "Renamed" }))).pending).toBe(false);
  });
});

describe("e2e mode", () => {
  it("keeps agents in memory with the same rules", async () => {
    (window as any).__e2e_agents = { links: [], activity: {}, offersAllowed: true };
    const l = await linkAgent(input());
    expect(l.agent).toBe(AGENT_TEXT);
    expect((await getMyAgents()).length).toBe(1);
    // Relinking renews rather than adding.
    await linkAgent(input({ name: "Night desk" }));
    expect((await getMyAgents()).map((x) => x.name)).toEqual(["Night desk"]);
    await revokeAgent(AGENT_TEXT);
    expect(await getMyAgents()).toEqual([]);
    await setAgentOffersAllowed(false);
    expect(await getAgentOffersAllowed()).toBe(false);
    expect(a.linkAgent).not.toHaveBeenCalled();
  });
});

describe("asking a contractor's agent (Phase 2, piece 3)", () => {
  const CONTRACTOR = "aaaaa-aa";
  const ASK = {
    contractorId: CONTRACTOR,
    skill: "estimate" as const,
    serviceType: "Plumbing",
    zip: "32801",
    description: "Slow drain",
  };

  it("lists a contractor's agents that HomeGentic can ask", async () => {
    a.getContractorAgentEndpoints.mockResolvedValue([
      {
        agent: Principal.fromText(AGENT_TEXT),
        contractor: Principal.fromText(CONTRACTOR),
        cardUrl: "https://acme.example/card.json",
        serviceUrl: "https://a2a.acme.example/v1",
        domain: "acme.example",
        cardName: "Acme front desk",
        checkedAt: BigInt(NOW) * NS,
      },
    ]);
    expect(await getContractorAgents(CONTRACTOR)).toEqual([{ cardName: "Acme front desk", domain: "acme.example" }]);
    expect(a.getContractorAgentEndpoints.mock.calls[0][0].toText()).toBe(CONTRACTOR);
  });

  it("sends exactly the approved fields to the Worker and returns its answer", async () => {
    const answer = { kind: "estimate", agentName: "Acme front desk", domain: "acme.example", lowCents: 1, highCents: 2 };
    voiceAgentFetch.mockResolvedValue(new Response(JSON.stringify(answer), { status: 200 }));
    expect(await askContractorAgent(ASK)).toEqual(answer);
    const [url, init] = voiceAgentFetch.mock.calls[0] as [string, RequestInit];
    expect(url).toMatch(/\/api\/agents\/ask$/);
    expect(JSON.parse(init.body as string)).toEqual({ ...ASK, preferredWindows: [] });
  });

  it("turns the Worker's refusals into errors people can read", async () => {
    voiceAgentFetch.mockResolvedValue(new Response(JSON.stringify({ error: "Try again in an hour." }), { status: 429 }));
    await expect(askContractorAgent(ASK)).rejects.toMatchObject({ code: "RateLimited", message: "Try again in an hour." });
    voiceAgentFetch.mockResolvedValue(new Response("", { status: 502 }));
    await expect(askContractorAgent(ASK)).rejects.toMatchObject({ code: "Unavailable" });
    voiceAgentFetch.mockResolvedValue(new Response(JSON.stringify({ error: "No agent" }), { status: 404 }));
    await expect(askContractorAgent(ASK)).rejects.toMatchObject({ code: "NotFound", message: "No agent" });
  });

  it("answers from the e2e store without calling out", async () => {
    (window as any).__e2e_agents = {
      links: [],
      activity: {},
      offersAllowed: true,
      contractorAgents: { [CONTRACTOR]: [{ cardName: "Demo desk", domain: "demo.example" }] },
    };
    expect(await getContractorAgents(CONTRACTOR)).toEqual([{ cardName: "Demo desk", domain: "demo.example" }]);
    expect(await getContractorAgents("2vxsx-fae")).toEqual([]);
    expect((await askContractorAgent(ASK)).kind).toBe("estimate");
    expect((await askContractorAgent({ ...ASK, skill: "availability" })).kind).toBe("availability");
    expect(voiceAgentFetch).not.toHaveBeenCalled();
  });
});
