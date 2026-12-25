/**
 * The pilot's free trial: 90 days of Pro or ContractorPro as a Stripe trial
 * on the normal price, with no card up front, for people the owner invites
 * (signed codes, packages/shared/src/trialInvite.ts). Stripe cancels a trial
 * that ends with no card, and the cancellation drops the account to Free
 * (customer.subscription.deleted → stripeDowngrade); one with a card carries
 * on at the normal price.
 *
 * Each code starts a trial for one account, and each account gets one trial.
 * Both are recorded in KV with no expiry when the checkout is created, so a
 * person can come back to their own unfinished checkout but nobody else can
 * use their code.
 */
import { TRIAL_DAYS, verifyTrialInvite, type TrialInvite } from "../../../packages/shared/src/trialInvite";

interface TrialEnv {
  TRIAL_INVITE_SECRET?: string;
  RATE_LIMIT: KVNamespace;
}

export type TrialCheck = { invite: TrialInvite } | { status: number; error: string };

const codeKey = (id: string) => `trial:code:${id}`;
const whoKey = (principal: string) => `trial:who:${principal}`;

/**
 * May `principal` start a trial with `code` for `tier`? Records the claim
 * when it may. `currentTier` is the account's plan now.
 */
export async function claimTrialInvite(
  code: unknown,
  principal: string,
  tier: unknown,
  currentTier: string,
  env: TrialEnv,
): Promise<TrialCheck> {
  if (!env.TRIAL_INVITE_SECRET) return { status: 400, error: "Free trials aren't open" };
  const invite = await verifyTrialInvite(code, env.TRIAL_INVITE_SECRET);
  if (!invite) return { status: 400, error: "That invite code isn't valid" };
  if (invite.tier !== tier) return { status: 400, error: `That invite is for ${invite.tier}` };
  if (currentTier === "Pro" || currentTier === "ContractorPro") {
    return { status: 409, error: "You already have a paid plan" };
  }
  const usedBy = await env.RATE_LIMIT.get(codeKey(invite.id));
  if (usedBy && usedBy !== principal) return { status: 409, error: "That invite has already been used" };
  const hadTrial = await env.RATE_LIMIT.get(whoKey(principal));
  if (hadTrial && hadTrial !== invite.id) return { status: 409, error: "This account has already had a free trial" };
  await env.RATE_LIMIT.put(codeKey(invite.id), principal);
  await env.RATE_LIMIT.put(whoKey(principal), invite.id);
  return { invite };
}

/** Checkout Session parameters for a trial (merged into the subscription session). */
export function trialSessionParams(metadata: Record<string, string>) {
  return {
    // No card needed to start; Stripe asks for one only when something is due.
    payment_method_collection: "if_required" as const,
    subscription_data: {
      trial_period_days: TRIAL_DAYS,
      trial_settings: { end_behavior: { missing_payment_method: "cancel" as const } },
      metadata,
    },
  };
}

/** The caller's subscription that is in its trial now, if any. */
export async function findTrial(stripe: any, principal: string): Promise<any | null> {
  const found = await stripe.subscriptions.search({
    query: `metadata['icp_principal']:'${principal}' AND status:'trialing'`,
    limit: 10,
  });
  for (const sub of found?.data ?? []) {
    if ((sub.metadata?.icp_principal ?? "") === principal && sub.status === "trialing") return sub;
  }
  return null;
}

const customerId = (sub: any): string | null =>
  typeof sub?.customer === "string" ? sub.customer : (sub?.customer?.id ?? null);

/** When the caller's trial ends (ms) and whether Stripe has a card to charge then. */
export async function trialStatus(stripe: any, principal: string) {
  const sub = await findTrial(stripe, principal);
  if (!sub) return { trialing: false as const };
  let hasCard = !!sub.default_payment_method;
  const cid = customerId(sub);
  if (!hasCard && cid) {
    const customer = await stripe.customers.retrieve(cid);
    hasCard = !!customer?.invoice_settings?.default_payment_method;
  }
  const end = typeof sub.trial_end === "number" ? sub.trial_end : sub.current_period_end;
  return { trialing: true as const, trialEnd: end * 1000, hasCard };
}

/** Stripe's page for adding a card to the caller's trial; null when there is no trial. */
export async function trialCardUrl(stripe: any, principal: string, returnUrl: string): Promise<string | null> {
  const sub = await findTrial(stripe, principal);
  const cid = customerId(sub);
  if (!sub || !cid) return null;
  const portal = await stripe.billingPortal.sessions.create({
    customer: cid,
    return_url: returnUrl,
    flow_data: { type: "payment_method_update" },
  });
  return portal.url;
}
