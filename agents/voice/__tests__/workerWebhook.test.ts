/**
 * POST /api/stripe/webhook: every event type the Worker acts on, and the
 * delivery rules around them (testing-gaps audit 2026-10-29, item 2).
 *
 * WH.1 signature, configuration and size checks come before any work
 * WH.2 subscription lifecycle: updated / deleted / invoice paid / failed.
 *      X-2 (2026-11-11): downgrades name the Stripe subscription, so the
 *      canister only ends the plan that subscription sold, and a failed
 *      invoice downgrades only once Stripe has no retry left, and only if
 *      the subscription is still unpaid when the event is handled (a late
 *      retry after the owner paid changes nothing; race-conditions audit R-5)
 * WH.3 checkout.session.completed: credit packs, gifts, referral cards
 * WH.4 referral-fee invoice and payment intent go to the fee ledger
 * WH.6 in-app job payments: Checkout events and account.updated go to
 *      src/jobPayments.ts
 * WH.7 charge.refunded and charge.dispute.created go to
 *      src/paymentReversals.ts (SA-11)
 * WH.5 delivery: a redelivered event does nothing, an event still being
 *      processed is refused (409) so Stripe retries, and a handler error
 *      releases the event so the retry runs it again
 */

const mockConstructEvent = jest.fn();
const mockSubsRetrieve   = jest.fn();

jest.mock("stripe", () => {
  const Stripe: any = jest.fn().mockImplementation(() => ({
    checkout:      { sessions: { create: jest.fn(), retrieve: jest.fn() } },
    subscriptions: { search: jest.fn(), update: jest.fn(), retrieve: mockSubsRetrieve },
    identity:      { verificationSessions: { create: jest.fn(), retrieve: jest.fn() } },
    webhooks:      { constructEventAsync: mockConstructEvent },
  }));
  Stripe.createSubtleCryptoProvider = jest.fn(() => ({ subtle: true }));
  return { __esModule: true, default: Stripe };
});

jest.mock("../paymentCanister", () => {
  class AlreadyConsumedError extends Error {}
  return {
    activateInCanister:        jest.fn().mockResolvedValue(undefined),
    stripeDowngradeInCanister: jest.fn().mockResolvedValue(true),
    activateSubscriptionUntil: jest.fn().mockResolvedValue(undefined),
    activateTrialUntil:        jest.fn().mockResolvedValue(undefined),
    consumeAgentCredit:        jest.fn().mockRejectedValue(new Error("none")),
    grantAgentCreditsOnce:     jest.fn().mockResolvedValue(undefined),
    recordGift:                jest.fn().mockResolvedValue(undefined),
    AlreadyConsumedError,
    PAID_TIERS:                new Set(["Pro", "ContractorPro"]),
    PRINCIPAL_RE:              /^(?=.{1,63}$)[a-z0-9]+(?:-[a-z0-9]+)*$/,
    fetchSubscriptionTier:     jest.fn().mockResolvedValue("Free"),
    getAgent:                  jest.fn(),
  };
});
jest.mock("../monitoringCanister", () => ({
  recordServiceError:     jest.fn().mockResolvedValue(undefined),
  getCriticalCycleAlerts: jest.fn().mockResolvedValue([]),
  checkCycleLevels:       jest.fn().mockResolvedValue([]),
  recordFrontendError:    jest.fn().mockResolvedValue(undefined),
}));
jest.mock("../authCanister", () => ({ resolveAgentSessionOwner: jest.fn() }));
jest.mock("../src/tier", () => ({ resolveTier: jest.fn().mockResolvedValue("Free") }));
jest.mock("../src/propertyCanister", () => ({ markIdentityCleared: jest.fn().mockResolvedValue(undefined) }));
jest.mock("../src/referralFees", () => {
  const actual = jest.requireActual("../src/referralFees");
  return {
    ...actual,
    canisterLedger:        jest.fn(() => ({ ledger: true })),
    markInvoicePaid:       jest.fn().mockResolvedValue(undefined),
    markPaymentIntentPaid: jest.fn().mockResolvedValue(undefined),
    saveCardFromSession:   jest.fn().mockResolvedValue(undefined),
  };
});
jest.mock("../src/jobPayments", () => {
  const actual = jest.requireActual("../src/jobPayments");
  return {
    ...actual,
    canisterPaymentLedger: jest.fn(() => ({ payments: true })),
    handleJobPaymentEvent: jest.fn(async (_t: string, s: any) => s?.metadata?.type === "job_payment"),
    syncPayoutAccount:     jest.fn().mockResolvedValue(true),
  };
});
jest.mock("../src/paymentReversals", () => ({
  ...jest.requireActual("../src/paymentReversals"),
  handlePaymentReversal: jest.fn().mockResolvedValue(undefined),
}));
jest.mock("../src/offchainOutcalls", () => {
  const actual = jest.requireActual("../src/offchainOutcalls");
  return { ...actual, sendGiftEmail: jest.fn().mockResolvedValue(true) };
});

