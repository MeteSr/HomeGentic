/**
 * src/platformFee.ts — the Bid to List platform fee, paid by the winning agent
 * through the app's own Stripe account before the seller's details release.
 *
 * PF.1 checkout: only the agent whose bid the seller chose, only while the fee is
 *      open and the request still open; the amount and metadata come from the fee record
 * PF.2 webhook: a settled payment is reported to the fee canister (which releases
 *      the details); unreachable canisters are retried; an unappliable payment is
 *      logged for a refund instead
 * PF.3 S-8 (security audit 2026-11-30): one checkout per fee; a start while
 *      one is open returns it, and a completed one blocks another
 * PF.6 SA-5: money for an award that fell through, or under the fee, is
 *      refunded, and the fee can then be paid again
 * PF.4 S-8: the payment is reported with its PaymentIntent; a second payment
 *      for a fee that's already paid is refunded in full
 * PF.7 a referral fee owed by the winning agent's brokerage is paid by its
 *      broker (only them), billed to the brokerage, and returns to the
 *      brokerage's fees page
 */
import { describe, it, expect, jest, beforeEach, afterEach } from "@jest/globals";
import * as serviceErrors from "../src/serviceErrors";
import {
  startPlatformFeeCheckout,
  settlePlatformFee,
  type PlatformFee,
  type PlatformFeeLedger,
} from "../src/platformFee";

const AGENT = "agent-principal";
const FEE: PlatformFee = {
  id: "FEE_1",
  requestId: "REQ_1",
  proposalId: "PROP_1",
  agentId: AGENT,
  amountCents: 39_900,
  status: "Owed",
};

function ledger(
  fee: PlatformFee | null = FEE,
  open = true,
  mark: Awaited<ReturnType<PlatformFeeLedger["markPaid"]>> = { ok: true },
) {
  return {
    feeFor: jest.fn(async (_p: string) => fee),
    requestOpen: jest.fn(async (_r: string) => open),
    markPaid: jest.fn(async (_f: string, _p: string, _ref?: string) => mark),
  } satisfies PlatformFeeLedger;
}
const stripe = () => ({
  checkout: { sessions: { create: jest.fn(async (_a: any) => ({ url: "https://checkout.stripe.test/s" })) } },
});

describe("PF.1 checkout", () => {
  it("opens Checkout for the fee's amount, returning to the bid's page", async () => {
    const s = stripe();
    const out = await startPlatformFeeCheckout(AGENT, "PROP_1", "https://app.test", s, ledger());
    expect(out).toEqual({ status: 200, body: { url: "https://checkout.stripe.test/s" } });
    const args = s.checkout.sessions.create.mock.calls[0][0] as any;
    expect(args.mode).toBe("payment");
    expect(args.line_items).toEqual([
      {
        quantity: 1,
        price_data: {
          currency: "usd",
          unit_amount: 39_900,
          product_data: { name: "HomeGentic Bid to List platform fee" },
        },
      },
    ]);
    expect(args.metadata).toEqual({
      type: "platform_fee",
      feeId: "FEE_1",
      proposalId: "PROP_1",
      requestId: "REQ_1",
      agentId: AGENT,
    });
    expect(args.success_url).toBe("https://app.test/agents/bids/PROP_1?fee_paid=1");
    expect(args.cancel_url).toBe("https://app.test/agents/bids/PROP_1?fee_cancelled=1");
  });

  it("refuses anyone but the chosen agent, unknown bids, settled fees and closed requests", async () => {
    const s = stripe();
    expect((await startPlatformFeeCheckout("someone-else", "PROP_1", "https://app.test", s, ledger())).status).toBe(
      404,
    );
    expect((await startPlatformFeeCheckout(AGENT, "PROP_1", "https://app.test", s, ledger(null))).status).toBe(404);
    expect(
      (await startPlatformFeeCheckout(AGENT, "PROP_1", "https://app.test", s, ledger({ ...FEE, status: "Paid" })))
        .status,
    ).toBe(409);
    expect(
      (await startPlatformFeeCheckout(AGENT, "PROP_1", "https://app.test", s, ledger({ ...FEE, status: "Waived" })))
        .status,
    ).toBe(409);
    expect((await startPlatformFeeCheckout(AGENT, "PROP_1", "https://app.test", s, ledger(FEE, false))).status).toBe(
      409,
    );
    expect((await startPlatformFeeCheckout(AGENT, "", "https://app.test", s, ledger())).status).toBe(400);
    expect(s.checkout.sessions.create).not.toHaveBeenCalled();
  });
});

