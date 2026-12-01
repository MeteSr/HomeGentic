/**
 * Contractor agent keys: a verified contractor lets an AI agent's key act for
 * them in the quote canister (read leads, offer visit times, send quotes up
 * to a cap). The registry is on the contractor canister; what the agents did
 * on each quote, and the homeowner's "allow agent offers" switch, are on the
 * quote canister. Design: docs/CONTRACTOR_AGENTS.md.
 *
 * Times are milliseconds here and nanoseconds on the canisters.
 *
 * E2E: window.__e2e_agents = { links, activity, offersAllowed, registrations? }
 * switches every call to an in-memory copy.
 */
import { Principal } from "@icp-sdk/core/principal";
import { lazyActor } from "./lazyActor";
import { idlFactory as contractorIdl } from "@homegentic/shared/declarations/contractor";
import { idlFactory as quoteIdl } from "@homegentic/shared/declarations/quote";
import type { _SERVICE as ContractorCanister } from "@homegentic/shared/types/contractor";
import type * as ContractorTypes from "@homegentic/shared/types/contractor";
import type { _SERVICE as QuoteCanister } from "@homegentic/shared/types/quote";
import type * as QuoteTypes from "@homegentic/shared/types/quote";
import { CanisterError, canisterError, variantKey } from "./candid";
import { voiceAgentFetch } from "./voiceAgentHeaders";
import { e2eMock } from "@/utils/e2eMock";

/** The contractor canister, which holds the agent registry. */
export const CONTRACTOR_CANISTER_ID: string = process.env.CONTRACTOR_CANISTER_ID || "";
const QUOTE_CANISTER_ID = process.env.QUOTE_CANISTER_ID || "";
const VOICE_AGENT_URL = (import.meta as any).env?.VITE_VOICE_AGENT_URL ?? "http://localhost:8787";
const contractorActor = lazyActor<ContractorCanister>(contractorIdl, CONTRACTOR_CANISTER_ID);
const quoteActor = lazyActor<QuoteCanister>(quoteIdl, QUOTE_CANISTER_ID);

export type AgentScope = "readLeads" | "offerVisitTimes" | "submitQuote";

export const AGENT_SCOPES: { key: AgentScope; label: string }[] = [
  { key: "readLeads", label: "See new leads and my quotes" },
  { key: "offerVisitTimes", label: "Offer visit times on accepted quotes" },
  { key: "submitQuote", label: "Send quotes, up to a limit" },
];

export const MAX_AGENTS = 5;
export const MAX_AGENT_DAYS = 90;

export interface AgentLinkInput {
  agent: string; // principal text of the agent's key
  name: string;
  scopes: AgentScope[];
  maxQuoteCents: number | null;
  days: number;
}

export interface AgentLink {
  agent: string;
  name: string;
  scopes: AgentScope[];
  maxQuoteCents: number | null;
  createdAt: number;
  expiresAt: number;
  /** The agent's key hasn't accepted the link yet (acceptAgentLink), so it can't act. */
  pending: boolean;
}

export interface AgentStamp {
  agent: string;
  name: string;
  at: number;
}

export interface AgentActivity {
  quoteSentBy: AgentStamp | null;
  visitOfferedBy: AgentStamp | null;
}

/** Where an agent can be reached: its checked A2A Agent Card (contractor.getAgentEndpoint). */
export interface AgentEndpoint {
  cardUrl: string;
  serviceUrl: string;
  domain: string;
  cardName: string;
  checkedAt: number;
}

/** What anyone can learn about a live agent key (contractor.getAgentRegistration). */
export interface AgentCheck {
  agent: string;
  contractor: string;
  businessName: string;
  name: string;
  scopes: AgentScope[];
  /** Shown only to the contractor, the agent itself and admins; null for everyone else. */
  maxQuoteCents: number | null;
  expiresAt: number;
  verifiedBy: { kind: "admin" } | { kind: "license"; licenseNumber: string };
  /** The agent's checked web address, if its contractor connected one. */
  endpoint: AgentEndpoint | null;
}

const TAG: Record<AgentScope, string> = {
  readLeads: "ReadLeads",
  offerVisitTimes: "OfferVisitTimes",
  submitQuote: "SubmitQuote",
};
const FROM_TAG: Record<string, AgentScope> = {
  ReadLeads: "readLeads",
  OfferVisitTimes: "offerVisitTimes",
  SubmitQuote: "submitQuote",
};

const ms = (ns: bigint) => Number(ns / 1_000_000n);

function parsePrincipal(text: string): Principal | null {
  try {
    return Principal.fromText(text.trim());
  } catch {
    return null;
  }
}

/** A self-authenticating principal (derived from a public key) ends in byte 0x02. */
function isKeyPrincipal(p: Principal): boolean {
  const b = p.toUint8Array();
  return b.length === 29 && b[28] === 0x02;
}

