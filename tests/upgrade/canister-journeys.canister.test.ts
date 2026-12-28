/**
 * Homeowners using the app at once, against real canisters through PocketIC's
 * HTTP gateway (__helpers__/journeys.ts): sign in, add a home, open the
 * dashboard, log a job, sign it.
 *
 *  JRN.1 every flow finishes for every user when they all run at once
 *
 * CI runs it with 6 users as a smoke test. The Load Tests workflow runs it
 * with LOAD_USERS (default there: 60) and writes the table to the job summary
 * (LOAD_REPORT). PocketIC's timings compare runs; they aren't mainnet's.
 *
 * Run: cd tests/upgrade && LOAD_USERS=40 npx vitest run canister-journeys.canister.test.ts
 * (needs .dfx/local/canisters/<name>/<name>.wasm for the canisters below)
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { PocketIc, createIdentity } from "@dfinity/pic";
import type { Identity } from "@icp-sdk/core/agent";
import { IDL } from "@icp-sdk/core/candid";
import { appendFileSync } from "fs";
import { createPic, wasmPath, CONTROLLER } from "./__helpers__/setup";
import { serviceFromWasm } from "./__helpers__/candid";
import { runJourneys, journeyReport, FLOWS, JOURNEY_CANISTERS } from "./__helpers__/journeys";

const CANISTERS = [...JOURNEY_CANISTERS, "payment"] as const;
type Name = (typeof CANISTERS)[number];
const USERS = Number(process.env.LOAD_USERS ?? 6);

function ok<T>(r: any): T {
  if (r && "err" in r)
    throw new Error(`expected ok, got ${JSON.stringify(r.err, (_, v) => (typeof v === "bigint" ? `${v}` : v))}`);
  return r.ok as T;
}

describe("canister journeys under concurrency", () => {
  let pic: PocketIc;
  let host = "";
  const ids = {} as Record<Name, any>;
  const svcs = {} as Record<Name, IDL.ServiceClass>;
  const admin = createIdentity("jrn-admin");

  const as = (name: Name, who: Identity) => {
    const a = pic.createActor<any>((() => svcs[name]) as any, ids[name]);
    a.setIdentity(who);
    return a;
  };
  /** Calls `setter` on `name` with `target`'s id, if `name` has it. */
  async function wire(name: Name, setter: string, target: Name) {
    const field = new Map(svcs[name]._fields).get(setter) as any;
    if (!field) return;
    ok(await as(name, admin)[setter](field.argTypes[0].name === "principal" ? ids[target] : ids[target].toText()));
  }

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
      else {
        const addAdmin = methods.get("addAdmin") as any;
        ok(
          await as(name, admin).addAdmin(
            ...(addAdmin.argTypes.length === 2 ? [admin.getPrincipal(), "n"] : [admin.getPrincipal()]),
          ),
        );
      }
    }
    for (const name of CANISTERS) {
      if (name !== "property") await wire(name, "setPropertyCanisterId", "property");
      if (name !== "payment") await wire(name, "setPaymentCanisterId", "payment");
    }
    ok(await as("property", admin).addTrustedCanister(ids.photo));
    host = `http://localhost:${await pic.makeLive()}`;
  }, 180_000);

  afterAll(async () => {
    await pic?.stopLive().catch(() => {});
    await pic?.tearDown();
  });

  it(`JRN.1 every flow finishes for all ${USERS} users at once`, async () => {
    const stats = await runJourneys({
      host,
      ids: Object.fromEntries(JOURNEY_CANISTERS.map((c) => [c, ids[c].toText()])) as any,
      users: USERS,
    });
    const report = journeyReport(stats, USERS);
    console.log(report);
    if (process.env.LOAD_REPORT) appendFileSync(process.env.LOAD_REPORT, `${report}\n`);
    for (const f of FLOWS) {
      expect(stats[f].runs, f).toBe(USERS);
      expect(stats[f].finished, f).toBe(USERS);
    }
  }, 600_000);
});