import { describe, it, expect, beforeEach } from "@jest/globals";
import worker from "../src/index";
import {
  activateInCanister, activateSubscriptionUntil, activateTrialUntil, grantAgentCreditsOnce, recordGift, AlreadyConsumedError,
  stripeDowngradeInCanister,
} from "../paymentCanister";
import { markInvoicePaid, markPaymentIntentPaid, saveCardFromSession } from "../src/referralFees";
import { sendGiftEmail } from "../src/offchainOutcalls";
import { handleJobPaymentEvent, syncPayoutAccount } from "../src/jobPayments";
import { handlePaymentReversal } from "../src/paymentReversals";

function fakeKV() {
  const store = new Map<string, string>();
  return {
    get:    async (k: string) => store.get(k) ?? null,
    put:    async (k: string, v: string) => { store.set(k, v); },
    delete: async (k: string) => { store.delete(k); },
  } as unknown as KVNamespace;
}

function makeEnv(over: Record<string, unknown> = {}): any {
  return {
    ANTHROPIC_API_KEY: "sk-ant", VOICE_AGENT_API_KEY: "pubkey", FRONTEND_ORIGIN: "https://app.test",
    NODE_ENV: "production", CANISTER_ID_AUTH: "auth-id", STRIPE_SECRET_KEY: "sk_test_x",
    STRIPE_WEBHOOK_SECRET: "whsec_x", STRIPE_PRICE_PRO_YEARLY: "price_pro_y", RATE_LIMIT: fakeKV(), ...over,
  };
}

const ctx: any = { waitUntil: () => {} };
let n = 0;

/** Delivers `event` (given a fresh id unless it has one) to the webhook. */
function deliver(event: Record<string, any>, env = makeEnv()) {
  mockConstructEvent.mockResolvedValueOnce({ id: `evt_${++n}`, ...event });
  return worker.fetch(new Request("https://worker.test/api/stripe/webhook", {
    method: "POST", headers: { "stripe-signature": "t=1,v1=x" }, body: "{}",
  }), env, ctx);
}

const PERIOD_END = 1_900_000_000;
const sub = (over: Record<string, any> = {}) => ({
  id: "sub_1", status: "active", current_period_end: PERIOD_END,
  items: { data: [{ price: { id: "price_pro_y" } }] },
  metadata: { icp_principal: "user-aaa", tier: "Pro" }, ...over,
});

beforeEach(() => { jest.clearAllMocks(); });

