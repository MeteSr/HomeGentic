/**
 * Licence checks before an admin verifies an agent or a brokerage (PT-2 and
 * PT-6, security review 2026-12-27).
 *
 * A DBPR lookup proves a licence exists, not that the person who typed its
 * number holds it. So an admin first starts a licence check: the agent
 * canister makes a one-time code, which the admin sends to the email or
 * phone DBPR lists for that licence, never to what the agent typed. The agent
 * enters the code, and only then does verifyAgent pass. The check is for the
 * licence number on the profile at the time: changing it needs a new check.
 *
 * A brokerage is signed up by its broker, who must first be a verified agent
 * under the broker licence they sign it up with. That ties the brokerage to a
 * person whose licence was checked, and it means throwaway accounts can't
 * fill the sign-up queue.
 *
 *  LC.1 only an admin starts a check; the code is 8 letters and digits
 *  LC.2 verifyAgent refuses an agent with no confirmed check
 *  LC.3 a wrong code counts; five wrong codes end the check
 *  LC.4 the right code, entered by that agent before it expires, confirms it
 *  LC.5 a new licence number on the profile needs a new check
 *  LC.6 only a verified agent signs up a brokerage, under their own broker licence
 *  LC.7 verifyBrokerage needs its broker still verified under that licence
 *  LC.8 an admin can clear sign-ups that are still waiting
 *
 * Run: cd tests/upgrade && npx vitest run agent-licence-check.canister.test.ts
 * (needs .dfx/local/canisters/agent/agent.wasm)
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
const errKey = (r: R<unknown>) => ("err" in r ? Object.keys(r.err)[0] : "ok");
const errText = (r: R<unknown>) => ("err" in r ? JSON.stringify(r.err) : "ok");
const DAY_NS = 86_400_000_000_000n;

describe("agent: licence checks before verification", () => {
  let pic: PocketIc;
  let svc: IDL.ServiceClass;
  let cid: any;
  let agreement = "";

  const admin = createIdentity("lc-admin");
  const ann = createIdentity("lc-ann");
  const bea = createIdentity("lc-bea");
  const pat = createIdentity("lc-pat"); // a broker
  const stranger = createIdentity("lc-stranger");

  const as = (who: Identity) => {
    const a = pic.createActor<any>((() => svc) as any, cid);
    a.setIdentity(who);
    return a;
  };
  const profile = (name: string, licenseNumber: string) => ({
    name,
    brokerage: "Sunshine Realty",
    licenseNumber,
    licenseState: "FL",
    county: "Orange",
    serviceCities: ["orlando"],
    bio: "",
    phone: "",
    email: `${name.toLowerCase()}@example.com`,
  });
  const brokerage = (licenseNumber: string, brokerLicenseNumber: string) => ({
    licenseNumber,
    name: "Sunshine Realty",
    brokerName: "Pat Broker",
    brokerLicenseNumber,
    billingEmail: "billing@sunshine.test",
    agreementVersion: agreement,
  });
  const check = async (who: Identity) => ok<string>(await as(admin).startLicenceCheck(who.getPrincipal()));

  beforeAll(async () => {
    pic = await createPic();
    const { idlFactory } = serviceFromWasm(wasmPath("agent"));
    svc = idlFactory({ IDL });
    cid = (await pic.setupCanister({ idlFactory: (() => svc) as any, wasm: wasmPath("agent") })).canisterId;
    await as(CONTROLLER).setBootstrapNonce("n");
    ok(await as(admin).initAdmins([admin.getPrincipal()], "n"));
    ok(await as(ann).register(profile("Ann", "SL100")));
    ok(await as(bea).register(profile("Bea", "SL200")));
    ok(await as(pat).register(profile("Pat", "BK300")));
    agreement = await as(pat).getReferralAgreementVersion();
  });

  afterAll(async () => {
    await pic?.tearDown();
  });

  it("LC.1 lets only an admin start a check, and gives the admin an 8-character code", async () => {
    expect(errKey(await as(ann).startLicenceCheck(ann.getPrincipal()))).toBe("NotAuthorized");
    expect(errKey(await as(admin).startLicenceCheck(stranger.getPrincipal()))).toBe("NotFound");
    const code = await check(ann);
    expect(code).toMatch(/^[A-Z2-9]{8}$/);
    expect((await as(ann).getMyLicenceCheck())[0]).toMatchObject({ licenseNumber: "SL100", confirmed: false });
    // The agent's own view never carries the code.
    expect(
      JSON.stringify((await as(ann).getMyLicenceCheck())[0], (_k, v) => (typeof v === "bigint" ? `${v}` : v)),
    ).not.toContain(code);
  });

  it("LC.2 won't verify an agent whose check isn't confirmed", async () => {
    expect(errText(await as(admin).verifyAgent(ann.getPrincipal()))).toMatch(/licence check/i);
    expect(errText(await as(admin).verifyAgent(bea.getPrincipal()))).toMatch(/licence check/i);
    expect(await as(stranger).isVerifiedAgent(ann.getPrincipal())).toBe(false);
  });

  it("LC.3 counts wrong codes, and five end the check", async () => {
    await check(bea);
    for (let i = 0; i < 4; i++)
      expect(errText(await as(bea).confirmLicenceCheck("WRONG234"))).toMatch(/doesn't match/i);
    expect(errText(await as(bea).confirmLicenceCheck("WRONG234"))).toMatch(/new code/i);
    expect(await as(bea).getMyLicenceCheck()).toEqual([]);
    expect(errKey(await as(stranger).confirmLicenceCheck("WRONG234"))).toBe("NotFound");
  });

  it("LC.4 confirms with the right code from that agent only, before it expires", async () => {
    const code = await check(ann);
    // Someone else entering Ann's code confirms nothing for Ann.
    expect(errKey(await as(bea).confirmLicenceCheck(code))).toBe("NotFound");
    ok(await as(ann).confirmLicenceCheck(` ${code.toLowerCase()} `));
    expect((await as(ann).getMyLicenceCheck())[0].confirmed).toBe(true);
    expect((await as(admin).getLicenceCheck(ann.getPrincipal()))[0]).toMatchObject({
      licenseNumber: "SL100",
      confirmed: true,
    });
    expect(await as(stranger).getLicenceCheck(ann.getPrincipal())).toEqual([]);
    ok(await as(admin).verifyAgent(ann.getPrincipal()));
    expect(await as(stranger).isVerifiedAgent(ann.getPrincipal())).toBe(true);

    // A code left too long stops working.
    const late = await check(bea);
    await pic.advanceTime(Number((31n * DAY_NS) / 1_000_000n));
    await pic.tick();
    expect(errText(await as(bea).confirmLicenceCheck(late))).toMatch(/expired/i);
  });

  it("LC.5 needs a new check after the licence number changes", async () => {
    ok(await as(ann).updateProfile(profile("Ann", "SL101")));
    expect(errText(await as(admin).verifyAgent(ann.getPrincipal()))).toMatch(/licence check/i);
    const code = await check(ann);
    ok(await as(ann).confirmLicenceCheck(code));
    ok(await as(admin).verifyAgent(ann.getPrincipal()));
  });

  it("LC.6 signs up a brokerage only for a verified agent, under their own broker licence", async () => {
    expect(errText(await as(stranger).registerBrokerage(brokerage("CQ1", "BK999")))).toMatch(/verified/i);
    expect(errText(await as(pat).registerBrokerage(brokerage("CQ1", "BK300")))).toMatch(/verified/i);
    ok(await as(pat).confirmLicenceCheck(await check(pat)));
    ok(await as(admin).verifyAgent(pat.getPrincipal()));
    expect(errText(await as(pat).registerBrokerage(brokerage("CQ1", "BK999")))).toMatch(/your own broker licence/i);
    ok(await as(pat).registerBrokerage(brokerage("CQ1", " bk300 ")));
  });

  it("LC.7 verifies a brokerage only while its broker is verified under that licence", async () => {
    ok(await as(admin).revokeAgent(pat.getPrincipal()));
    expect(errText(await as(admin).verifyBrokerage("CQ1"))).toMatch(/broker/i);
    ok(await as(pat).confirmLicenceCheck(await check(pat)));
    ok(await as(admin).verifyAgent(pat.getPrincipal()));
    ok(await as(admin).verifyBrokerage("CQ1"));
    expect((await as(stranger).getBrokerage("CQ1"))[0].verified).toBe(true);
  });

  it("LC.8 lets an admin clear sign-ups still waiting for a check", async () => {
    ok(await as(ann).registerBrokerage(brokerage("CQ2", "SL101")));
    expect(errKey(await as(ann).clearUnverifiedBrokerages())).toBe("NotAuthorized");
    expect(ok<bigint>(await as(admin).clearUnverifiedBrokerages())).toBe(1n);
    expect(await as(stranger).getBrokerage("CQ2")).toEqual([]);
    expect((await as(stranger).getBrokerage("CQ1"))[0].verified).toBe(true);
  });
});
