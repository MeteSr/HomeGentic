/**
 * Demo contractor agent (Phase 2 of agent-to-agent; docs/CONTRACTOR_AGENTS.md).
 *
 * A small A2A agent that stands in for a contractor's own front-desk agent,
 * so HomeGentic's assistant can be built, tested and demoed before a real
 * contractor pilots it. It is what a contractor's developer would build:
 *
 *  - GET /.well-known/agent-card.json      its A2A Agent Card
 *  - GET /.well-known/homegentic-agents.json  names its HomeGentic agent key,
 *    which HomeGentic checks when the contractor connects the web address
 *  - POST /a2a  JSON-RPC 2.0 `message/send`, one data part with a `skill`:
 *      availability   open two-hour slots, inside any preferred windows
 *      estimate       a price range, labelled as an estimate, not a quote
 *      request_visit  up to three times. With a `quoteId` (a quote the
 *                     homeowner accepted) and a HomeGentic agent key set, it
 *                     offers them on that quote itself (quote.agentOfferVisitTimes),
 *                     so they appear in the homeowner's app to book; otherwise it
 *                     only proposes them. The street address is shared only
 *                     once a time is booked, inside HomeGentic
 *
 * It answers only requests HomeGentic signed (Web Bot Auth), checked against
 * the key directory at HOMEGENTIC_ORIGIN. Nothing is stored. The slots and
 * prices are made up for the demo.
 */
import { verifyRequest, signatureNonce, DIRECTORY_PATH, type PublicJwk } from "../../voice/src/a2aIdentity.ts";
import { SERVICE_TYPES } from "../../../packages/shared/src/serviceTypes.ts";
import { icOfferVisitTimes } from "./ic.ts";

export interface Env {
  /** HomeGentic's agent origin, e.g. the voice Worker's URL. Only its signed requests are answered. */
  HOMEGENTIC_ORIGIN: string;
  /** The agent key the contractor linked in HomeGentic (Settings → AI agents). */
  AGENT_PRINCIPAL: string;
  /** Shown on the Agent Card. Defaults to "Demo Contractor". */
  BUSINESS_NAME?: string;
  /** The agent key's Ed25519 secret (64 hex characters). With QUOTE_CANISTER_ID, lets it offer visit times in HomeGentic. */
  AGENT_SECRET_KEY?: string;
  QUOTE_CANISTER_ID?: string;
  /** Defaults to https://icp-api.io. */
  IC_HOST?: string;
  /** Hex root key, for a local replica only. */
  ICP_ROOT_KEY?: string;
}

export interface Deps {
  fetch: typeof fetch;
  now: () => number;
  /** Offers times on an accepted quote in HomeGentic with the agent's key. Throws with the reason it can't. */
  offerVisitTimes?: (quoteId: string, windows: Window[], note: string) => Promise<void>;
}

interface Window {
  start: string;
  end: string;
}

const MAX_BODY_BYTES = 16 * 1024;
const MAX_DESCRIPTION = 1000;
const MAX_WINDOWS = 5;
const SLOT_MS = 2 * 3600_000;
/** Slot start hours, UTC (8 AM, 10 AM and 1 PM Eastern in winter). */
const SLOT_HOURS_UTC = [13, 15, 18];
const DAY_MS = 24 * 3600_000;
/** How long the HomeGentic key directory is cached. */
const DIRECTORY_TTL_MS = 5 * 60_000;

