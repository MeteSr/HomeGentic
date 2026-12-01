/**
 * POST /api/agents/endpoint — a contractor connects the web address of an AI
 * agent they linked in HomeGentic (Phase 2 of docs/CONTRACTOR_AGENTS.md).
 *
 * The address is the agent's A2A Agent Card. We record it on the contractor
 * canister (contractor.relayRecordAgentEndpoint) only when:
 *   1. the agent key is linked to the caller (contractor.getAgentRegistration);
 *   2. https://<card host>/.well-known/homegentic-agents.json lists the key in
 *      `agents`, which shows whoever runs the domain vouches for this key;
 *   3. the card is JSON with a `name` and an https `url` (its A2A service) on
 *      the same domain or a subdomain.
 * Both sides must agree: the contractor names the domain, the domain names
 * the key. A weekly re-check (cron) drops addresses that stop passing.
 *
 * Fetches never follow redirects, time out after 5 s and read at most 64 KB,
 * and only plain https hosts are allowed (no IPs, ports or credentials).
 */

import { Actor } from "@icp-sdk/core/agent";
import { Principal } from "@icp-sdk/core/principal";
import { idlFactory } from "../../../packages/shared/src/declarations/contractor";
import type { _SERVICE as ContractorService } from "../../../packages/shared/src/types/contractor";
import { getAgent } from "../paymentCanister";
import { hitCounter } from "./rateLimiter";

export const WELL_KNOWN_PATH = "/.well-known/homegentic-agents.json";
export const MAX_FETCH_BYTES = 64 * 1024;
export const FETCH_TIMEOUT_MS = 5_000;
export const CHECKS_PER_HOUR = 10;
export const RECHECK_AFTER_MS = 7 * 86_400_000;
const RECHECKS_PER_RUN = 25;

export interface EndpointRecord {
  agent: string;
  cardUrl: string;
  serviceUrl: string;
  domain: string;
  cardName: string;
}

export interface StoredEndpoint extends EndpointRecord {
  contractor: string;
  checkedAt: bigint;
}

/** The contractor canister refused because another business holds the domain. */
export class DomainHeldError extends Error {
  constructor() {
    super("domain_held");
    this.name = "DomainHeldError";
  }
}

export interface EndpointDeps {
  getRegistration: (agent: string) => Promise<{ contractor: string } | null>;
  record: (contractor: string, e: EndpointRecord) => Promise<void>;
  /** The next page of endpoints after agent `after` (null: from the start). */
  list: (after: string | null) => Promise<StoredEndpoint[]>;
  drop: (agent: string) => Promise<void>;
}

/** The contractor canister through the Worker's identity (registered with contractor.addLicenseRelay). */
export function canisterDeps(): EndpointDeps {
  const actor = async () => {
    const canisterId = process.env.CANISTER_ID_CONTRACTOR;
    if (!canisterId) throw new Error("CANISTER_ID_CONTRACTOR is not set");
    return Actor.createActor<ContractorService>(idlFactory, { agent: await getAgent(), canisterId });
  };
  return {
    async getRegistration(agent) {
      const r = await (await actor()).getAgentRegistration(Principal.fromText(agent));
      return r[0] ? { contractor: r[0].contractor.toText() } : null;
    },
    async record(contractor, e) {
      const res = await (
        await actor()
      ).relayRecordAgentEndpoint(Principal.fromText(contractor), {
        ...e,
        agent: Principal.fromText(e.agent),
      });
      if ("err" in res) {
        if ("AlreadyExists" in res.err) throw new DomainHeldError();
        throw new Error(`Agent endpoint record failed: ${Object.keys(res.err)[0]}`);
      }
    },
    async list(after) {
      const res = await (await actor()).relayListAgentEndpointsAfter(after === null ? [] : [Principal.fromText(after)]);
      if ("err" in res) throw new Error(`Agent endpoint list failed: ${Object.keys(res.err)[0]}`);
      return res.ok.map((e) => ({ ...e, agent: e.agent.toText(), contractor: e.contractor.toText() }));
    },
    async drop(agent) {
      await (await actor()).relayDropAgentEndpoint(Principal.fromText(agent));
    },
  };
}

/** A plain https address on a named host, or why not. */
export function checkCardUrl(raw: string): { ok: true; host: string } | { ok: false; error: string } {
  const bad = { ok: false as const, error: "Use the https:// address of your agent's Agent Card." };
  if (typeof raw !== "string" || raw.length > 500) return bad;
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return bad;
  }
  const host = u.hostname.toLowerCase();
  if (u.protocol !== "https:" || u.username || u.password || u.port) return bad;
  if (!host.includes(".") || host.endsWith(".") || host === "localhost" || host.endsWith(".localhost")) return bad;
  if (/^[\d.]+$/.test(host) || host.startsWith("[")) return bad;
  return { ok: true, host };
}

const onDomain = (host: string, domain: string) => host === domain || host.endsWith(`.${domain}`);