describe("WH.1 — before any work", () => {
  it("refuses an unconfigured webhook, a missing signature and a bad signature", async () => {
    const r1 = await worker.fetch(new Request("https://worker.test/api/stripe/webhook", { method: "POST", body: "{}" }),
      makeEnv({ STRIPE_WEBHOOK_SECRET: undefined }), ctx);
    expect(r1.status).toBe(500);
    const r2 = await worker.fetch(new Request("https://worker.test/api/stripe/webhook", { method: "POST", body: "{}" }), makeEnv(), ctx);
    expect(r2.status).toBe(400);
    mockConstructEvent.mockRejectedValueOnce(new Error("bad sig"));
    const r3 = await worker.fetch(new Request("https://worker.test/api/stripe/webhook", {
      method: "POST", headers: { "stripe-signature": "t=1,v1=forged" }, body: "{}",
    }), makeEnv(), ctx);
    expect(r3.status).toBe(400);
    expect(activateInCanister).not.toHaveBeenCalled();
    expect(activateSubscriptionUntil).not.toHaveBeenCalled();
  });

  it("acknowledges an event type it doesn't handle without acting", async () => {
    const res = await deliver({ type: "customer.created", data: { object: {} } });
    expect(res.status).toBe(200);
    expect(activateInCanister).not.toHaveBeenCalled();
  });
});

