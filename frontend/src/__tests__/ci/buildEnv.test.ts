/**
 * scripts/ci/check-build-env.mjs: checks the production bundle itself.
 * "Delete my account" read its canister ids through an alias of process.env,
 * which Vite doesn't replace, so the built page had none and deleted nothing.
 * Unit tests (Node's real process.env) and e2e (mock mode) both passed.
 * The check builds with a made-up id per canister and fails when a canister
 * id read survives into the bundle or an id never makes it in.
 */

import { describe, it, expect } from "vitest";
// @ts-expect-error plain ESM module without types
import { checkBundle, sentinelId } from "../../../../scripts/ci/check-build-env.mjs";

const ids = { JOB: sentinelId("JOB"), AUTH: sentinelId("AUTH") };

describe("checkBundle", () => {
  it("passes when every id is baked in and no read is left", () => {
    const js = `var a=[{label:\`jobs\`,id:\`${ids.JOB}\`},{label:\`profile\`,id:\`${ids.AUTH}\`}];`;
    expect(checkBundle(js, ids)).toEqual([]);
  });

  it("fails on a canister id read left in the bundle (the account-deletion bug)", () => {
    const js = `var z={},a=[{label:\`jobs\`,id:z.JOB_CANISTER_ID}];var b=\`${ids.AUTH}\`;`;
    expect(checkBundle(js, ids)).toEqual([
      "a canister id read was left in the bundle (z.JOB_CANISTER_ID): read process.env.X directly",
      "JOB_CANISTER_ID never reached the bundle",
    ]);
  });

  it("gives each canister its own made-up id", () => {
    expect(sentinelId("JOB")).not.toBe(sentinelId("AUTH"));
  });
});