const SERVICE_KEYS = new Set<string>(SERVICE_TYPES.map((s) => s.key));
/** The work this demo business does, with made-up estimate ranges in cents. */
const ESTIMATES: Record<string, { low: number; high: number }> = {
  Plumbing: { low: 15_000, high: 45_000 },
  GeneralHandyman: { low: 10_000, high: 30_000 },
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

// ── HomeGentic's keys ────────────────────────────────────────────────────────

let directory: { origin: string; keys: PublicJwk[]; at: number } | null = null;

async function homegenticKeys(env: Env, deps: Deps): Promise<PublicJwk[]> {
  const now = deps.now();
  if (directory && directory.origin === env.HOMEGENTIC_ORIGIN && now - directory.at < DIRECTORY_TTL_MS)
    return directory.keys;
  const res = await deps.fetch(`${env.HOMEGENTIC_ORIGIN}${DIRECTORY_PATH}`, { redirect: "manual" });
  if (!res.ok) throw new Error(`key directory: HTTP ${res.status}`);
  const body = (await res.json()) as { keys?: unknown };
  const keys = Array.isArray(body.keys)
    ? (body.keys as PublicJwk[]).filter((k) => k?.kty === "OKP" && k?.crv === "Ed25519" && typeof k?.x === "string")
    : [];
  directory = { origin: env.HOMEGENTIC_ORIGIN, keys, at: now };
  return keys;
}

/**
 * Nonces of signatures already accepted, until they expire. A signature is
 * good for a minute, so remembering two minutes is enough to refuse a
 * replay. Per isolate: a real agent would keep it in shared storage.
 */
const seenNonces = new Map<string, number>();
const NONCE_TTL_MS = 120_000;

/**
 * True when `body` arrived in a request HomeGentic signed: the signature
 * must cover the method, path and body (S-4, security audit 2026-11-30)
 * and its nonce must be new.
 */
async function fromHomeGentic(request: Request, body: string, env: Env, deps: Deps): Promise<boolean> {
  if (request.headers.get("Signature-Agent")?.trim() !== `"${env.HOMEGENTIC_ORIGIN}"`) return false;
  try {
    const keys = await homegenticKeys(env, deps);
    const url = new URL(request.url);
    const req = { method: request.method, path: url.pathname + url.search, body };
    if (!(await verifyRequest(request.headers, url.host, keys, Math.floor(deps.now() / 1000), req)).ok) return false;
    const now = deps.now();
    for (const [n, at] of seenNonces) if (now - at > NONCE_TTL_MS) seenNonces.delete(n);
    const nonce = signatureNonce(request.headers);
    if (!nonce || seenNonces.has(nonce)) return false;
    seenNonces.set(nonce, now);
    return true;
  } catch {
    return false;
  }
}

// ── Skills ───────────────────────────────────────────────────────────────────

interface Ask {
  skill: "availability" | "estimate" | "request_visit";
  serviceType: string;
  zip: string;
  quoteId?: string;
  description: string;
  preferredWindows: { start: number; end: number }[];
}

class BadParams extends Error {}

function parseAsk(data: unknown): Ask {
  const d = (data ?? {}) as Record<string, unknown>;
  if (d.skill !== "availability" && d.skill !== "estimate" && d.skill !== "request_visit")
    throw new BadParams("skill must be availability, estimate or request_visit");
  // A visit on an accepted quote names the quote; the agent already knows its details.
  const quoteId = d.skill === "request_visit" && d.quoteId !== undefined ? d.quoteId : undefined;
  if (quoteId !== undefined && (typeof quoteId !== "string" || !/^[A-Za-z0-9_-]{1,100}$/.test(quoteId)))
    throw new BadParams("quoteId isn't a HomeGentic quote id");
  if (quoteId === undefined) {
    if (typeof d.serviceType !== "string" || !SERVICE_KEYS.has(d.serviceType))
      throw new BadParams("serviceType isn't a HomeGentic service type");
    if (typeof d.zip !== "string" || !/^\d{5}$/.test(d.zip)) throw new BadParams("zip must be 5 digits");
  }
  const description = d.description ?? "";
  if (typeof description !== "string" || description.length > MAX_DESCRIPTION)
    throw new BadParams(`description must be text of at most ${MAX_DESCRIPTION} characters`);
  const raw = d.preferredWindows ?? [];
  if (!Array.isArray(raw) || raw.length > MAX_WINDOWS)
    throw new BadParams(`preferredWindows must be a list of at most ${MAX_WINDOWS}`);
  const preferredWindows = raw.map((w: any) => {
    const start = Date.parse(w?.start);
    const end = Date.parse(w?.end);
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start)
      throw new BadParams("each preferred window needs an ISO start before its end");
    return { start, end };
  });
  return {
    skill: d.skill,
    serviceType: String(d.serviceType ?? ""),
    zip: String(d.zip ?? ""),
    quoteId: quoteId as string | undefined,
    description,
    preferredWindows,
  };
}

/** Weekday slots after `now`, inside the preferred windows when there are any. */
function openSlots(now: number, preferred: Ask["preferredWindows"], max: number): Window[] {
  const out: Window[] = [];
  const days = preferred.length ? 14 : 5;
  const firstDay = Math.floor(now / DAY_MS) * DAY_MS + DAY_MS;
  for (let d = 0; d < days * 2 && out.length < max; d++) {
    const day = firstDay + d * DAY_MS;
    const dow = new Date(day).getUTCDay();
    if (dow === 0 || dow === 6) continue;
    for (const h of SLOT_HOURS_UTC) {
      const start = day + h * 3600_000;
      const end = start + SLOT_MS;
      if (preferred.length && !preferred.some((p) => start >= p.start && end <= p.end)) continue;
      out.push({ start: new Date(start).toISOString(), end: new Date(end).toISOString() });
      if (out.length >= max) break;
    }
  }
  return out;
}