describe("WH.2 — subscription lifecycle", () => {
  it("an active subscription is activated until Stripe's period end, keyed by period; a trialing one as a trial", async () => {
    for (const status of ["active", "trialing"]) {
      await deliver({ type: "customer.subscription.updated", data: { object: sub({ status }) } });
    }
    expect(activateSubscriptionUntil).toHaveBeenCalledTimes(1);
    expect(activateSubscriptionUntil).toHaveBeenCalledWith("user-aaa", "Pro", PERIOD_END, `sub:sub_1:${PERIOD_END}`);
    expect(activateTrialUntil).toHaveBeenCalledWith("user-aaa", "Pro", PERIOD_END, `sub:sub_1:${PERIOD_END}`);
  });

  it("reads the period end from the subscription item on newer API versions", async () => {
    await deliver({ type: "customer.subscription.updated", data: { object: sub({
      current_period_end: undefined, items: { data: [{ current_period_end: PERIOD_END + 5, price: { id: "price_pro_y" } }] },
    }) } });
    expect(activateSubscriptionUntil).toHaveBeenCalledWith("user-aaa", "Pro", PERIOD_END + 5, `sub:sub_1:${PERIOD_END + 5}`);
  });

  it.each(["canceled", "unpaid", "incomplete_expired"])("a %s subscription ends the plan it sold", async (status) => {
    await deliver({ type: "customer.subscription.updated", data: { object: sub({ status }) } });
    expect(stripeDowngradeInCanister).toHaveBeenCalledWith("user-aaa", "sub_1");
    expect(activateInCanister).not.toHaveBeenCalled();
    expect(activateSubscriptionUntil).not.toHaveBeenCalled();
  });

  it("past_due and incomplete change nothing (Stripe is still retrying)", async () => {
    for (const status of ["past_due", "incomplete"]) {
      await deliver({ type: "customer.subscription.updated", data: { object: sub({ status }) } });
    }
    expect(activateInCanister).not.toHaveBeenCalled();
    expect(activateSubscriptionUntil).not.toHaveBeenCalled();
  });

  it("a subscription without a valid tier is refused, and the event released for a retry", async () => {
    const env = makeEnv();
    const res = await deliver({ id: "evt_badtier", type: "customer.subscription.updated", data: { object: sub({ metadata: { icp_principal: "user-aaa", tier: "Gold" } }) } }, env);
    expect(res.status).toBe(500);
    expect(activateSubscriptionUntil).not.toHaveBeenCalled();
  });

  it("a subscription with no principal is ignored", async () => {
    const res = await deliver({ type: "customer.subscription.updated", data: { object: sub({ metadata: { tier: "Pro" } }) } });
    expect(res.status).toBe(200);
    expect(activateSubscriptionUntil).not.toHaveBeenCalled();
  });

  it("deleted ends the plan that subscription sold", async () => {
    await deliver({ type: "customer.subscription.deleted", data: { object: sub({ status: "canceled" }) } });
    expect(stripeDowngradeInCanister).toHaveBeenCalledWith("user-aaa", "sub_1");
    expect(activateInCanister).not.toHaveBeenCalled();
  });

  it("a paid renewal invoice re-reads the subscription for the new period", async () => {
    mockSubsRetrieve.mockResolvedValueOnce(sub({ current_period_end: PERIOD_END + 86_400 * 365 }));
    await deliver({ type: "invoice.paid", data: { object: { subscription: "sub_1" } } });
    expect(mockSubsRetrieve).toHaveBeenCalledWith("sub_1");
    expect(activateSubscriptionUntil).toHaveBeenCalledWith("user-aaa", "Pro", PERIOD_END + 86_400 * 365, expect.stringMatching(/^sub:sub_1:/));
  });

  it("finds the subscription id on newer invoices (parent.subscription_details)", async () => {
    mockSubsRetrieve.mockResolvedValueOnce(sub());
    await deliver({ type: "invoice.payment_succeeded", data: { object: { parent: { subscription_details: { subscription: "sub_1" } } } } });
    expect(mockSubsRetrieve).toHaveBeenCalledWith("sub_1");
    expect(activateSubscriptionUntil).toHaveBeenCalled();
  });

  it("a paid invoice for a subscription that is no longer active grants nothing", async () => {
    mockSubsRetrieve.mockResolvedValueOnce(sub({ status: "canceled" }));
    await deliver({ type: "invoice.paid", data: { object: { subscription: "sub_1" } } });
    expect(activateSubscriptionUntil).not.toHaveBeenCalled();
  });

  it("a failed invoice with no retry left ends its subscription's plan, wherever the principal is", async () => {
    mockSubsRetrieve.mockResolvedValue({ status: "unpaid" });
    const last = { next_payment_attempt: null };
    await deliver({ type: "invoice.payment_failed", data: { object: { ...last, subscription: "sub_a", subscription_details: { metadata: { icp_principal: "user-a" } } } } });
    await deliver({ type: "invoice.payment_failed", data: { object: { ...last, parent: { subscription_details: { subscription: "sub_b", metadata: { icp_principal: "user-b" } } } } } });
    await deliver({ type: "invoice.payment_failed", data: { object: { ...last, subscription: { id: "sub_c" }, metadata: { icp_principal: "user-c" } } } });
    expect((stripeDowngradeInCanister as jest.Mock).mock.calls).toEqual([["user-a", "sub_a"], ["user-b", "sub_b"], ["user-c", "sub_c"]]);
    expect(activateInCanister).not.toHaveBeenCalled();
  });

  it("R-5 a late failed-invoice event after the owner paid changes nothing", async () => {
    mockSubsRetrieve.mockResolvedValueOnce({ status: "active" });
    await deliver({ type: "invoice.payment_failed", data: { object: { next_payment_attempt: null, subscription: "sub_a", subscription_details: { metadata: { icp_principal: "user-a" } } } } });
    expect(mockSubsRetrieve).toHaveBeenCalledWith("sub_a");
    expect(stripeDowngradeInCanister).not.toHaveBeenCalled();
  });

  it("a failed invoice Stripe will retry changes nothing", async () => {
    await deliver({ type: "invoice.payment_failed", data: { object: { next_payment_attempt: 1_900_000_000, subscription: "sub_a", subscription_details: { metadata: { icp_principal: "user-a" } } } } });
    expect(stripeDowngradeInCanister).not.toHaveBeenCalled();
    expect(activateInCanister).not.toHaveBeenCalled();
  });

  it("a failed invoice with no subscription id downgrades nothing", async () => {
    await deliver({ type: "invoice.payment_failed", data: { object: { next_payment_attempt: null, metadata: { icp_principal: "user-a" } } } });
    expect(stripeDowngradeInCanister).not.toHaveBeenCalled();
  });
});

