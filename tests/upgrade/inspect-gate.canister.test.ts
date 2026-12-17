/**
 * Early, cheap refusals in `system func inspect` (cycle-drain advice review
 * 2026-12-17, /mnt/project-files/audits/cycle-drain-advice-2026-12-17.md).
 * inspect runs before the ingress fee is charged, so a message it refuses
 * costs us nothing. The rules are checked against the source in
 * scripts/ops/test/inspect-gate.test.mjs; this shows them on running canisters.
 *
 * 1. Every plain query sent as an update is refused (it would run on every
 *    replica at our cost). As a query it still answers. auth's session
 *    lookups are the exception: the Worker and the IoT gateway send them as
 *    updates on purpose, for a certified answer.
 * 2. A caller that has used its per-minute update allowance is refused in
 *    inspect until the window closes, even on methods that don't count.
 * 3. Arguments are capped per method: 8 KiB for IDs and numbers only, 64 KiB
 *    for free text, records and lists.
 * 4. A quote's or sealed bid's timeline is at most 1,095 days (it was an
 *    unbounded Nat).
 *
 * Run: cd tests/upgrade && npx vitest run inspect-gate.canister.test.ts
 * (needs .dfx/local/canisters/{auth,job,property,quote,report}/*.wasm)
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { PocketIc, createIdentity } from "@dfinity/pic";
import type { Identity } from "@icp-sdk/core/agent";
import { IDL } from "@icp-sdk/core/candid";
import { createPic, wasmPath } from "./__helpers__/setup";
import { serviceFromWasm } from "./__helpers__/candid";

const KIB = 1024;
const DAY_NS = 24n * 3_600_000_000_000n;
const refused = /inspect|reject|IC0516|rejected the message|canister_inspect_message/i;
const NAMES = ["auth", "job", "property", "quote", "report"] as const;
type Name = (typeof NAMES)[number];
type R = { ok: any } | { err: Record<string, unknown> };
const errKey = (r: R) => ("err" in r ? Object.keys(r.err)[0] : "ok");

describe("inspect gate", () => {
  let pic: PocketIc;
  const ids = {} as Record<Name, any>;
  const svcs = {} as Record<Name, IDL.ServiceClass>;
  const admin = createIdentity("gate-admin");

  const as = (name: Name, who: Identity) => {
    const a = pic.createActor<any>((() => svcs[name]) as any, ids[name]);
    a.setIdentity(who);
    return a;
  };
  /** The same methods declared without `query`, as a caller sending them as updates would. */
  const asUpdate = (name: Name, who: Identity, fields: Record<string, IDL.Type[]>) => {
    const svc = () =>
      IDL.Service(Object.fromEntries(Object.entries(fields).map(([m, a]) => [m, IDL.Func(a, [IDL.Reserved], [])])));
    const a = pic.createActor<any>(svc as any, ids[name]);
    a.setIdentity(who);
    return a;
  };

  beforeAll(async () => {
    pic = await createPic();
    for (const name of NAMES) {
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
    }
  }, 180_000);

  afterAll(async () => {
    await pic?.tearDown();
  });

  describe("queries sent as updates", () => {
    const caller = createIdentity("gate-query");
    const cases: Array<[Name, string, IDL.Type[], unknown[]]> = [
      ["auth", "getProfile", [], []],
      ["job", "getJob", [IDL.Text], ["JOB_missing"]],
      ["property", "getProperty", [IDL.Text], ["PROP_missing"]],
      ["quote", "getOpenRequestsPage", [IDL.Nat, IDL.Nat], [0n, 10n]],
      ["report", "getAttestationKey", [], []],
    ];

    it.each(cases)("%s.%s is refused as an update and still answers as a query", async (name, method, args, values) => {
      await expect(asUpdate(name, caller, { [method]: args })[method](...values)).rejects.toThrow(refused);
      await expect(as(name, caller)[method](...values)).resolves.toBeDefined();
    });

    it("lets auth's session lookups through as certified updates", async () => {
      const upd = asUpdate("auth", caller, { resolveAgentSession: [IDL.Text] });
      await expect(upd.resolveAgentSession("no-such-token")).resolves.toBeDefined();
    });
  });

  describe("a caller over its per-minute limit", () => {
    it("is refused in inspect until the window closes", async () => {
      const busy = createIdentity("gate-busy");
      const property = as("property", busy);
      // initiateTransfer counts against the 30-a-minute update limit.
      for (let i = 0; i < 30; i++) expect(errKey(await property.initiateTransfer("PROP_missing"))).toBe("NotFound");
      await expect(property.initiateTransfer("PROP_missing")).rejects.toThrow(refused);
      // dismissNotifications doesn't count, but the caller is still refused.
      await expect(property.dismissNotifications("PROP_missing")).rejects.toThrow(refused);
      // Someone else isn't affected.
      expect(errKey(await as("property", createIdentity("gate-calm")).dismissNotifications("PROP_missing"))).toBe(
        "NotFound",
      );
      await pic.advanceTime(61_000);
      await pic.tick();
      expect(errKey(await property.dismissNotifications("PROP_missing"))).toBe("NotFound");
    });

    it("never applies to an admin", async () => {
      const report = as("report", admin);
      for (let i = 0; i < 35; i++) expect(errKey(await report.revokeShareLink("RPT_missing"))).toBe("NotFound");
    });
  });

  describe("argument size caps", () => {
    const user = createIdentity("gate-size");

    it("caps a method that takes only IDs at 8 KiB", async () => {
      await expect(as("report", user).revokeShareLink("t".repeat(9 * KIB))).rejects.toThrow(refused);
      expect(errKey(await as("report", user).revokeShareLink("t".repeat(7 * KIB)))).toBe("NotFound");
    });

    it("lets a method that takes free text carry up to 64 KiB", async () => {
      const r = await as("auth", user).updateProfile({ email: "x".repeat(60 * KIB), phone: "" });
      expect(errKey(r)).not.toBe("ok"); // reached the method, which has its own checks
      await expect(as("auth", user).updateProfile({ email: "x".repeat(70 * KIB), phone: "" })).rejects.toThrow(refused);
    });
  });

  describe("quote timeline", () => {
    it("is at most 1,095 days", async () => {
      const owner = createIdentity("gate-owner");
      const pro = createIdentity("gate-pro");
      const request = await as("quote", owner).createQuoteRequest(
        "PROP-GATE",
        { HVAC: null },
        "AC out",
        { High: null },
        ["32801"],
        [],
        [],
        [],
        [],
      );
      expect(errKey(request)).toBe("ok");
      const id = (request as any).ok.id;
      const validUntil = BigInt(await pic.getTime()) * 1_000_000n + 30n * DAY_NS;
      const tooLong = await as("quote", pro).submitQuote(id, 90_000n, 1_096n, validUntil);
      expect(JSON.stringify(tooLong.err)).toMatch(/1,095 days/);
      expect(errKey(await as("quote", pro).submitQuote(id, 90_000n, 1_095n, validUntil))).toBe("ok");
      // A sealed bid's timeline is checked before anything else is looked up.
      const sealed = await as("quote", pro).submitSealedBid("REQ_missing", [1], 1_096n);
      expect(JSON.stringify(sealed.err)).toMatch(/1,095 days/);
    });
  });
});
