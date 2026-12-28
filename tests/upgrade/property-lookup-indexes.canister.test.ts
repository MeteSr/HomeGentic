/**
 * Two property reads that used to read every record in the canister now read
 * an index (2026-12-28, "speed up the app under heavy use"):
 *
 *  PLI.1 getMyManagedProperties lists the caller's homes and roles, in home-id
 *        order, and follows invites, role changes, removals and resignations
 *  PLI.2 a sale drops the previous household's managers from the list
 *  PLI.3 getOwnershipHistory lists only that home's sales, oldest first
 *  PLI.4 both survive an upgrade (the indexes are rebuilt from stored state)
 *  PLI.5 deleting a manager's account takes them off every home's list
 *
 * Run: cd tests/upgrade && npx vitest run property-lookup-indexes.canister.test.ts
 * (needs .dfx/local/canisters/{property,payment}/*.wasm)
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { PocketIc, createIdentity } from "@dfinity/pic";
import type { Identity } from "@icp-sdk/core/agent";
import { IDL } from "@icp-sdk/core/candid";
import { readFileSync } from "fs";
import { createPic, wasmPath, CONTROLLER } from "./__helpers__/setup";
import { serviceFromWasm } from "./__helpers__/candid";

const CANISTERS = ["property", "payment"] as const;
type Name = (typeof CANISTERS)[number];

function ok<T>(r: any): T {
  if (r && "err" in r)
    throw new Error(`expected ok, got ${JSON.stringify(r.err, (_, v) => (typeof v === "bigint" ? `${v}` : v))}`);
  return r.ok as T;
}

describe("property lookups by index", () => {
  let pic: PocketIc;
  const ids = {} as Record<Name, any>;
  const svcs = {} as Record<Name, IDL.ServiceClass>;
  const args = {} as Record<Name, Uint8Array>;
  let homeA = "";
  let homeB = "";
  let homeC = "";

  const admin = createIdentity("pli-admin");
  const owner = createIdentity("pli-owner");
  const manager = createIdentity("pli-manager");
  const buyer = createIdentity("pli-buyer");

  const as = (name: Name, who: Identity) => {
    const a = pic.createActor<any>((() => svcs[name]) as any, ids[name]);
    a.setIdentity(who);
    return a;
  };
  const property = (who: Identity) => as("property", who);
  const register = async (who: Identity, address: string) =>
    ok<any>(
      await property(who).registerProperty({
        address,
        city: "Orlando",
        state: "FL",
        zipCode: "32801",
        propertyType: { SingleFamily: null },
        yearBuilt: 2001n,
        squareFeet: 1500n,
        tier: { Free: null },
      }),
    ).id as string;
  const invite = async (home: string, role: object, who: Identity) => {
    const { token } = ok<any>(await property(owner).inviteManager(home, role, "Helper", []));
    ok(await property(who).claimManagerRole(token));
  };
  const managed = async (who: Identity) =>
    (await property(who).getMyManagedProperties()).map((m: any) => [m.property.id, Object.keys(m.role)[0]]);
  const sell = async (home: string, from: Identity, to: Identity) => {
    const { token } = ok<any>(await property(from).initiateTransfer(home));
    ok(await property(to).claimTransfer(token));
  };
  const history = async (home: string, who: Identity) =>
    (await property(who).getOwnershipHistory(home)).map((r: any) => [r.from.toText(), r.to.toText()]);
  const upgradeProperty = () =>
    pic.upgradeCanister({ canisterId: ids.property, wasm: readFileSync(wasmPath("property")), arg: args.property });

  beforeAll(async () => {
    pic = await createPic();
    for (const name of CANISTERS) {
      const { idlFactory, initArgs } = serviceFromWasm(wasmPath(name));
      svcs[name] = idlFactory({ IDL });
      args[name] = new Uint8Array(
        IDL.encode(
          initArgs,
          initArgs.map(() => admin.getPrincipal()),
        ),
      );
      ids[name] = (
        await pic.setupCanister({ idlFactory: (() => svcs[name]) as any, wasm: wasmPath(name), arg: args[name] })
      ).canisterId;
      const methods = new Map(svcs[name]._fields);
      if (methods.has("setBootstrapNonce")) await as(name, CONTROLLER).setBootstrapNonce("n");
      if (methods.has("initAdmins")) ok(await as(name, admin).initAdmins([admin.getPrincipal()], "n"));
      else ok(await as(name, admin).addAdmin(admin.getPrincipal(), "n"));
    }
    ok(await property(admin).setPaymentCanisterId(ids.payment));
    // Three homes need Pro (Free has one).
    ok(await as("payment", admin).adminActivateStripeSubscription(owner.getPrincipal(), { Pro: null }, 12n));
    homeA = await register(owner, "1 Index Way");
    homeB = await register(owner, "2 Index Way");
    homeC = await register(owner, "3 Index Way");
  }, 180_000);

  afterAll(async () => {
    await pic?.tearDown();
  });

  it("PLI.1 lists the caller's managed homes and follows every change", async () => {
    expect(await managed(manager)).toEqual([]);
    await invite(homeA, { Manager: null }, manager);
    await invite(homeB, { Viewer: null }, manager);
    await invite(homeC, { CoOwner: null }, manager);
    const sorted = [homeA, homeB, homeC].sort();
    const roleOf: Record<string, string> = { [homeA]: "Manager", [homeB]: "Viewer", [homeC]: "CoOwner" };
    expect(await managed(manager)).toEqual(sorted.map((h) => [h, roleOf[h]]));

    ok(await property(owner).updateManagerRole(homeB, manager.getPrincipal(), { Manager: null }, []));
    expect((await managed(manager)).find(([h]: string[]) => h === homeB)?.[1]).toBe("Manager");

    ok(await property(owner).removeManager(homeB, manager.getPrincipal()));
    ok(await property(manager).resignAsManager(homeC));
    expect(await managed(manager)).toEqual([[homeA, "Manager"]]);
    // The owner manages none of their own homes.
    expect(await managed(owner)).toEqual([]);
  });

  it("PLI.2 a sale drops the previous household's managers", async () => {
    await sell(homeA, owner, buyer);
    expect(await managed(manager)).toEqual([]);
  });

  it("PLI.3 ownership history lists only that home's sales, oldest first", async () => {
    await sell(homeB, owner, buyer);
    await sell(homeA, buyer, owner);
    const o = owner.getPrincipal().toText();
    const b = buyer.getPrincipal().toText();
    expect(await history(homeA, owner)).toEqual([
      [o, b],
      [b, o],
    ]);
    expect(await history(homeB, buyer)).toEqual([[o, b]]);
    expect(await history(homeC, owner)).toEqual([]);
  });

  it("PLI.4 both lookups survive an upgrade", async () => {
    await invite(homeC, { Viewer: null }, manager);
    await upgradeProperty();
    expect(await managed(manager)).toEqual([[homeC, "Viewer"]]);
    expect(await history(homeA, owner)).toHaveLength(2);
    // And keep up with writes after it.
    await sell(homeA, owner, buyer);
    expect(await history(homeA, buyer)).toHaveLength(3);
  });

  it("PLI.5 deleting a manager's account takes them off every list", async () => {
    ok(await property(manager).deleteMyData());
    expect(await managed(manager)).toEqual([]);
    // The owner's home lost its viewer too.
    expect(ok(await property(owner).getPropertyManagers(homeC))).toEqual([]);
  });
});