describe("WH.3 — checkout.session.completed", () => {
  const session = (over: Record<string, any>) => ({ id: "cs_test_abc123", payment_status: "paid", status: "complete", amount_total: 5_900, currency: "usd", ...over });

  it("grants a known credit pack once, keyed by the session", async () => {
    await deliver({ type: "checkout.session.completed", data: { object: session({ metadata: { type: "agent_credits", principal: "user-aaa", pack_size: "25" } }) } });
    expect(grantAgentCreditsOnce).toHaveBeenCalledWith("user-aaa", 25, "credits:cs_test_abc123");
  });

  it("an unknown pack size or an unpaid session grants nothing", async () => {
    await deliver({ type: "checkout.session.completed", data: { object: session({ metadata: { type: "agent_credits", principal: "user-aaa", pack_size: "1000" } }) } });
    await deliver({ type: "checkout.session.completed", data: { object: session({ payment_status: "unpaid", metadata: { type: "agent_credits", principal: "user-aaa", pack_size: "25" } }) } });
    expect(grantAgentCreditsOnce).not.toHaveBeenCalled();
  });

  it("a credit pack already granted (verify-credit-purchase got there first) is fine", async () => {
    (grantAgentCreditsOnce as jest.Mock).mockRejectedValueOnce(new (AlreadyConsumedError as any)("already"));
    const res = await deliver({ type: "checkout.session.completed", data: { object: session({ metadata: { type: "agent_credits", principal: "user-aaa", pack_size: "100" } }) } });
    expect(res.status).toBe(200);
  });

  it("records a paid, complete gift and emails it; an incomplete one is left alone", async () => {
    const meta = { is_gift: "true", tier: "Pro", billing: "Yearly", recipient_email: "kim@example.com", recipient_name: "Kim", sender_name: "Lee", gift_message: "", delivery_date: "" };
    await deliver({ type: "checkout.session.completed", data: { object: session({ status: "open", metadata: meta }) } });
    expect(recordGift).not.toHaveBeenCalled();
    await deliver({ type: "checkout.session.completed", data: { object: session({ metadata: meta }) } });
    expect(recordGift).toHaveBeenCalledWith("cs_test_abc123", "Pro", "Yearly", expect.objectContaining({ recipientEmail: "kim@example.com" }));
    expect(sendGiftEmail).toHaveBeenCalledTimes(1);
  });

  it("a gift paid less than its price records nothing (ICPSwap audit F6)", async () => {
    const meta = { is_gift: "true", tier: "Pro", billing: "Yearly", recipient_email: "kim@example.com", recipient_name: "Kim", sender_name: "Lee", gift_message: "", delivery_date: "" };
    const res = await deliver({ type: "checkout.session.completed", data: { object: session({ metadata: meta, amount_total: 5_899 }) } });
    expect(res.status).toBe(500);
    expect(recordGift).not.toHaveBeenCalled();
    expect(sendGiftEmail).not.toHaveBeenCalled();
  });

  it("a gift with no valid tier is refused (500, so Stripe retries) and records nothing", async () => {
    const res = await deliver({ type: "checkout.session.completed", data: { object: session({ metadata: { is_gift: "true", tier: "Free" } }) } });
    expect(res.status).toBe(500);
    expect(recordGift).not.toHaveBeenCalled();
  });

  it("saves the referral-fee card from a setup session", async () => {
    await deliver({ type: "checkout.session.completed", data: { object: session({ mode: "setup", metadata: { type: "referral_card" } }) } });
    expect(saveCardFromSession).toHaveBeenCalledTimes(1);
  });
});

describe("WH.4 — referral fees", () => {
  it("a referral-fee invoice goes to the fee ledger, not to the subscription path", async () => {
    await deliver({ type: "invoice.paid", data: { object: { id: "in_1", metadata: { type: "referral_fee", fee_id: "RF_1" } } } });
    expect(markInvoicePaid).toHaveBeenCalledTimes(1);
    expect(mockSubsRetrieve).not.toHaveBeenCalled();
  });

  it("a succeeded payment intent goes to the fee ledger", async () => {
    await deliver({ type: "payment_intent.succeeded", data: { object: { id: "pi_1", metadata: { fee_id: "RF_1" } } } });
    expect(markPaymentIntentPaid).toHaveBeenCalledTimes(1);
  });
});

