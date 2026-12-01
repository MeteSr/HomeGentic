/**
 * POST /api/agents/ask — the homeowner's assistant asks a contractor's own AI
 * agent about open times or an estimate, or to offer visit times on a quote
 * the homeowner accepted (Phase 2, pieces 3 and 4;
 * docs/CONTRACTOR_AGENTS.md).
 *
 * The browser asks the homeowner before the tool runs and shows what it will
 * send; this route sends exactly that and nothing more: service type, ZIP,
 * description and preferred windows. Never the homeowner's name, address or
 * principal. The contractor's agent is found on the contractor canister
 * (getContractorAgentEndpoints, domain-checked in piece 1), and the request
 * is signed as HomeGentic (Web Bot Auth, src/a2aIdentity.ts).
 *
 * The reply is third-party content, so only known fields of a known shape
 * reach the assistant, and the agent's own words are capped.
 */

import { Actor } from "@icp-sdk/core/agent";
import { Principal } from "@icp-sdk/core/principal";
import { idlFactory } from "../../../packages/shared/src/declarations/contractor";
import type { _SERVICE as ContractorService } from "../../../packages/shared/src/types/contractor";
import { SERVICE_TYPES } from "../../../packages/shared/src/serviceTypes";
import { quoteUntrusted } from "../../../packages/shared/src/untrustedText";
import { getAgent } from "../paymentCanister";
import { hitCounter } from "./rateLimiter";
import { importSigningKey, signRequest } from "./a2aIdentity";
import { FETCH_TIMEOUT_MS, MAX_FETCH_BYTES } from "./agentEndpoint";

export const ASKS_PER_HOUR = 20;
const MAX_DESCRIPTION = 1000;
const MAX_PREFERRED = 5;
const MAX_WINDOWS_BACK = 10;
const MAX_AGENT_MESSAGE = 300;
const MAX_AGENT_NAME = 80;
const MAX_CENTS = 100_000_000; // $1M

const SERVICE_KEYS = new Set<string>(SERVICE_TYPES.map((s) => s.key));

export interface AgentAddress {
  agent: string;
  serviceUrl: string;
  domain: string;
  cardName: string;
}

export interface AskDeps {
  /** The contractor's live agents with a checked web address. */
  endpoints: (contractor: string) => Promise<AgentAddress[]>;
}

export function canisterAskDeps(): AskDeps {
  return {
    async endpoints(contractor) {
      const canisterId = process.env.CANISTER_ID_CONTRACTOR;
      if (!canisterId) throw new Error("CANISTER_ID_CONTRACTOR is not set");
      const actor = Actor.createActor<ContractorService>(idlFactory, { agent: await getAgent(), canisterId });
      const list = await actor.getContractorAgentEndpoints(Principal.fromText(contractor));
      return list.map((e) => ({
        agent: e.agent.toText(),
        serviceUrl: e.serviceUrl,
        domain: e.domain,
        cardName: e.cardName,
      }));
    },
  };
}

interface Env {
  A2A_SIGNING_KEY?: string;
  RATE_LIMIT: KVNamespace;
  RATE_LIMITER?: DurableObjectNamespace;
}

type Result = { status: number; body: unknown };
const err = (status: number, error: string): Result => ({ status, body: { error } });

interface Window {
  start: string;
  end: string;
}

function parseWindows(raw: unknown, max: number): Window[] | null {
  if (raw === undefined) return [];
  if (!Array.isArray(raw) || raw.length > max) return null;
  const out: Window[] = [];
  for (const w of raw) {
    const s = Date.parse((w as any)?.start);
    const e = Date.parse((w as any)?.end);
    if (!Number.isFinite(s) || !Number.isFinite(e) || e <= s) return null;
    out.push({ start: new Date(s).toISOString(), end: new Date(e).toISOString() });
  }
  return out;
}

