/**
 * BidtoList route handlers for Cloudflare Workers.
 * Ported from bidtolistRouter.ts (Express Router) to a plain async function
 * that accepts a Workers Request and returns a Response.
 *
 * Mounted at /api/bidtolist/* in index.ts.
 */

import { Resend } from "resend";
import { Actor, HttpAgent } from "@icp-sdk/core/agent";
import { Ed25519KeyIdentity } from "@icp-sdk/core/identity";
import { IDL } from "@icp-sdk/core/candid";
import { Principal } from "@icp-sdk/core/principal";
import {
  HttpError, readJsonBody, escapeHtml, subjectText,
  PRINCIPAL_RE, EMAIL_RE,
} from "./security";
import { rootKeyFor } from "../../../packages/shared/src/rootKey";
import { hitCounter, beginOnce, finishOnce, abortOnce } from "./rateLimiter";
import type { CounterNamespace } from "./rateLimiterDO";

export interface BidtolistEnv {
  BIDTOLIST_RESEND_API_KEY?: string;
  BIDTOLIST_RESEND_FROM?: string;
  BIDTOLIST_FRONTEND_ORIGIN?: string;
  BIDTOLIST_LISTING_CANISTER_ID?: string;
  BIDTOLIST_AGENT_CANISTER_ID?: string;
  BIDTOLIST_IDENTITY_SEED?: string;
  BIDTOLIST_ICP_HOST?: string;
  /** Fallback store for email dedupe / per-IP limits when RATE_LIMITER is unbound. */
  RATE_LIMIT?: KVNamespace;
  /** RateLimiterDO namespace: atomic email dedupe and per-IP limits. */
  RATE_LIMITER?: DurableObjectNamespace | CounterNamespace;
}

// ── IDL factories ─────────────────────────────────────────────────────────────

const listingIdlFactory = ({ IDL: I }: { IDL: typeof IDL }) => {
  const Error = I.Variant({
    NotFound: I.Null, NotAuthorized: I.Null,
    InvalidInput: I.Text, AlreadyCancelled: I.Null, DeadlinePassed: I.Null,
  });
  const BidRequestStatus = I.Variant({ Open: I.Null, Awarded: I.Null, Cancelled: I.Null, Expired: I.Null });
  const ListingBidRequest = I.Record({
    id: I.Text, address: I.Text, city: I.Text, county: I.Text, zipCode: I.Text,
    homeowner: I.Principal, homeownerEmail: I.Text, targetListDate: I.Int,
    desiredSalePrice: I.Opt(I.Nat), notes: I.Text, bidDeadline: I.Int,
    status: BidRequestStatus, createdAt: I.Int, feePaid: I.Bool,
  });
  const BidRequestSummary = I.Record({
    id: I.Text, city: I.Text, county: I.Text, zipCode: I.Text,
    targetListDate: I.Int, desiredSalePrice: I.Opt(I.Nat),
    beds: I.Opt(I.Nat), baths: I.Opt(I.Nat), sqft: I.Opt(I.Nat),
    notes: I.Text, bidDeadline: I.Int, status: BidRequestStatus,
    createdAt: I.Int, proposalCount: I.Nat,
  });
  const ProposalStatus = I.Variant({
    Pending: I.Null, Accepted: I.Null, Rejected: I.Null, Withdrawn: I.Null, Standby: I.Null,
  });
  // A bid without its terms: the reader role's view (listing.relayGetProposalStatuses).
  const ProposalStatusView = I.Record({
    id: I.Text, requestId: I.Text, letter: I.Text, agentId: I.Principal, status: ProposalStatus, createdAt: I.Int,
  });
  return I.Service({
    getBidRequest:           I.Func([I.Text], [I.Variant({ ok: ListingBidRequest, err: Error })], ["query"]),
    relayGetProposalStatuses: I.Func([I.Text], [I.Variant({ ok: I.Vec(ProposalStatusView), err: Error })], ["query"]),
    getListingsNearDeadline: I.Func([I.Int], [I.Vec(BidRequestSummary)], ["query"]),
    tickCascade:             I.Func([], [], []),
  });
};

