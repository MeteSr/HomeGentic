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

/** The contractor canister, which holds the agent registry. */
export const CONTRACTOR_CANISTER_ID: string = (process.env as any).CONTRACTOR_CANISTER_ID || "";
const QUOTE_CANISTER_ID = (process.env as any).QUOTE_CANISTER_ID || "";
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

function fromLink(l: ContractorTypes.AgentLink): AgentLink {
  return {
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
  registrations?: Record<string, AgentCheck>;
}
function mock(): Mock | null {
  return typeof window !== "undefined" ? ((window as any).__e2e_agents ?? null) : null;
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
  if ("ok" in res) return fromLink(res.ok);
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
  return (await a.getMyAgents()).map(fromLink);
}

// ── Anyone ──────────────────────────────────────────────────────────────────

/** The public page where anyone can check an agent key. */
export function agentCheckUrl(agent: string, origin: string = window.location.origin): string {
  return `${origin}/verify-agent?key=${encodeURIComponent(agent)}`;
}

function fromRegistration(r: ContractorTypes.AgentRegistration): AgentCheck {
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
  if (m) return m.registrations?.[p.toText()] ?? null;
  if (!CONTRACTOR_CANISTER_ID) return null;
  const a = await contractorActor();
  const r = await a.getAgentRegistration(p);
  return r[0] ? fromRegistration(r[0]) : null;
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
