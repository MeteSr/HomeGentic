/**
 * Canister state lives in a mops migration chain (backend/<name>/migrations,
 * adopted 2026-12-16 before the first mainnet install). A migration can't see
 * an actor class's install argument, so auth's first admin (the deployer it is
 * installed with) is set by the actor body, once:
 *
 *  MC.1 the principal auth is installed with is its admin
 *  MC.2 an upgrade with another principal doesn't make that one an admin, and
 *       keeps the first (and its data)
 *  MC.3 once the deployer has removed itself, an upgrade doesn't put it back
 *
 * Run: cd tests/upgrade && npx vitest run migration-chain.canister.test.ts
 * (needs .dfx/local/canisters/auth/auth.wasm)
 */
import { describe, it, expect, afterEach } from "vitest";
import { createIdentity, type PocketIc } from "@dfinity/pic";
import { IDL } from "@icp-sdk/core/candid";
import type { Principal } from "@icp-sdk/core/principal";
import { readFileSync } from "fs";
import { createPic, wasmPath, tearDownLeftovers } from "./__helpers__/setup";

const authIdl = ({ IDL: I }: { IDL: typeof IDL }) => {
  const Error = I.Variant({
    NotFound: I.Null,
    AlreadyExists: I.Null,
    NotAuthorized: I.Null,
    Paused: I.Null,
    InvalidInput: I.Text,
    RateLimited: I.Null,
    Unavailable: I.Text,
  });
  const R = I.Variant({ ok: I.Null, err: Error });
  return I.Service({
    addAdmin: I.Func([I.Principal], [R], []),
    removeAdmin: I.Func([I.Principal], [R], []),
    setUpdateRateLimit: I.Func([I.Nat], [R], []),
  });
};

const arg = (p: Principal) => new Uint8Array(IDL.encode([IDL.Principal], [p]));
const tag = (r: any) => ("ok" in r ? "ok" : Object.keys(r.err)[0]);

describe("auth: the install argument seeds the first admin once", () => {
  afterEach(tearDownLeftovers);
  const deployer = createIdentity("mc-deployer");
  const other = createIdentity("mc-other");
  const ctl = createIdentity("mc-controller");

  async function install(pic: PocketIc) {
    const f = await pic.setupCanister({
      idlFactory: authIdl,
      wasm: wasmPath("auth"),
      sender: ctl.getPrincipal(),
      arg: arg(deployer.getPrincipal()),
    });
    const as = (id: typeof deployer) => {
      const a = pic.createActor<any>(authIdl, f.canisterId);
      a.setIdentity(id);
      return a;
    };
    const upgradeWith = (p: Principal) =>
      pic.upgradeCanister({
        canisterId: f.canisterId,
        wasm: readFileSync(wasmPath("auth")),
        arg: arg(p),
        sender: ctl.getPrincipal(),
      });
    return { as, upgradeWith };
  }

  it("MC.1 the install argument is an admin; nobody else is", async () => {
    const pic = await createPic();
    const { as } = await install(pic);
    expect(tag(await as(deployer).setUpdateRateLimit(30n))).toBe("ok");
    expect(tag(await as(other).setUpdateRateLimit(30n))).toBe("NotAuthorized");
  });

  it("MC.2 an upgrade with another argument adds no admin and keeps the first", async () => {
    const pic = await createPic();
    const { as, upgradeWith } = await install(pic);
    const third = createIdentity("mc-third");
    expect(tag(await as(deployer).addAdmin(third.getPrincipal()))).toBe("ok");
    await upgradeWith(other.getPrincipal());
    expect(tag(await as(other).setUpdateRateLimit(30n))).toBe("NotAuthorized");
    expect(tag(await as(deployer).setUpdateRateLimit(30n))).toBe("ok");
    expect(tag(await as(third).setUpdateRateLimit(30n))).toBe("ok");
  });

  it("MC.3 a deployer that removed itself isn't put back by an upgrade", async () => {
    const pic = await createPic();
    const { as, upgradeWith } = await install(pic);
    const third = createIdentity("mc-third");
    expect(tag(await as(deployer).addAdmin(third.getPrincipal()))).toBe("ok");
    expect(tag(await as(third).removeAdmin(deployer.getPrincipal()))).toBe("ok");
    await upgradeWith(deployer.getPrincipal());
    expect(tag(await as(deployer).setUpdateRateLimit(30n))).toBe("NotAuthorized");
  });
});