/** GET a small JSON document without following redirects. */
async function getJson(url: string, fetchImpl: typeof fetch): Promise<unknown> {
  const res = await fetchImpl(url, {
    redirect: "manual",
    headers: { accept: "application/json" },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (res.status !== 200) throw new Error(`HTTP ${res.status}`);
  const text = await res.text();
  if (text.length > MAX_FETCH_BYTES) throw new Error("too large");
  return JSON.parse(text);
}

/** Run the domain and card checks. Never throws. */
export async function verifyEndpoint(
  agent: string,
  cardUrl: string,
  fetchImpl: typeof fetch,
): Promise<{ ok: true; endpoint: EndpointRecord } | { ok: false; error: string }> {
  const u = checkCardUrl(cardUrl);
  if (!u.ok) return u;
  const domain = u.host;
  const listUrl = `https://${domain}${WELL_KNOWN_PATH}`;
  try {
    const list = (await getJson(listUrl, fetchImpl)) as { agents?: unknown };
    if (!Array.isArray(list?.agents) || !list.agents.includes(agent)) throw new Error("not listed");
  } catch {
    return {
      ok: false,
      error: `Publish ${listUrl} containing {"agents": ["${agent}"]} so we can tell this domain is yours.`,
    };
  }
  let card: { name?: unknown; url?: unknown };
  try {
    card = (await getJson(cardUrl, fetchImpl)) as typeof card;
  } catch {
    return { ok: false, error: "We couldn't read an Agent Card (JSON) at that address." };
  }
  const name = typeof card?.name === "string" ? card.name.trim() : "";
  if (!name || name.length > 200) return { ok: false, error: "The Agent Card needs a name." };
  const svc = typeof card.url === "string" ? checkCardUrl(card.url) : null;
  if (!svc || !svc.ok || !onDomain(svc.host, domain)) {
    return { ok: false, error: `The Agent Card's url must be an https address on ${domain}.` };
  }
  return { ok: true, endpoint: { agent, cardUrl, serviceUrl: card.url as string, domain, cardName: name } };
}

interface Env {
  RATE_LIMIT: KVNamespace;
  RATE_LIMITER?: DurableObjectNamespace;
}

export async function connectAgentEndpoint(
  principal: string,
  body: unknown,
  env: Env,
  deps: EndpointDeps = canisterDeps(),
  fetchImpl: typeof fetch = fetch,
): Promise<{ status: number; body: unknown }> {
  const { agent, cardUrl } = (body ?? {}) as { agent?: unknown; cardUrl?: unknown };
  if (typeof agent !== "string") return { status: 400, body: { error: "Choose one of your agents." } };
  try {
    Principal.fromText(agent);
  } catch {
    return { status: 400, body: { error: "Choose one of your agents." } };
  }
  const u = checkCardUrl(typeof cardUrl === "string" ? cardUrl.trim() : "");
  if (!u.ok) return { status: 400, body: { error: u.error } };

  if (!(await hitCounter(env, `agentep:rl:${principal}`, CHECKS_PER_HOUR, 3_600)).allowed) {
    return { status: 429, body: { error: "Too many checks. Try again in an hour." } };
  }
  const reg = await deps.getRegistration(agent);
  if (!reg || reg.contractor !== principal) {
    return { status: 403, body: { error: "That agent isn't one of your live agents." } };
  }
  const v = await verifyEndpoint(agent, (cardUrl as string).trim(), fetchImpl);
  if (!v.ok) return { status: 422, body: { error: v.error } };
  try {
    await deps.record(principal, v.endpoint);
  } catch (e) {
    if (!(e instanceof DomainHeldError)) throw e;
    return { status: 409, body: { error: "Another business on HomeGentic already uses this domain for its agent." } };
  }
  const { domain, cardName, serviceUrl } = v.endpoint;
  return { status: 200, body: { domain, cardName, serviceUrl } };
}

/** Cron: re-check addresses last checked over a week ago (a few per run). */
export async function recheckAgentEndpoints(
  deps: EndpointDeps = canisterDeps(),
  fetchImpl: typeof fetch = fetch,
  now = Date.now(),
): Promise<{ checked: number; dropped: number }> {
  const due: StoredEndpoint[] = [];
  // Page by the last agent seen, not by position: dropping an endpoint
  // mid-run would otherwise shift the next page past one (C-9).
  for (let after: string | null = null; due.length < RECHECKS_PER_RUN;) {
    const page = await deps.list(after);
    for (const e of page) {
      if (Number(e.checkedAt / 1_000_000n) + RECHECK_AFTER_MS < now) due.push(e);
    }
    if (page.length < 100) break;
    after = page[page.length - 1].agent;
  }
  let dropped = 0;
  for (const e of due.slice(0, RECHECKS_PER_RUN)) {
    const v = await verifyEndpoint(e.agent, e.cardUrl, fetchImpl);
    if (v.ok && v.endpoint.domain === e.domain) {
      await deps.record(e.contractor, v.endpoint).catch(() => {});
    } else {
      await deps.drop(e.agent);
      dropped++;
    }
  }
  return { checked: Math.min(due.length, RECHECKS_PER_RUN), dropped };
}
