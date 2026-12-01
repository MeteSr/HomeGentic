/**
 * Security audit 2026-11-30 (/mnt/project-files/audits/security-2026-11-30.md),
 * the parts that need several canisters wired as deploy.sh wires them.
 * (The quote-only cases are in quote-payments.canister.test.ts QP.9-QP.12,
 * the agent-key cases in contractor-agents.canister.test.ts CA.14-CA.15.)
 *
 *  S6.1 a sale reaches the quote canister: the seller stops reading the sold
 *       home's quote requests and quotes, and the kept home's stay readable
 *  S6.2 property calls quote only on a sale, and quote.propertyTransferred
 *       answers only the property canister and admins
 *
 * Run: cd tests/upgrade && npx vitest run security-2026-11-30.canister.test.ts
 * (needs .dfx/local/canisters/{property,quote,payment}/*.wasm)
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { PocketIc, createIdentity } from "@dfinity/pic";
import { IDL } from "@icp-sdk/core/candid";
import type { Identity } from "@icp-sdk/core/agent";
import { createPic, wasmPath, CONTROLLER } from "./__helpers__/setup";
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

const CANISTERS = ["property", "quote", "payment"] as const;
type Name = (typeof CANISTERS)[number];

describe("security audit 2026-11-30", () => {
  let pic: PocketIc;
  const ids = {} as Record<Name, any>;
  const svcs = {} as Record<Name, IDL.ServiceClass>;

  const admin = createIdentity("s30-admin");
  const seller = createIdentity("s30-seller");
  const buyer = createIdentity("s30-buyer");
  const nosy = createIdentity("s30-nosy");

  const as = (name: Name, who: Identity) => {
    const a = pic.createActor<any>((() => svcs[name]) as any, ids[name]);
    a.setIdentity(who);
    return a;
  };

  const register = async (who: Identity, address: string) =>
    ok<any>(
      await as("property", who).registerProperty({
        address,
        city: "Orlando",
        state: "FL",
        zipCode: "32801",
        propertyType: { SingleFamily: null },
        yearBuilt: 1999n,
        squareFeet: 1400n,
        tier: { Pro: null },
      }),
    ).id as string;
  const request = async (who: Identity, propertyId: string) =>
    ok<any>(
      await as("quote", who).createQuoteRequest(
        propertyId,
        { HVAC: null },
        "AC out",
        { High: null },
        [],
        [],
        [],
        [],
        [],
      ),
    ).id as string;
  const myRequests = async (who: Identity) =>
    ((await as("quote", who).getMyQuoteRequests()) as any[]).map((r) => r.id).sort();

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
    ok(await as("property", admin).setPaymentCanisterId(ids.payment));
    ok(await as("property", admin).setQuoteCanisterId(ids.quote));
    ok(await as("quote", admin).setPropertyCanisterId(ids.property));
    ok(await as("quote", admin).setPaymentCanisterId(ids.payment));
    for (const who of [seller, buyer])
      ok(await as("payment", admin).adminActivateStripeSubscription(who.getPrincipal(), { Pro: null }, 12n));
  }, 180_000);

  afterAll(async () => {
    await pic?.tearDown();
  });

  it("S6.1 after a sale the seller stops reading the sold home's quote requests", async () => {
    const sold = await register(seller, "8 Sold St");
    const kept = await register(seller, "9 Kept St");
    const soldReq = await request(seller, sold);
    const keptReq = await request(seller, kept);
    expect(await myRequests(seller)).toEqual([soldReq, keptReq].sort());

    const { token } = ok<any>(await as("property", seller).initiateTransfer(sold));
    ok(await as("property", buyer).claimTransfer(token));

    expect(await myRequests(seller)).toEqual([keptReq]);
    expect(ok<any>(await as("quote", seller).getQuoteRequest(soldReq)).propertyId).toBe("");
    expect(ok<any>(await as("quote", seller).getQuoteRequest(keptReq)).propertyId).toBe(kept);
  });

  it("S6.2 quote.propertyTransferred answers only the property canister and admins", async () => {
    for (const who of [seller, buyer, nosy]) {
      expect(
        errKey(await as("quote", who).propertyTransferred("P-1", seller.getPrincipal(), nosy.getPrincipal())),
      ).toBe("NotAuthorized");
    }
    expect(errKey(await as("property", nosy).setQuoteCanisterId(ids.quote))).toBe("NotAuthorized");
  });
});