/** Why the canister would refuse this link (its own wording), or null. */
export function agentLinkProblem(i: AgentLinkInput): string | null {
  const p = parsePrincipal(i.agent);
  if (!p) return "That isn't a valid agent key. Paste the principal your agent prints.";
  if (!isKeyPrincipal(p))
    return "The agent key must be a public-key principal the agent signs with, not a canister or the anonymous principal.";
  const name = i.name.trim();
  if (name.length === 0) return "Give the agent a name.";
  if (name.length > 60) return "Keep the agent's name under 60 characters.";
  if (i.scopes.length === 0) return "Choose at least one thing the agent may do.";
  if (!Number.isInteger(i.days) || i.days < 1 || i.days > MAX_AGENT_DAYS)
    return "An agent key lasts 1 to 90 days. Renew it to keep it working.";
  if (i.scopes.includes("submitQuote") && !(i.maxQuoteCents && i.maxQuoteCents > 0))
    return "Set the largest quote the agent may send.";
  return null;
}

/** What the homeowner sees on a quote or visit offer an agent sent. */
export function agentSentLabel(
  businessName: string | undefined,
  stamp: AgentStamp,
  what: "quote" | "visit" = "quote",
): string {
  const who = businessName ? `${businessName}'s` : "the contractor's";
  return `${what === "visit" ? "Visit times sent" : "Sent"} by ${who} assistant (${stamp.name})`;
}

function fromLink(l: ContractorTypes.AgentLink, pending: boolean): AgentLink {
  return {
    pending,
    agent: l.agent.toText(),
    name: l.name,
    scopes: l.scopes.map((s) => FROM_TAG[variantKey(s)]),
    maxQuoteCents: l.maxQuoteCents[0] !== undefined ? Number(l.maxQuoteCents[0]) : null,
    createdAt: ms(l.createdAt),
    expiresAt: ms(l.expiresAt),
  };
}

const stampFrom = (s: [] | [QuoteTypes.AgentStamp]): AgentStamp | null =>
  s[0] ? { agent: s[0].agent.toText(), name: s[0].name, at: ms(s[0].at) } : null;

// ── E2E in-memory mode ──────────────────────────────────────────────────────

interface Mock {
  links: AgentLink[];
  activity: Record<string, AgentActivity>;
  offersAllowed: boolean;
  registrations?: Record<string, Omit<AgentCheck, "endpoint"> & { endpoint?: AgentEndpoint | null }>;
  endpoints?: Record<string, AgentEndpoint>;
  /** Contractor id → agents the homeowner's assistant can ask. */
  contractorAgents?: Record<string, ContractorAgent[]>;
}
function mock(): Mock | null {
  return typeof window !== "undefined" ? (e2eMock("agents") ?? null) : null;
}

// ── Contractor side ─────────────────────────────────────────────────────────

export async function linkAgent(input: AgentLinkInput): Promise<AgentLink> {
  const problem = agentLinkProblem(input);
  if (problem) throw new CanisterError("InvalidInput", problem);
  const quotes = input.scopes.includes("submitQuote");
  const m = mock();
  if (m) {
    const now = Date.now();
    const link: AgentLink = {
      agent: input.agent.trim(),
      name: input.name.trim(),
      scopes: AGENT_SCOPES.map((s) => s.key).filter((k) => input.scopes.includes(k)),
      maxQuoteCents: quotes ? input.maxQuoteCents : null,
      createdAt: now,
      expiresAt: now + input.days * 86_400_000,
      pending: m.links.find((l) => l.agent === input.agent.trim())?.pending ?? true,
    };
    const rest = m.links.filter((l) => l.agent !== link.agent);
    if (rest.length >= MAX_AGENTS)
      throw new CanisterError("InvalidInput", "You can have at most 5 agents. Revoke one first.");
    m.links = [...rest, link];
    return link;
  }
  const a = await contractorActor();
  const res = await a.linkAgent({
    agent: Principal.fromText(input.agent.trim()),
    name: input.name.trim(),
    scopes: input.scopes.map((s) => ({ [TAG[s]]: null }) as ContractorTypes.AgentScope),
    maxQuoteCents: quotes && input.maxQuoteCents ? [BigInt(Math.round(input.maxQuoteCents))] : [],
    days: BigInt(input.days),
  });
  // A renewal keeps an accepted link live; the list (getMyAgents) says which.
  if ("ok" in res) return fromLink(res.ok, true);
  if ("NotAuthorized" in res.err)
    throw new CanisterError(
      "NotAuthorized",
      "Only verified businesses can add agents. Check your Florida licence on your profile, or ask HomeGentic support to verify you.",
    );
  if ("AlreadyExists" in res.err)
    throw new CanisterError(
      "AlreadyExists",
      "That key is already linked to another business. Generate a new key for your agent.",
    );
  throw canisterError(res.err);
}