describe("PF.2 webhook", () => {
  const session = (metadata: Record<string, string>, payment_status = "paid") => ({
    metadata,
    payment_status,
    amount_total: 39_900,
    currency: "usd",
  });
  const META = { type: "platform_fee", feeId: "FEE_1", proposalId: "PROP_1" };

  it("reports the settled payment for the fee and the bid it was for", async () => {
    const l = ledger();
    expect(await settlePlatformFee(session(META), l)).toBe(true);
    expect(l.markPaid).toHaveBeenCalledWith("FEE_1", "PROP_1", undefined);
  });

  it("leaves other sessions alone and waits for a delayed payment to settle", async () => {
    const l = ledger();
    expect(await settlePlatformFee(session({ type: "job_payment" }), l)).toBe(false);
    expect(await settlePlatformFee(session(META, "unpaid"), l)).toBe(true);
    expect(l.markPaid).not.toHaveBeenCalled();
  });

  it("throws so Stripe retries when a canister can't be reached", async () => {
    await expect(
      settlePlatformFee(session(META), ledger(FEE, true, { err: "listing is down", retry: true })),
    ).rejects.toThrow(/listing is down/);
  });

  it("logs a payment that can't be applied for a refund instead of retrying it", async () => {
    const error = jest.spyOn(console, "error").mockImplementation(() => {});
    expect(await settlePlatformFee(session(META), ledger(FEE, true, { err: "a different bid", retry: false }))).toBe(
      true,
    );
    expect(error.mock.calls.flat().join(" ")).toMatch(/refund/i);
    error.mockRestore();
  });
});

function sessionStore(initial: Record<string, string> = {}) {
  const m = new Map(Object.entries(initial));
  return {
    get: jest.fn(async (k: string) => m.get(k) ?? null),
    set: jest.fn(async (k: string, v: string) => {
      m.set(k, v);
    }),
  };
}

describe("PF.3 one checkout per fee", () => {
  it("remembers the session it opened", async () => {
    const s = { checkout: { sessions: { create: jest.fn(async (_a: any) => ({ id: "cs_1", url: "https://checkout.stripe.test/1" })) } } };
    const store = sessionStore();
    await startPlatformFeeCheckout(AGENT, "PROP_1", "https://app.test", s, ledger(), store);
    expect(store.set).toHaveBeenCalledWith("FEE_1", "cs_1");
  });

  it("returns the open session instead of opening another", async () => {
    const s = {
      checkout: {
        sessions: {
          create: jest.fn(async (_a: any) => ({ id: "cs_2", url: "u2" })),
          retrieve: jest.fn(async (id: string) => ({ id, status: "open", url: "https://checkout.stripe.test/1" })),
        },
      },
    };
    const out = await startPlatformFeeCheckout(AGENT, "PROP_1", "https://app.test", s, ledger(), sessionStore({ FEE_1: "cs_1" }));
    expect(out).toEqual({ status: 200, body: { url: "https://checkout.stripe.test/1" } });
    expect(s.checkout.sessions.create).not.toHaveBeenCalled();
  });

  it("won't open another after one was completed", async () => {
    const s = {
      checkout: {
        sessions: {
          create: jest.fn(async (_a: any) => ({ id: "cs_2", url: "u2" })),
          retrieve: jest.fn(async (id: string) => ({ id, status: "complete" })),
        },
      },
    };
    const out = await startPlatformFeeCheckout(AGENT, "PROP_1", "https://app.test", s, ledger(), sessionStore({ FEE_1: "cs_1" }));
    expect(out.status).toBe(409);
    expect(s.checkout.sessions.create).not.toHaveBeenCalled();
  });

  it("opens a new one when the earlier session expired", async () => {
    const s = {
      checkout: {
        sessions: {
          create: jest.fn(async (_a: any) => ({ id: "cs_2", url: "u2" })),
          retrieve: jest.fn(async (id: string) => ({ id, status: "expired" })),
        },
      },
    };
    const store = sessionStore({ FEE_1: "cs_1" });
    const out = await startPlatformFeeCheckout(AGENT, "PROP_1", "https://app.test", s, ledger(), store);
    expect(out).toEqual({ status: 200, body: { url: "u2" } });
    expect(store.set).toHaveBeenCalledWith("FEE_1", "cs_2");
  });
});