/** Checks the agent's reply and keeps only what the assistant may see. */
function readReply(json: any, rawAgentName: string, domain: string): Result {
  const bad = err(502, "The contractor's agent didn't give an answer we could read.");
  const parts = json?.result?.parts;
  if (json?.jsonrpc !== "2.0" || json.error || !Array.isArray(parts)) return bad;
  const data = parts.find((p: any) => p?.kind === "data")?.data;
  const text = parts.find((p: any) => p?.kind === "text" && typeof p.text === "string")?.text as string | undefined;
  // Written by another business: shown to the assistant as quoted data only.
  const agentName = quoteUntrusted(rawAgentName, MAX_AGENT_NAME);
  const base = {
    agentName,
    domain,
    agentMessage: quoteUntrusted(text, MAX_AGENT_MESSAGE),
  };
  switch (data?.kind) {
    case "availability":
    case "visit_proposed":
    case "visit_times_offered": {
      // visit_times_offered: the agent offered them on the quote in HomeGentic
      // (quote.agentOfferVisitTimes), so the homeowner books them in the app.
      const windows = parseWindows(data.windows, MAX_WINDOWS_BACK);
      if (!windows) return bad;
      return { status: 200, body: { ...base, kind: data.kind, windows } };
    }
    case "estimate": {
      const { lowCents: lo, highCents: hi, currency } = data;
      const cents = (n: unknown) => Number.isInteger(n) && (n as number) >= 0 && (n as number) <= MAX_CENTS;
      if (!cents(lo) || !cents(hi) || lo > hi || currency !== "USD") return bad;
      return {
        status: 200,
        body: {
          ...base,
          kind: "estimate",
          lowCents: lo,
          highCents: hi,
          currency: "USD",
          note: `An estimate from ${agentName}, not a quote or a bid. The contractor sets the price after seeing the job.`,
        },
      };
    }
    case "not_offered":
    case "declined":
      return { status: 200, body: { ...base, kind: data.kind } };
    default:
      return bad;
  }
}

export async function askContractorAgent(
  principal: string,
  body: unknown,
  env: Env,
  origin: string,
  deps: AskDeps = canisterAskDeps(),
  fetchImpl: typeof fetch = fetch,
  nowMs: number = Date.now(),
): Promise<Result> {
  const b = (body ?? {}) as Record<string, unknown>;
  if (typeof b.contractorId !== "string") return err(400, "Choose a contractor.");
  try {
    Principal.fromText(b.contractorId);
  } catch {
    return err(400, "Choose a contractor.");
  }
  if (b.skill !== "availability" && b.skill !== "estimate" && b.skill !== "request_visit")
    return err(400, "Ask about availability, an estimate or a visit.");
  // A visit is on a quote the homeowner accepted: the agent already has its
  // details through its own key, so only the quote id goes, no service or ZIP.
  const visit = b.skill === "request_visit";
  if (visit) {
    if (typeof b.quoteId !== "string" || !/^[A-Za-z0-9_-]{1,100}$/.test(b.quoteId))
      return err(400, "Choose the accepted quote to book a visit on.");
  } else {
    if (typeof b.serviceType !== "string" || !SERVICE_KEYS.has(b.serviceType))
      return err(400, "Choose a service type.");
    if (typeof b.zip !== "string" || !/^\d{5}$/.test(b.zip)) return err(400, "Use a 5-digit ZIP code.");
  }
  const description = b.description ?? "";
  if (typeof description !== "string" || description.length > MAX_DESCRIPTION)
    return err(400, `Keep the description under ${MAX_DESCRIPTION} characters.`);
  const preferredWindows = parseWindows(b.preferredWindows, MAX_PREFERRED);
  if (!preferredWindows) return err(400, `Give up to ${MAX_PREFERRED} time windows, each with a start before its end.`);

  if (!env.A2A_SIGNING_KEY) return err(503, "Asking contractors' agents isn't set up yet.");
  if (!(await hitCounter(env, `agentask:rl:${principal}`, ASKS_PER_HOUR, 3_600)).allowed)
    return err(429, "That's a lot of questions to contractors' agents. Try again in an hour.");

  const target = (await deps.endpoints(b.contractorId))[0];
  if (!target) return err(404, "This contractor hasn't connected an agent HomeGentic can ask.");

  const key = await importSigningKey(env.A2A_SIGNING_KEY);
  const id = crypto.randomUUID();
  const rpc = {
    jsonrpc: "2.0",
    id,
    method: "message/send",
    params: {
      message: {
        kind: "message",
        role: "user",
        messageId: crypto.randomUUID(),
        parts: [
          {
            kind: "data",
            data: visit
              ? { skill: b.skill, quoteId: b.quoteId, description, preferredWindows }
              : { skill: b.skill, serviceType: b.serviceType, zip: b.zip, description, preferredWindows },
          },
        ],
      },
    },
  };
  const rpcBody = JSON.stringify(rpc);
  const url = new URL(target.serviceUrl);
  const sig = await signRequest(key, {
    authority: url.host,
    signatureAgent: origin,
    now: Math.floor(nowMs / 1000),
    request: { method: "POST", path: url.pathname + url.search, body: rpcBody },
  });

  let json: unknown;
  try {
    const res = await fetchImpl(target.serviceUrl, {
      method: "POST",
      redirect: "manual",
      headers: { "content-type": "application/json", accept: "application/json", ...sig },
      body: rpcBody,
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (res.status !== 200) throw new Error(`HTTP ${res.status}`);
    const text = await res.text();
    if (text.length > MAX_FETCH_BYTES) throw new Error("too large");
    json = JSON.parse(text);
  } catch {
    return err(502, "The contractor's agent didn't answer. Try again later, or request quotes in the app.");
  }
  return readReply(json, target.cardName, target.domain);
}
