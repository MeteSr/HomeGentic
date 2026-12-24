/**
 * Security audit 2026-12-23, the canister findings, with all 20 canisters
 * deployed and wired as CI wires them (deploy-canisters.sh).
 *
 *  Home sale
 *   SA-2.1 a seller who deletes their account doesn't take the buyer's job
 *          history with it; jobs on homes they still own do go
 *   SA-2.2 a manager who deletes their account leaves the jobs they logged on
 *          the owner's home
 *   SA-2.3 with the property canister down nothing is deleted, and the caller
 *          is told to try again
 *   SA-3.1 the buyer can't read the seller's mortgage, insurance, tax and other
 *          recurring costs; HOA fees and utility bills stay with the home
 *   SA-3.2 an heir inherits them
 *   SA-3.3 bills.propertyTransferred answers only the property canister and admins
 *   SA-7.1 a canister that's down during the sale is told later, and what the
 *          buyer added in between is left alone
 *   SA-7.2 hand-overs still owed survive an upgrade, and are made in order
 *   SA-7.3 only an admin wires bills and report, and a hand-over made before
 *          they were wired goes through afterwards
 *   SA-9.1 the seller's report links and risk profile stop working on a sale
 *          and on a succession
 *
 *  Access
 *   SA-8.1 a removed manager stops reading the jobs they logged; invited back,
 *          they read them again
 *
 * Run: cd tests/upgrade && npx vitest run security-2026-12-23.canister.test.ts
 * (needs .dfx/local/canisters/<all>/<name>.wasm)
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { readFileSync } from "fs";
import { PocketIc, createIdentity } from "@dfinity/pic";
import type { Identity } from "@icp-sdk/core/agent";
import { createPic, wasmPath, CONTROLLER } from "./__helpers__/setup";
import { deployAll, type Deployment, type CanisterName } from "./__helpers__/deployAll";

type R<T> = { ok: T } | { err: Record<string, unknown> };
const ok = <T>(r: R<T>): T => {
  if ("err" in r)
    throw new Error(
      `Expected ok, got err: ${JSON.stringify(r.err, (_k, v) => (typeof v === "bigint" ? v.toString() : v))}`,
    );
  return r.ok;
};
const errKey = (r: R<unknown>) => ("err" in r ? Object.keys(r.err)[0] : "ok");

describe("security audit 2026-12-23", () => {
  let pic: PocketIc;
  let d: Deployment;
  let n = 0;
  const admin = createIdentity("sa-admin");
  const as = (name: CanisterName, who: Identity) => d.actor(name, who);

  async function proUser(role = "user"): Promise<Identity> {
    const u = createIdentity(`sa-${role}-${++n}`);
    ok(await as("payment", admin).grantSubscription(u.getPrincipal(), { Pro: null }));
    return u;
  }
  async function home(owner: Identity): Promise<string> {
    return (
      ok(
        await as("property", owner).registerProperty({
          address: `${++n} Handover Lane`,
          city: "Orlando",
          state: "FL",
          zipCode: "32801",
          propertyType: { SingleFamily: null },
          yearBuilt: 1998n,
          squareFeet: 1850n,
          tier: { Pro: null },
        }),
      ) as any
    ).id;
  }
  const job = async (who: Identity, propertyId: string, title = "New roof") =>
    (
      ok(
        await as("job", who).createJob(
          propertyId,
          title,
          { Roofing: null },
          "Work",
          [],
          1_000_000n,
          0n,
          [],
          [],
          true,
          [],
        ),
      ) as any
    ).id as string;
  const jobIds = async (who: Identity, propertyId: string) =>
    (ok(await as("job", who).getJobsForProperty(propertyId)) as any[]).map((j) => j.id);
  const expense = async (who: Identity, propertyId: string, category: string, provider: string) =>
    ok(
      await as("bills", who).addRecurringExpense(propertyId, {
        category: { [category]: null },
        provider,
        amountCents: 245_000n,
        frequency: { Monthly: null },
        startDate: "2025-01-01",
        endDate: [],
      }),
    );
  const providers = async (who: Identity, propertyId: string) =>
    (ok(await as("bills", who).getRecurringExpensesForProperty(propertyId)) as any[]).map((e) => e.provider).sort();
  async function sell(seller: Identity, buyer: Identity, propertyId: string) {
    const { token } = ok(await as("property", seller).initiateTransfer(propertyId)) as any;
    ok(await as("property", buyer).claimTransfer(token));
  }
  async function manage(owner: Identity, manager: Identity, propertyId: string) {
    const { token } = ok(await as("property", owner).inviteManager(propertyId, { Manager: null }, "Morgan", [])) as any;
    ok(await as("property", manager).claimManagerRole(token));
  }
  async function inherit(owner: Identity, heir: Identity, propertyId: string) {
    const { token } = ok(
      await as("property", owner).setSuccessor(propertyId, {
        name: "Jordan Rivera",
        email: "jordan@example.com",
        relationship: "Daughter",
      }),
    ) as any;
    const proof = new TextEncoder().encode(`%PDF-1.4 proof ${++n}`);
    const claim = ok(
      await as("property", heir).openSuccessionClaim(
        token,
        {
          claimantName: "Jordan Rivera",
          proofKind: { DeathCertificate: null },
          fileName: "certificate.pdf",
          mimeType: "application/pdf",
          note: "",
        },
        proof,
      ),
    ) as any;
    ok(await as("property", admin).reviewSuccessionClaim(claim.id, true, ""));
    await pic.advanceTime(30 * 24 * 60 * 60 * 1000 + 61_000);
    await pic.tick();
    ok(await as("property", heir).completeSuccessionClaim(claim.id));
  }
  /** A share link to a new report on the home. */
  async function shareLink(who: Identity, propertyId: string): Promise<string> {
    const [link] = [
      ok(
        await as("report", who).generateReport(
          propertyId,
          {
            address: "ignored",
            city: "",
            state: "",
            zipCode: "",
            propertyType: "",
            yearBuilt: 0n,
            squareFeet: 0n,
            verificationLevel: "Premium",
          },
          [],
          [],
          [],
          { Public: null },
          [],
          [],
          [],
          [],
          [],
          [],
        ),
      ) as any,
    ];
    return link.token;
  }
  const openLink = async (token: string) => errKey(await as("report", createIdentity("sa-visitor")).getReport(token));
  const verify = async (propertyId: string) =>
    ok(await as("property", admin).verifyProperty(propertyId, { Premium: null }, []));

  const stop = (name: CanisterName) => pic.stopCanister({ canisterId: d.ids[name], sender: CONTROLLER.getPrincipal() });
  const start = (name: CanisterName) =>
    pic.startCanister({ canisterId: d.ids[name], sender: CONTROLLER.getPrincipal() });
  /** Lets the property canister's retry timer fire and its calls finish. */
  async function wait(minutes: number) {
    await pic.advanceTime(minutes * 60_000);
    for (let i = 0; i < 20; i++) await pic.tick();
  }

  beforeAll(async () => {
    pic = await createPic();
    d = await deployAll(pic, admin);
  }, 240_000);
  afterAll(async () => {
    await pic?.tearDown();
  });

  // ── Home sale ───────────────────────────────────────────────────────────────

  it("SA-2.1 a seller's account deletion leaves the sold home's jobs with the buyer", async () => {
    const seller = await proUser("seller");
    const buyer = await proUser("buyer");
    const sold = await home(seller);
    const kept = await home(seller);
    const soldJob = await job(seller, sold);
    await job(seller, kept);
    await sell(seller, buyer, sold);

    expect(ok(await as("job", seller).deleteMyData())).toBe(1n); // only the one on the home they kept
    expect(await jobIds(buyer, sold)).toEqual([soldJob]);
    expect(ok(await as("job", admin).getJobsForProperty(kept))).toEqual([]);
    expect(ok(await as("job", seller).deleteMyData())).toBe(0n); // safe to run again
    // The seller still can't read what they left behind (X-8).
    expect(errKey(await as("job", seller).getJob(soldJob))).not.toBe("ok");
  });

  it("SA-2.2 a manager's account deletion leaves the jobs they logged on the owner's home", async () => {
    const owner = await proUser("owner");
    const manager = await proUser("manager");
    const pid = await home(owner);
    await manage(owner, manager, pid);
    const logged = await job(manager, pid, "Gutters");

    expect(ok(await as("job", manager).deleteMyData())).toBe(0n);
    expect(await jobIds(owner, pid)).toEqual([logged]);
  });

  it("SA-2.3 with the property canister down, deletion stops before removing anything", async () => {
    const owner = await proUser("owner");
    const pid = await home(owner);
    const id = await job(owner, pid);
    await stop("property");
    const r = await as("job", owner).deleteMyData();
    await start("property");
    expect(errKey(r)).toBe("Unavailable");
    expect(await jobIds(owner, pid)).toEqual([id]);
    expect(ok(await as("job", owner).deleteMyData())).toBe(1n);
  });

  it("SA-3.1 a sale drops the seller's own recurring costs from the home", async () => {
    const seller = await proUser("seller");
    const buyer = await proUser("buyer");
    const pid = await home(seller);
    await expense(seller, pid, "Mortgage", "First Bank loan 0042");
    await expense(seller, pid, "HomeInsurance", "Acme policy 77");
    await expense(seller, pid, "PropertyTax", "Orange County");
    await expense(seller, pid, "Other", "Alarm contract");
    await expense(seller, pid, "HOA", "Lakeside HOA");
    ok(
      await as("bills", seller).addBill({
        propertyId: pid,
        billType: { Electric: null },
        provider: "Duke",
        periodStart: "2026-09-01",
        periodEnd: "2026-09-30",
        amountCents: 12_000n,
        usageAmount: [],
        usageUnit: [],
      }),
    );
    await sell(seller, buyer, pid);

    expect(await providers(buyer, pid)).toEqual(["Lakeside HOA"]);
    expect((ok(await as("bills", buyer).getBillsForProperty(pid)) as any[]).map((b) => b.provider)).toEqual(["Duke"]);
  });

  it("SA-3.2 an heir keeps the household's recurring costs", async () => {
    const owner = await proUser("owner");
    const heir = await proUser("heir");
    const pid = await home(owner);
    await expense(owner, pid, "Mortgage", "First Bank loan 0042");
    await inherit(owner, heir, pid);
    expect(await providers(heir, pid)).toEqual(["First Bank loan 0042"]);
  });

  it("SA-3.3 only the property canister and admins can report a sale to bills and report", async () => {
    const owner = await proUser("owner");
    const pid = await home(owner);
    await expense(owner, pid, "Mortgage", "Bank");
    const now = BigInt(Math.ceil(await pic.getTime()) + 1000) * 1_000_000n;
    expect(errKey(await as("bills", owner).propertyTransferred(pid, now))).toBe("NotAuthorized");
    expect(errKey(await as("report", owner).propertyTransferred(pid, now))).toBe("NotAuthorized");
    expect(errKey(await as("job", owner).accessChanged(pid, admin.getPrincipal(), false))).toBe("NotAuthorized");
    expect(await providers(owner, pid)).toEqual(["Bank"]);
    ok(await as("bills", admin).propertyTransferred(pid, now));
    expect(await providers(owner, pid)).toEqual([]);
  });

  it("SA-7.1 a canister that was down during the sale is told once it's back", async () => {
    const seller = await proUser("seller");
    const buyer = await proUser("buyer");
    const pid = await home(seller);
    const id = await job(seller, pid);
    await expense(seller, pid, "Mortgage", "Seller Bank");

    await stop("bills");
    await stop("job");
    await sell(seller, buyer, pid);
    await start("bills");
    await start("job");
    expect(errKey(await as("job", seller).getJob(id))).toBe("ok"); // not told yet
    await pic.advanceTime(60_000);
    await expense(buyer, pid, "Mortgage", "Buyer Bank");

    await wait(15);
    expect(await providers(buyer, pid)).toEqual(["Buyer Bank"]);
    expect(errKey(await as("job", seller).getJob(id))).not.toBe("ok");
    expect(await jobIds(buyer, pid)).toEqual([id]);
  });

  it("SA-7.2 hand-overs still owed survive an upgrade and are made in order", async () => {
    const first = await proUser("first");
    const second = await proUser("second");
    const pid = await home(first);
    const firstJob = await job(first, pid);
    await sell(first, second, pid);
    const secondJob = await job(second, pid);

    // Two sales the job canister misses. In the right order the home, and
    // so the right to read what they logged, ends up with `second`.
    await stop("job");
    await sell(second, first, pid);
    await sell(first, second, pid);
    await wait(15); // a retry that fails too
    await pic.upgradeCanister({
      canisterId: d.ids.property,
      wasm: readFileSync(wasmPath("property")),
      arg: new Uint8Array(),
      sender: CONTROLLER.getPrincipal(),
      upgradeModeOptions: { skip_pre_upgrade: [], wasm_memory_persistence: [{ keep: null }] },
    });
    await start("job");
    await wait(60);
    expect(errKey(await as("job", second).getJob(secondJob))).toBe("ok");
    expect(errKey(await as("job", first).getJob(firstJob))).not.toBe("ok");
  });

  it("SA-7.3 a sale made while bills and report weren't wired reaches them once an admin wires them", async () => {
    const seller = await proUser("seller");
    const buyer = await proUser("buyer");
    const pid = await home(seller);
    await expense(seller, pid, "Mortgage", "Seller Bank");
    await verify(pid);
    const link = await shareLink(seller, pid);
    for (const who of [seller, buyer]) {
      expect(errKey(await as("property", who).setBillsCanisterId(d.ids.bills))).toBe("NotAuthorized");
      expect(errKey(await as("property", who).setReportCanisterId(d.ids.report))).toBe("NotAuthorized");
    }

    // The audit canister doesn't take these calls, as if the ids were wrong.
    ok(await as("property", admin).setBillsCanisterId(d.ids.audit));
    ok(await as("property", admin).setReportCanisterId(d.ids.audit));
    await sell(seller, buyer, pid);
    expect(await providers(buyer, pid)).toEqual(["Seller Bank"]);
    expect(await openLink(link)).toBe("ok");

    ok(await as("property", admin).setBillsCanisterId(d.ids.bills));
    ok(await as("property", admin).setReportCanisterId(d.ids.report));
    await wait(15);
    expect(await providers(buyer, pid)).toEqual([]);
    expect(await openLink(link)).not.toBe("ok");
  });

  it("SA-9.1 the previous owner's report links stop working when the home changes hands", async () => {
    for (const hand of [sell, inherit]) {
      const before = await proUser("before");
      const after = await proUser("after");
      const pid = await home(before);
      await verify(pid);
      const old = await shareLink(before, pid);
      const risk = (ok(await as("report", before).generateRiskProfile(pid, [], "")) as any).token;
      expect(await openLink(old)).toBe("ok");
      expect(errKey(await as("report", after).getRiskProfile(risk))).toBe("ok");

      await hand(before, after, pid);
      expect(await openLink(old)).toBe("Revoked");
      expect(errKey(await as("report", after).getRiskProfile(risk))).toBe("NotFound");
      await verify(pid);
      expect(await openLink(await shareLink(after, pid))).toBe("ok");
    }
  });

  // ── Access ──────────────────────────────────────────────────────────────────

  it("SA-8.1 a removed manager stops reading the jobs they logged, until invited back", async () => {
    const owner = await proUser("owner");
    const manager = await proUser("manager");
    const pid = await home(owner);
    await manage(owner, manager, pid);
    const id = await job(manager, pid, "Gutters");
    const reads = async () => [
      errKey(await as("job", manager).getJob(id)),
      ((await as("job", manager).getJobsByOwner(manager.getPrincipal())) as any[]).length,
    ];
    expect(await reads()).toEqual(["ok", 1]);

    ok(await as("property", owner).removeManager(pid, manager.getPrincipal()));
    expect((await reads())[0]).not.toBe("ok");
    expect((await reads())[1]).toBe(0);
    expect(await jobIds(owner, pid)).toEqual([id]);

    await manage(owner, manager, pid);
    expect(await reads()).toEqual(["ok", 1]);
    ok(await as("property", manager).resignAsManager(pid));
    expect((await reads())[1]).toBe(0);
  });

  it("SA-8.1 a sale also ends what the seller's managers could read", async () => {
    const seller = await proUser("seller");
    const manager = await proUser("manager");
    const buyer = await proUser("buyer");
    const pid = await home(seller);
    await manage(seller, manager, pid);
    const id = await job(manager, pid, "Gutters");
    await sell(seller, buyer, pid);
    expect(errKey(await as("job", manager).getJob(id))).not.toBe("ok");
  });
});