const agentIdlFactory = ({ IDL: I }: { IDL: typeof IDL }) => {
  const AgentProfile = I.Record({
    id: I.Principal, name: I.Text, brokerage: I.Text, licenseNumber: I.Text,
    licenseState: I.Text, statesLicensed: I.Vec(I.Text), county: I.Text,
    serviceCities: I.Vec(I.Text), bio: I.Text, phone: I.Text, email: I.Text,
    avgDaysOnMarket: I.Nat, listingsLast12Months: I.Nat, isVerified: I.Bool,
    createdAt: I.Int, updatedAt: I.Int,
  });
  return I.Service({
    getAgentsForCity: I.Func([I.Text, I.Nat], [I.Vec(AgentProfile)], ["query"]),
    getProfile:       I.Func([I.Principal],  [I.Opt(AgentProfile)], ["query"]),
  });
};

// ── ICP actor factories ───────────────────────────────────────────────────────

function makeIdentity(seed: string): Ed25519KeyIdentity {
  // @icp-sdk/core 5 wants a Uint8Array (an ArrayBuffer throws "private key
  // must be hex string or Uint8Array", which silently disabled every canister call).
  return Ed25519KeyIdentity.fromSecretKey(new Uint8Array(Buffer.from(seed, "hex")));
}

async function createListingActor(env: BidtolistEnv) {
  if (!env.BIDTOLIST_LISTING_CANISTER_ID || !env.BIDTOLIST_IDENTITY_SEED) return null;
  const host  = env.BIDTOLIST_ICP_HOST ?? "https://ic0.app";
  const agent = await HttpAgent.create({ identity: makeIdentity(env.BIDTOLIST_IDENTITY_SEED), host, rootKey: rootKeyFor(host, process.env.ICP_ROOT_KEY) });
  return Actor.createActor(listingIdlFactory, { agent, canisterId: env.BIDTOLIST_LISTING_CANISTER_ID });
}

async function createAgentActor(env: BidtolistEnv) {
  if (!env.BIDTOLIST_AGENT_CANISTER_ID || !env.BIDTOLIST_IDENTITY_SEED) return null;
  const host  = env.BIDTOLIST_ICP_HOST ?? "https://ic0.app";
  const agent = await HttpAgent.create({ identity: makeIdentity(env.BIDTOLIST_IDENTITY_SEED), host, rootKey: rootKeyFor(host, process.env.ICP_ROOT_KEY) });
  return Actor.createActor(agentIdlFactory, { agent, canisterId: env.BIDTOLIST_AGENT_CANISTER_ID });
}

// ── Helpers ───────────────────────────────────────────────────────────────────

interface ListingInfo {
  homeownerEmail: string;
  city:           string;
  deadlineDate:   string;
  bidDeadlineMs:  number;
  homeowner:      string;
  status:         string;
}

/**
 * Read a Bid to List request with the Worker's identity (listing's bid
 * reader role, so homeownerEmail is not redacted). null when the listing
 * canister isn't wired; HttpError(404) when the request doesn't exist.
 */
async function fetchListing(requestId: string, env: BidtolistEnv): Promise<ListingInfo | null> {
  const actor = await createListingActor(env);
  if (!actor) return null;
  const result = await (actor as any).getBidRequest(requestId) as any;
  if ("err" in result) {
    if ("NotFound" in (result.err ?? {})) throw new HttpError(404, "Listing not found");
    throw new Error(`getBidRequest error: ${Object.keys(result.err ?? {})[0] ?? "unknown"}`);
  }
  const { homeownerEmail, city, bidDeadline, homeowner, status } = result.ok;
  const bidDeadlineMs = Number(bidDeadline) / 1_000_000;
  const deadlineDate = new Date(bidDeadlineMs).toLocaleDateString("en-US", {
    month: "long", day: "numeric", year: "numeric",
  });
  return {
    homeownerEmail: String(homeownerEmail ?? ""),
    city: String(city ?? ""),
    deadlineDate,
    bidDeadlineMs,
    homeowner: (homeowner as Principal)?.toText?.() ?? String(homeowner),
    status: variantName(status),
  };
}

interface ProposalInfo { id: string; agentId: string; status: string }

/**
 * Who bid on a request and where each bid stands, never the terms. The
 * Worker's identity holds listing's bid reader role (addBidStatusReader,
 * granted by deploy.sh from BIDTOLIST_WORKER_PRINCIPAL), not admin.
 */