export async function revokeAgent(agent: string): Promise<void> {
  const m = mock();
  if (m) {
    m.links = m.links.filter((l) => l.agent !== agent);
    return;
  }
  const a = await contractorActor();
  const res = await a.revokeAgent(Principal.fromText(agent));
  if ("err" in res) throw canisterError(res.err);
}

export async function getMyAgents(): Promise<AgentLink[]> {
  const m = mock();
  if (m) return [...m.links];
  if (!CONTRACTOR_CANISTER_ID) return [];
  const a = await contractorActor();
  const [links, pending] = await Promise.all([a.getMyAgents(), a.getMyPendingAgents()]);
  const waiting = new Set(pending.map((p) => p.toText()));
  return links.map((l) => fromLink(l, waiting.has(l.agent.toText())));
}

// ── Anyone ──────────────────────────────────────────────────────────────────

/** The public page where anyone can check an agent key. */
export function agentCheckUrl(agent: string, origin: string = window.location.origin): string {
  return `${origin}/verify-agent?key=${encodeURIComponent(agent)}`;
}

const fromEndpoint = (e: ContractorTypes.AgentEndpoint): AgentEndpoint => ({
  cardUrl: e.cardUrl,
  serviceUrl: e.serviceUrl,
  domain: e.domain,
  cardName: e.cardName,
  checkedAt: ms(e.checkedAt),
});

function fromRegistration(r: ContractorTypes.AgentRegistration, endpoint: AgentEndpoint | null): AgentCheck {
  const v = r.verifiedBy;
  return {
    agent: r.agent.toText(),
    contractor: r.contractor.toText(),
    businessName: r.businessName,
    name: r.name,
    scopes: r.scopes.map((s) => FROM_TAG[variantKey(s)]),
    maxQuoteCents: r.maxQuoteCents[0] !== undefined ? Number(r.maxQuoteCents[0]) : null,
    expiresAt: ms(r.expiresAt),
    verifiedBy: "License" in v ? { kind: "license", licenseNumber: v.License } : { kind: "admin" },
    endpoint,
  };
}

/**
 * Who a live agent key acts for, or null when the key is unknown, expired,
 * revoked, or its business is no longer verified. Needs no sign-in.
 */
export async function checkAgent(key: string): Promise<AgentCheck | null> {
  const p = parsePrincipal(key);
  if (!p)
    throw new CanisterError("InvalidInput", "That isn't a valid agent key. Paste the principal the agent gave you.");
  const m = mock();
  if (m) {
    const r = m.registrations?.[p.toText()];
    return r ? { ...r, endpoint: r.endpoint ?? m.endpoints?.[p.toText()] ?? null } : null;
  }
  if (!CONTRACTOR_CANISTER_ID) return null;
  const a = await contractorActor();
  const [r, e] = await Promise.all([a.getAgentRegistration(p), a.getAgentEndpoint(p)]);
  return r[0] ? fromRegistration(r[0], e[0] ? fromEndpoint(e[0]) : null) : null;
}

/** An agent's checked web address, or null. */
export async function getAgentEndpoint(agent: string): Promise<AgentEndpoint | null> {
  const m = mock();
  if (m) return m.endpoints?.[agent] ?? null;
  if (!CONTRACTOR_CANISTER_ID) return null;
  const a = await contractorActor();
  const r = await a.getAgentEndpoint(Principal.fromText(agent));
  return r[0] ? fromEndpoint(r[0]) : null;
}

// ── Homeowner side: asking a contractor's agent (Phase 2, piece 3) ───────────

/** A contractor's agent the assistant can ask, by its Agent Card name and checked domain. */
export interface ContractorAgent {
  cardName: string;
  domain: string;
}

/** The contractor's live agents with a checked web address. */
export async function getContractorAgents(contractorId: string): Promise<ContractorAgent[]> {
  const m = mock();
  if (m) return m.contractorAgents?.[contractorId] ?? [];
  if (!CONTRACTOR_CANISTER_ID) return [];
  const a = await contractorActor();
  const list = await a.getContractorAgentEndpoints(Principal.fromText(contractorId));
  return list.map((e) => ({ cardName: e.cardName, domain: e.domain }));
}

export interface AgentAsk {
  contractorId: string;
  skill: "availability" | "estimate" | "request_visit";
  /** Service type key, e.g. "Plumbing" or "GeneralHandyman". Not for request_visit. */
  serviceType?: string;
  zip?: string;
  /** request_visit: the quote the homeowner accepted. */
  quoteId?: string;
  description: string;
  preferredWindows?: { start: string; end: string }[];
}

