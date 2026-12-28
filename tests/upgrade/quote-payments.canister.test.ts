/**
 * Paying a contractor in the app (Stripe Connect), on real quote and fee
 * canisters wired to each other. The voice Worker's identity is the payment
 * relay; Stripe itself is outside this test.
 *
 *  QP.1 only admins add the payment relay; only the relay sets payout
 *       accounts, prepares, records and updates payments
 *  QP.2 a quote can be paid only by its homeowner, once it is accepted and
 *       the contractor's payout account can receive transfers
 *  QP.3 the terms: the bid by bank, the card price (2.9% + 30¢ covered) by
 *       card, and the 3% referral fee of a free-plan contractor's bid
 *  QP.4 while a payment is in progress the referral fee is held, so the
 *       saved-card charge skips it; a failed payment releases it
 *  QP.5 a paid payment marks the referral fee Paid on the fee canister and
 *       notifies both sides; repeating it changes nothing
 *  QP.6 a referral fee settled another way first is reported for refund
 *  QP.7 getJobPayments shows a payment only to its homeowner, contractor and
 *       the relay; getPayoutReady and getMyPayoutAccount
 *  QP.8 payments survive an upgrade; deleteMyData keeps the payment record
 *  QP.9 S-1 (security audit 2026-11-30): when the fee canister fails while
 *       a payment is marked Paid, the retried event settles the referral fee
 *       (and keeps reporting a refund that is still owed)
 *  QP.10 S-2: a payment through a checkout that was replaced is applied when
 *       the job isn't paid yet, and reported for a full refund when it is
 *  QP.11 S-9: a hold taken for a payment that then can't go ahead is released
 *  QP.12 S-6: after a sale the seller stops reading the home's quotes,
 *       visits, payments and agent activity, and can't pay; buying back
 *       restores it
 *  QP.13 ICPSwap audit F1: a bid above MAX_BID_CENTS ($1,000,000) is
 *       refused, by the contractor and by the relay recording a payment
 *  QP.14 ICPSwap audit F5: a job whose referral fee is more than the bid
 *       can't be paid in the app (Stripe would refuse the checkout), and the
 *       hold it took is released; a fee equal to the bid still can
 *  QP.15 SA-6 (security audit 2026-12-23): deleting an account while a bank
 *       payment is clearing doesn't stop it from settling
 *  QP.16 race-conditions audit R-3 (2026-12-27): a bid is stored only after
 *       the fee canister has recorded its referral fee, so a bid whose record
 *       fails is refused instead of going live with no fee
 *
 * Run: cd tests/upgrade && npx vitest run quote-payments.canister.test.ts
 * (needs .dfx/local/canisters/{quote,fee}/*.wasm)
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { readFileSync } from "fs";
import { PocketIc, createIdentity } from "@dfinity/pic";
import { IDL } from "@icp-sdk/core/candid";
import type { Identity } from "@icp-sdk/core/agent";
import { createPic, wasmPath, CONTROLLER, sameRound } from "./__helpers__/setup";
import { serviceFromWasm } from "./__helpers__/candid";

type R<T> = { ok: T } | { err: Record<string, unknown> };
function ok<T>(r: R<T>): T {
  if ("err" in r)
    throw new Error(
      `Expected ok, got err: ${JSON.stringify(r.err, (_k, v) => (typeof v === "bigint" ? v.toString() : v))}`,
    );
  return r.ok;
}
const errKey = (r: R<unknown>) => ("err" in r ? Object.keys(r.err)[0] : "ok");
const tag = (v: object) => Object.keys(v)[0];

const CANISTERS = ["quote", "fee"] as const;
type Name = (typeof CANISTERS)[number];
const DAY_NS = 86_400_000_000_000n;
const BID = 120_000n; // $1,200
const CARD = 123_615n; // ceil((120000 + 30) / 0.971)
const REFERRAL = 3_600n; // 3% of $1,200
const MAX_BID = 100_000_000n; // $1,000,000 (backend/shared/Money.mo)

describe("quote: paying a contractor in the app", () => {
  let pic: PocketIc;
  const ids = {} as Record<Name, any>;
  const svcs = {} as Record<Name, IDL.ServiceClass>;

  const admin = createIdentity("qp-admin");
  const relay = createIdentity("qp-relay");
  const owner = createIdentity("qp-owner");
  const pro = createIdentity("qp-pro");
  const other = createIdentity("qp-other-pro");
  const stranger = createIdentity("qp-stranger");

  const as = (name: Name, who: Identity) => {
    const a = pic.createActor<any>((() => svcs[name]) as any, ids[name]);
    a.setIdentity(who);
    return a;
  };
  const nowNs = async () => BigInt(await pic.getTime()) * 1_000_000n;
  const account = (transfersActive = true) => ({
    accountId: "acct_123",
    transfersActive,
    payoutsEnabled: transfersActive,
    updatedAt: 0n,
  });
  let seq = 0n;
  const newEvents = async () => {
    const page = ok<any>(await as("quote", admin).getNotificationEvents(seq, 200n));
    if (page.events.length) seq = page.events[page.events.length - 1].seq;
    return page.events.map((e: any) => [e.kind, e.recipient[0]?.toText() ?? null]);
  };
  const referralFee = async (quoteId: string) =>
    ok<any[]>(await as("fee", admin).getAllReferralFees()).find((f) => f.quoteId === quoteId);

  /** A new request by `owner`, a bid by `who`, accepted. Returns the quote id. */
  async function acceptedQuote(who: Identity, amount = BID): Promise<string> {
    const req = ok<any>(
      await as("quote", owner).createQuoteRequest(
        "PROP-QP",
        { HVAC: null },
        "AC out",
        { High: null },
        [],
        [],
        [],
        [],
        [],
      ),
    );
    const q = ok<any>(await as("quote", who).submitQuote(req.id, amount, 3n, (await nowNs()) + 30n * DAY_NS));
    ok(await as("quote", owner).acceptQuote(q.id));
    return q.id;
  }

  beforeAll(async () => {
    pic = await createPic();
    for (const name of CANISTERS) {
      const { idlFactory, initArgs } = serviceFromWasm(wasmPath(name));
      svcs[name] = idlFactory({ IDL });
      const arg = new Uint8Array(
        IDL.encode(
          initArgs,
          initArgs.map(() => admin.getPrincipal()),
        ),
      );
      ids[name] = (
        await pic.setupCanister({ idlFactory: (() => svcs[name]) as any, wasm: wasmPath(name), arg })
      ).canisterId;
      const methods = new Map(svcs[name]._fields);
      if (methods.has("setBootstrapNonce")) await as(name, CONTROLLER).setBootstrapNonce("n");
      if (methods.has("initAdmins")) ok(await as(name, admin).initAdmins([admin.getPrincipal()], "n"));
      else ok(await as(name, admin).addAdmin(admin.getPrincipal(), "n"));
    }
    // Many calls from one identity: turn the per-minute limit off.
    for (const name of CANISTERS) ok(await as(name, admin).setUpdateRateLimit(0n));
    ok(await as("quote", admin).setFeeCanisterId(ids.fee));
    ok(await as("fee", admin).setQuoteCanisterId(ids.quote.toText()));
    // Free-plan contractors need a saved card before they bid.
    for (const c of [pro, other]) {
      ok(
        await as("fee", admin).relaySetReferralCard(c.getPrincipal(), {
          customerId: "cus_1",
          paymentMethodId: "pm_1",
          brand: "visa",
          last4: "4242",
          agreedAt: 0n,
          termsVersion: "2026-10-26",
        }),
      );
    }
    await newEvents();
  });

  afterAll(async () => {
    await pic?.tearDown();
  });

  it("QP.1 only admins add the relay, and only the relay moves payments", async () => {
    expect(errKey(await as("quote", stranger).addPaymentRelay(stranger.getPrincipal()))).toBe("NotAuthorized");
    expect(errKey(await as("quote", relay).relaySetPayoutAccount(pro.getPrincipal(), account()))).toBe("NotAuthorized");
    ok(await as("quote", admin).addPaymentRelay(relay.getPrincipal()));
    ok(await as("quote", admin).addPaymentRelay(stranger.getPrincipal()));
    ok(await as("quote", admin).removePaymentRelay(stranger.getPrincipal()));
    const q = await acceptedQuote(pro);
    for (const call of [
      () => as("quote", stranger).relaySetPayoutAccount(stranger.getPrincipal(), account()),
      () => as("quote", stranger).relayPrepareJobPayment(q, owner.getPrincipal()),
      () => as("quote", stranger).relayRecordJobPayment(q, owner.getPrincipal(), { Bank: null }, 0n, "cs_1"),
      () => as("quote", stranger).relayUpdateJobPayment(q, "cs_1", { Paid: null }, "pi_1"),
      () => as("fee", stranger).holdReferralFeeInApp(q),
      () => as("fee", stranger).settleReferralFeeInApp(q, "x"),
      () => as("fee", stranger).releaseReferralFeeInApp(q),
    ]) {
      expect(errKey(await call())).toBe("NotAuthorized");
    }
    expect(
      errKey(await as("quote", relay).relaySetPayoutAccount(pro.getPrincipal(), { ...account(), accountId: "" })),
    ).toBe("InvalidInput");
  });

  it("QP.2 only the homeowner pays an accepted quote, to a contractor who can receive it", async () => {
    const q = await acceptedQuote(pro);
    // No payout account yet.
    expect(errKey(await as("quote", relay).relayPrepareJobPayment(q, owner.getPrincipal()))).toBe("InvalidInput");
    ok(await as("quote", relay).relaySetPayoutAccount(pro.getPrincipal(), account(false)));
    expect(errKey(await as("quote", relay).relayPrepareJobPayment(q, owner.getPrincipal()))).toBe("InvalidInput");
    ok(await as("quote", relay).relaySetPayoutAccount(pro.getPrincipal(), account(true)));
    expect(errKey(await as("quote", relay).relayPrepareJobPayment(q, stranger.getPrincipal()))).toBe("NotAuthorized");
    expect(errKey(await as("quote", relay).relayPrepareJobPayment("no-such-quote", owner.getPrincipal()))).toBe(
      "NotFound",
    );
    // A bid that wasn't accepted.
    const req = ok<any>(
      await as("quote", owner).createQuoteRequest("PROP-QP", { HVAC: null }, "Duct", { Low: null }, [], [], [], [], []),
    );
    const open = ok<any>(await as("quote", pro).submitQuote(req.id, BID, 3n, (await nowNs()) + DAY_NS)).id;
    expect(errKey(await as("quote", relay).relayPrepareJobPayment(open, owner.getPrincipal()))).toBe("InvalidInput");
  });

  it("QP.3 terms: bid by bank, card price by card, and the free plan's 3% fee", async () => {
    expect(await as("quote", stranger).cardPriceFor(BID)).toBe(CARD);
    const q = await acceptedQuote(pro);
    const t = ok<any>(await as("quote", relay).relayPrepareJobPayment(q, owner.getPrincipal()));
    expect(t).toMatchObject({
      quoteId: q,
      accountId: "acct_123",
      bidCents: BID,
      cardCents: CARD,
      referralFeeCents: REFERRAL,
    });
    expect(t.contractor.toText()).toBe(pro.getPrincipal().toText());

    const bank = ok<any>(
      await as("quote", relay).relayRecordJobPayment(q, owner.getPrincipal(), { Bank: null }, REFERRAL, "cs_bank"),
    );
    expect(bank).toMatchObject({ amountCents: BID, platformFeeCents: REFERRAL, referralFeeCents: REFERRAL });
    expect(tag(bank.status)).toBe("Started");
    // Switching to card replaces the unpaid attempt.
    const card = ok<any>(
      await as("quote", relay).relayRecordJobPayment(q, owner.getPrincipal(), { Card: null }, REFERRAL, "cs_card"),
    );
    expect(card).toMatchObject({
      amountCents: CARD,
      platformFeeCents: REFERRAL + (CARD - BID),
      checkoutRef: "cs_card",
    });
    expect(
      errKey(await as("quote", relay).relayRecordJobPayment(q, owner.getPrincipal(), { Bank: null }, 0n, "")),
    ).toBe("InvalidInput");
  });

  it("QP.4 the referral fee is held while paying, and released when the payment fails", async () => {
    const q = await acceptedQuote(pro);
    ok(await as("quote", relay).relayPrepareJobPayment(q, owner.getPrincipal()));
    ok(await as("quote", relay).relayRecordJobPayment(q, owner.getPrincipal(), { Bank: null }, REFERRAL, "cs_4"));
    const fee = await referralFee(q);
    expect(fee).toBeDefined();
    // Past the 60-day fallback the fee is Due, but it is held.
    await pic.advanceTime(61 * 24 * 3600 * 1000);
    await pic.tick();
    ok(await as("quote", relay).relayPrepareJobPayment(q, owner.getPrincipal())); // renews the hold
    const due = ok<any[]>(await as("fee", admin).takeDueReferralFees());
    expect(due.map((d) => d.fee.quoteId)).not.toContain(q);

    await newEvents();
    const failed = ok<any>(await as("quote", relay).relayUpdateJobPayment(q, "cs_4", { Failed: null }, "pi_4"));
    expect(tag(failed.payment.status)).toBe("Failed");
    expect(await newEvents()).toEqual([["job_payment_failed", owner.getPrincipal().toText()]]);
    const afterRelease = ok<any[]>(await as("fee", admin).takeDueReferralFees());
    expect(afterRelease.map((d) => d.fee.quoteId)).toContain(q);
  });

  it("QP.5 a paid payment settles the referral fee and notifies both sides, once", async () => {
    const q = await acceptedQuote(pro);
    ok(await as("quote", relay).relayPrepareJobPayment(q, owner.getPrincipal()));
    ok(await as("quote", relay).relayRecordJobPayment(q, owner.getPrincipal(), { Bank: null }, REFERRAL, "cs_5"));
    await newEvents();
    const processing = ok<any>(await as("quote", relay).relayUpdateJobPayment(q, "cs_5", { Processing: null }, "pi_5"));
    expect(tag(processing.payment.status)).toBe("Processing");
    expect(await newEvents()).toEqual([["job_payment_processing", pro.getPrincipal().toText()]]);
    // A bank payment on its way blocks a second one.
    expect(errKey(await as("quote", relay).relayPrepareJobPayment(q, owner.getPrincipal()))).toBe("InvalidInput");

    const paid = ok<any>(await as("quote", relay).relayUpdateJobPayment(q, "cs_5", { Paid: null }, "pi_5"));
    expect(tag(paid.payment.status)).toBe("Paid");
    expect(paid.refundCents).toBe(0n);
    expect(await newEvents()).toEqual([
      ["job_payment_paid", pro.getPrincipal().toText()],
      ["job_payment_receipt", owner.getPrincipal().toText()],
    ]);
    const fee = await referralFee(q);
    expect(tag(fee.status)).toBe("Paid");
    expect(fee.paymentRef).toBe("inapp:pi_5");

    const again = ok<any>(await as("quote", relay).relayUpdateJobPayment(q, "cs_5", { Paid: null }, "pi_5"));
    expect(again.refundCents).toBe(0n);
    expect(await newEvents()).toEqual([]);
    expect(errKey(await as("quote", relay).relayPrepareJobPayment(q, owner.getPrincipal()))).toBe("InvalidInput");
    // An event for an older checkout of the same quote changes nothing.
    const stale = ok<any>(await as("quote", relay).relayUpdateJobPayment(q, "cs_old", { Failed: null }, "pi_x"));
    expect(tag(stale.payment.status)).toBe("Paid");
  });

  it("QP.6 a referral fee already settled another way is reported for refund", async () => {
    const q = await acceptedQuote(pro);
    ok(await as("quote", relay).relayPrepareJobPayment(q, owner.getPrincipal()));
    ok(await as("quote", relay).relayRecordJobPayment(q, owner.getPrincipal(), { Card: null }, REFERRAL, "cs_6"));
    const fee = await referralFee(q);
    ok(await as("fee", admin).waiveReferralFee(fee.id, "goodwill"));
    const paid = ok<any>(await as("quote", relay).relayUpdateJobPayment(q, "cs_6", { Paid: null }, "pi_6"));
    expect(paid.refundCents).toBe(REFERRAL);
  });

  it("QP.7 who sees payments and payout setup", async () => {
    const q = await acceptedQuote(pro);
    ok(await as("quote", relay).relayPrepareJobPayment(q, owner.getPrincipal()));
    ok(await as("quote", relay).relayRecordJobPayment(q, owner.getPrincipal(), { Bank: null }, REFERRAL, "cs_7"));
    for (const who of [owner, pro, relay, admin]) {
      expect(((await as("quote", who).getJobPayments([q, "nope"])) as any[]).map((p) => p.quoteId)).toEqual([q]);
    }
    expect(await as("quote", stranger).getJobPayments([q])).toEqual([]);
    expect(await as("quote", other).getJobPayments([q])).toEqual([]);

    expect(((await as("quote", pro).getMyPayoutAccount()) as any[])[0].accountId).toBe("acct_123");
    expect(((await as("quote", relay).relayGetPayoutAccount(pro.getPrincipal())) as any[])[0].accountId).toBe(
      "acct_123",
    );
    expect(await as("quote", stranger).relayGetPayoutAccount(pro.getPrincipal())).toEqual([]);
    expect(await as("quote", other).getMyPayoutAccount()).toEqual([]);
    const ready = (await as("quote", stranger).getPayoutReady([pro.getPrincipal(), other.getPrincipal()])) as any[];
    expect(ready.map(([p, r]) => [p.toText(), r])).toEqual([
      [pro.getPrincipal().toText(), true],
      [other.getPrincipal().toText(), false],
    ]);
  });

  it("QP.8 payments survive an upgrade, and an account deletion leaves the payment record until it has settled or failed", async () => {
    const q = await acceptedQuote(pro);
    ok(await as("quote", relay).relayPrepareJobPayment(q, owner.getPrincipal()));
    ok(await as("quote", relay).relayRecordJobPayment(q, owner.getPrincipal(), { Bank: null }, REFERRAL, "cs_8"));
    const before = await as("quote", owner).getJobPayments([q]);
    await pic.upgradeCanister({ canisterId: ids.quote, wasm: readFileSync(wasmPath("quote")) });
    expect(await as("quote", owner).getJobPayments([q])).toEqual(before);
    ok(await as("quote", pro).deleteMyData());
    expect(await as("quote", pro).getMyPayoutAccount()).toEqual([]);
    ok(await as("quote", owner).deleteMyData());
    expect(await as("quote", relay).getJobPayments([q])).toEqual(before);
    expect(await as("quote", owner).getJobPayments([q])).toEqual([]);
  });

  it("QP.15 SA-6: a payment that clears after the homeowner deletes their account still settles", async () => {
    // QP.8 deleted the contractor's payout account.
    ok(await as("quote", relay).relaySetPayoutAccount(pro.getPrincipal(), account()));
    const [clears, fails] = [await acceptedQuote(pro), await acceptedQuote(pro)];
    for (const q of [clears, fails]) {
      ok(await as("quote", relay).relayPrepareJobPayment(q, owner.getPrincipal()));
      ok(await as("quote", relay).relayRecordJobPayment(q, owner.getPrincipal(), { Bank: null }, REFERRAL, `cs_${q}`));
    }
    ok(await as("quote", relay).relayUpdateJobPayment(fails, `cs_${fails}`, { Failed: null }, ""));
    ok(await as("quote", owner).deleteMyData());

    const paid = ok<any>(await as("quote", relay).relayUpdateJobPayment(clears, `cs_${clears}`, { Paid: null }, "pi_late"));
    expect(tag(paid.payment.status)).toBe("Paid");
    expect(tag((await referralFee(clears)).status)).toBe("Paid");
    expect((await as("quote", pro).getJobPayments([clears])).map((p: any) => tag(p.status))).toEqual(["Paid"]);
    // Nothing is owed on a payment that had already failed, so it goes.
    expect(await as("quote", relay).getJobPayments([fails])).toEqual([]);
  });


  it("QP.9 a referral fee left unsettled by a fee-canister failure is settled on the retry", async () => {
    // QP.8 deleted the contractor's payout account.
    ok(await as("quote", relay).relaySetPayoutAccount(pro.getPrincipal(), account()));
    const q = await acceptedQuote(pro);
    ok(await as("quote", relay).relayPrepareJobPayment(q, owner.getPrincipal()));
    ok(await as("quote", relay).relayRecordJobPayment(q, owner.getPrincipal(), { Card: null }, REFERRAL, "cs_9"));
    await pic.stopCanister({ canisterId: ids.fee, sender: CONTROLLER.getPrincipal() });
    expect(errKey(await as("quote", relay).relayUpdateJobPayment(q, "cs_9", { Paid: null }, "pi_9"))).toBe(
      "Unavailable",
    );
    await pic.startCanister({ canisterId: ids.fee, sender: CONTROLLER.getPrincipal() });
    expect(tag((await referralFee(q)).status)).not.toBe("Paid");
    await newEvents();
    const retried = ok<any>(await as("quote", relay).relayUpdateJobPayment(q, "cs_9", { Paid: null }, "pi_9"));
    expect(retried.refundCents).toBe(0n);
    expect(retried.refundPayment).toBe(false);
    const fee = await referralFee(q);
    expect(tag(fee.status)).toBe("Paid");
    expect(fee.paymentRef).toBe("inapp:pi_9");
    // The retry doesn't notify anyone a second time.
    expect(await newEvents()).toEqual([]);

    // A refund owed because the fee was settled another way is reported again
    // on a retry (the Worker's refund is idempotent per payment).
    const q2 = await acceptedQuote(pro);
    ok(await as("quote", relay).relayPrepareJobPayment(q2, owner.getPrincipal()));
    ok(await as("quote", relay).relayRecordJobPayment(q2, owner.getPrincipal(), { Card: null }, REFERRAL, "cs_9b"));
    ok(await as("fee", admin).waiveReferralFee((await referralFee(q2)).id, "goodwill"));
    expect(ok<any>(await as("quote", relay).relayUpdateJobPayment(q2, "cs_9b", { Paid: null }, "pi_9b")).refundCents).toBe(
      REFERRAL,
    );
    expect(ok<any>(await as("quote", relay).relayUpdateJobPayment(q2, "cs_9b", { Paid: null }, "pi_9b")).refundCents).toBe(
      REFERRAL,
    );
  });

  it("QP.10 a payment through a replaced checkout is applied, or refunded when the job is already paid", async () => {
    const q = await acceptedQuote(pro);
    ok(await as("quote", relay).relayPrepareJobPayment(q, owner.getPrincipal()));
    ok(await as("quote", relay).relayRecordJobPayment(q, owner.getPrincipal(), { Bank: null }, REFERRAL, "cs_a"));
    ok(await as("quote", relay).relayPrepareJobPayment(q, owner.getPrincipal()));
    ok(await as("quote", relay).relayRecordJobPayment(q, owner.getPrincipal(), { Card: null }, REFERRAL, "cs_b"));

    // An unknown checkout, or a replaced one expiring, changes nothing.
    let u = ok<any>(await as("quote", relay).relayUpdateJobPayment(q, "cs_zz", { Paid: null }, "pi_zz"));
    expect(u).toMatchObject({ refundPayment: false, refundCents: 0n });
    expect(u.payment.checkoutRef).toBe("cs_b");
    u = ok<any>(await as("quote", relay).relayUpdateJobPayment(q, "cs_a", { Failed: null }, ""));
    expect(tag(u.payment.status)).toBe("Started");

    // The homeowner paid through the replaced bank checkout: that payment counts.
    u = ok<any>(await as("quote", relay).relayUpdateJobPayment(q, "cs_a", { Paid: null }, "pi_a"));
    expect(u.refundPayment).toBe(false);
    expect(tag(u.payment.status)).toBe("Paid");
    expect(u.payment).toMatchObject({ checkoutRef: "cs_a", paymentRef: "pi_a", amountCents: BID, platformFeeCents: REFERRAL });
    expect(tag(u.payment.method)).toBe("Bank");
    expect((await referralFee(q)).paymentRef).toBe("inapp:pi_a");

    // Then the newer card checkout was paid too: refund that one in full.
    u = ok<any>(await as("quote", relay).relayUpdateJobPayment(q, "cs_b", { Paid: null }, "pi_b"));
    expect(u.refundPayment).toBe(true);
    expect(u.payment.checkoutRef).toBe("cs_a");
    expect(((await as("quote", owner).getJobPayments([q])) as any[])[0].paymentRef).toBe("pi_a");
  });

  it("QP.11 a hold taken for a payment that can't go ahead is released", async () => {
    const q = await acceptedQuote(pro);
    await pic.advanceTime(61 * 24 * 3600 * 1000);
    await pic.tick();
    const { idlFactory } = serviceFromWasm(wasmPath("quote"));
    const [prep] = await sameRound(pic, idlFactory, ids.quote, [
      { as: relay, method: "relayPrepareJobPayment", args: [q, owner.getPrincipal()] },
      { as: relay, method: "relaySetPayoutAccount", args: [pro.getPrincipal(), account(false)] },
    ]);
    if ("err" in prep) {
      const due = ok<any[]>(await as("fee", admin).takeDueReferralFees());
      expect(due.map((d) => d.fee.quoteId)).toContain(q);
    }
    ok(await as("quote", relay).relaySetPayoutAccount(pro.getPrincipal(), account(true)));
  });

  it("QP.12 after a sale the seller stops reading and paying the home's quotes", async () => {
    const buyer = createIdentity("qp-buyer");
    const q = await acceptedQuote(pro);
    ok(await as("quote", relay).relayPrepareJobPayment(q, owner.getPrincipal()));
    ok(await as("quote", relay).relayRecordJobPayment(q, owner.getPrincipal(), { Bank: null }, REFERRAL, "cs_12"));
    const now = await nowNs();
    ok(await as("quote", pro).offerVisitTimes(q, [{ startsAt: now + 2n * DAY_NS, endsAt: now + 2n * DAY_NS + 3_600_000_000_000n }], ""));
    const reqId = ((await as("quote", owner).getJobPayments([q])) as any[])[0].requestId;
    expect((await as("quote", owner).getVisitBookings([q])).length).toBe(1);

    expect(errKey(await as("quote", stranger).propertyTransferred("PROP-QP", owner.getPrincipal(), buyer.getPrincipal()))).toBe(
      "NotAuthorized",
    );
    ok(await as("quote", admin).propertyTransferred("PROP-QP", owner.getPrincipal(), buyer.getPrincipal()));

    expect(await as("quote", owner).getVisitBookings([q])).toEqual([]);
    expect(await as("quote", owner).getJobPayments([q])).toEqual([]);
    expect(await as("quote", owner).getAgentActivity([q])).toEqual([]);
    expect(((await as("quote", owner).getMyQuoteRequests()) as any[]).map((r) => r.id)).not.toContain(reqId);
    expect(ok<any[]>(await as("quote", owner).getQuotesForRequest(reqId)).map((x) => x.id)).not.toContain(q);
    expect(ok<any>(await as("quote", owner).getQuoteRequest(reqId)).propertyId).toBe("");
    expect(errKey(await as("quote", relay).relayPrepareJobPayment(q, owner.getPrincipal()))).toBe("NotAuthorized");
    // The contractor keeps their view.
    expect((await as("quote", pro).getVisitBookings([q])).length).toBe(1);

    // Buying the home back restores it.
    ok(await as("quote", admin).propertyTransferred("PROP-QP", buyer.getPrincipal(), owner.getPrincipal()));
    expect((await as("quote", owner).getVisitBookings([q])).length).toBe(1);
    expect((await as("quote", owner).getJobPayments([q])).length).toBe(1);
  });

  it("QP.13 a bid above the maximum is refused", async () => {
    const req = ok<any>(
      await as("quote", owner).createQuoteRequest("PROP-QP", { HVAC: null }, "Big", { Low: null }, [], [], [], [], []),
    );
    const until = (await nowNs()) + 30n * DAY_NS;
    expect(errKey(await as("quote", other).submitQuote(req.id, MAX_BID + 1n, 3n, until))).toBe("InvalidInput");
    ok(await as("quote", other).submitQuote(req.id, MAX_BID, 3n, until));
  });

  it("QP.14 a fee bigger than the bid can't be paid in the app, and its hold is released", async () => {
    ok(await as("quote", relay).relaySetPayoutAccount(pro.getPrincipal(), account(true)));
    // $19.99: the $20 minimum referral fee is more than the job.
    const small = await acceptedQuote(pro, 1_999n);
    // $20.00: the fee equals the bid, which Stripe accepts.
    const even = await acceptedQuote(pro, 2_000n);
    // 60 days after acceptance both fees are Due for the saved-card charge.
    await pic.advanceTime(61 * 24 * 3600 * 1000);
    await pic.tick();
    ok(await as("fee", admin).takeDueReferralFees());

    expect(errKey(await as("quote", relay).relayPrepareJobPayment(small, owner.getPrincipal()))).toBe("InvalidInput");
    expect(
      errKey(await as("quote", relay).relayRecordJobPayment(small, owner.getPrincipal(), { Bank: null }, 2_000n, "cs_small")),
    ).toBe("InvalidInput");
    const terms = ok<any>(await as("quote", relay).relayPrepareJobPayment(even, owner.getPrincipal()));
    expect(terms.referralFeeCents).toBe(2_000n);

    // The refused payment released its hold, so its fee is charged as usual;
    // the one being paid in the app stays held.
    const due = ok<any[]>(await as("fee", admin).takeDueReferralFees()).map((d) => d.fee.quoteId);
    expect(due).toContain(small);
    expect(due).not.toContain(even);
  });

  it("QP.16 a bid whose referral fee record fails is refused, not stored without a fee", async () => {
    const mkReq = async () =>
      ok<any>(
        await as("quote", owner).createQuoteRequest("PROP-QP", { HVAC: null }, "AC out", { High: null }, [], [], [], [], []),
      );
    const until = (await nowNs()) + 30n * DAY_NS;
    const first = ok<any>(await as("quote", other).submitQuote((await mkReq()).id, BID, 3n, until));
    const next = `QUOTE_${Number(first.id.split("_")[1]) + 1}`;
    const req = await mkReq();
    // The fee canister already holds a record for the id the next bid gets,
    // so it refuses that bid's record (#AlreadyExists).
    ok(
      await as("fee", admin).recordReferralBid({
        quoteId: next,
        requestId: "REQ_X",
        contractor: pro.getPrincipal(),
        homeowner: owner.getPrincipal(),
        propertyId: "PROP-X",
        serviceType: "HVAC",
        bidCents: BID,
        bidAt: 0n,
      }),
    );
    expect(errKey(await as("quote", pro).submitQuote(req.id, BID, 3n, until))).toBe("Unavailable");
    expect(ok<any[]>(await as("quote", owner).getQuotesForRequest(req.id))).toEqual([]);
    // Once the fee canister answers, the same bid goes through with its fee.
    const q = ok<any>(await as("quote", pro).submitQuote(req.id, BID, 3n, until));
    ok(await as("quote", owner).acceptQuote(q.id));
    expect(tag((await referralFee(q.id)).status)).toBe("Pending");
  });
});
