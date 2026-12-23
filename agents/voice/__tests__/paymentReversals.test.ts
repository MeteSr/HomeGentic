/**
 * src/paymentReversals.ts — a refund or a chargeback takes back what the
 * payment bought (SA-11, security audit 2026-12-23).
 *
 * PR.1 subscription payments: the plan ends with a full refund or a dispute of
 *      its latest invoice; an older period and a partial refund change nothing
 * PR.2 one-time purchases: credit packs and unredeemed gifts are taken back;
 *      a redeemed gift and marketplace payments need a person
 * PR.3 every dispute is reported (Stripe gives days to answer one); an inquiry
 *      moves no money, so it changes nothing
 */
import { describe, it, expect, jest, beforeEach, afterEach } from "@jest/globals";
import * as serviceErrors from "../src/serviceErrors";
import { handlePaymentReversal } from "../src/paymentReversals";

const USER = "user-aaa";
type Session = Record<string, any>;

function fakeStripe({
  invoice = null,
  sub = null,
  session = null,
}: {
  invoice?: any;
  sub?: any;
  session?: Session | null;
}) {
  return {
    invoicePayments: { list: jest.fn(async (_a: any) => ({ data: invoice ? [{ invoice: invoice.id }] : [] })) },
    invoices: { retrieve: jest.fn(async (_id: string) => invoice) },
    subscriptions: {
      retrieve: jest.fn(async (_id: string) => sub),
      cancel: jest.fn(async (_id: string) => ({ ...sub, status: "canceled" })),
    },
    checkout: { sessions: { list: jest.fn(async (_a: any) => ({ data: session ? [session] : [] })) } },
  };
}
const invoice = (over: any = {}) => ({
  id: "in_2",
  parent: { subscription_details: { subscription: "sub_1" } },
  metadata: {},
  ...over,
});
const subscription = (over: any = {}) => ({
  id: "sub_1",
  status: "active",
  latest_invoice: "in_2",
  metadata: { icp_principal: USER },
  ...over,
});
const ledger = () => ({
  endPlan: jest.fn(async (_p: string, _s: string) => true),
  revokeCredits: jest.fn(async (_p: string, _n: number, _r: string) => 0),
  voidGift: jest.fn(async (_t: string) => true),
});
const refund = (over: any = {}) => ({ id: "ch_1", refunded: true, payment_intent: "pi_1", ...over });
const dispute = (over: any = {}) => ({ id: "dp_1", status: "needs_response", payment_intent: "pi_1", ...over });

