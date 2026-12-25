/**
 * Payment canister — upgrade persistence tests
 *
 * Verifies that subscriptions and aggregate stats survive canister upgrades.
 *
 * Run (from WSL):
 *   cd tests/upgrade && POCKET_IC_BIN=~/.local/bin/pocket-ic npm test
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { PocketIc, createIdentity } from "@dfinity/pic";
import { createPic, wasmPath, paymentIdlFactory } from "./__helpers__/setup";

const WASM = wasmPath("payment");

interface Subscription {
  owner: object;
  tier: Record<string, null>;
  expiresAt: bigint;
  createdAt: bigint;
}

interface PaymentActor {
  setBootstrapNonce:    (nonce: string) => Promise<void>;
  initAdmins:           (admins: object[], nonce: string) => Promise<{ ok: null } | { err: object }>;
  grantSubscription:    (p: object, tier: object) => Promise<{ ok: Subscription } | { err: object }>;
  stripeActivateSubscription: (p: object, tier: object, expiresAt: bigint, ref: string) => Promise<{ ok: Subscription } | { err: object }>;
  getMyFreePlan:        () => Promise<[] | [Record<string, null>]>;
  getMySubscription:    () => Promise<{ ok: Subscription } | { err: object }>;
  getSubscriptionStats: () => Promise<{
    total: bigint; free: bigint; pro: bigint; contractorFree: bigint;
    contractorPro: bigint; activePaid: bigint; estimatedMrrUsd: bigint;
  }>;
}

function ok<T>(result: { ok: T } | { err: object }): T {
  if ("err" in result) throw new Error(`Expected ok, got err: ${JSON.stringify(result.err)}`);
  return result.ok;
}

describe("payment canister — upgrade persistence", () => {
  let pic: PocketIc;
  let actor: PaymentActor;
  let canisterId: import("@icp-sdk/core/principal").Principal;
  let bobPrincipal: import("@icp-sdk/core/principal").Principal;

  beforeAll(async () => {
    pic = await createPic();

    const bob = createIdentity("bob");
    const fixture = await pic.setupCanister<PaymentActor>({
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      idlFactory: paymentIdlFactory as any,
      wasm: WASM,
      sender: bob.getPrincipal(),
    });
    canisterId = fixture.canisterId;
    actor = fixture.actor;
    actor.setIdentity(bob);
    // Paid tiers come from Stripe now; an admin grant is the test path.
    await actor.setBootstrapNonce("test-nonce");
    ok(await actor.initAdmins([bob.getPrincipal()], "test-nonce"));
    bobPrincipal = bob.getPrincipal();
  });

  afterAll(async () => {
    await pic?.tearDown();
  });

  // ── 1. Subscription tier survives upgrade ───────────────────────────────────

  it("Pro subscription survives upgrade", async () => {
    ok(await actor.grantSubscription(bobPrincipal, { Pro: null }));
    const before = ok(await actor.getMySubscription());
    expect(Object.keys(before.tier)[0]).toBe("Pro");

    await pic.upgradeCanister({ canisterId, wasm: WASM });

    const after = ok(await actor.getMySubscription());
    expect(Object.keys(after.tier)[0]).toBe("Pro");
    expect(after.expiresAt).toBe(before.expiresAt);
    expect(after.createdAt).toBe(before.createdAt);
  });

  // ── 2. Aggregate stats survive upgrade ──────────────────────────────────────

  it("subscription stats are preserved across upgrade", async () => {
    const before = await actor.getSubscriptionStats();

    await pic.upgradeCanister({ canisterId, wasm: WASM });

    const after = await actor.getSubscriptionStats();
    expect(after.total).toBe(before.total);
    expect(after.pro).toBe(before.pro);
    expect(after.activePaid).toBe(before.activePaid);
    expect(after.estimatedMrrUsd).toBe(before.estimatedMrrUsd);
  });

  // ── 3. Tier upgrade then canister upgrade ───────────────────────────────────

  it("ContractorPro subscription created after Pro, then canister upgrade preserves ContractorPro", async () => {
    // Overwrite Pro with ContractorPro
    ok(await actor.grantSubscription(bobPrincipal, { ContractorPro: null }));

    await pic.upgradeCanister({ canisterId, wasm: WASM });

    const sub = ok(await actor.getMySubscription());
    expect(Object.keys(sub.tier)[0]).toBe("ContractorPro");
  });

  // ── 4. Estimated MRR calculation survives ───────────────────────────────────

  it("estimatedMrrUsd is non-zero after paid subscription and survives upgrade", async () => {
    // An admin grant is free and doesn't count; a Stripe-paid plan does.
    const end = BigInt(await pic.getTime()) * 1_000_000n + 31n * 86_400_000_000_000n;   // past the grant above
    ok(await actor.stripeActivateSubscription(bobPrincipal, { ContractorPro: null }, end, `sub:sub_mrr:${end}`));
    const statsBefore = await actor.getSubscriptionStats();
    expect(Number(statsBefore.estimatedMrrUsd)).toBeGreaterThan(0);

    await pic.upgradeCanister({ canisterId, wasm: WASM });

    const statsAfter = await actor.getSubscriptionStats();
    expect(statsAfter.estimatedMrrUsd).toBe(statsBefore.estimatedMrrUsd);
  });

  // ── 5. Which plans are free survives upgrade ────────────────────────────────

  it("a granted plan is still shown as free after an upgrade", async () => {
    ok(await actor.grantSubscription(bobPrincipal, { Pro: null }));
    expect(await actor.getMyFreePlan()).toEqual([{ Grant: null }]);
    await pic.upgradeCanister({ canisterId, wasm: WASM });
    expect(await actor.getMyFreePlan()).toEqual([{ Grant: null }]);
  });
});