describe("WH.5 — delivery", () => {
  const event = { id: "evt_same", type: "customer.subscription.deleted", data: { object: sub() } };

  it("a redelivered event does nothing the second time", async () => {
    const env = makeEnv();
    expect((await deliver(event, env)).status).toBe(200);
    const again = await deliver(event, env);
    expect(again.status).toBe(200);
    expect(await again.json()).toMatchObject({ duplicate: true });
    expect(stripeDowngradeInCanister).toHaveBeenCalledTimes(1);
  });

  it("two deliveries of one event at once: one runs, the other gets 409 and is retried by Stripe", async () => {
    const env = makeEnv();
    let release!: () => void;
    (stripeDowngradeInCanister as jest.Mock).mockImplementationOnce(() => new Promise<void>((r) => { release = r; }));
    const first = deliver(event, env);
    await new Promise((r) => setTimeout(r, 10));   // the first is inside the handler
    const second = await deliver(event, env);
    expect(second.status).toBe(409);
    release();
    expect((await first).status).toBe(200);
    expect(stripeDowngradeInCanister).toHaveBeenCalledTimes(1);
  });

  it("a handler error releases the event, so Stripe's retry runs it again", async () => {
    const env = makeEnv();
    (stripeDowngradeInCanister as jest.Mock).mockRejectedValueOnce(new Error("canister down"));
    expect((await deliver(event, env)).status).toBe(500);
    expect((await deliver(event, env)).status).toBe(200);
    expect(stripeDowngradeInCanister).toHaveBeenCalledTimes(2);
  });

  it("a handler error is reported to monitoring for the ops watchdog", async () => {
    const { recordServiceError } = jest.requireMock("../monitoringCanister");
    (recordServiceError as jest.Mock).mockClear();
    require("../src/serviceErrors")._reset();
    (stripeDowngradeInCanister as jest.Mock).mockRejectedValueOnce(new Error("canister down"));
    expect((await deliver(event, makeEnv())).status).toBe(500);
    const reported = (recordServiceError as jest.Mock).mock.calls.map(([i]) => i);
    expect(reported).toEqual(expect.arrayContaining([
      expect.objectContaining({ errorType: "stripe-webhook", message: `handler error on ${event.type}` }),
    ]));
  });
});

// SA-11: what each one does is in paymentReversals.test.ts.
describe("WH.7 — refunds and chargebacks", () => {
  it.each(["charge.refunded", "charge.dispute.created"])("%s goes to the reversal handler", async (type) => {
    const object = { id: "x_1", payment_intent: "pi_1" };
    expect((await deliver({ type, data: { object } })).status).toBe(200);
    expect(handlePaymentReversal).toHaveBeenCalledWith(type, object, expect.anything(), expect.anything());
  });

  it("is retried by Stripe when it fails", async () => {
    (handlePaymentReversal as jest.Mock<any>).mockRejectedValueOnce(new Error("canister down"));
    expect((await deliver({ type: "charge.refunded", data: { object: { id: "ch_1" } } })).status).toBe(500);
  });
});

