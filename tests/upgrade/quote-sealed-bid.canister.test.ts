/**
 * Sealed bids end to end, with real vetKD: contractors encrypt their amounts
 * to the request with the frontend's own IBE helpers (services/sealedBid.ts),
 * the quote canister stores the ciphertexts, and after the window closes the
 * homeowner derives the request's key through revealBidsEncrypted and opens
 * them in the browser. quote, payment, property and contractor are wired as
 * deploy.sh wires them; the instance has an II subnet so the threshold keys
 * (test_key_1, the canister's default) exist.
 *
 * Run: cd tests/upgrade && npx vitest run quote-sealed-bid.canister.test.ts
 * (needs .dfx/local/canisters/{quote,payment,property,contractor}/*.wasm)
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { PocketIc, createIdentity, SubnetStateType } from "@dfinity/pic";
import { IDL } from "@icp-sdk/core/candid";
import type { Identity } from "@icp-sdk/core/agent";
import { TransportSecretKey } from "@icp-sdk/vetkeys";
import { createPic, wasmPath, CONTROLLER } from "./__helpers__/setup";
import { serviceFromWasm } from "./__helpers__/candid";
import { ibeEncryptAmount, ibeDecryptBids, sealedBidIdentity } from "../../frontend/src/services/sealedBid";

type R<T> = { ok: T } | { err: Record<string, unknown> };
function ok<T>(r: R<T>): T {
  if ("err" in r) throw new Error(`Expected ok, got err: ${JSON.stringify(r.err, (_k, v) => typeof v === "bigint" ? v.toString() : v)}`);
  return r.ok;
}
const errKey = (r: R<unknown>) => ("err" in r ? Object.keys(r.err)[0] : "ok");
const errText = (r: R<unknown>) => ("err" in r ? JSON.stringify(r.err) : "ok");

const CANISTERS = ["quote", "payment", "property", "contractor", "market"] as const;
type Name = typeof CANISTERS[number];
const HOUR_MS = 60 * 60 * 1000;
/** Sealed windows must be at least an hour (CD-3); tests open two-hour ones. */
const WINDOW_MS = 2 * HOUR_MS;