let sent: string[];
beforeEach(() => {
  sent = [];
  serviceErrors._reset();
  serviceErrors._setSender(async (e) => {
    sent.push(`${e.errorType}: ${e.message}`);
  });
  jest.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

describe("PR.1 subscription payments", () => {
  it.each([
    ["charge.refunded", refund()],
    ["charge.dispute.created", dispute()],
  ])("%s of the latest invoice cancels the subscription, then ends its plan", async (type, object) => {
    const s = fakeStripe({ invoice: invoice(), sub: subscription() });
    const l = ledger();
    await handlePaymentReversal(type, object, s, l);
    expect(s.invoicePayments.list).toHaveBeenCalledWith({
      payment: { type: "payment_intent", payment_intent: "pi_1" },
      limit: 1,
    });
    expect(s.subscriptions.cancel).toHaveBeenCalledWith("sub_1");
    expect(l.endPlan).toHaveBeenCalledWith(USER, "sub_1");
  });

  it("doesn't cancel one that already ended, but still ends its plan", async () => {
    const s = fakeStripe({ invoice: invoice(), sub: subscription({ status: "canceled" }) });
    const l = ledger();
    await handlePaymentReversal("charge.refunded", refund(), s, l);
    expect(s.subscriptions.cancel).not.toHaveBeenCalled();
    expect(l.endPlan).toHaveBeenCalledTimes(1);
  });

  it("an earlier period's payment and a partial refund leave the plan running", async () => {
    const l = ledger();
    const older = fakeStripe({ invoice: invoice({ id: "in_1" }), sub: subscription() });
    await handlePaymentReversal("charge.refunded", refund(), older, l);
    const partial = fakeStripe({ invoice: invoice(), sub: subscription() });
    await handlePaymentReversal("charge.refunded", refund({ refunded: false }), partial, l);
    expect(older.subscriptions.cancel).not.toHaveBeenCalled();
    expect(partial.subscriptions.cancel).not.toHaveBeenCalled();
    expect(l.endPlan).not.toHaveBeenCalled();
    expect(sent).toEqual([]);
  });

  it("reports a refunded plan with no account on it", async () => {
    const l = ledger();
    await handlePaymentReversal(
      "charge.refunded",
      refund(),
      fakeStripe({ invoice: invoice(), sub: subscription({ metadata: {} }) }),
      l,
    );
    expect(l.endPlan).not.toHaveBeenCalled();
    expect(sent.join()).toMatch(/stripe-refund/);
  });

  it("throws when the plan can't be ended, so Stripe sends the event again", async () => {
    const l = ledger();
    l.endPlan.mockRejectedValueOnce(new Error("canister down"));
    await expect(
      handlePaymentReversal("charge.refunded", refund(), fakeStripe({ invoice: invoice(), sub: subscription() }), l),
    ).rejects.toThrow(/canister down/);
  });
});

describe("PR.2 one-time purchases", () => {
  it("takes a credit pack back", async () => {
    const l = ledger();
    const s = fakeStripe({
      session: { id: "cs_9", metadata: { type: "agent_credits", principal: USER, pack_size: "25" } },
    });
    await handlePaymentReversal("charge.refunded", refund(), s, l);
    expect(s.checkout.sessions.list).toHaveBeenCalledWith({ payment_intent: "pi_1", limit: 1 });
    expect(l.revokeCredits).toHaveBeenCalledWith(USER, 25, "credits:cs_9");
    expect(sent).toEqual([]);
  });

  it("voids an unredeemed gift; a redeemed one is reported for a person to decide", async () => {
    const l = ledger();
    const s = fakeStripe({ session: { id: "cs_gift", metadata: { is_gift: "true" } } });
    await handlePaymentReversal("charge.refunded", refund(), s, l);
    expect(l.voidGift).toHaveBeenCalledWith("cs_gift");
    expect(sent).toEqual([]);
    l.voidGift.mockResolvedValueOnce(false);
    await handlePaymentReversal("charge.refunded", refund(), s, l);
    expect(sent.join()).toMatch(/stripe-refund: .*redeemed/);
  });

  it.each(["platform_fee", "job_payment"])(
    "a refunded %s needs nothing more; a disputed one is reported by name",
    async (type) => {
      const l = ledger();
      const s = fakeStripe({ session: { id: "cs_m", metadata: { type } } });
      await handlePaymentReversal("charge.refunded", refund(), s, l);
      expect(sent).toEqual([]);
      await handlePaymentReversal("charge.dispute.created", dispute(), s, l);
      expect(sent.join()).toMatch(new RegExp(`stripe-dispute: .*${type}`));
      expect(l.endPlan).not.toHaveBeenCalled();
      expect(l.revokeCredits).not.toHaveBeenCalled();
    },
  );

  it("a refunded referral fee, by saved card or by invoice, needs nothing more", async () => {
    const byInvoice = fakeStripe({ invoice: invoice({ parent: null, metadata: { type: "referral_fee" } }) });
    await handlePaymentReversal("charge.refunded", refund(), byInvoice, ledger());
    await handlePaymentReversal(
      "charge.refunded",
      refund({ metadata: { type: "referral_fee" } }),
      fakeStripe({}),
      ledger(),
    );
    expect(sent).toEqual([]);
  });

  it("reports a refund it can't match to a purchase, and one that names no payment", async () => {
    await handlePaymentReversal("charge.refunded", refund(), fakeStripe({}), ledger());
    await handlePaymentReversal("charge.refunded", refund({ payment_intent: null }), fakeStripe({}), ledger());
    expect(sent.length).toBeGreaterThan(0);
    expect(sent.every((m) => m.startsWith("stripe-refund: "))).toBe(true);
  });
});

describe("PR.3 disputes", () => {
  it("reports every dispute, also when the plan was ended for it", async () => {
    await handlePaymentReversal(
      "charge.dispute.created",
      dispute(),
      fakeStripe({ invoice: invoice(), sub: subscription() }),
      ledger(),
    );
    expect(sent.join()).toMatch(/stripe-dispute: .*subscription.*Stripe/);
  });

  it("an inquiry is reported but takes nothing back", async () => {
    const s = fakeStripe({ invoice: invoice(), sub: subscription() });
    const l = ledger();
    await handlePaymentReversal("charge.dispute.created", dispute({ status: "warning_needs_response" }), s, l);
    expect(s.subscriptions.cancel).not.toHaveBeenCalled();
    expect(l.endPlan).not.toHaveBeenCalled();
    expect(sent.join()).toMatch(/stripe-dispute: .*inquiry/);
  });
});
