/**
 * Fast reads for a home's pages (2026-12-28, "speed up the app under heavy
 * use"). The per-home reads that ask `property` who may see a home used to be
 * update calls only, so every page waited on consensus (about 1 to 2 s each on
 * mainnet). These composite queries answer the same thing with one query call
 * to property, and the web app reads through them:
 *
 *  FAST.1 each new read is a composite query, never an update
 *  FAST.2 bills.getRecurringExpensesForProperties = getRecurringExpensesForProperty
 *         per home, mortgage hidden from a manager, nothing for a stranger
 *  FAST.3 sensor.getEventsForProperties / getPendingAlertsForProperties =
 *         getEventsForProperty / getPendingAlerts per home, nothing for a stranger
 *  FAST.4 photo.getPhotosForProperties / getPhotosForJobs =
 *         getPhotosByProperty / getPhotosByJob, nothing for a stranger
 *  FAST.5 the id lists are capped, and an empty list reads nothing
 *
 * Run: cd tests/upgrade && npx vitest run fast-home-reads.canister.test.ts
 * (needs .dfx/local/canisters/{property,payment,bills,sensor,photo}/*.wasm)
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { PocketIc, createIdentity } from "@dfinity/pic";
import { AnonymousIdentity, type Identity } from "@icp-sdk/core/agent";
import { IDL } from "@icp-sdk/core/candid";
import { createHash } from "crypto";
import { createPic, wasmPath, CONTROLLER } from "./__helpers__/setup";
import { serviceFromWasm } from "./__helpers__/candid";

const CANISTERS = ["property", "payment", "bills", "sensor", "photo"] as const;
type Name = (typeof CANISTERS)[number];

function ok<T>(r: any): T {
  if (r && "err" in r)
    throw new Error(`expected ok, got ${JSON.stringify(r.err, (_, v) => (typeof v === "bigint" ? `${v}` : v))}`);
  return r.ok as T;
}

describe("fast composite-query reads for a home", () => {
  let pic: PocketIc;
  const ids = {} as Record<Name, any>;
  const svcs = {} as Record<Name, IDL.ServiceClass>;
  let homeA = "";
  let homeB = "";
  let otherHome = "";
  let n = 0;

  const admin = createIdentity("fast-admin");
  const owner = createIdentity("fast-owner");
  const manager = createIdentity("fast-manager");
  const stranger = createIdentity("fast-stranger");
  const anon = new AnonymousIdentity();

  const as = (name: Name, who: Identity) => {
    const a = pic.createActor<any>((() => svcs[name]) as any, ids[name]);
    a.setIdentity(who);
    return a;
  };
  async function wire(name: Name, setter: string, target: Name) {
    const arg = new Map(svcs[name]._fields).get(setter)!.argTypes[0];
    ok(await as(name, admin)[setter](arg.name === "principal" ? ids[target] : ids[target].toText()));
  }
  const register = async (who: Identity, address: string) =>
    ok<any>(
      await as("property", who).registerProperty({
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
  const expense = (who: Identity, home: string, category: object, amountCents: bigint, startDate: string) =>
    as("bills", who)
      .addRecurringExpense(home, {
        category,
        provider: "Lender",
        amountCents,
        frequency: { Monthly: null },
        startDate,
        endDate: [],
      })
      .then(ok);
  const upload = (who: Identity, jobId: string, home: string) => {
    const bytes = new Uint8Array([9, 9, ++n % 256, Math.floor(n / 256)]);
    const hash = createHash("sha256").update(bytes).digest("hex");
    return as("photo", who)
      .uploadPhoto(jobId, home, { PostConstruction: null }, `photo ${n}`, hash, bytes)
      .then(ok);
  };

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
    await wire("property", "setPaymentCanisterId", "payment");
    await wire("bills", "setPropertyCanisterId", "property");
    await wire("bills", "setPaymentCanisterId", "payment");
    await wire("sensor", "setPropertyCanisterId", "property");
    await wire("photo", "setPropertyCanisterId", "property");
    await wire("photo", "setPaymentCanisterId", "payment");
    ok(await as("property", admin).addTrustedCanister(ids.photo));
    for (const who of [owner, stranger])
      ok(await as("payment", admin).adminActivateStripeSubscription(who.getPrincipal(), { Pro: null }, 12n));

    homeA = await register(owner, "1 Quick Way");
    homeB = await register(owner, "2 Quick Way");
    otherHome = await register(stranger, "3 Elsewhere Rd");
    const invite = ok<any>(await as("property", owner).inviteManager(homeA, { Manager: null }, "Manager", []));
    ok(await as("property", manager).claimManagerRole(invite.token));

    await expense(owner, homeA, { HOA: null }, 60_000n, "2025-03-01");
    await expense(owner, homeA, { Mortgage: null }, 180_000n, "2024-01-01");
    await expense(owner, homeB, { PropertyTax: null }, 30_000n, "2025-01-01");
    await expense(stranger, otherHome, { HOA: null }, 10_000n, "2025-01-01");

    ok(await as("sensor", owner).registerDevice(homeA, "ext-fast-a", { Manual: null }, "Leak sensor A"));
    ok(await as("sensor", owner).registerDevice(homeB, "ext-fast-b", { Manual: null }, "Leak sensor B"));
    ok(await as("sensor", admin).recordEvent("ext-fast-a", { WaterLeak: null }, 3.2, "L/min", "{}"));
    ok(await as("sensor", admin).recordEvent("ext-fast-a", { HighHumidity: null }, 72, "%RH", "{}"));
    ok(await as("sensor", admin).recordEvent("ext-fast-b", { WaterLeak: null }, 1.1, "L/min", "{}"));

    await upload(owner, "job_fast_a", homeA);
    await upload(owner, "job_fast_a", homeA);
    await upload(owner, "job_fast_b", homeB);
    await upload(stranger, "job_fast_other", otherHome);
  }, 180_000);

  afterAll(async () => {
    await pic?.tearDown();
  });

  it("FAST.1 each new read is a composite query", () => {
    const reads: [Name, string][] = [
      ["bills", "getRecurringExpensesForProperties"],
      ["sensor", "getEventsForProperties"],
      ["sensor", "getPendingAlertsForProperties"],
      ["photo", "getPhotosForProperties"],
      ["photo", "getPhotosForJobs"],
    ];
    for (const [name, method] of reads) {
      const field = new Map(svcs[name]._fields).get(method) as any;
      expect(field, `${name}.${method}`).toBeDefined();
      expect(field.annotations, `${name}.${method}`).toEqual(["composite_query"]);
    }
  });

  it("FAST.2 recurring expenses: same as the per-home read, mortgage only for the owner", async () => {
    const mine = await as("bills", owner).getRecurringExpensesForProperties([homeA, homeB, otherHome]);
    const perHome = [
      ...ok<any[]>(await as("bills", owner).getRecurringExpensesForProperty(homeA)),
      ...ok<any[]>(await as("bills", owner).getRecurringExpensesForProperty(homeB)),
    ];
    expect(mine).toEqual(perHome);
    // Oldest start first within a home, as the per-home read.
    expect(mine.map((e: any) => Object.keys(e.category)[0])).toEqual(["Mortgage", "HOA", "PropertyTax"]);

    const managed = await as("bills", manager).getRecurringExpensesForProperties([homeA, homeB]);
    expect(managed).toEqual(ok<any[]>(await as("bills", manager).getRecurringExpensesForProperty(homeA)));
    expect(managed.map((e: any) => Object.keys(e.category)[0])).toEqual(["HOA"]);

    expect(await as("bills", stranger).getRecurringExpensesForProperties([homeA, homeB])).toEqual([]);
    expect(await as("bills", anon).getRecurringExpensesForProperties([homeA])).toEqual([]);
  });

  it("FAST.3 sensor events and alerts: same as the per-home reads, nothing for a stranger", async () => {
    const events = await as("sensor", owner).getEventsForProperties([homeA, homeB], 0n);
    expect(events).toEqual([
      ...(await as("sensor", owner).getEventsForProperty(homeA, 0n)),
      ...(await as("sensor", owner).getEventsForProperty(homeB, 0n)),
    ]);
    expect(events).toHaveLength(3);
    // `limit` keeps the newest per home, oldest first, like getEventsForProperty.
    const latest = await as("sensor", owner).getEventsForProperties([homeA], 1n);
    expect(latest).toEqual(await as("sensor", owner).getEventsForProperty(homeA, 1n));
    expect(latest.map((e: any) => Object.keys(e.eventType)[0])).toEqual(["HighHumidity"]);

    const alerts = await as("sensor", owner).getPendingAlertsForProperties([homeA, homeB]);
    expect(alerts).toEqual([
      ...(await as("sensor", owner).getPendingAlerts(homeA)),
      ...(await as("sensor", owner).getPendingAlerts(homeB)),
    ]);
    expect(alerts.length).toBeGreaterThan(0);

    // A manager has a role on home A only.
    expect((await as("sensor", manager).getEventsForProperties([homeA, homeB], 0n)).map((e: any) => e.propertyId))
      .toEqual([homeA, homeA]);

    for (const who of [stranger, anon]) {
      expect(await as("sensor", who).getEventsForProperties([homeA, homeB], 0n)).toEqual([]);
      expect(await as("sensor", who).getPendingAlertsForProperties([homeA, homeB])).toEqual([]);
    }
  });

  it("FAST.4 photos: same as the per-home and per-job reads, nothing for a stranger", async () => {
    const byHome = await as("photo", owner).getPhotosForProperties([homeA, homeB, otherHome]);
    expect(byHome).toEqual([
      ...(await as("photo", owner).getPhotosByProperty(homeA)),
      ...(await as("photo", owner).getPhotosByProperty(homeB)),
    ]);
    expect(byHome).toHaveLength(3);

    const byJob = await as("photo", owner).getPhotosForJobs(["job_fast_a", "job_fast_other"]);
    expect(byJob).toEqual(await as("photo", owner).getPhotosByJob("job_fast_a"));
    expect(byJob).toHaveLength(2);

    // A manager of home A sees its photos through either read.
    expect(await as("photo", manager).getPhotosForJobs(["job_fast_a", "job_fast_b"])).toHaveLength(2);
    expect(await as("photo", manager).getPhotosForProperties([homeA, homeB])).toHaveLength(2);

    for (const who of [stranger, anon]) {
      expect(await as("photo", who).getPhotosForProperties([homeA, homeB])).toEqual([]);
      expect(await as("photo", who).getPhotosForJobs(["job_fast_a", "job_fast_b"])).toEqual([]);
    }
    // The stranger still sees their own.
    expect(await as("photo", stranger).getPhotosForJobs(["job_fast_other"])).toHaveLength(1);
  });

  it("FAST.5 an empty list reads nothing, and only the first 100 ids are read", async () => {
    expect(await as("bills", owner).getRecurringExpensesForProperties([])).toEqual([]);
    expect(await as("sensor", owner).getEventsForProperties([], 0n)).toEqual([]);
    expect(await as("photo", owner).getPhotosForJobs([])).toEqual([]);
    const padded = [...Array.from({ length: 100 }, (_, i) => `nope-${i}`), homeA];
    expect(await as("bills", owner).getRecurringExpensesForProperties(padded)).toEqual([]);
    expect(await as("sensor", owner).getEventsForProperties(padded, 0n)).toEqual([]);
    expect(await as("photo", owner).getPhotosForProperties(padded)).toEqual([]);
    expect(await as("photo", owner).getPhotosForJobs([...padded.slice(0, 100), "job_fast_a"])).toEqual([]);
  });
});
