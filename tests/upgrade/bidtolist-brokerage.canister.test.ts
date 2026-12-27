/**
 * Bid to List through licensed brokerages, on real listing, property, agent
 * and fee canisters wired as deploy.sh wires them.
 *
 * Bid to List stays closed until HomeGentic, Inc.'s own brokerage name and
 * licence are set and an admin opens it. A brokerage signs up once through its
 * broker, who accepts the current referral agreement; its agents join it and
 * the broker approves them. Only an agent whose brokerage is verified and who
 * the broker approved may bid. The referral fee for a chosen bid is owed by
 * the agent's brokerage, which the broker sees and pays; the broker is told
 * through the notification outbox. A waived fee completes the award the same
 * way a paid one does. When a brokerage affiliated with HomeGentic's broker
 * bids on a listing, the listing says so, without saying which bid.
 *
 * Run: cd tests/upgrade && npx vitest run bidtolist-brokerage.canister.test.ts
 * (needs .dfx/local/canisters/{listing,property,agent,fee}/*.wasm)
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { PocketIc, createIdentity } from "@dfinity/pic";
import { IDL } from "@icp-sdk/core/candid";
import type { Identity } from "@icp-sdk/core/agent";
import { createPic, wasmPath, CONTROLLER } from "./__helpers__/setup";
import { serviceFromWasm } from "./__helpers__/candid";
import { verifyAgentChecked } from "./__helpers__/bidToList";

type R<T> = { ok: T } | { err: Record<string, unknown> };
function ok<T>(r: R<T>): T {
  if ("err" in r)
    throw new Error(
      `Expected ok, got err: ${JSON.stringify(r.err, (_k, v) => (typeof v === "bigint" ? v.toString() : v))}`,
    );
  return r.ok;
}
const errKey = (r: R<unknown>) => ("err" in r ? Object.keys(r.err)[0] : "ok");
const errText = (r: R<unknown>) => ("err" in r ? JSON.stringify(r.err) : "ok");

const CANISTERS = ["listing", "property", "agent", "fee"] as const;
type Name = (typeof CANISTERS)[number];
const DAY_MS = 24 * 60 * 60 * 1000;

describe("Bid to List through brokerages", () => {
  let pic: PocketIc;
  const ids = {} as Record<Name, any>;
  const svcs = {} as Record<Name, IDL.ServiceClass>;
  let home = "";
  let home2 = "";
  let agreement = "";

  const admin = createIdentity("bb-admin");
  const seller = createIdentity("bb-seller");
  const seller2 = createIdentity("bb-seller-2");
  const broker = createIdentity("bb-broker"); // runs Sunshine Realty
  const ann = createIdentity("bb-ann"); // Sunshine agent
  const bea = createIdentity("bb-bea"); // Sunshine agent, not approved
  const affBroker = createIdentity("bb-aff-broker"); // the affiliated firm
  const cal = createIdentity("bb-cal"); // affiliated firm's agent
  const stripeRelay = createIdentity("bb-stripe-relay");

  const as = (name: Name, who: Identity) => {
    const a = pic.createActor<any>((() => svcs[name]) as any, ids[name]);
    a.setIdentity(who);
    return a;
  };
  const registerAgent = (who: Identity, name: string, brokerage: string) =>
    as("agent", who).register({
      name,
      brokerage,
      licenseNumber: `SL${name.length}789`,
      licenseState: "FL",
      county: "Orange",
      serviceCities: ["orlando"],
      bio: "",
      phone: "+14075550100",
      email: `${name.split(" ")[0].toLowerCase()}@example.com`,
    });
  const brokerage = (
    licenseNumber: string,
    name: string,
    billingEmail: string,
    agreementVersion = agreement,
    brokerLicenseNumber = `BK-${licenseNumber}`,
  ) => ({
    licenseNumber,
    name,
    brokerName: `${name} Broker`,
    brokerLicenseNumber,
    billingEmail,
    agreementVersion,
  });
  /** PT-6: a broker is a verified agent under the broker licence they sign up with. */
  const verifiedBroker = async (who: Identity, brokerLicence: string) => {
    ok(
      await as("agent", who).register({
        name: `Broker ${brokerLicence}`,
        brokerage: "Own firm",
        licenseNumber: brokerLicence,
        licenseState: "FL",
        county: "Orange",
        serviceCities: ["orlando"],
        bio: "",
        phone: "",
        email: "broker@example.com",
      }),
    );
    await verifyAgentChecked((w) => as("agent", w), admin, who);
  };
  const request = (who: Identity, propertyId: string, address: string) =>
    as("listing", who).createBidRequest(
      propertyId,
      address,
      "Orlando",
      "Orange",
      "32801",
      "seller@example.com",
      [3n],
      [2n],
      [1800n],
      BigInt(Date.now() + 30 * DAY_MS) * 1_000_000n,
      [],
      "",
      { Seven: null },
    );
  const bid = (who: Identity, requestId: string) =>
    as("listing", who).submitProposal(
      requestId,
      250n,
      450_000_00n,
      "Comps",
      "Open houses",
      ["Pro photos"],
      30n,
      [],
      0n,
      "Cover",
    );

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
    for (const [setter, callee] of [
      ["setPropertyCanisterId", "property"],
      ["setAgentCanisterId", "agent"],
      ["setFeeCanisterId", "fee"],
    ] as const) {
      ok(await as("listing", admin)[setter](ids[callee].toText()));
    }
    ok(await as("fee", admin).setListingCanisterId(ids.listing.toText()));
    ok(await as("agent", admin).setListingCanisterId(ids.listing.toText()));
    ok(await as("property", admin).setListingCanisterId(ids.listing));
    ok(await as("fee", admin).addReferralRelay(stripeRelay.getPrincipal()));

    const reg = async (who: Identity, address: string) =>
      ok<any>(
        await as("property", who).registerProperty({
          address,
          city: "Orlando",
          state: "FL",
          zipCode: "32801",
          propertyType: { SingleFamily: null },
          yearBuilt: 2000n,
          squareFeet: 1800n,
          tier: { Free: null },
        }),
      ).id as string;
    home = await reg(seller, "1 Pine Street");
    home2 = await reg(seller2, "2 Pine Street");
    agreement = await as("agent", ann).getReferralAgreementVersion();
    for (const [who, name, firm] of [
      [ann, "Ann Agent", "Sunshine Realty"],
      [bea, "Bea Broker", "Sunshine Realty"],
      [cal, "Cal Closer", "Lake Homes"],
    ] as const) {
      ok(await registerAgent(who, name, firm));
      await verifyAgentChecked((w) => as("agent", w), admin, who);
    }
    await verifiedBroker(broker, "BK-CQ1000001");
    await verifiedBroker(affBroker, "BK-CQ2000002");
  }, 180_000);

  afterAll(async () => {
    await pic?.tearDown();
  });

  describe("before HomeGentic's brokerage is registered", () => {
    it("is closed to sellers and agents", async () => {
      const info = await as("listing", seller).getBidToListInfo();
      expect(info.open).toBe(false);
      expect(errText(await request(seller, home, "1 Pine Street"))).toMatch(/not open/i);
    });

    it("can't be opened until HomeGentic's brokerage name and licence are set, and only by an admin", async () => {
      expect(errText(await as("listing", admin).setBidToListOpen(true))).toMatch(/licen/i);
      expect(errKey(await as("listing", seller).setHomeGenticBrokerage("HomeGentic, Inc.", "CQ1234567", "Mete"))).toBe(
        "NotAuthorized",
      );
      expect(errText(await as("listing", admin).setHomeGenticBrokerage("HomeGentic, Inc.", "", "Mete"))).toMatch(
        /licen/i,
      );
      ok(await as("listing", admin).setHomeGenticBrokerage("HomeGentic, Inc.", "CQ1234567", "Mete"));
      expect(errKey(await as("listing", seller).setBidToListOpen(true))).toBe("NotAuthorized");
      ok(await as("listing", admin).setBidToListOpen(true));
      const info = await as("listing", seller).getBidToListInfo();
      expect([info.open, info.brokerageName, info.brokerageLicense, info.brokerOfRecord]).toEqual([
        true,
        "HomeGentic, Inc.",
        "CQ1234567",
        "Mete",
      ]);
    });
  });

  describe("brokerages", () => {
    it("signs a brokerage up through its broker, on the current referral agreement", async () => {
      expect(
        errText(
          await as("agent", broker).registerBrokerage(
            brokerage("CQ1000001", "Sunshine Realty", "billing@sunshine.test", "old"),
          ),
        ),
      ).toMatch(/agreement/i);
      expect(
        errText(await as("agent", broker).registerBrokerage(brokerage("CQ1000001", "Sunshine Realty", "not-an-email"))),
      ).toMatch(/email/i);
      const b = ok<any>(
        await as("agent", broker).registerBrokerage(brokerage("CQ1000001", "Sunshine Realty", "billing@sunshine.test")),
      );
      expect([b.verified, b.broker.toText(), b.agreementVersion]).toEqual([
        false,
        broker.getPrincipal().toText(),
        agreement,
      ]);
      // Someone else can't take over a brokerage's licence number.
      expect(
        errKey(await as("agent", ann).registerBrokerage(brokerage("CQ1000001", "Sunshine Realty", "me@evil.test"))),
      ).toBe("AlreadyExists");
      expect((await as("agent", broker).getMyBrokerage())[0].billingEmail).toBe("billing@sunshine.test");
      // The public view hides the billing address.
      expect((await as("agent", seller).getBrokerage("CQ1000001"))[0]).toEqual({
        licenseNumber: "CQ1000001",
        name: "Sunshine Realty",
        verified: false,
      });
    });

    it("lets only the broker approve an agent who asked to join", async () => {
      ok(await as("agent", ann).joinBrokerage("CQ1000001"));
      ok(await as("agent", bea).joinBrokerage("CQ1000001"));
      expect(errKey(await as("agent", seller).joinBrokerage("CQ1000001"))).toBe("NotFound"); // no agent profile
      expect(errKey(await as("agent", ann).approveAgent(bea.getPrincipal()))).toBe("NotAuthorized");
      expect(errKey(await as("agent", affBroker).approveAgent(ann.getPrincipal()))).toBe("NotAuthorized");
      ok(await as("agent", broker).approveAgent(ann.getPrincipal()));
      const agents = await as("agent", broker).getBrokerageAgents();
      expect(agents.map((a: any) => [a.agentId.toText(), a.approved])).toEqual(
        expect.arrayContaining([
          [ann.getPrincipal().toText(), true],
          [bea.getPrincipal().toText(), false],
        ]),
      );
      expect((await as("agent", ann).getMyMembership())[0]).toMatchObject({ brokerage: "CQ1000001", approved: true });
    });

    it("gives the listing canister the bidder's brokerage only once it is verified and the agent approved", async () => {
      expect(await as("agent", admin).bidderBrokerage(ann.getPrincipal())).toEqual([]);
      expect(errKey(await as("agent", broker).verifyBrokerage("CQ1000001"))).toBe("NotAuthorized");
      ok(await as("agent", admin).verifyBrokerage("CQ1000001"));
      expect((await as("agent", admin).bidderBrokerage(ann.getPrincipal()))[0]).toMatchObject({
        licenseNumber: "CQ1000001",
        name: "Sunshine Realty",
        billingEmail: "billing@sunshine.test",
      });
      expect(await as("agent", admin).bidderBrokerage(bea.getPrincipal())).toEqual([]); // not approved
      expect(await as("agent", seller).bidderBrokerage(ann.getPrincipal())).toEqual([]); // not trusted
    });

    it("signs up the affiliated firm too", async () => {
      ok(await as("agent", affBroker).registerBrokerage(brokerage("CQ2000002", "Lake Homes", "billing@lake.test")));
      ok(await as("agent", cal).joinBrokerage("CQ2000002"));
      ok(await as("agent", affBroker).approveAgent(cal.getPrincipal()));
      ok(await as("agent", admin).verifyBrokerage("CQ2000002"));
      expect(errKey(await as("listing", seller).setAffiliatedBrokerages([]))).toBe("NotAuthorized");
      ok(await as("listing", admin).setAffiliatedBrokerages([{ licenseNumber: "CQ2000002", name: "Lake Homes" }]));
      expect((await as("listing", seller).getBidToListInfo()).affiliatedBrokerages).toEqual([
        { licenseNumber: "CQ2000002", name: "Lake Homes" },
      ]);
    });
  });

  describe("bidding and the referral fee", () => {
    let requestId = "";
    let annBid = "";

    it("takes bids only from approved agents of verified brokerages", async () => {
      requestId = ok<any>(await request(seller, home, "1 Pine Street")).id;
      expect(errText(await bid(bea, requestId))).toMatch(/brokerage/i);
      annBid = ok<any>(await bid(ann, requestId)).id;
      expect(await as("listing", seller).affiliateHasBid(requestId)).toBe(false);
      ok(await bid(cal, requestId));
      expect(await as("listing", seller).affiliateHasBid(requestId)).toBe(true);
      // Agents are told before they bid, too.
      expect(await as("listing", bea).affiliateHasBid(requestId)).toBe(true);
    });

    it("charges the referral fee to the winning agent's brokerage, and tells its broker", async () => {
      const feeId = ok<string>(await as("listing", seller).acceptProposal(annBid));
      const [fee] = await as("fee", broker).getBrokerageFees();
      expect([fee.id, fee.proposalId, fee.agentId.toText()]).toEqual([feeId, annBid, ann.getPrincipal().toText()]);
      expect(await as("fee", affBroker).getBrokerageFees()).toEqual([]);
      expect((await as("fee", ann).getMyFees()).map((f: any) => f.id)).toEqual([feeId]);

      // Only the listing canister (or an admin) records a fee.
      const payer = {
        brokerageLicense: "CQ1",
        brokerageName: "Fake",
        broker: ann.getPrincipal(),
        billingEmail: "a@b.test",
      };
      expect(
        errKey(
          await as("fee", ann).recordBrokerageFeeOwed(
            "BID_X",
            "PROP_X",
            ann.getPrincipal(),
            seller.getPrincipal(),
            1n,
            payer,
          ),
        ),
      ).toBe("NotAuthorized");
      expect(await as("fee", ann).relayGetFeePayer(feeId)).toEqual([]);
      expect((await as("fee", stripeRelay).relayGetFeePayer(feeId))[0]).toMatchObject({
        brokerageLicense: "CQ1000001",
        brokerageName: "Sunshine Realty",
        billingEmail: "billing@sunshine.test",
      });
      expect((await as("fee", stripeRelay).relayGetFeePayer(feeId))[0].broker.toText()).toBe(
        broker.getPrincipal().toText(),
      );

      const page = ok<any>(await as("listing", admin).getNotificationEvents(0n, 200n));
      const due = page.events.filter((e: any) => e.kind === "brokerage_fee_due");
      expect(due.map((e: any) => [e.recipient[0]?.toText(), e.refId])).toEqual([
        [broker.getPrincipal().toText(), annBid],
      ]);
    });
  });

  it("completes the award when an admin waives the fee", async () => {
    const req = ok<any>(await request(seller2, home2, "2 Pine Street")).id;
    const mine = ok<any>(await bid(ann, req)).id;
    const feeId = ok<string>(await as("listing", seller2).acceptProposal(mine));
    expect(ok<any>(await as("listing", ann).getBidRequest(req)).address).toBe("");
    expect(errKey(await as("fee", seller2).waiveFee(feeId))).toBe("NotAuthorized");
    expect(Object.keys(ok<any>(await as("fee", admin).waiveFee(feeId)).status)).toEqual(["Waived"]);
    expect(ok<any>(await as("listing", ann).getBidRequest(req)).address).toBe("2 Pine Street");
    expect(Object.keys(ok<any>(await as("listing", seller2).getBidRequest(req)).status)).toEqual(["Awarded"]);
    ok(await as("fee", admin).waiveFee(feeId)); // repeat is harmless
  });

  it("lets a broker remove an agent, an agent leave, and an admin list and revoke brokerages", async () => {
    // One account is the broker of one brokerage.
    expect(
      errText(
        await as("agent", broker).registerBrokerage(
          brokerage("CQ3000003", "Second Firm", "b@second.test", agreement, "BK-CQ1000001"),
        ),
      ),
    ).toMatch(/already the broker/i);
    ok(await as("agent", bea).leaveBrokerage());
    expect(await as("agent", bea).getMyMembership()).toEqual([]);
    expect(errKey(await as("agent", bea).leaveBrokerage())).toBe("NotFound");
    expect(errKey(await as("agent", ann).removeBrokerageAgent(cal.getPrincipal()))).toBe("NotAuthorized");
    ok(await as("agent", affBroker).removeBrokerageAgent(cal.getPrincipal()));
    expect(await as("agent", admin).bidderBrokerage(cal.getPrincipal())).toEqual([]);

    expect(errKey(await as("agent", broker).getAllBrokerages())).toBe("NotAuthorized");
    expect(
      ok<any[]>(await as("agent", admin).getAllBrokerages())
        .map((b) => b.licenseNumber)
        .sort(),
    ).toEqual(["CQ1000001", "CQ2000002"]);
    expect(errKey(await as("agent", broker).revokeBrokerage("CQ1000001"))).toBe("NotAuthorized");
    ok(await as("agent", admin).revokeBrokerage("CQ1000001"));
    expect(await as("agent", admin).bidderBrokerage(ann.getPrincipal())).toEqual([]);
    expect(ok<any[]>(await as("agent", admin).getAllBrokerages())[0].licenseNumber).toBe("CQ1000001"); // unverified first
  });

  it("keeps brokerage sign-ups to one licence each, checked by an admin", async () => {
    // Licence numbers are matched however they are typed.
    const realBroker = createIdentity("bb-real-broker");
    const squatter = createIdentity("bb-squatter");
    await verifiedBroker(realBroker, "BK-CQ5000005");
    // A verified agent can sign up a firm that isn't theirs under their own
    // licence; the admin's DBPR check (broker of record) catches it.
    await verifiedBroker(squatter, "BK-SQUAT1");
    ok(
      await as("agent", squatter).registerBrokerage(
        brokerage(" cq5000005 ", "Not Mine", "x@squat.test", agreement, "BK-SQUAT1"),
      ),
    );
    expect((await as("agent", seller).getBrokerage("CQ5000005"))[0]?.licenseNumber).toBe("CQ5000005");
    expect(
      errKey(await as("agent", realBroker).registerBrokerage(brokerage("CQ5000005", "Coast Realty", "b@coast.test"))),
    ).toBe("AlreadyExists");
    // Revoking a brokerage nobody has verified yet frees its licence number.
    ok(await as("agent", admin).revokeBrokerage("cq5000005"));
    expect(await as("agent", seller).getBrokerage("CQ5000005")).toEqual([]);
    expect(await as("agent", squatter).getMyBrokerage()).toEqual([]);
    ok(await as("agent", realBroker).registerBrokerage(brokerage("CQ5000005", "Coast Realty", "b@coast.test")));
    ok(await as("agent", bea).joinBrokerage("cq5000005"));
    expect((await as("agent", bea).getMyMembership())[0].brokerage).toBe("CQ5000005");

    // A new billing address needs a fresh check, since fee receipts go there.
    ok(await as("agent", admin).verifyBrokerage("CQ5000005"));
    ok(await as("agent", realBroker).registerBrokerage(brokerage("CQ5000005", "Coast Realty", "new@coast.test")));
    expect((await as("agent", seller).getBrokerage("CQ5000005"))[0].verified).toBe(false);

    // A broker who deletes their account stops their agents bidding under it.
    ok(await as("agent", admin).verifyBrokerage("CQ2000002"));
    ok(await as("agent", affBroker).deleteMyData());
    expect((await as("agent", seller).getBrokerage("CQ2000002"))[0].verified).toBe(false);
  });

  // PT-6 (security review 2026-12-27): free accounts can't fill the sign-up
  // queue, since a broker must first be a verified agent.
  it("takes no sign-up from an account that isn't a verified agent", async () => {
    const throwaway = createIdentity("bb-throwaway");
    expect(
      errText(await as("agent", throwaway).registerBrokerage(brokerage("WT100000", "Waiting", "w@wait.test"))),
    ).toMatch(/verified agent/i);
    expect(await as("agent", seller).getBrokerage("WT100000")).toEqual([]);
  });

  it("closes again when an admin closes it", async () => {
    ok(await as("listing", admin).setBidToListOpen(false));
    expect(errText(await request(seller2, home2, "2 Pine Street"))).toMatch(/not open/i);
  });
});
