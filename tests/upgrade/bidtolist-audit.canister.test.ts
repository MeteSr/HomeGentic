/**
 * Bid to List admin actions leave an audit entry (PT-4, security review
 * 2026-12-27). The people who run HomeGentic may also bid through their own
 * brokerage, so the moves a rival would worry about are on record in the
 * append-only audit canister: waiving or marking a referral fee paid,
 * verifying or revoking an agent or a brokerage, starting a licence check,
 * clearing brokerage sign-ups, and changing who reads bids, the affiliate
 * list, the open switch, HomeGentic's licence or the fee.
 *
 * Run: cd tests/upgrade && npx vitest run bidtolist-audit.canister.test.ts
 * (needs .dfx/local/canisters/{listing,property,agent,fee,audit}/*.wasm)
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { PocketIc, createIdentity } from "@dfinity/pic";
import { IDL } from "@icp-sdk/core/candid";
import type { Identity } from "@icp-sdk/core/agent";
import { createPic, wasmPath, CONTROLLER } from "./__helpers__/setup";
import { serviceFromWasm } from "./__helpers__/candid";

type R<T> = { ok: T } | { err: Record<string, unknown> };
function ok<T>(r: R<T>): T {
  if ("err" in r) throw new Error(`Expected ok, got err: ${JSON.stringify(r.err)}`);
  return r.ok;
}

const CANISTERS = ["listing", "agent", "fee", "audit"] as const;
type Name = (typeof CANISTERS)[number];

describe("Bid to List admin actions are audited", () => {
  let pic: PocketIc;
  const ids = {} as Record<Name, any>;
  const svcs = {} as Record<Name, IDL.ServiceClass>;
  let code = "";

  const admin = createIdentity("ba-admin");
  const pat = createIdentity("ba-pat");
  const reader = createIdentity("ba-reader");

  const as = (name: Name, who: Identity) => {
    const a = pic.createActor<any>((() => svcs[name]) as any, ids[name]);
    a.setIdentity(who);
    return a;
  };
  const entries = async () => ok<any[]>(await as("audit", admin).getEntries(0n, 500n));
  const actionsFrom = async (name: Name) =>
    (await entries()).filter((e) => e.caller.toText() === ids[name].toText()).map((e) => e.action);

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
      else if (methods.has("addAdmin")) {
        const two = (methods.get("addAdmin") as any).argTypes.length === 2;
        ok(await as(name, admin).addAdmin(...(two ? [admin.getPrincipal(), "n"] : [admin.getPrincipal()])));
      }
    }
    // As deploy.sh wires them: each source is a trusted writer and knows the audit canister.
    for (const name of ["listing", "agent", "fee"] as const) {
      ok(await as("audit", admin).addTrustedCanister(ids[name]));
      ok(await as(name, admin).setAuditCanisterId(ids.audit));
    }
    ok(await as("fee", admin).setListingCanisterId(ids.listing.toText()));
    ok(await as("listing", admin).setFeeCanisterId(ids.fee.toText()));
    ok(
      await as("agent", pat).register({
        name: "Pat Broker",
        brokerage: "Sunshine Realty",
        licenseNumber: "BK300",
        licenseState: "FL",
        county: "Orange",
        serviceCities: ["orlando"],
        bio: "",
        phone: "",
        email: "pat@example.com",
      }),
    );
  }, 180_000);

  afterAll(async () => {
    await pic?.tearDown();
  });

  it("logs agent verification, licence checks and brokerage decisions, never the code", async () => {
    code = ok<string>(await as("agent", admin).startLicenceCheck(pat.getPrincipal()));
    ok(await as("agent", pat).confirmLicenceCheck(code));
    ok(await as("agent", admin).verifyAgent(pat.getPrincipal()));
    const agreementVersion = await as("agent", pat).getReferralAgreementVersion();
    const firm = {
      licenseNumber: "CQ1",
      name: "Sunshine Realty",
      brokerName: "Pat Broker",
      brokerLicenseNumber: "BK300",
      billingEmail: "billing@sunshine.test",
      agreementVersion,
    };
    ok(await as("agent", pat).registerBrokerage(firm));
    ok(await as("agent", admin).verifyBrokerage("CQ1"));
    ok(await as("agent", admin).revokeBrokerage("CQ1"));
    ok(await as("agent", admin).clearUnverifiedBrokerages());
    ok(await as("agent", admin).revokeAgent(pat.getPrincipal()));

    expect(await actionsFrom("agent")).toEqual(
      expect.arrayContaining([
        "AuditCanisterSet",
        "LicenceCheckStarted",
        "AgentVerified",
        "BrokerageVerified",
        "BrokerageRevoked",
        "UnverifiedBrokeragesCleared",
        "AgentRevoked",
      ]),
    );
    const verified = (await entries()).find((e) => e.action === "AgentVerified");
    expect(verified.subject[0].toText()).toBe(pat.getPrincipal().toText());
    expect(verified.detail).toContain(admin.getPrincipal().toText());
    expect(JSON.stringify((await entries()).map((e) => e.detail))).not.toContain(code);
  });

  it("logs fees an admin waives or marks paid", async () => {
    const owe = (req: string) =>
      as("fee", admin).recordFeeOwed(req, `PROP_${req}`, pat.getPrincipal(), admin.getPrincipal(), 39_900n);
    const a = ok<any>(await owe("BID_1"));
    const b = ok<any>(await owe("BID_2"));
    ok(await as("fee", admin).waiveFee(a.id));
    ok(await as("fee", admin).markFeePaid(b.id));
    const fee = (await entries()).filter((e) => e.caller.toText() === ids.fee.toText());
    expect(fee.map((e) => e.action)).toEqual(expect.arrayContaining(["FeeWaived", "FeeMarkedPaid"]));
    expect(fee.find((e) => e.action === "FeeWaived").detail).toContain(a.id);
  });

  it("logs changes to who reads bids, the affiliate list, the open switch, the licence and the fee", async () => {
    ok(await as("listing", admin).setHomeGenticBrokerage("HomeGentic, Inc.", "CQ1234567", "Mete"));
    ok(await as("listing", admin).setBidToListOpen(true));
    ok(await as("listing", admin).setAffiliatedBrokerages([{ licenseNumber: "CQ2", name: "Lake Homes" }]));
    ok(await as("listing", admin).addBidStatusReader(reader.getPrincipal()));
    ok(await as("listing", admin).removeBidStatusReader(reader.getPrincipal()));
    ok(await as("listing", admin).setPlatformFeeCents(49_900n));
    expect(await actionsFrom("listing")).toEqual(
      expect.arrayContaining([
        "HomeGenticBrokerageSet",
        "BidToListOpened",
        "AffiliatedBrokeragesSet",
        "BidStatusReaderAdded",
        "BidStatusReaderRemoved",
        "PlatformFeeSet",
      ]),
    );
    const aff = (await entries()).find((e) => e.action === "AffiliatedBrokeragesSet");
    expect(aff.detail).toContain("CQ2");
  });
});