describe("WH.6 — in-app job payments", () => {
  const jobSession = { id: "cs_1", payment_status: "unpaid", metadata: { type: "job_payment", quote_id: "Q_1" } };

  it.each([
    "checkout.session.completed",
    "checkout.session.async_payment_succeeded",
    "checkout.session.async_payment_failed",
    "checkout.session.expired",
  ])("%s for a job payment goes to the payments ledger", async (type) => {
    const res = await deliver({ type, data: { object: jobSession } });
    expect(res.status).toBe(200);
    expect(handleJobPaymentEvent).toHaveBeenCalledWith(type, jobSession, expect.anything(), { payments: true });
    expect(saveCardFromSession).not.toHaveBeenCalled();
  });

  it("other completed sessions still take their own paths", async () => {
    const res = await deliver({ type: "checkout.session.completed", data: { object: { metadata: { type: "referral_card" } } } });
    expect(res.status).toBe(200);
    expect(saveCardFromSession).toHaveBeenCalled();
  });

  it("account.updated refreshes the contractor's payout account", async () => {
    const acct = { id: "acct_1", metadata: { icp_principal: "pro-aaa" } };
    const res = await deliver({ type: "account.updated", data: { object: acct } });
    expect(res.status).toBe(200);
    expect(syncPayoutAccount).toHaveBeenCalledWith(acct, { payments: true });
  });

  it("accepts events signed with the Connect endpoint's secret too", async () => {
    const acct = { id: "acct_1", metadata: { icp_principal: "pro-aaa" } };
    mockConstructEvent
      .mockRejectedValueOnce(new Error("not the platform secret"))
      .mockResolvedValueOnce({ id: `evt_${++n}`, type: "account.updated", account: "acct_1", data: { object: acct } });
    const res = await worker.fetch(new Request("https://worker.test/api/stripe/webhook", {
      method: "POST", headers: { "stripe-signature": "t=1,v1=x" }, body: "{}",
    }), makeEnv({ STRIPE_CONNECT_WEBHOOK_SECRET: "whsec_connect" }), ctx);
    expect(res.status).toBe(200);
    expect(mockConstructEvent.mock.calls.map((c) => c[2])).toEqual(["whsec_x", "whsec_connect"]);
    expect(syncPayoutAccount).toHaveBeenCalledWith(acct, { payments: true });
  });

  // SA-10: a connected account's own events describe that account's business,
  // not ours, so the Connect endpoint is trusted for payout accounts only.
  it.each([
    ["customer.subscription.updated", sub()],
    ["checkout.session.completed", { id: "cs_x", payment_status: "paid", status: "complete", metadata: { type: "agent_credits", principal: "user-aaa", pack_size: "25" } }],
    ["account.updated", { id: "acct_2", metadata: { icp_principal: "pro-aaa" } }],
  ])("ignores %s from another account through the Connect endpoint", async (type, object) => {
    mockConstructEvent
      .mockRejectedValueOnce(new Error("not the platform secret"))
      .mockResolvedValueOnce({ id: `evt_${++n}`, type, account: "acct_1", data: { object } });
    const res = await worker.fetch(new Request("https://worker.test/api/stripe/webhook", {
      method: "POST", headers: { "stripe-signature": "t=1,v1=x" }, body: "{}",
    }), makeEnv({ STRIPE_CONNECT_WEBHOOK_SECRET: "whsec_connect" }), ctx);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ignored: true });
    expect(activateSubscriptionUntil).not.toHaveBeenCalled();
    expect(grantAgentCreditsOnce).not.toHaveBeenCalled();
    expect(syncPayoutAccount).not.toHaveBeenCalled();
  });

  it("ignores a connected account's event on the platform endpoint too", async () => {
    const res = await deliver({ type: "customer.subscription.updated", account: "acct_1", data: { object: sub() } });
    expect(await res.json()).toMatchObject({ ignored: true });
    expect(activateSubscriptionUntil).not.toHaveBeenCalled();
  });

  it("without a Connect secret, a signature the platform secret refuses is refused", async () => {
    mockConstructEvent.mockRejectedValueOnce(new Error("bad sig"));
    const res = await worker.fetch(new Request("https://worker.test/api/stripe/webhook", {
      method: "POST", headers: { "stripe-signature": "t=1,v1=x" }, body: "{}",
    }), makeEnv(), ctx);
    expect(res.status).toBe(400);
    expect(mockConstructEvent).toHaveBeenCalledTimes(1);
  });

  it("a ledger failure makes Stripe retry", async () => {
    (handleJobPaymentEvent as jest.Mock<any>).mockRejectedValueOnce(new Error("canister down"));
    const res = await deliver({ type: "checkout.session.async_payment_succeeded", data: { object: jobSession } });
    expect(res.status).toBe(500);
  });
});
