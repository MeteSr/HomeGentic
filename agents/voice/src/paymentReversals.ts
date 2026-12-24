/**
 * A payment was refunded in full or charged back: take back what it bought
 * (SA-11, security audit 2026-12-23).
 *
 * charge.refunded and charge.dispute.created name only a PaymentIntent, so the
 * purchase is looked up from it: a subscription invoice, or the Checkout
 * session of a one-time purchase. What can't be undone here (a gift already
 * redeemed, a marketplace payment) and every dispute is reported to monitoring,
 * because Stripe gives a few days to answer a dispute.
 *
 * Throws when Stripe or a canister can't be reached, so Stripe sends the event
 * again; every step is safe to repeat.
 */
import { reportServiceError } from "./serviceErrors";
import { revokeAgentCredits, stripeDowngradeInCanister, voidGift } from "../paymentCanister";

/** The canister's once-only key for a credit pack: granting and taking back must agree on it. */
export const creditPackRef = (sessionId: string): string => `credits:${sessionId}`;

export interface ReversalLedger {
  /** End the plan this Stripe subscription sold to the principal. */
  endPlan(principal: string, subscriptionId: string): Promise<unknown>;
  /** Take a credit pack off the balance, once per reference. */
  revokeCredits(principal: string, amount: number, stripeRef: string): Promise<unknown>;
  /** false: the gift was already redeemed. */
  voidGift(giftToken: string): Promise<boolean>;
}

export const canisterReversalLedger = (): ReversalLedger => ({
  endPlan: stripeDowngradeInCanister,
  revokeCredits: revokeAgentCredits,
  voidGift,
});

/** What a payment bought, and whether that has been taken back. */
type Outcome = { purchase: string; needsPerson?: string };

const idOf = (v: unknown): string | null =>
  typeof v === "string" ? v : typeof (v as any)?.id === "string" ? (v as any).id : null;

export async function handlePaymentReversal(
  type: string,
  object: any,
  stripe: any,
  ledger: ReversalLedger,
): Promise<void> {
  if (type === "charge.refunded") {
    // Part of the money back is goodwill, not a cancelled purchase.
    if (object?.refunded !== true) return;
    const { purchase, needsPerson } = await reverse(object, stripe, ledger);
    if (needsPerson) await reportServiceError("stripe-refund", `refunded ${purchase}: ${needsPerson}`);
    return;
  }
  // An inquiry asks for information; the bank hasn't taken the money.
  if (String(object?.status ?? "").startsWith("warning_")) {
    await reportServiceError("stripe-dispute", "inquiry about a payment; answer it in the Stripe dashboard");
    return;
  }
  const { purchase, needsPerson } = await reverse(object, stripe, ledger);
  await reportServiceError(
    "stripe-dispute",
    `disputed ${purchase}: ${needsPerson ?? "access removed"}; answer in Stripe`,
  );
}

async function reverse(object: any, stripe: any, ledger: ReversalLedger): Promise<Outcome> {
  // A saved-card referral fee has no invoice or session; the charge says what it is.
  if (object?.metadata?.type === "referral_fee") return { purchase: "referral_fee" };
  const paymentIntent = idOf(object?.payment_intent);
  if (!paymentIntent) return { purchase: "payment", needsPerson: "names no PaymentIntent" };

  const { data: invoicePayments } = await stripe.invoicePayments.list({
    payment: { type: "payment_intent", payment_intent: paymentIntent },
    limit: 1,
  });
  const invoiceId = idOf(invoicePayments[0]?.invoice);
  if (invoiceId) return reverseInvoice(invoiceId, stripe, ledger);

  const { data: sessions } = await stripe.checkout.sessions.list({ payment_intent: paymentIntent, limit: 1 });
  return sessions[0]
    ? reverseCheckout(sessions[0], ledger)
    : { purchase: "payment", needsPerson: "no matching purchase" };
}

async function reverseInvoice(invoiceId: string, stripe: any, ledger: ReversalLedger): Promise<Outcome> {
  const invoice = await stripe.invoices.retrieve(invoiceId);
  if (invoice.metadata?.type === "referral_fee") return { purchase: "referral_fee" };
  const subscriptionId = idOf(invoice.parent?.subscription_details?.subscription ?? invoice.subscription);
  if (!subscriptionId) return { purchase: "invoice", needsPerson: "not for a subscription" };

  const purchase = "subscription";
  const sub = await stripe.subscriptions.retrieve(subscriptionId);
  // An earlier period is over; the plan running now was paid for by a later invoice.
  if (idOf(sub.latest_invoice) !== invoiceId) return { purchase: "earlier subscription period" };
  const principal = sub.metadata?.icp_principal;
  if (!principal) return { purchase, needsPerson: "names no account" };
  // Cancel first: while it is active, the success page could activate it again.
  if (sub.status !== "canceled" && sub.status !== "incomplete_expired")
    await stripe.subscriptions.cancel(subscriptionId);
  await ledger.endPlan(principal, subscriptionId);
  return { purchase };
}

async function reverseCheckout(session: any, ledger: ReversalLedger): Promise<Outcome> {
  const m = session.metadata ?? {};
  if (m.type === "agent_credits") {
    await ledger.revokeCredits(String(m.principal ?? ""), Number(m.pack_size), creditPackRef(session.id));
    return { purchase: "credit pack" };
  }
  if (m.is_gift === "true") {
    const purchase = "gift";
    return (await ledger.voidGift(session.id)) ? { purchase } : { purchase, needsPerson: "already redeemed" };
  }
  // Marketplace money: the fee and quote canisters keep the record, and the
  // work or the introduction it paid for has happened.
  if (m.type === "platform_fee" || m.type === "job_payment") return { purchase: m.type };
  return { purchase: "checkout", needsPerson: "unknown purchase" };
}
