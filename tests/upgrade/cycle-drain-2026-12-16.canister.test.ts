/**
 * Cycle-drain audit 2026-12-16 (/mnt/project-files/audits/cycle-drain-2026-12-16.md).
 *
 * CD-16: a throwaway homeowner account could make the notifications relay
 * text and email contractors over and over: create and cancel quote requests
 * (each one a new_lead to every matching contractor), or link a contractor to
 * job after job and sign it. quote now caps new requests per homeowner per
 * day, and job notifies a contractor about one homeowner's jobs at most a few
 * times a day.
 *
 * CD-17: one Pro account could use the whole canister-wide bid-reveal
 * budget (a vetKD derive per reveal) every day. A request with no bids now
 * derives nothing, a homeowner may reveal 10 times a day across all their
 * requests, and open 5 sealed-bid requests a day.
 *
 * CD-19: a query sent as an update runs on every replica, at our cost, and
 * nothing in query code is rate-limited. inspect now refuses that for the
 * queries that scan whole tables; as queries they still answer.
 *
 * CD-20: a home could take 2,000 jobs in one go (each with photos stored for
 * good). job now takes 50 new jobs per home per rolling day.
 *
 * CD-25: quote's agent methods asked contractor about any caller before any
 * local check, so every call cost an inter-canister call. A "not an agent"
 * answer is now remembered for 10 minutes.
 *
 * Run: cd tests/upgrade && npx vitest run cycle-drain-2026-12-16.canister.test.ts
 * (needs .dfx/local/canisters/{quote,payment,property,contractor,job}/*.wasm)
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { PocketIc, createIdentity, SubnetStateType } from "@dfinity/pic";
import { IDL } from "@icp-sdk/core/candid";
import { TransportSecretKey } from "@icp-sdk/vetkeys";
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
const errText = (r: R<unknown>) => ("err" in r ? JSON.stringify(r.err) : "ok");

const CANISTERS = ["quote", "payment", "property", "contractor", "job", "photo"] as const;
type Name = (typeof CANISTERS)[number];
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

describe("cycle-drain 2026-12-16", () => {
  let pic: PocketIc;
  const ids = {} as Record<Name, any>;
  const svcs = {} as Record<Name, IDL.ServiceClass>;

  const admin = createIdentity("cd16-admin");
  const contractor = createIdentity("cd16-contractor");

  const as = (name: Name, who: Identity) => {
    const a = pic.createActor<any>((() => svcs[name]) as any, ids[name]);
    a.setIdentity(who);
    return a;
  };
  const nowNs = async () => BigInt(await pic.getTime()) * 1_000_000n;

  async function home(owner: Identity, tier: "Free" | "Pro"): Promise<string> {
    if (tier === "Pro")
      ok(await as("payment", admin).adminActivateStripeSubscription(owner.getPrincipal(), { Pro: null }, 12n));
    return ok<any>(
      await as("property", owner).registerProperty({
        address: `${owner.getPrincipal().toText().slice(0, 5)} Elm St`,
        city: "Orlando",
        state: "FL",
        zipCode: "32801",
        propertyType: { SingleFamily: null },
        yearBuilt: 2001n,
        squareFeet: 2100n,
        tier: { [tier]: null },
      }),
    ).id;
  }
  const request = (owner: Identity, propertyId: string, n: number) =>
    as("quote", owner).createQuoteRequest(
      propertyId,
      { Roofing: null },
      `Roof ${n}`,
      { Low: null },
      [],
      [],
      [],
      [],
      [],
    );
  const sealed = async (owner: Identity, propertyId: string, n: number) =>
    as("quote", owner).createSealedBidRequest(
      propertyId,
      { Roofing: null },
      `Sealed ${n}`,
      { Low: null },
      (await nowNs()) + BigInt(2 * HOUR_MS) * 1_000_000n,
      [],
      [],
      [],
      [],
      [],
    );

  beforeAll(async () => {
    // An II subnet provides test_key_1 for the vetKD derive behind bid reveals.
    pic = await createPic({
      ii: { state: { type: SubnetStateType.New } },
      application: [{ state: { type: SubnetStateType.New } }],
    });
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
      const addArgs =
        methods.get("addAdmin")!.argTypes.length === 2 ? [admin.getPrincipal(), "n"] : [admin.getPrincipal()];
      if (methods.has("initAdmins")) ok(await as(name, admin).initAdmins([admin.getPrincipal()], "n"));
      else ok(await as(name, admin).addAdmin(...addArgs));
    }
    ok(await as("quote", admin).setPaymentCanisterId(ids.payment));
    ok(await as("quote", admin).setPropertyCanisterId(ids.property));
    ok(await as("quote", admin).setContractorCanisterId(ids.contractor));
    ok(await as("property", admin).setPaymentCanisterId(ids.payment));
    ok(await as("job", admin).setPropertyCanisterId(ids.property.toText()));
    ok(await as("job", admin).setContractorCanisterId(ids.contractor.toText()));
    ok(await as("job", admin).setPaymentCanisterId(ids.payment.toText()));
    ok(
      await as("contractor", contractor).register({
        name: "Ace Roofing",
        specialties: [{ Roofing: null }],
        email: "c@example.com",
        phone: "+14075550100",
      }),
    );
  }, 180_000);

  afterAll(async () => {
    await pic?.tearDown();
  });

  describe("CD-16: daily cap on new quote requests", () => {
    it("a free homeowner can open 5 requests a day, cancelled ones included", async () => {
      const owner = createIdentity("cd16-free");
      const pid = await home(owner, "Free");
      for (let n = 1; n <= 5; n++) {
        const req = ok<any>(await request(owner, pid, n));
        ok(await as("quote", owner).cancelQuoteRequest(req.id)); // frees the open slot, not the daily one
      }
      expect(errText(await request(owner, pid, 6))).toMatch(/new quote requests a day/);

      await pic.advanceTime(DAY_MS + 1_000);
      await pic.tick();
      ok(await request(owner, pid, 7));
    });

    it("a Pro homeowner can open 20 a day, sealed ones counted with the rest", async () => {
      const owner = createIdentity("cd16-pro");
      const pid = await home(owner, "Pro");
      for (let n = 1; n <= 15; n++) ok(await request(owner, pid, n));
      for (let n = 16; n <= 20; n++) ok(await sealed(owner, pid, n));
      expect(errText(await request(owner, pid, 21))).toMatch(/new quote requests a day/);
      expect(errText(await sealed(owner, pid, 22))).toMatch(/new quote requests a day/);
    });
  });

  describe("CD-16: contractor signature notices", () => {
    const awaitingNotices = async (after: bigint) => {
      const page = ok<any>(await as("job", admin).getNotificationEvents(after, 200n));
      return page.events.filter(
        (e: any) =>
          e.kind === "job_awaiting_contractor_signature" &&
          e.recipient[0]?.toText() === contractor.getPrincipal().toText(),
      ).length;
    };
    const latestSeq = async () => ok<any>(await as("job", admin).getNotificationEvents(0n, 0n)).latestSeq as bigint;

    it("tells a contractor about one homeowner's jobs at most 3 times a day", async () => {
      const owner = createIdentity("cd16-jobs");
      const pid = await home(owner, "Free");
      const before = await latestSeq();
      const completed = (await nowNs()) - 86_400_000_000_000n;
      for (let n = 1; n <= 6; n++) {
        const job = ok<any>(
          await as("job", owner).createJob(
            pid,
            `Roof patch ${n}`,
            { Roofing: null },
            "Patched",
            ["Ace Roofing"],
            50_000n,
            completed,
            [],
            [],
            false,
            [],
          ),
        );
        ok(await as("job", owner).verifyJob(job.id)); // homeowner signs
        ok(await as("job", owner).linkContractor(job.id, contractor.getPrincipal())); // → notice
      }
      expect(await awaitingNotices(before)).toBe(3);

      await pic.advanceTime(DAY_MS + 1_000);
      await pic.tick();
      const job = ok<any>(
        await as("job", owner).createJob(
          pid,
          "Roof patch 7",
          { Roofing: null },
          "Patched",
          ["Ace Roofing"],
          50_000n,
          completed,
          [],
          [],
          false,
          [],
        ),
      );
      ok(await as("job", owner).verifyJob(job.id));
      ok(await as("job", owner).linkContractor(job.id, contractor.getPrincipal()));
      expect(await awaitingNotices(before)).toBe(4);
    });
  });

  describe("CD-20: daily cap on new jobs per home", () => {
    it("a home takes 50 new jobs a day", async () => {
      const owner = createIdentity("cd20-jobs");
      const pid = await home(owner, "Free");
      const completed = (await nowNs()) - 86_400_000_000_000n;
      const create = (n: number) =>
        as("job", owner).createJob(pid, `Fix ${n}`, { Plumbing: null }, "Fixed", [], 0n, completed, [], [], true, []);
      for (let n = 1; n <= 50; n++) {
        if (n % 25 === 0) await pic.advanceTime(61_000); // stay under 30 updates a minute
        ok(await create(n));
      }
      await pic.advanceTime(61_000);
      expect(errText(await create(51))).toMatch(/50 new jobs a day/);

      await pic.advanceTime(DAY_MS);
      await pic.tick();
      ok(await create(52));
    });
  });

  describe("CD-17: bid reveals", () => {
    const nextMinute = async () => {
      await pic.advanceTime(61_000);
      await pic.tick();
    };
    const tpk = () => TransportSecretKey.random().publicKeyBytes();
    const closeAll = async () => {
      await pic.advanceTime(2 * HOUR_MS + 1_000);
      await pic.tick();
    };

    it("a request with no bids reveals an empty list and derives no key", async () => {
      const owner = createIdentity("cd17-empty");
      const pid = await home(owner, "Pro");
      const req = ok<any>(await sealed(owner, pid, 1));
      await closeAll();
      for (let i = 0; i < 7; i++) {
        // more than the 5 derives a request gets a day
        const r = ok<any>(await as("quote", owner).revealBidsEncrypted(req.id, tpk()));
        expect(r.bids).toHaveLength(0);
        expect(r.encryptedKey).toHaveLength(0);
      }
    });

    it("a homeowner may reveal 10 times a day across all their requests", async () => {
      const owner = createIdentity("cd17-reveals");
      const pid = await home(owner, "Pro");
      const reqs: string[] = [];
      for (let n = 1; n <= 3; n++) {
        const req = ok<any>(await sealed(owner, pid, n));
        ok(
          await as("quote", contractor).submitSealedBid(
            req.id,
            Array.from({ length: 120 }, (_, i) => i % 256),
            14n,
          ),
        );
        reqs.push(req.id);
      }
      await closeAll();
      let revealed = 0;
      for (const id of reqs) {
        for (let i = 0; i < 4 && revealed < 10; i++, revealed++) {
          const r = ok<any>(await as("quote", owner).revealBidsEncrypted(id, tpk()));
          expect(r.encryptedKey.length).toBeGreaterThan(0);
        }
      }
      await nextMinute();
      expect(errText(await as("quote", owner).revealBidsEncrypted(reqs[2], tpk()))).toMatch(
        /opened bids 10 times today/,
      );

      await pic.advanceTime(DAY_MS + 1_000);
      await pic.tick();
      ok(await as("quote", owner).revealBidsEncrypted(reqs[2], tpk()));
    });

    it("a homeowner may open 5 sealed-bid requests a day", async () => {
      const owner = createIdentity("cd17-sealed");
      const pid = await home(owner, "Pro");
      for (let n = 1; n <= 5; n++) ok(await sealed(owner, pid, n));
      expect(errText(await sealed(owner, pid, 6))).toMatch(/5 sealed-bid requests a day/);
      ok(await request(owner, pid, 7)); // ordinary requests still have their own room
    });
  });

  describe("CD-19: whole-table queries can't be sent as updates", () => {
    // The same methods declared without `query`, as a caller sending them as
    // update calls would.
    const asUpdate = (name: Name, fields: Record<string, [IDL.Type[], IDL.Type[]]>) => {
      const svc = () =>
        IDL.Service(Object.fromEntries(Object.entries(fields).map(([m, [a, r]]) => [m, IDL.Func(a, r, [])])));
      const a = pic.createActor<any>(svc as any, ids[name]);
      a.setIdentity(createIdentity("cd19-caller"));
      return a;
    };
    const refused = /inspect|reject|IC0516|rejected the message|canister_inspect_message/i;
    const cases: Array<[Name, string, IDL.Type[], unknown[]]> = [
      ["job", "getMetrics", [], []],
      ["payment", "getSubscriptionStats", [], []],
      ["contractor", "getAll", [], []],
      ["property", "execute", [IDL.Text], [JSON.stringify({ start: "homes" })]],
      ["photo", "getListingPhotoDataBatch", [IDL.Vec(IDL.Text)], [[]]],
    ];

    it.each(cases)("%s.%s is refused as an update and still answers as a query", async (name, method, args, values) => {
      const upd = asUpdate(name, { [method]: [args, [IDL.Reserved]] });
      await expect(upd[method](...values)).rejects.toThrow(refused);
      const q = as(name, createIdentity("cd19-caller"));
      await expect(q[method](...values)).resolves.toBeDefined();
    });

    it("leaves ordinary update calls alone", async () => {
      const owner = createIdentity("cd19-owner");
      await home(owner, "Free"); // registerProperty is an update
    });
  });

  describe("CD-25: agent methods remember a caller who isn't an agent", () => {
    it("asks contractor once, then answers from the cache", async () => {
      const stranger = createIdentity("cd25-stranger");
      expect(Object.keys((await as("quote", stranger).agentGetOpenRequests()).err)[0]).toBe("NotAuthorized");
      await pic.stopCanister({ canisterId: ids.contractor, sender: CONTROLLER.getPrincipal() });
      try {
        // contractor is down, so a second lookup would be #Unavailable.
        expect(Object.keys((await as("quote", stranger).agentGetOpenRequests()).err)[0]).toBe("NotAuthorized");
        expect(Object.keys((await as("quote", createIdentity("cd25-other")).agentGetOpenRequests()).err)[0]).toBe(
          "Unavailable",
        );
      } finally {
        await pic.startCanister({ canisterId: ids.contractor, sender: CONTROLLER.getPrincipal() });
      }
    });
  });
});
