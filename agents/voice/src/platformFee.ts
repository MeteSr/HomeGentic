/**
 * The Bid to List referral fee, paid by the winning agent's brokerage.
 *
 * When the seller chooses a bid, the listing canister records the fee as Owed
 * in the fee canister, owed by the winning agent's brokerage, and keeps both
 * sides' details masked. The brokerage's broker pays it here, broker to broker
 * (fees recorded before brokerages paid have no payer and are paid by the
 * agent), through the app's own Stripe account (STRIPE_SECRET_KEY, the
 * /api/stripe/webhook endpoint). The settled payment is reported with
 * fee.relayMarkPlatformFeePaid, and the fee canister then has the listing
 * canister release the seller's address and email (and the agent's details to
 * the seller).
 *
 * S-8 (security audit 2026-11-30): one checkout per fee (FeeSessions keeps
 * the session a fee's checkout opened), and the settled payment is reported
 * with its PaymentIntent, so a second payment for a fee that's already paid
 * is refunded in full instead of kept.
 *
 * SA-5 (security audit 2026-12-23): a payment that can't be used (the seller
 * cancelled or chose another bid during the checkout, or it is under the fee)
 * is refunded here too, and the fee can then be paid through a new checkout.
 *
 * The Worker's identity must be registered with fee.addReferralRelay (deploy.sh
 * does this for VOICE_WORKER_PRINCIPAL).
 */
import { reportServiceError } from "./serviceErrors";
import { Actor } from "@icp-sdk/core/agent";
import type { Principal } from "@icp-sdk/core/principal";
import type { _SERVICE as FeeService } from "../../../packages/shared/src/types/fee";
import type { _SERVICE as ListingService } from "../../../packages/shared/src/types/listing";
import { idlFactory as feeIdl } from "../../../packages/shared/src/declarations/fee";
import { idlFactory as listingIdl } from "../../../packages/shared/src/declarations/listing";
import { getAgent } from "../paymentCanister";

export interface PlatformFee {
  id: string;
  requestId: string;
  proposalId: string;
  agentId: string;
  amountCents: number;
  status: string;
  /** The brokerage that owes it (fee.relayGetFeePayer); absent for an agent-paid fee. */
  payer?: FeePayer;
}

export interface FeePayer {
  broker: string;
  brokerageName: string;
  brokerageLicense: string;
  billingEmail: string;
}

export interface PlatformFeeLedger {
  /** The fee for the bid the seller chose, or null when there is none for this bid. */
  feeFor(proposalId: string): Promise<PlatformFee | null>;
  /** Whether the listing request is still open (not awarded, cancelled or expired). */
  requestOpen(requestId: string): Promise<boolean>;
  /**
   * Report the settled payment (with its PaymentIntent when known). retry:
   * false means it can't be applied and needs a refund; duplicate: the fee
   * was already paid by another payment.
   */
  markPaid(
    feeId: string,
    proposalId: string,
    paymentRef?: string,
  ): Promise<{ ok: true } | { err: string; retry: boolean; duplicate?: boolean }>;
}

/** The checkout session last opened for each fee (S-8). */
export interface FeeSessions {
  get(feeId: string): Promise<string | null>;
  set(feeId: string, sessionId: string): Promise<void>;
}

const NO_SESSIONS: FeeSessions = { get: async () => null, set: async () => {} };

const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * POST /api/payments/platform-fee — Checkout for the broker of the brokerage
 * whose agent the seller chose (or, for an agent-paid fee, that agent).
 */
export async function startPlatformFeeCheckout(
  principal: string,
  proposalId: string,
  origin: string,
  stripe: any,
  ledger: PlatformFeeLedger,
  sessions: FeeSessions = NO_SESSIONS,
): Promise<{ status: number; body: Record<string, unknown> }> {
  if (!ID_RE.test(proposalId)) return { status: 400, body: { error: "proposalId is required" } };
  const fee = await ledger.feeFor(proposalId);
  // Someone else's fee is reported as not found, so nothing about it leaks.
  const payerPrincipal = fee?.payer ? fee.payer.broker : fee?.agentId;
  if (!fee || payerPrincipal !== principal) return { status: 404, body: { error: "No platform fee for this bid" } };
  if (fee.status !== "Owed" && fee.status !== "Invoiced")
    return { status: 409, body: { error: "This fee is already settled" } };
  if (!(await ledger.requestOpen(fee.requestId)))
    return { status: 409, body: { error: "The listing request is no longer open" } };
  // S-8: one checkout per fee. An open one is handed back; a completed one
  // (its payment may still be settling) blocks another.
  const prior = await sessions.get(fee.id);
  if (prior) {
    const old = await stripe.checkout.sessions.retrieve(prior);
    // SA-5: a fee follows the seller to another bid. A checkout for the earlier
    // bid could only be refunded, so it is closed, never handed to this agent.
    const sameBid = (old?.metadata?.proposalId ?? proposalId) === proposalId;
    if (old?.status === "open" && old.url) {
      if (sameBid) return { status: 200, body: { url: old.url } };
      await stripe.checkout.sessions.expire(prior);
    }
    if (old?.status === "complete" && sameBid)
      return { status: 409, body: { error: "Your payment for this fee is already being processed" } };
  }
  const payer = fee.payer;
  const back = payer ? `${origin}/brokerage` : `${origin}/agents/bids/${encodeURIComponent(proposalId)}`;
  const session = await stripe.checkout.sessions.create({
    mode: "payment",
    ...(payer?.billingEmail ? { customer_email: payer.billingEmail } : {}),
    line_items: [
      {
        quantity: 1,
        price_data: {
          currency: "usd",
          unit_amount: fee.amountCents,
          product_data: {
            name: payer
              ? `HomeGentic Bid to List referral fee (${payer.brokerageName})`
              : "HomeGentic Bid to List platform fee",
          },
        },
      },
    ],
    metadata: {
      type: "platform_fee",
      feeId: fee.id,
      proposalId,
      requestId: fee.requestId,
      agentId: fee.agentId,
      ...(payer ? { brokerageLicense: payer.brokerageLicense } : {}),
    },
    success_url: `${back}?fee_paid=1`,
    cancel_url: `${back}?fee_cancelled=1`,
  });
  if (session.id) await sessions.set(fee.id, String(session.id));
  return { status: 200, body: { url: session.url } };
}

