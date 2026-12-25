/**
 * Free trials and other free plans, on a real payment canister.
 *
 * The 90-day pilot trial is a Stripe subscription that starts in `trialing`
 * with no card. The voice Worker records it with stripeActivateTrial; the
 * canister remembers the plan is free so that:
 *
 *  - Settings can say "Free trial ends …" instead of "Renews …"
 *    (getMyFreePlan), and admin grants and handoff years say "Free until …";
 *  - the revenue estimate (getSubscriptionStats) counts only plans someone
 *    paid for, and never counts a plan that has run out;
 *  - a trial that turns into a paid subscription (Stripe's first invoice)
 *    counts as paid, and a trial that ends with no card drops to Free on
 *    Stripe's cancellation event.
 *
 * Its own canister, so the counts in getSubscriptionStats are exact.
 *
 * Run: cd tests/upgrade && npx vitest run trial.canister.test.ts
 * (needs .dfx/local/canisters/payment/payment.wasm)
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { PocketIc, createIdentity } from "@dfinity/pic";
import type { Identity } from "@icp-sdk/core/agent";
import { createPic, wasmPath } from "./__helpers__/setup";
import { idlFactory as paymentIdl } from "../../packages/shared/src/declarations/payment";

type R<T> = { ok: T } | { err: Record<string, unknown> };
function ok<T>(r: R<T>): T {
  if ("err" in r) throw new Error(`Expected ok, got err: ${JSON.stringify(r.err)}`);
  return r.ok;
}
const errOf = (r: R<unknown>) => ("err" in r ? Object.keys(r.err)[0] : "ok");
const kindOf = (r: [] | [Record<string, null>]) => (r.length ? Object.keys(r[0])[0] : null);
const tierOf = (t: Record<string, null>) => Object.keys(t)[0];

const DAY_MS = 24 * 60 * 60 * 1000;
const DAY_NS = BigInt(DAY_MS) * 1_000_000n;

describe("payment: free trials and free plans", () => {
  let pic: PocketIc;
  let pay: any;
  let n = 0;

  const admin = createIdentity("trial-admin");
  const relay = createIdentity("trial-relay");

  const as = (who: Identity) => {
    pay.setIdentity(who);
    return pay;
  };
  const user = () => createIdentity(`trial-user-${++n}`);
  const nowNs = async () => BigInt(await pic.getTime()) * 1_000_000n;
  const stats = async () => {
    const s = await pay.getSubscriptionStats();
    return {
      activePaid: Number(s.activePaid),
      trialing: Number(s.trialing),
      granted: Number(s.granted),
      mrr: Number(s.estimatedMrrUsd),
    };
  };

  beforeAll(async () => {
    pic = await createPic();
    const f = await pic.setupCanister({ idlFactory: paymentIdl as any, wasm: wasmPath("payment") });
    pay = f.actor;
    await pay.setBootstrapNonce("n");
    ok(await as(admin).initAdmins([admin.getPrincipal()], "n"));
    ok(await as(admin).addStripeRelay(relay.getPrincipal()));
  });

  afterAll(async () => {
    await pic?.tearDown();
  });

  it("only an admin or the Stripe relay records a trial, for a paid tier within range", async () => {
    const u = user();
    const end = (await nowNs()) + 90n * DAY_NS;
    expect(errOf(await as(u).stripeActivateTrial(u.getPrincipal(), { Pro: null }, end, "sub:sub_x1:1"))).toBe(
      "NotAuthorized",
    );
    expect(errOf(await as(relay).stripeActivateTrial(u.getPrincipal(), { Free: null }, end, "sub:sub_x1:1"))).toBe(
      "InvalidInput",
    );
    expect(
      errOf(await as(relay).stripeActivateTrial(u.getPrincipal(), { Pro: null }, (await nowNs()) - 1n, "sub:sub_x1:1")),
    ).toBe("InvalidInput");
    expect(errOf(await as(relay).stripeActivateTrial(u.getPrincipal(), { Pro: null }, end, ""))).toBe("InvalidInput");
    expect(kindOf(await as(u).getMyFreePlan())).toBeNull();
  });

  it("a trial gives the plan until the trial ends, shows as a trial, and isn't counted as paying", async () => {
    const before = await stats();
    const u = user();
    const end = (await nowNs()) + 90n * DAY_NS;
    const sub = ok<any>(
      await as(relay).stripeActivateTrial(u.getPrincipal(), { Pro: null }, end, `sub:sub_t${n}:${end}`),
    );
    expect(sub.expiresAt).toBe(end);
    expect(tierOf(await pay.getTierForPrincipal(u.getPrincipal()))).toBe("Pro");
    expect(kindOf(await as(u).getMyFreePlan())).toBe("Trial");

    const after = await stats();
    expect(after.trialing).toBe(before.trialing + 1);
    expect(after.activePaid).toBe(before.activePaid);
    expect(after.mrr).toBe(before.mrr);
  });

  it("a replayed trial reference changes nothing", async () => {
    const u = user();
    const end = (await nowNs()) + 90n * DAY_NS;
    const ref = `sub:sub_r${n}:${end}`;
    ok(await as(relay).stripeActivateTrial(u.getPrincipal(), { ContractorPro: null }, end, ref));
    const before = await stats();
    ok(await as(relay).stripeActivateTrial(u.getPrincipal(), { ContractorPro: null }, end, ref));
    expect(await stats()).toEqual(before);
  });

  it("the first paid invoice turns a trial into a paid plan", async () => {
    const before = await stats();
    const u = user();
    const t0 = await nowNs();
    const trialEnd = t0 + 90n * DAY_NS;
    ok(
      await as(relay).stripeActivateTrial(
        u.getPrincipal(),
        { ContractorPro: null },
        trialEnd,
        `sub:sub_p${n}:${trialEnd}`,
      ),
    );
    const paidEnd = trialEnd + 30n * DAY_NS;
    ok(
      await as(relay).stripeActivateSubscription(
        u.getPrincipal(),
        { ContractorPro: null },
        paidEnd,
        `sub:sub_p${n}:${paidEnd}`,
      ),
    );
    expect(kindOf(await as(u).getMyFreePlan())).toBeNull();

    const after = await stats();
    expect(after.trialing).toBe(before.trialing);
    expect(after.activePaid).toBe(before.activePaid + 1);
    expect(after.mrr).toBe(before.mrr + 40);
  });

  it("a trial that ends with no card drops to Free on Stripe's cancellation", async () => {
    const u = user();
    const end = (await nowNs()) + 90n * DAY_NS;
    ok(await as(relay).stripeActivateTrial(u.getPrincipal(), { Pro: null }, end, `sub:sub_c${n}:${end}`));
    const before = await stats();
    expect(ok(await as(relay).stripeDowngrade(u.getPrincipal(), `sub_c${n}`))).toBe(true);
    expect(tierOf(await pay.getTierForPrincipal(u.getPrincipal()))).toBe("Free");
    expect(kindOf(await as(u).getMyFreePlan())).toBeNull();
    expect((await stats()).trialing).toBe(before.trialing - 1);
  });

  it("admin grants and handoff years show as free and aren't counted as paying", async () => {
    const before = await stats();
    const g = user();
    const h = user();
    ok(await as(admin).grantSubscription(g.getPrincipal(), { Pro: null }));
    ok(await as(admin).grantHandoffYear(h.getPrincipal(), `prop-${n}`));
    expect(kindOf(await as(g).getMyFreePlan())).toBe("Grant");
    expect(kindOf(await as(h).getMyFreePlan())).toBe("Handoff");

    const after = await stats();
    expect(after.granted).toBe(before.granted + 2);
    expect(after.activePaid).toBe(before.activePaid);
    expect(after.mrr).toBe(before.mrr);

    // A later admin downgrade to Free is not a free paid plan any more.
    ok(await as(admin).grantSubscription(g.getPrincipal(), { Free: null }));
    expect(kindOf(await as(g).getMyFreePlan())).toBeNull();
  });

  it("a gift redeemed during a trial makes the plan paid", async () => {
    const u = user();
    const end = (await nowNs()) + 90n * DAY_NS;
    ok(await as(relay).stripeActivateTrial(u.getPrincipal(), { Pro: null }, end, `sub:sub_g${n}:${end}`));
    const token = `cs_test_trialgift${n}abc`;
    ok(
      await as(relay).stripeRecordGift(
        token,
        { Pro: null },
        { Yearly: null },
        {
          recipientEmail: "kim@example.com",
          recipientName: "Kim",
          senderName: "Lee",
          giftMessage: "",
          deliveryDate: "",
        },
      ),
    );
    ok(await as(u).redeemGift(token));
    expect(kindOf(await as(u).getMyFreePlan())).toBeNull();
  });

  it("plans that have run out count for nothing, and a lapsed trial isn't shown as one", async () => {
    const u = user();
    const end = (await nowNs()) + 2n * DAY_NS;
    ok(await as(relay).stripeActivateTrial(u.getPrincipal(), { Pro: null }, end, `sub:sub_l${n}:${end}`));
    const paid = user();
    const paidEnd = (await nowNs()) + 3n * DAY_NS;
    ok(
      await as(relay).stripeActivateSubscription(
        paid.getPrincipal(),
        { Pro: null },
        paidEnd,
        `sub:sub_l2${n}:${paidEnd}`,
      ),
    );

    await pic.advanceTime(460 * DAY_MS); // past every plan in this file (the gift runs 90 + 365 days)
    await pic.tick();
    expect(kindOf(await as(u).getMyFreePlan())).toBeNull();
    expect(await stats()).toEqual({ activePaid: 0, trialing: 0, granted: 0, mrr: 0 });
  });
});
