// Candid interface for the payment canister — keep in sync with backend/payment/main.mo
export const idlFactory = ({ IDL }: any) => {
  const Tier = IDL.Variant({
    Free: IDL.Null, Pro: IDL.Null,
    ContractorFree: IDL.Null, ContractorPro: IDL.Null,
  });
  const BillingPeriod = IDL.Variant({ Monthly: IDL.Null, Yearly: IDL.Null });
  const Subscription = IDL.Record({
    owner:       IDL.Principal,
    tier:        Tier,
    expiresAt:   IDL.Int,
    createdAt:   IDL.Int,
    cancelledAt: IDL.Opt(IDL.Int),
  });
  const Error = IDL.Variant({
    NotFound:      IDL.Null,
    NotAuthorized: IDL.Null,
    PaymentFailed: IDL.Text,
    RateLimited:   IDL.Null,
    InvalidInput:  IDL.Text,
    Paused: IDL.Null,
    Unavailable: IDL.Text,
  });
  const PricingInfo = IDL.Record({
    tier:                  Tier,
    priceUSD:              IDL.Nat,
    periodDays:            IDL.Nat,
    propertyLimit:         IDL.Nat,
    photosPerJob:          IDL.Nat,
    quoteRequestsPerMonth: IDL.Nat,
  });
  const SubscriptionStats = IDL.Record({
    total:           IDL.Nat,
    free:            IDL.Nat,
    pro:             IDL.Nat,
    contractorFree:  IDL.Nat,
    contractorPro:   IDL.Nat,
    activePaid:      IDL.Nat,
    estimatedMrrUsd: IDL.Nat,
    trialing:        IDL.Nat,
    granted:         IDL.Nat,
  });
  // Why a running paid plan is free: a Stripe trial, an admin grant or a handoff year.
  const FreePlan = IDL.Variant({ Trial: IDL.Null, Grant: IDL.Null, Handoff: IDL.Null });
  const GiftMeta = IDL.Record({
    recipientEmail: IDL.Text,
    recipientName:  IDL.Text,
    senderName:     IDL.Text,
    giftMessage:    IDL.Text,
    deliveryDate:   IDL.Text,
  });
  const CheckoutSession = IDL.Record({ id: IDL.Text, url: IDL.Text });
  const PendingGift = IDL.Record({
    giftToken:      IDL.Text,
    tier:           Tier,
    billing:        BillingPeriod,
    recipientEmail: IDL.Text,
    recipientName:  IDL.Text,
    senderName:     IDL.Text,
    giftMessage:    IDL.Text,
    deliveryDate:   IDL.Text,
    createdAt:      IDL.Int,
    redeemedBy:     IDL.Opt(IDL.Principal),
  });
  const StripePriceIds = IDL.Record({
    basicMonthly:         IDL.Text,
    basicYearly:          IDL.Text,
    proMonthly:           IDL.Text,
    proYearly:            IDL.Text,
    premiumMonthly:       IDL.Text,
    premiumYearly:        IDL.Text,
    contractorProMonthly: IDL.Text,
    contractorProYearly:  IDL.Text,
  });
  const StripeConfig = IDL.Record({
    secretKey:  IDL.Text,
    priceIds:   StripePriceIds,
    successUrl: IDL.Text,
    cancelUrl:  IDL.Text,
  });
  return IDL.Service({
    subscribe: IDL.Func(
      [Tier],
      [IDL.Variant({ ok: Subscription, err: Error })],
      []
    ),
    getPriceQuote: IDL.Func(
      [Tier],
      [IDL.Variant({ ok: IDL.Nat, err: Error })],
      []
    ),
    grantSubscription: IDL.Func(
      [IDL.Principal, Tier],
      [IDL.Variant({ ok: Subscription, err: Error })],
      []
    ),
    getMySubscription: IDL.Func(
      [],
      [IDL.Variant({ ok: Subscription, err: Error })],
      ["query"]
    ),
    cancelSubscription: IDL.Func(
      [],
      [IDL.Variant({ ok: Subscription, err: Error })],
      []
    ),
    getPricing: IDL.Func(
      [Tier],
      [PricingInfo],
      ["query"]
    ),
    getAllPricing: IDL.Func(
      [],
      [IDL.Vec(PricingInfo)],
      ["query"]
    ),
    getSubscriptionStats: IDL.Func(
      [],
      [SubscriptionStats],
      ["query"]
    ),
    // The admin dashboard's role check.
    isAdminPrincipal: IDL.Func([IDL.Principal], [IDL.Bool], ["query"]),
    // ── Stripe ──
    configureStripe: IDL.Func(
      [StripeConfig],
      [IDL.Variant({ ok: IDL.Null, err: Error })],
      []
    ),
    isStripeConfigured: IDL.Func(
      [],
      [IDL.Bool],
      ["query"]
    ),
    createStripeCheckoutSession: IDL.Func(
      [Tier, BillingPeriod, IDL.Opt(GiftMeta)],
      [IDL.Variant({ ok: CheckoutSession, err: Error })],
      []
    ),
    verifyStripeSession: IDL.Func(
      [IDL.Text],
      [IDL.Variant({ ok: Subscription, err: Error })],
      []
    ),
    redeemGift: IDL.Func(
      [IDL.Text],
      [IDL.Variant({ ok: Subscription, err: Error })],
      []
    ),
    grantHandoffYear: IDL.Func(
      [IDL.Principal, IDL.Text],
      [IDL.Variant({ ok: Subscription, err: Error })],
      []
    ),
    getMyHandoffGrant: IDL.Func([], [IDL.Opt(IDL.Int)], ["query"]),
    getMyFreePlan: IDL.Func([], [IDL.Opt(FreePlan)], ["query"]),
    listPendingGifts: IDL.Func(
      [],
      [IDL.Variant({ ok: IDL.Vec(PendingGift), err: Error })],
      ["query"]
    ),
    stripeRecordGift: IDL.Func(
      [IDL.Text, Tier, BillingPeriod, GiftMeta],
      [IDL.Variant({ ok: IDL.Null, err: Error })],
      []
    ),
    initAdmins: IDL.Func(
      [IDL.Vec(IDL.Principal), IDL.Text],
      [IDL.Variant({ ok: IDL.Null, err: Error })],
      []
    ),
    setBootstrapNonce: IDL.Func([IDL.Text], [], []),
    // ── Agent credit top-ups (#89) ──
    // Used by the voice Worker (agent-credit metering, tier lookups, admin activation).
    consumeAgentCredit: IDL.Func(
      [IDL.Principal],
      [IDL.Variant({ ok: IDL.Nat, err: Error })],
      []
    ),
    getTierForPrincipal: IDL.Func([IDL.Principal], [Tier], ["query"]),
    adminActivateStripeSubscription: IDL.Func(
      [IDL.Principal, Tier, IDL.Nat],
      [IDL.Variant({ ok: Subscription, err: Error })],
      []
    ),
    getMyAgentCredits: IDL.Func(
      [],
      [IDL.Nat],
      ["query"]
    ),
    adminGrantAgentCredits: IDL.Func(
      [IDL.Principal, IDL.Nat],
      [IDL.Variant({ ok: IDL.Nat, err: Error })],
      []
    ),
    // ── Stripe relay (voice Worker) — idempotent per Stripe reference ──
    stripeGrantAgentCredits: IDL.Func(
      [IDL.Principal, IDL.Nat, IDL.Text],
      [IDL.Variant({ ok: IDL.Nat, err: Error })],
      []
    ),
    // SA-11: undo a purchase that was refunded or charged back.
    stripeRevokeAgentCredits: IDL.Func(
      [IDL.Principal, IDL.Nat, IDL.Text],
      [IDL.Variant({ ok: IDL.Nat, err: Error })],
      []
    ),
    stripeVoidGift: IDL.Func(
      [IDL.Text],
      [IDL.Variant({ ok: IDL.Bool, err: Error })],
      []
    ),
    stripeActivateSubscription: IDL.Func(
      [IDL.Principal, Tier, IDL.Int, IDL.Text],
      [IDL.Variant({ ok: Subscription, err: Error })],
      []
    ),
    // Relay: a Stripe subscription in its free trial (expiry = trial end).
    stripeActivateTrial: IDL.Func(
      [IDL.Principal, Tier, IDL.Int, IDL.Text],
      [IDL.Variant({ ok: Subscription, err: Error })],
      []
    ),
    stripeDowngrade: IDL.Func(
      [IDL.Principal, IDL.Text],
      [IDL.Variant({ ok: IDL.Bool, err: Error })],
      []
    ),
    addStripeRelay: IDL.Func(
      [IDL.Principal],
      [IDL.Variant({ ok: IDL.Null, err: Error })],
      []
    ),
    removeStripeRelay: IDL.Func(
      [IDL.Principal],
      [IDL.Variant({ ok: IDL.Null, err: Error })],
      []
    ),
    listStripeRelays: IDL.Func([], [IDL.Vec(IDL.Principal)], ["query"]),
  });
};