/** What the Worker returns: only checked fields from the contractor's agent. */
export interface AgentAnswer {
  kind: "availability" | "estimate" | "not_offered" | "visit_proposed" | "visit_times_offered" | "declined";
  agentName: string;
  domain: string;
  agentMessage?: string;
  windows?: { start: string; end: string }[];
  lowCents?: number;
  highCents?: number;
  note?: string;
}

const ASK_ERROR_CODE: Record<number, string> = { 400: "InvalidInput", 404: "NotFound", 429: "RateLimited" };

/**
 * Ask a contractor's agent about open times or an estimate. Sends only these
 * fields, which the homeowner approved; HomeGentic signs the request.
 */
export async function askContractorAgent(ask: AgentAsk): Promise<AgentAnswer> {
  const body = { ...ask, preferredWindows: ask.preferredWindows ?? [] };
  const m = mock();
  if (m) {
    const agentName = m.contractorAgents?.[ask.contractorId]?.[0]?.cardName ?? "Demo desk";
    const base = { agentName, domain: "demo.example", agentMessage: "" };
    if (ask.skill === "estimate")
      return {
        ...base,
        kind: "estimate",
        lowCents: 15_000,
        highCents: 45_000,
        note: `An estimate from ${agentName}, not a quote or a bid.`,
      };
    const start = new Date(Date.now() + 86_400_000);
    return {
      ...base,
      kind: "availability",
      windows: [{ start: start.toISOString(), end: new Date(start.getTime() + 7_200_000).toISOString() }],
    };
  }
  const res = await voiceAgentFetch(`${VOICE_AGENT_URL}/api/agents/ask`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const out = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new CanisterError(
      ASK_ERROR_CODE[res.status] ?? "Unavailable",
      out.error ?? "The contractor's agent couldn't be reached just now.",
    );
  }
  return out as AgentAnswer;
}

/**
 * Connect an agent's web address (its A2A Agent Card). HomeGentic checks that
 * the domain lists the agent's key in /.well-known/homegentic-agents.json and
 * that the card is valid, then records it. Throws the reason it can't.
 */
export async function connectAgentEndpoint(
  agent: string,
  cardUrl: string,
): Promise<{ domain: string; cardName: string; serviceUrl: string }> {
  const url = cardUrl.trim();
  const m = mock();
  if (m) {
    const domain = new URL(url).hostname;
    const e: AgentEndpoint = { cardUrl: url, serviceUrl: url, domain, cardName: "Demo agent", checkedAt: Date.now() };
    m.endpoints = { ...m.endpoints, [agent]: e };
    return { domain, cardName: e.cardName, serviceUrl: e.serviceUrl };
  }
  const res = await voiceAgentFetch(`${VOICE_AGENT_URL}/api/agents/endpoint`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ agent, cardUrl: url }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new CanisterError("InvalidInput", body.error ?? "Couldn't check that address just now.");
  return body;
}

/** Stop listing an agent's web address. */
export async function removeAgentEndpoint(agent: string): Promise<void> {
  const m = mock();
  if (m) {
    const { [agent]: _gone, ...rest } = m.endpoints ?? {};
    m.endpoints = rest;
    return;
  }
  const a = await contractorActor();
  const res = await a.removeAgentEndpoint(Principal.fromText(agent));
  if ("err" in res) throw canisterError(res.err);
}

// ── Homeowner side ──────────────────────────────────────────────────────────

/** What agents did on these quotes, keyed by quote id (untouched quotes left out). */
export async function getAgentActivity(quoteIds: string[]): Promise<Record<string, AgentActivity>> {
  if (quoteIds.length === 0) return {};
  const m = mock();
  if (m) return Object.fromEntries(quoteIds.filter((id) => m.activity[id]).map((id) => [id, m.activity[id]]));
  if (!QUOTE_CANISTER_ID) return {};
  const a = await quoteActor();
  const rows = await a.getAgentActivity(quoteIds);
  return Object.fromEntries(
    rows.map((r) => [
      r.quoteId,
      { quoteSentBy: stampFrom(r.quoteSentBy), visitOfferedBy: stampFrom(r.visitOfferedBy) },
    ]),
  );
}

export async function getAgentOffersAllowed(): Promise<boolean> {
  const m = mock();
  if (m) return m.offersAllowed;
  if (!QUOTE_CANISTER_ID) return true;
  const a = await quoteActor();
  return a.getAgentOffersAllowed();
}

export async function setAgentOffersAllowed(allowed: boolean): Promise<void> {
  const m = mock();
  if (m) {
    m.offersAllowed = allowed;
    return;
  }
  const a = await quoteActor();
  const res = await a.setAgentOffersAllowed(allowed);
  if ("err" in res) throw canisterError(res.err);
}