async function fetchProposals(requestId: string, env: BidtolistEnv): Promise<ProposalInfo[] | null> {
  const actor = await createListingActor(env);
  if (!actor) return null;
  const result = await (actor as any).relayGetProposalStatuses(requestId) as any;
  if ("err" in result) throw new Error(`relayGetProposalStatuses error: ${Object.keys(result.err ?? {})[0] ?? "unknown"}`);
  const list = result.ok as any[];
  return (list ?? [])
    .filter((p: any) => p && p.requestId === requestId)
    .map((p: any) => ({
      id: String(p.id),
      agentId: (p.agentId as Principal)?.toText?.() ?? String(p.agentId),
      status: variantName(p.status),
    }));
}

function variantName(v: unknown): string {
  return Object.keys((v as object) ?? {})[0] ?? "";
}

/**
 * Resolve an agent's profile server-side by principal (X-2). Recipient
 * addresses never come from the request body.
 */
async function fetchAgentProfile(agentPrincipal: string, env: BidtolistEnv): Promise<{ email: string; name: string; isVerified: boolean } | null> {
  const actor = await createAgentActor(env);
  if (!actor) return null;
  const profile = await (actor as any).getProfile(Principal.fromText(agentPrincipal)) as any[];
  if (!profile || profile.length === 0) return null;
  return { email: String(profile[0].email ?? ""), name: String(profile[0].name ?? ""), isVerified: !!profile[0].isVerified };
}

const REQUEST_ID_RE  = /^[A-Za-z0-9_-]{1,64}$/;
const DAY            = 86_400;
/** Dedupe window for one-shot lifecycle emails ("at most once" in practice). */
const ONCE_TTL       = 365 * DAY;

/**
 * Resend's SDK reports API failures (bad key, 4xx/5xx, rate limit) in the
 * resolved `{ error }` rather than by throwing; turn them into throws so
 * callers' retry and dedupe-release paths run.
 */
async function sendOrThrow(
  resend: Resend,
  msg: { from: string; to: string; subject: string; html: string },
  idempotencyKey?: string,
): Promise<void> {
  const res = await resend.emails.send(msg, idempotencyKey ? { idempotencyKey } : undefined);
  if (res?.error) throw new Error(res.error.message ?? "Resend error");
}
/** Per-IP budget for the Bid to List email routes. */
const IP_HOURLY_LIMIT = 30;

// ── JSON helper ───────────────────────────────────────────────────────────────