describe("PF.4 a second payment for a paid fee", () => {
  const META = { type: "platform_fee", feeId: "FEE_1", proposalId: "PROP_1" };

  it("reports the payment intent with the fee", async () => {
    const l = ledger();
    await settlePlatformFee({ metadata: META, payment_status: "paid", payment_intent: "pi_1", amount_total: 39_900, currency: "usd" }, l);
    expect(l.markPaid).toHaveBeenCalledWith("FEE_1", "PROP_1", "pi_1");
  });

  it("is refunded in full", async () => {
    const s = { refunds: { create: jest.fn(async (_a: any, _o: any) => ({ id: "re_1" })) } };
    const error = jest.spyOn(console, "error").mockImplementation(() => {});
    const l = ledger(FEE, true, { err: "AlreadyExists", retry: false, duplicate: true });
    expect(await settlePlatformFee({ metadata: META, payment_status: "paid", payment_intent: "pi_2", amount_total: 39_900, currency: "usd" }, l, s)).toBe(true);
    error.mockRestore();
    expect(s.refunds.create).toHaveBeenCalledWith({ payment_intent: "pi_2" }, { idempotencyKey: "pf-dup-pi_2" });
  });
});

describe("PF.5 the amount paid must cover the fee (ICPSwap audit F6)", () => {
  const META = { type: "platform_fee", feeId: "FEE_1", proposalId: "PROP_1" };
  const paid = (amount_total: number, currency = "usd") => ({
    metadata: META,
    payment_status: "paid",
    amount_total,
    currency,
    payment_intent: "pi_short",
  });

  it.each([
    ["less than the fee", paid(39_899)],
    ["in another currency", paid(39_900, "eur")],
    ["with no amount", { ...paid(0), amount_total: undefined }],
  ])("doesn't settle a payment %s, and reports it", async (_label, s) => {
    const sent: string[] = [];
    serviceErrors._reset();
    serviceErrors._setSender(async (e) => {
      sent.push(`${e.errorType}: ${e.message}`);
    });
    const error = jest.spyOn(console, "error").mockImplementation(() => {});
    const l = ledger({ ...FEE, amountCents: 39_900 });
    expect(await settlePlatformFee(s, l)).toBe(true);
    expect(l.markPaid).not.toHaveBeenCalled();
    expect(sent.join("\n")).toMatch(/platform-fee/);
    error.mockRestore();
  });

  it("settles a payment of at least the fee", async () => {
    const l = ledger();
    expect(await settlePlatformFee(paid(39_900), l)).toBe(true);
    expect(l.markPaid).toHaveBeenCalledWith("FEE_1", "PROP_1", "pi_short");
  });

  it("reports a payment that can't be applied, so someone refunds it", async () => {
    const sent: string[] = [];
    serviceErrors._reset();
    serviceErrors._setSender(async (e) => {
      sent.push(`${e.errorType}: ${e.message}`);
    });
    const error = jest.spyOn(console, "error").mockImplementation(() => {});
    await settlePlatformFee(paid(39_900), ledger(FEE, true, { err: "a different bid", retry: false }));
    expect(sent.join("\n")).toMatch(/platform-fee: .*refund/i);
    error.mockRestore();
  });
});