/**
 * checkout.session.completed / async_payment_succeeded. Returns false for a
 * session that isn't a platform fee. Throws (so Stripe retries) when the
 * canisters or Stripe can't be reached.
 */
export async function settlePlatformFee(
  session: any,
  ledger: PlatformFeeLedger,
  stripe?: any,
  sessions: FeeSessions = NO_SESSIONS,
): Promise<boolean> {
  if (session?.metadata?.type !== "platform_fee") return false;
  // A delayed method's "completed" arrives before the money; async_payment_succeeded follows.
  if (session.payment_status !== "paid") return true;
  const feeId = String(session.metadata.feeId ?? "");
  const proposalId = String(session.metadata.proposalId ?? "");
  const pi = typeof session.payment_intent === "string" ? session.payment_intent : session.payment_intent?.id;
  const giveBack = async (kind: "void" | "dup", why: string) => {
    console.error(`[platform-fee] Payment ${pi} for fee ${feeId} (bid ${proposalId}) is refunded: ${why}`);
    if (!(await refund(stripe, pi, kind))) {
      // F6: money with no record; make sure someone sees it.
      await reportServiceError("platform-fee", "payment can't be applied to its fee; refund it in Stripe");
    }
    // The fee can be paid again, unless a newer checkout already took over.
    if ((await sessions.get(feeId)) === session.id) await sessions.set(feeId, "");
    return true;
  };

  // ICPSwap audit F6: only settle a fee with a payment that covers it. The
  // fee's amount can change after a checkout was opened (a new bid chosen,
  // the platform fee changed), so compare with what is owed now.
  const fee = await ledger.feeFor(proposalId);
  const paidCents = typeof session.amount_total === "number" ? session.amount_total : -1;
  if (fee && fee.id === feeId && (session.currency !== "usd" || paidCents < fee.amountCents))
    return giveBack("void", `${paidCents} ${session.currency} is under ${fee.amountCents} usd`);

  const r = await ledger.markPaid(feeId, proposalId, pi || undefined);
  if ("ok" in r) return true;
  if (r.retry) throw new Error(`platform fee ${feeId}: ${r.err}`);
  // S-8 (duplicate): the fee was already paid by another checkout.
  return giveBack(r.duplicate ? "dup" : "void", r.err);
}

/** Refund a payment in full, once. false when there is nothing to refund it with. */
async function refund(stripe: any, paymentIntent: string | undefined, kind: "void" | "dup"): Promise<boolean> {
  if (!stripe || !paymentIntent) return false;
  try {
    await stripe.refunds.create({ payment_intent: paymentIntent }, { idempotencyKey: `pf-${kind}-${paymentIntent}` });
  } catch (err) {
    if ((err as { code?: string })?.code !== "charge_already_refunded") throw err;
  }
  return true;
}

/** The fee and listing canisters through the Worker's identity. */
export function canisterPlatformFeeLedger(): PlatformFeeLedger {
  const actor = async <T>(factory: any, name: string): Promise<T> => {
    const canisterId = process.env[`CANISTER_ID_${name}`];
    if (!canisterId) throw new Error(`CANISTER_ID_${name} is not set`);
    return Actor.createActor<T>(factory, { agent: await getAgent(), canisterId });
  };
  return {
    async feeFor(proposalId) {
      const fees = await actor<FeeService>(feeIdl, "FEE");
      const [f] = await fees.relayGetPlatformFee(proposalId);
      if (!f) return null;
      const [p] = await fees.relayGetFeePayer(f.id);
      return {
        id: f.id,
        requestId: f.requestId,
        proposalId: f.proposalId,
        agentId: (f.agentId as Principal).toText(),
        amountCents: Number(f.amountCents),
        status: Object.keys(f.status)[0] ?? "",
        ...(p
          ? {
              payer: {
                broker: (p.broker as Principal).toText(),
                brokerageName: p.brokerageName,
                brokerageLicense: p.brokerageLicense,
                billingEmail: p.billingEmail,
              },
            }
          : {}),
      };
    },
    async requestOpen(requestId) {
      const r = await (await actor<ListingService>(listingIdl, "LISTING")).getBidRequest(requestId);
      return "ok" in r && "Open" in r.ok.status;
    },
    async markPaid(feeId, proposalId, paymentRef) {
      const fee = await actor<FeeService>(feeIdl, "FEE");
      const r = paymentRef
        ? await fee.relayMarkPlatformFeePaidBy(feeId, proposalId, paymentRef)
        : await fee.relayMarkPlatformFeePaid(feeId, proposalId);
      if ("ok" in r) return { ok: true };
      const tag = Object.keys(r.err)[0] ?? "error";
      const value = (r.err as Record<string, unknown>)[tag];
      const detail = typeof value === "string" ? `: ${value}` : "";
      // InvalidInput: the seller moved to another bid, or the fee was waived.
      // AlreadyExists: another payment already paid this fee.
      return {
        err: `${tag}${detail}`,
        retry: tag !== "InvalidInput" && tag !== "AlreadyExists",
        duplicate: tag === "AlreadyExists",
      };
    },
  };
}