describe("quote: sealed bids with real vetKD", () => {
  let pic: PocketIc;
  const ids = {} as Record<Name, any>;
  const svcs = {} as Record<Name, IDL.ServiceClass>;
  let propertyId = "";
  let pubKey = new Uint8Array();

  const admin    = createIdentity("sb-admin");
  const owner    = createIdentity("sb-owner");
  const stranger = createIdentity("sb-stranger");
  const c1 = createIdentity("sb-c1");
  const c2 = createIdentity("sb-c2");
  const c3 = createIdentity("sb-c3");
  const unregistered = createIdentity("sb-unregistered");

  const as = (name: Name, who: Identity) => {
    const a = pic.createActor<any>((() => svcs[name]) as any, ids[name]);
    a.setIdentity(who);
    return a;
  };
  const nowNs = async () => BigInt(await pic.getTime()) * 1_000_000n;

  async function openRequest(description: string): Promise<string> {
    const closeAt = (await nowNs()) + BigInt(WINDOW_MS) * 1_000_000n;
    return ok<any>(await as("quote", owner).createSealedBidRequest(
      propertyId, { Roofing: null }, description, { High: null }, closeAt, [], [], [], [], [],
    )).id;
  }
  const bid = async (who: Identity, requestId: string, cents: number, days = 14n) =>
    as("quote", who).submitSealedBid(requestId, await ibeEncryptAmount(pubKey, sealedBidIdentity(requestId), cents), days);

  /** The browser's reveal: a fresh transport key, the canister derives, we decrypt. */
  async function reveal(who: Identity, requestId: string, identityFor = requestId) {
    const tsk = TransportSecretKey.random();
    const res = await as("quote", who).revealBidsEncrypted(requestId, tsk.publicKeyBytes());
    if ("err" in res) return { err: res.err } as const;
    const raw = res.ok.bids.map((b: any) => ({
      id: b.id, requestId: b.requestId, contractor: b.contractor.toText(),
      ciphertext: Array.from(b.ciphertext as Uint8Array), timelineDays: Number(b.timelineDays), submittedAt: b.submittedAt,
    }));
    return { ok: await ibeDecryptBids(new Uint8Array(res.ok.encryptedKey), pubKey, sealedBidIdentity(identityFor), tsk, raw) } as const;
  }

  beforeAll(async () => {
    pic = await createPic({
      ii: { state: { type: SubnetStateType.New } },
      application: [{ state: { type: SubnetStateType.New } }],
    });
    for (const name of CANISTERS) {
      const { idlFactory, initArgs } = serviceFromWasm(wasmPath(name));
      svcs[name] = idlFactory({ IDL });
      const arg = new Uint8Array(IDL.encode(initArgs, initArgs.map(() => admin.getPrincipal())));
      ids[name] = (await pic.setupCanister({ idlFactory: (() => svcs[name]) as any, wasm: wasmPath(name), arg })).canisterId;
      const methods = new Map(svcs[name]._fields);
      if (methods.has("setBootstrapNonce")) await as(name, CONTROLLER).setBootstrapNonce("n");
      const addArgs = methods.get("addAdmin")!.argTypes.length === 2 ? [admin.getPrincipal(), "n"] : [admin.getPrincipal()];
      if (methods.has("initAdmins")) ok(await as(name, admin).initAdmins([admin.getPrincipal()], "n"));
      else ok(await as(name, admin).addAdmin(...addArgs));
    }
    ok(await as("quote", admin).setPaymentCanisterId(ids.payment));
    ok(await as("quote", admin).setPropertyCanisterId(ids.property));
    ok(await as("quote", admin).setContractorCanisterId(ids.contractor));
    ok(await as("property", admin).setPaymentCanisterId(ids.payment));

    ok(await as("payment", admin).adminActivateStripeSubscription(owner.getPrincipal(), { Pro: null }, 12n));
    propertyId = ok<any>(await as("property", owner).registerProperty({
      address: "4 Oak Lane", city: "Orlando", state: "FL", zipCode: "32801",
      propertyType: { SingleFamily: null }, yearBuilt: 2001n, squareFeet: 2100n, tier: { Pro: null },
    })).id;
    for (const [who, name] of [[c1, "Ace Roofing"], [c2, "Best Roofs"], [c3, "Crown Roofing"]] as const) {
      ok(await as("contractor", who).register({ name, specialties: [{ Roofing: null }], email: "c@example.com", phone: "+14075550100" }));
    }
    pubKey = new Uint8Array(await as("quote", c1).getIbePublicKey());
  }, 180_000);

  afterAll(async () => { await pic?.tearDown(); });

  it("uses the canister's threshold key, not the mock", async () => {
    expect(await as("quote", owner).getVetkdKeyName()).toBe("test_key_1");
    expect(pubKey.length).toBeGreaterThan(0);
  });

  it("refuses bids from the homeowner, an unregistered caller and a second bid from the same contractor", async () => {
    const req = await openRequest("Roof A");
    expect(errKey(await bid(owner, req, 1_000_00))).toBe("NotAuthorized");
    expect(errKey(await bid(unregistered, req, 1_000_00))).toBe("NotAuthorized");
    ok(await bid(c1, req, 1_000_00));
    expect(errText(await bid(c1, req, 900_00))).toMatch(/already have a sealed bid/);
  });

  it("hides amounts until the window closes, then only the homeowner can open them", async () => {
    const req = await openRequest("Roof B");
    ok(await bid(c1, req, 12_500_00, 10n));
    ok(await bid(c2, req, 9_800_00, 21n));
    ok(await bid(c3, req, 11_000_00, 14n));

    // The canister never sees an amount: the mock path is off and the stored
    // bid is ciphertext, not the 4-byte encoding.
    expect(errText(await as("quote", owner).revealBids(req))).toMatch(/Mock reveal is disabled/);
    const stored = ok<any>(await as("quote", c2).getMyBid(req));
    expect(stored.ciphertext.length).toBeGreaterThan(4);

    expect(errText(await reveal(owner, req) as any)).toMatch(/not yet closed/);

    await pic.advanceTime(WINDOW_MS + 1000);
    await pic.tick();

    expect(errText(await bid(c3, req, 1_00) as any)).toMatch(/already have a sealed bid|closed/);
    expect(errKey(await reveal(stranger, req) as any)).toBe("NotAuthorized");
    expect(errKey(await reveal(c1, req) as any)).toBe("NotAuthorized");

    const opened = ok<any[]>(await reveal(owner, req) as any);
    const byContractor = Object.fromEntries(opened.map((b) => [b.contractor, [b.amountCents, b.timelineDays, b.isWinner]]));
    expect(byContractor).toEqual({
      [c1.getPrincipal().toText()]: [12_500_00, 10, false],
      [c2.getPrincipal().toText()]: [9_800_00, 21, true],
      [c3.getPrincipal().toText()]: [11_000_00, 14, false],
    });
  });

  it("refuses new bids once the window has closed", async () => {
    const req = await openRequest("Roof C");
    await pic.advanceTime(WINDOW_MS + 1000);
    await pic.tick();
    expect(errText(await bid(c1, req, 5_000_00))).toMatch(/closed/);
  });

  it("derives one key per request: a request's key can't open another request's bids", async () => {
    const reqA = await openRequest("Roof D");
    const reqB = await openRequest("Roof E");
    ok(await bid(c1, reqA, 7_000_00));
    ok(await bid(c1, reqB, 8_000_00));
    await pic.advanceTime(WINDOW_MS + 1000);
    await pic.tick();

    // The key for A, checked against B's identity, fails verification.
    await expect(reveal(owner, reqA, reqB)).rejects.toThrow();
    // A's key, used on B's ciphertext, doesn't decrypt: the bid comes back
    // unreadable, with no amount and never the winner (F3, 2026-12-11).
    const tsk = TransportSecretKey.random();
    const resA = ok<any>(await as("quote", owner).revealBidsEncrypted(reqA, tsk.publicKeyBytes()));
    const resB = ok<any>(await as("quote", owner).revealBidsEncrypted(reqB, TransportSecretKey.random().publicKeyBytes()));
    const rawB = resB.bids.map((b: any) => ({
      id: b.id, requestId: b.requestId, contractor: b.contractor.toText(),
      ciphertext: Array.from(b.ciphertext as Uint8Array), timelineDays: Number(b.timelineDays), submittedAt: b.submittedAt,
    }));
    const wrongKey = await ibeDecryptBids(new Uint8Array(resA.encryptedKey), pubKey, sealedBidIdentity(reqA), tsk, rawB);
    expect(wrongKey.map((b) => [b.readable, b.amountCents, b.isWinner])).toEqual([[false, null, false]]);

    expect(ok<any[]>(await reveal(owner, reqB) as any).map((b) => b.amountCents)).toEqual([8_000_00]);
  });

  // CD-3 (cycle-drain audit 2026-10-31): each reveal is a paid vetKD derive.
  it("refuses a sealed window shorter than an hour", async () => {
    const soon = (await nowNs()) + BigInt(30 * 60 * 1000) * 1_000_000n;
    const res = await as("quote", owner).createSealedBidRequest(
      propertyId, { Roofing: null }, "Too short", { High: null }, soon, [], [], [], [], [],
    );
    expect(errText(res)).toMatch(/at least an hour/);
  });

  it("caps reveals per request per day, without letting a stranger use them up", async () => {
    // A fresh day: the owner opened 5 sealed requests above, the daily most
    // (cycle-drain CD-17; cycle-drain-2026-12-16.canister.test.ts covers it).
    await pic.advanceTime(24 * HOUR_MS);
    await pic.tick();
    const req = await openRequest("Roof F");
    ok(await bid(c1, req, 6_000_00));
    await pic.advanceTime(WINDOW_MS + 1000);
    await pic.tick();

    for (let i = 0; i < 3; i++) expect(errKey(await reveal(stranger, req) as any)).toBe("NotAuthorized");
    for (let i = 0; i < 5; i++) ok(await reveal(owner, req) as any);
    expect(errText(await reveal(owner, req) as any)).toMatch(/5 times today/);

    // A different request has its own allowance, and the next day resets it.
    const other = await openRequest("Roof G");
    await pic.advanceTime(WINDOW_MS + 1000);
    await pic.tick();
    ok(await reveal(owner, other) as any);
    await pic.advanceTime(24 * HOUR_MS);
    await pic.tick();
    ok(await reveal(owner, req) as any);
  });
  it("keeps the vetKD key name fixed once sealed bids exist (ICP skills M-3)", async () => {
    // Earlier tests placed sealed bids under test_key_1.
    expect(errKey(await as("quote", stranger).setVetkdKeyName("key_1"))).toBe("NotAuthorized");
    expect(errText(await as("quote", admin).setVetkdKeyName("key_1"))).toMatch(/can't change once sealed bids exist/);
    expect(errText(await as("quote", admin).setVetkdKeyName("nope"))).toMatch(/unknown vetKD key name/);
    ok(await as("quote", admin).setVetkdKeyName("test_key_1"));
    expect(await as("quote", owner).getVetkdKeyName()).toBe("test_key_1");
  });

  it("market's key name is admin-only and limited to known keys", async () => {
    expect(errKey(await as("market", stranger).setVetkdKeyName("key_1"))).toBe("NotAuthorized");
    expect(errText(await as("market", admin).setVetkdKeyName("nope"))).toMatch(/unknown vetKD key name/);
    ok(await as("market", admin).setVetkdKeyName("test_key_1"));
    expect(await as("market", owner).getVetkdKeyName()).toBe("test_key_1");
  });
});