describe("PF.6 money that can't be used goes back (SA-5, security audit 2026-12-23)", () => {
  const META = { type: "platform_fee", feeId: "FEE_1", proposalId: "PROP_1" };
  const paid = (amount_total = 39_900) => ({
    id: "cs_paid",
    metadata: META,
    payment_status: "paid",
    amount_total,
    currency: "usd",
    payment_intent: "pi_late",
  });
  const refunds = (create: (...a: any[]) => Promise<unknown> = async () => ({ id: "re_1" })) => ({
    refunds: { create: jest.fn(create) },
  });
  let error: ReturnType<typeof jest.spyOn>;
  let sent: string[];
  beforeEach(() => {
    error = jest.spyOn(console, "error").mockImplementation(() => {}) as any;
    sent = [];
    serviceErrors._reset();
    serviceErrors._setSender(async (e) => {
      sent.push(`${e.errorType}: ${e.message}`);
    });
  });
  afterEach(() => error.mockRestore());

  it("refunds a payment for an award that fell through, and frees the checkout for another bid", async () => {
    const s = refunds();
    const store = sessionStore({ FEE_1: "cs_paid" });
    const l = ledger(FEE, true, { err: "InvalidInput: Request is no longer open", retry: false });
    expect(await settlePlatformFee(paid(), l, s, store)).toBe(true);
    expect(s.refunds.create).toHaveBeenCalledWith({ payment_intent: "pi_late" }, { idempotencyKey: "pf-void-pi_late" });
    expect(await store.get("FEE_1")).toBeFalsy();
    expect(sent).toEqual([]);
  });

  it("refunds an underpayment and lets the agent pay the right amount", async () => {
    const s = refunds();
    const store = sessionStore({ FEE_1: "cs_paid" });
    const l = ledger();
    expect(await settlePlatformFee(paid(100), l, s, store)).toBe(true);
    expect(l.markPaid).not.toHaveBeenCalled();
    expect(s.refunds.create).toHaveBeenCalledTimes(1);
    expect(await store.get("FEE_1")).toBeFalsy();
  });

  it("leaves a newer checkout for the same fee alone", async () => {
    const store = sessionStore({ FEE_1: "cs_newer" });
    await settlePlatformFee(paid(), ledger(FEE, true, { err: "a different bid", retry: false }), refunds(), store);
    expect(await store.get("FEE_1")).toBe("cs_newer");
  });

  it("treats a payment someone already refunded as done", async () => {
    const s = refunds(async () => {
      throw Object.assign(new Error("already refunded"), { code: "charge_already_refunded" });
    });
    expect(await settlePlatformFee(paid(), ledger(FEE, true, { err: "a different bid", retry: false }), s)).toBe(true);
  });

  it("throws when Stripe can't refund right now, so the event is retried", async () => {
    const s = refunds(async () => {
      throw new Error("Stripe is down");
    });
    await expect(
      settlePlatformFee(paid(), ledger(FEE, true, { err: "a different bid", retry: false }), s),
    ).rejects.toThrow(/Stripe is down/);
  });

  it("asks a person to refund a payment that names no PaymentIntent", async () => {
    const s = refunds();
    await settlePlatformFee({ ...paid(), payment_intent: null }, ledger(FEE, true, { err: "a different bid", retry: false }), s);
    expect(s.refunds.create).not.toHaveBeenCalled();
    expect(sent.join("\n")).toMatch(/platform-fee: .*refund/i);
  });

  it("doesn't hand the newly chosen agent the checkout opened for the previous bid", async () => {
    const s = {
      checkout: {
        sessions: {
          create: jest.fn(async (_a: any) => ({ id: "cs_new", url: "https://checkout.stripe.test/new" })),
          retrieve: jest.fn(async (id: string) => ({ id, status: "open", url: "https://checkout.stripe.test/old", metadata: { proposalId: "PROP_0" } })),
          expire: jest.fn(async (id: string) => ({ id, status: "expired" })),
        },
      },
    };
    const store = sessionStore({ FEE_1: "cs_old" });
    const out = await startPlatformFeeCheckout(AGENT, "PROP_1", "https://app.test", s, ledger(), store);
    expect(out.body).toEqual({ url: "https://checkout.stripe.test/new" });
    expect(s.checkout.sessions.expire).toHaveBeenCalledWith("cs_old");
    expect(await store.get("FEE_1")).toBe("cs_new");
  });
});

describe("PF.7 brokerage-paid referral fee", () => {
  const BROKER = "broker-principal";
  const OWED: PlatformFee = {
    ...FEE,
    payer: {
      broker: BROKER,
      brokerageName: "Sunshine Realty",
      brokerageLicense: "CQ1000001",
      billingEmail: "billing@sunshine.test",
    },
  };

  it("lets only the brokerage's broker pay it, billed to the brokerage", async () => {
    const s = stripe();
    expect((await startPlatformFeeCheckout(AGENT, "PROP_1", "https://app.test", s, ledger(OWED))).status).toBe(404);
    expect(s.checkout.sessions.create).not.toHaveBeenCalled();

    const out = await startPlatformFeeCheckout(BROKER, "PROP_1", "https://app.test", s, ledger(OWED));
    expect(out).toEqual({ status: 200, body: { url: "https://checkout.stripe.test/s" } });
    const args = s.checkout.sessions.create.mock.calls[0][0] as any;
    expect(args.customer_email).toBe("billing@sunshine.test");
    expect(args.line_items[0].price_data.product_data.name).toBe(
      "HomeGentic Bid to List referral fee (Sunshine Realty)",
    );
    expect(args.metadata).toEqual({
      type: "platform_fee",
      feeId: "FEE_1",
      proposalId: "PROP_1",
      requestId: "REQ_1",
      agentId: AGENT,
      brokerageLicense: "CQ1000001",
    });
    expect(args.success_url).toBe("https://app.test/brokerage?fee_paid=1");
    expect(args.cancel_url).toBe("https://app.test/brokerage?fee_cancelled=1");
  });
});