function jsonResp(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

// ── Main handler ──────────────────────────────────────────────────────────────

/**
 * Handle /api/bidtolist/* requests.
 * `subpath` is the part after "/api/bidtolist" (e.g. "/email/new-proposal").
 *
 * Bid to List is a separate app with its own Internet Identity principals, so
 * its users can't present a HomeGentic x-agent-session; the 4th parameter is
 * accepted for call-site compatibility and ignored. Instead every route is
 * bound to on-chain state (X-2):
 *   - the body carries identifiers only (requestId / proposalId / agentPrincipal);
 *   - the Worker reads the Bid to List canisters with its own identity and
 *     sends an email only when that state warrants it (proposal exists,
 *     request Awarded / Cancelled, deadline passed, agent verified, …);
 *   - recipients and template values come from canister data, HTML-escaped;
 *   - each (event, entity) pair is claimed once in RateLimiterDO (KV fallback);
 *   - every route is rate-limited per IP.
 * So nobody can make the Worker send an email the on-chain state doesn't
 * justify, whoever calls it.
 */
export async function handleBidtolist(
  request: Request,
  subpath: string,
  env: BidtolistEnv,
  _getPrincipal?: () => Promise<string | null>,
): Promise<Response> {
  try {
    return await routeBidtolist(request, subpath, env);
  } catch (err) {
    if (err instanceof HttpError) return jsonResp({ error: err.message }, err.status);
    console.error("[bidtolist] unhandled error:", (err as Error)?.message);
    return jsonResp({ error: "Internal error" }, 500);
  }
}

async function routeBidtolist(
  request: Request,
  subpath: string,
  env: BidtolistEnv,
): Promise<Response> {
  const from   = env.BIDTOLIST_RESEND_FROM ?? "noreply@bidtolist.com";
  const resend = new Resend(env.BIDTOLIST_RESEND_API_KEY ?? "");

  if (request.method !== "POST") return jsonResp({ error: "Not found" }, 404);

  // Per-IP budget for every non-webhook route (each one costs canister
  // queries and possibly Resend / Stripe calls).
  const ip   = request.headers.get("CF-Connecting-IP") ?? "unknown";
  const hour = Math.floor(Date.now() / 3_600_000);
  if (!(await hitCounter(env, `btl-ip:${ip}:${hour}`, IP_HOURLY_LIMIT, 2 * 3600)).allowed) {
    return jsonResp({ error: "Too many requests" }, 429);
  }

  const body = await readJsonBody<Record<string, unknown>>(request);
  const idOf = (field: string): string => {
    const id = body[field];
    if (typeof id !== "string" || !REQUEST_ID_RE.test(id)) throw new HttpError(400, `valid ${field} required`);
    return id;
  };
  const agentPrincipalOf = (): string => {
    const p = body.agentPrincipal;
    let ok = typeof p === "string" && PRINCIPAL_RE.test(p);
    if (ok) { try { Principal.fromText(p as string); } catch { ok = false; } }
    if (!ok) throw new HttpError(400, "valid agentPrincipal required");
    return p as string;
  };
  const listingOf = async (requestId: string): Promise<ListingInfo | null> => {
    try {
      return await fetchListing(requestId, env);
    } catch (err) {
      if (err instanceof HttpError) throw err;
      console.error("[bidtolist] fetchListing failed:", (err as Error)?.message);
      throw new HttpError(502, "canister call failed");
    }
  };
  const proposalsOf = async (requestId: string): Promise<ProposalInfo[]> => {
    try {
      return (await fetchProposals(requestId, env)) ?? [];
    } catch (err) {
      console.error("[bidtolist] relayGetProposalStatuses failed:", (err as Error)?.message);
      throw new HttpError(502, "canister call failed");
    }
  };
  /** The agent's server-side profile with a usable email (null if none). */
  const agentProfile = async (agentPrincipal: string) => {
    let profile: Awaited<ReturnType<typeof fetchAgentProfile>>;
    try {
      profile = await fetchAgentProfile(agentPrincipal, env);
    } catch (err) {
      console.error("[bidtolist] getProfile failed:", (err as Error)?.message);
      throw new HttpError(502, "agent canister call failed");
    }
    if (!profile) return null;
    if (profile.email.length > 320 || !EMAIL_RE.test(profile.email)) return null;
    return profile;
  };
  /**
   * Send once per dedupe key. A failed send (or a Worker that dies mid-send)
   * leaves no "done" marker, so a later request can retry; Resend's
   * idempotency key stops a retry from duplicating a send that did land.
   */
  const sendOnce = async (key: string, to: string, subject: string, html: string): Promise<"sent" | "deduped" | "failed"> => {
    const onceKey = `btlmail:${key}`;
    if ((await beginOnce(env, onceKey)) !== "new") return "deduped";
    try {
      await sendOrThrow(resend, { from, to, subject, html }, onceKey);
    } catch (err) {
      console.error(`[bidtolist] Resend error (${key.split(":")[0]}):`, (err as Error)?.message);
      await abortOnce(env, onceKey);
      return "failed";
    }
    await finishOnce(env, onceKey, ONCE_TTL);
    return "sent";
  };
  const single = (r: "sent" | "deduped" | "failed"): Response =>
    r === "failed" ? jsonResp({ error: "email send failed" }, 500)
      : r === "deduped" ? jsonResp({ ok: true, deduped: true })
      : jsonResp({ ok: true });
  /** Fan out to the agents who proposed on a request (Withdrawn excluded). */
  const toProposers = async (
    proposals: ProposalInfo[],
    keyFor: (p: ProposalInfo) => string,
    render: (p: ProposalInfo, agentName: string) => { subject: string; html: string },
  ): Promise<Response> => {
    const seen = new Set<string>();
    let sent = 0, failed = 0;
    for (const p of proposals) {
      if (p.status === "Withdrawn" || seen.has(p.agentId)) continue;
      seen.add(p.agentId);
      const agent = await agentProfile(p.agentId);
      if (!agent) continue;
      const { subject, html } = render(p, agent.name);
      const r = await sendOnce(keyFor(p), agent.email, subject, html);
      if (r === "sent") sent++; else if (r === "failed") failed++;
    }
    if (failed > 0) console.warn(`[bidtolist] ${failed} proposer email(s) failed`);
    return jsonResp({ ok: true, sent });
  };

  // POST /api/bidtolist/email/new-proposal — Body: { requestId, proposalId }.
  // Sent to the listing's homeowner once per proposal, only if that proposal
  // exists on that open request.
  if (subpath === "/email/new-proposal") {
    const requestId  = idOf("requestId");
    const proposalId = idOf("proposalId");
    const listing = await listingOf(requestId);
    if (!listing) return jsonResp({ ok: true, skipped: true });
    if (listing.status !== "Open") return jsonResp({ error: "Listing is not open" }, 409);
    const proposal = (await proposalsOf(requestId)).find((p) => p.id === proposalId);
    if (!proposal || proposal.status === "Withdrawn") return jsonResp({ error: "Proposal not found" }, 404);
    if (!listing.homeownerEmail || !EMAIL_RE.test(listing.homeownerEmail)) {
      return jsonResp({ error: "homeownerEmail empty on record" }, 422);
    }
    const city = escapeHtml(listing.city, 100);
    return single(await sendOnce(`new-proposal:${proposalId}`, listing.homeownerEmail,
      `New proposal on your ${subjectText(listing.city)} listing — BidtoList`, `
          <p>Good news — a licensed agent has submitted a proposal for your <strong>${city}</strong> listing.</p>
          <p>Proposals are sealed until <strong>${escapeHtml(listing.deadlineDate, 60)}</strong>. You'll be able to review and compare all offers once the deadline passes.</p>
          <p><a href="https://bidtolist.com/my-bids">View your listing →</a></p>
          <p style="color:#6B7280;font-size:0.85em">You're receiving this because you posted a listing on BidtoList.</p>
        `));
  }

  // POST /api/bidtolist/email/proposal-result — Body: { requestId }.
  // Only once the request is Awarded; each agent who proposed hears once
  // whether they won (the Accepted proposal) or not.
  if (subpath === "/email/proposal-result") {
    const requestId = idOf("requestId");
    const listing = await listingOf(requestId);
    if (!listing) return jsonResp({ ok: true, skipped: true });
    if (listing.status !== "Awarded") return jsonResp({ error: "Listing has not been awarded" }, 409);
    const proposals = await proposalsOf(requestId);
    const winner = proposals.find((p) => p.status === "Accepted");
    if (!winner) return jsonResp({ error: "No accepted proposal" }, 409);
    const city = escapeHtml(listing.city, 100);
    return toProposers(
      proposals,
      (p) => `proposal-result:${requestId}:${winner.id}:${p.agentId}`,
      (p, agentName) => {
        const name = escapeHtml(agentName, 200);
        return p.id === winner.id
          ? {
              subject: `Congratulations — you won the listing in ${subjectText(listing.city)} — BidtoList`,
              html: `<p>Hi ${name},</p>
         <p>Congratulations! The homeowner has selected you as their agent for the <strong>${city}</strong> listing.</p>
         <p>A platform fee is due. You'll receive an invoice shortly.</p>
         <p><a href="https://bidtolist.com/agents/dashboard">View your dashboard →</a></p>`,
            }
          : {
              subject: `Listing result for ${subjectText(listing.city)} — BidtoList`,
              html: `<p>Hi ${name},</p>
         <p>The homeowner for the <strong>${city}</strong> listing has selected another agent.</p>
         <p>Keep an eye on new listings — there are always more opportunities.</p>
         <p><a href="https://bidtolist.com/agents/browse">Browse open listings →</a></p>`,
            };
      },
    );
  }

  // POST /api/bidtolist/email/agent-verified — Body: { agentPrincipal }.
  // Only when the agent canister says the profile is verified; once.
  if (subpath === "/email/agent-verified") {
    const agentPrincipal = agentPrincipalOf();
    const agent = await agentProfile(agentPrincipal);
    if (!agent) return jsonResp({ error: "Agent not found" }, 404);
    if (!agent.isVerified) return jsonResp({ error: "Agent is not verified" }, 409);
    return single(await sendOnce(`agent-verified:${agentPrincipal}`, agent.email,
      "Your BidtoList account is verified", `
          <p>Hi ${escapeHtml(agent.name, 200)},</p>
          <p>Your BidtoList agent account has been verified. You can now browse open listing requests and submit sealed proposals.</p>
          <p><a href="https://bidtolist.com/agents/browse">Browse listings →</a></p>
        `));
  }

  // POST /api/bidtolist/email/new-listing — Body: { requestId }. Announces an
  // open listing (deadline still ahead) to up to 10 verified agents in its
  // city, once per listing.
  if (subpath === "/email/new-listing") {
    const requestId = idOf("requestId");
    const listing = await listingOf(requestId);
    if (!listing) return jsonResp({ ok: true, skipped: true });
    if (listing.status !== "Open" || listing.bidDeadlineMs <= Date.now()) {
      return jsonResp({ error: "Listing is not open" }, 409);
    }
    const agentActor = await createAgentActor(env);
    if (!agentActor) {
      console.warn("[bidtolist] Agent canister not wired — skipping broadcast");
      return jsonResp({ ok: true, skipped: true });
    }
    let agents: any[];
    try {
      agents = await (agentActor as any).getAgentsForCity(listing.city, 10) as any[];
    } catch (err) {
      console.error("[bidtolist] getAgentsForCity failed:", (err as Error)?.message);
      return jsonResp({ error: "agent canister call failed" }, 502);
    }
    const city = escapeHtml(listing.city, 100);
    const deadline = escapeHtml(listing.deadlineDate, 60);
    let sent = 0;
    for (const agent of agents) {
      if (!agent?.isVerified || typeof agent.email !== "string" || !EMAIL_RE.test(agent.email)) continue;
      const agentId = (agent.id as Principal)?.toText?.() ?? String(agent.id);
      const r = await sendOnce(`new-listing:${requestId}:${agentId}`, agent.email,
        `New listing in ${subjectText(listing.city)} — BidtoList`, `
            <p>Hi ${escapeHtml(agent.name, 200)},</p>
            <p>A homeowner in <strong>${city}</strong> has posted a new listing on BidtoList.</p>
            <p>Proposals are accepted until <strong>${deadline}</strong>. As a verified agent serving ${city}, you have been selected to submit a sealed bid.</p>
            <p><a href="https://bidtolist.com/agents/browse">View and submit your proposal →</a></p>
            <p style="color:#6B7280;font-size:0.85em">You're receiving this because ${city} is in your service area on BidtoList.</p>
          `);
      if (r === "sent") sent++;
    }
    return jsonResp({ ok: true, sent });
  }

  // POST /api/bidtolist/email/reveal-opened — Body: { requestId }. Sent to the
  // homeowner once, only after the bid deadline has passed on an open request
  // that has at least one live proposal.
  if (subpath === "/email/reveal-opened") {
    const requestId = idOf("requestId");
    const listing = await listingOf(requestId);
    if (!listing) return jsonResp({ ok: true, skipped: true });
    if (listing.status !== "Open" || Date.now() < listing.bidDeadlineMs) {
      return jsonResp({ error: "Bidding window has not closed" }, 409);
    }
    const live = (await proposalsOf(requestId)).filter((p) => p.status !== "Withdrawn");
    if (live.length === 0) return jsonResp({ ok: true, skipped: true });
    if (!listing.homeownerEmail || !EMAIL_RE.test(listing.homeownerEmail)) {
      return jsonResp({ error: "homeownerEmail empty on record" }, 422);
    }
    const city = escapeHtml(listing.city, 100);
    return single(await sendOnce(`reveal-opened:${requestId}`, listing.homeownerEmail,
      `Your ${subjectText(listing.city)} bids are ready to review — BidtoList`, `
          <p>The bidding window for your <strong>${city}</strong> listing has closed.</p>
          <p>All sealed proposals are now visible. Log in to compare commission rates, marketing plans, and CMA summaries — then select your agent.</p>
          <p><a href="https://bidtolist.com/my-bids">Review proposals now →</a></p>
          <p style="color:#6B7280;font-size:0.85em">You're receiving this because you posted a listing on BidtoList.</p>
        `));
  }

  // POST /api/bidtolist/email/listing-cancelled — Body: { requestId }. Only
  // when the request is Cancelled; each agent who proposed hears once.
  if (subpath === "/email/listing-cancelled") {
    const requestId = idOf("requestId");
    const listing = await listingOf(requestId);
    if (!listing) return jsonResp({ ok: true, skipped: true });
    if (listing.status !== "Cancelled") return jsonResp({ error: "Listing is not cancelled" }, 409);
    const city = escapeHtml(listing.city, 100);
    return toProposers(
      await proposalsOf(requestId),
      (p) => `listing-cancelled:${requestId}:${p.agentId}`,
      (_p, agentName) => ({
        subject: `Listing cancelled — ${subjectText(listing.city)} — BidtoList`,
        html: `
          <p>Hi ${escapeHtml(agentName, 200)},</p>
          <p>The homeowner has cancelled their <strong>${city}</strong> listing on BidtoList. Any proposals you submitted have been withdrawn.</p>
          <p>Keep an eye on new listings — there are always more opportunities.</p>
          <p><a href="https://bidtolist.com/agents/browse">Browse open listings →</a></p>
        `,
      }),
    );
  }

  return jsonResp({ error: "Not found" }, 404);
}

/**
 * Cron handler — called by the Cloudflare Workers scheduled event (every hour).
 * Finds listings whose bid deadline falls within the next 24 hours and sends
 * a reminder email to all agents in that listing's city.
 */
export async function scheduledBidtolist(env: BidtolistEnv): Promise<void> {
  const from   = env.BIDTOLIST_RESEND_FROM ?? "noreply@bidtolist.com";
  const resend = new Resend(env.BIDTOLIST_RESEND_API_KEY ?? "");

  const listingActor = await createListingActor(env);
  const agentActor   = await createAgentActor(env);
  if (!listingActor || !agentActor) {
    console.log("[bidtolist:cron] canister actors not configured — skipping deadline reminders");
    return;
  }

  try {
    await (listingActor as any).tickCascade();
    console.log("[bidtolist:cron] cascade tick complete");
  } catch (err) {
    console.error("[bidtolist:cron] tickCascade failed:", err);
  }

  const windowNs = BigInt(24 * 60 * 60) * BigInt(1_000_000_000);
  const listings  = await (listingActor as any).getListingsNearDeadline(windowNs) as any[];
  if (listings.length === 0) {
    console.log("[bidtolist:cron] no listings with deadline in next 24h");
    return;
  }

  console.log(`[bidtolist:cron] sending deadline reminders for ${listings.length} listing(s)`);
  for (const listing of listings) {
    const city         = listing.city as string;
    const deadlineDate = new Date(Number(listing.bidDeadline) / 1_000_000).toLocaleDateString("en-US", {
      month: "long", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit",
    });
    let agents: any[];
    try {
      agents = await (agentActor as any).getAgentsForCity(city, 50) as any[];
    } catch (err) {
      console.error(`[bidtolist:cron] getAgentsForCity failed for "${city}":`, err);
      continue;
    }
    // Remind only agents who haven't bid yet. If the proposals can't be read, skip
    // this listing rather than nag agents who already submitted.
    let submitted: Set<string>;
    try {
      const result = await (listingActor as any).relayGetProposalStatuses(listing.id) as any;
      if ("err" in result) throw new Error(Object.keys(result.err ?? {})[0] ?? "unknown");
      submitted = new Set((result.ok as any[]).map((p: any) => p.agentId.toText()));
    } catch (err) {
      console.error(`[bidtolist:cron] relayGetProposalStatuses failed for "${listing.id}":`, err);
      continue;
    }
    const unsubmitted = agents.filter((a: any) => !submitted.has(a.id.toText()));
    const results = await Promise.allSettled(
      unsubmitted.map((agent: any) =>
        sendOrThrow(resend, {
          from,
          to: agent.email,
          subject: `Deadline reminder: ${subjectText(city)} listing closes soon — BidtoList`,
          html: `
            <p>Hi ${escapeHtml(agent.name, 200)},</p>
            <p>A homeowner listing in <strong>${escapeHtml(city, 100)}</strong> closes on <strong>${escapeHtml(deadlineDate, 60)}</strong>. There are already <strong>${Number(listing.proposalCount)}</strong> proposal(s) submitted.</p>
            <p>If you'd like to compete, submit your sealed bid before the deadline.</p>
            <p><a href="https://bidtolist.com/agents/browse">Submit a proposal →</a></p>
            <p style="color:#6B7280;font-size:0.85em">You're receiving this because ${escapeHtml(city, 100)} is in your service area on BidtoList.</p>
          `,
        })
      )
    );
    const sent   = results.filter(r => r.status === "fulfilled").length;
    const failed = results.length - sent;
    console.log(`[bidtolist:cron] ${city}: ${sent} reminders sent, ${failed} failed`);
  }
}