async function answer(ask: Ask, env: Env, deps: Deps): Promise<{ text: string; data: Record<string, unknown> }> {
  const now = deps.now();
  const business = env.BUSINESS_NAME ?? "Demo Contractor";
  switch (ask.skill) {
    case "availability": {
      const windows = openSlots(now, ask.preferredWindows, 6);
      return {
        text: windows.length
          ? `${business} has ${windows.length} open times.`
          : `${business} has no open times in those windows.`,
        data: { kind: "availability", windows },
      };
    }
    case "estimate": {
      const e = ESTIMATES[ask.serviceType];
      if (!e) return { text: `${business} doesn't do that kind of work.`, data: { kind: "not_offered" } };
      return {
        text: `${business} estimates $${e.low / 100}–$${e.high / 100}.`,
        data: {
          kind: "estimate",
          lowCents: e.low,
          highCents: e.high,
          currency: "USD",
          note: `This is ${business}'s estimate, not a quote. The price is set after a visit.`,
        },
      };
    }
    case "request_visit": {
      const windows = openSlots(now, ask.preferredWindows, 3);
      if (ask.quoteId && deps.offerVisitTimes && windows.length) {
        try {
          await deps.offerVisitTimes(ask.quoteId, windows, `Times from ${business}'s front desk.`);
        } catch (e) {
          return {
            text: `${business} couldn't offer times on that quote: ${e instanceof Error ? e.message : "unknown error"}`,
            data: { kind: "declined" },
          };
        }
        return {
          text: `${business} offered ${windows.length} times on your accepted quote. Pick one in HomeGentic.`,
          data: { kind: "visit_times_offered", windows },
        };
      }
      return {
        text: windows.length
          ? `${business} can come at any of these times. Pick one in HomeGentic.`
          : `${business} has no open times in those windows.`,
        data: { kind: "visit_proposed", windows },
      };
    }
  }
}

// ── JSON-RPC ─────────────────────────────────────────────────────────────────

async function a2a(request: Request, env: Env, deps: Deps): Promise<Response> {
  const text = await request.text();
  if (text.length > MAX_BODY_BYTES) return json({ error: "Request too large" }, 413);
  if (!(await fromHomeGentic(request, text, env, deps)))
    return json({ error: "Only HomeGentic's signed requests" }, 401);
  let body: any;
  try {
    body = JSON.parse(text);
  } catch {
    return json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } });
  }
  const id = body?.id ?? null;
  const fail = (code: number, message: string) => json({ jsonrpc: "2.0", id, error: { code, message } });
  if (body?.jsonrpc !== "2.0") return fail(-32600, "Invalid request");
  if (body.method !== "message/send") return fail(-32601, "Only message/send is supported");
  const parts = body.params?.message?.parts;
  const dataPart = Array.isArray(parts) ? parts.find((p: any) => p?.kind === "data") : undefined;
  let ask: Ask;
  try {
    ask = parseAsk(dataPart?.data);
  } catch (e) {
    if (e instanceof BadParams) return fail(-32602, e.message);
    throw e;
  }
  const { text: reply, data } = await answer(ask, env, deps);
  return json({
    jsonrpc: "2.0",
    id,
    result: {
      kind: "message",
      role: "agent",
      messageId: crypto.randomUUID(),
      parts: [
        { kind: "text", text: reply },
        { kind: "data", data },
      ],
    },
  });
}

function agentCard(origin: string, env: Env) {
  const business = env.BUSINESS_NAME ?? "Demo Contractor";
  const skill = (id: string, name: string, description: string) => ({
    id,
    name,
    description,
    tags: ["home-services"],
    inputModes: ["application/json"],
    outputModes: ["application/json", "text/plain"],
  });
  return {
    protocolVersion: "0.3.0",
    name: `${business} front desk (demo)`,
    description: `Answers HomeGentic's assistant for ${business}: open times, estimates and visit requests. Demo data.`,
    url: `${origin}/a2a`,
    version: "1.0.0",
    provider: { organization: business, url: origin },
    capabilities: { streaming: false, pushNotifications: false },
    defaultInputModes: ["application/json"],
    defaultOutputModes: ["application/json", "text/plain"],
    skills: [
      skill("availability", "Open times", "Open two-hour visit slots, inside the homeowner's preferred windows."),
      skill("estimate", "Estimate", "A price range for the work. An estimate, not a quote."),
      skill(
        "request_visit",
        "Request a visit",
        "Up to three times. On a quote the homeowner accepted, they're offered in HomeGentic to book there.",
      ),
    ],
  };
}

export async function handle(request: Request, env: Env, deps: Deps): Promise<Response> {
  const url = new URL(request.url);
  if (request.method === "GET" && url.pathname === "/.well-known/agent-card.json")
    return json(agentCard(url.origin, env));
  if (request.method === "GET" && url.pathname === "/.well-known/homegentic-agents.json")
    return json({ agents: [env.AGENT_PRINCIPAL] });
  if (request.method === "POST" && url.pathname === "/a2a") return a2a(request, env, deps);
  return json({ error: "Not found" }, 404);
}

export default {
  fetch(request: Request, env: Env): Promise<Response> {
    return handle(request, env, {
      fetch: (...a) => fetch(...a),
      now: () => Date.now(),
      offerVisitTimes: env.AGENT_SECRET_KEY && env.QUOTE_CANISTER_ID ? icOfferVisitTimes(env) : undefined,
    });
  },
};
