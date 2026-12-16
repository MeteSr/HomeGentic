/**
 * A canister built from a base with no migration chain can't be upgraded to a
 * build that has one ("Memory-incompatible program upgrade"): that move is a
 * reinstall. baseFor() lets the upgrade tests say so instead of failing, but
 * only when the PR or deploy has opted in (ALLOW_STABLE_BREAK=1, the
 * allow-stable-break label / allow_upgrade_break input).
 *
 * Run: cd tests/upgrade && npx vitest run chain-jump.unit.test.ts
 */
import { describe, it, expect } from "vitest";
import { mkdtempSync, mkdirSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { baseFor } from "./__helpers__/chainJump";

function builds(head: boolean, base: boolean) {
  const root = mkdtempSync(join(tmpdir(), "chain-jump-"));
  for (const [dir, chain] of [
    ["local", head],
    ["base", base],
  ] as const) {
    mkdirSync(join(root, dir, "canisters", "fee"), { recursive: true });
    writeFileSync(join(root, dir, "canisters", "fee", "fee.wasm"), "wasm");
    if (chain) writeFileSync(join(root, dir, "canisters", "fee", "migration-chain"), "");
  }
  return { head: join(root, "local"), base: join(root, "base") };
}

describe("baseFor", () => {
  it("returns the base build when both sides have the chain, or neither", () => {
    for (const [h, b] of [
      [true, true],
      [false, false],
    ] as const) {
      const d = builds(h, b);
      expect(baseFor("fee", d.head, d.base, {})).toBe(join(d.base, "canisters/fee/fee.wasm"));
    }
  });

  it("returns null when the base has no build", () => {
    const d = builds(true, true);
    expect(baseFor("job", d.head, d.base, {})).toBeNull();
  });

  it("a pre-chain base under a chain head: still the base (the test fails) unless ALLOW_STABLE_BREAK=1", () => {
    const d = builds(true, false);
    expect(baseFor("fee", d.head, d.base, {})).toBe(join(d.base, "canisters/fee/fee.wasm"));
    expect(baseFor("fee", d.head, d.base, { ALLOW_STABLE_BREAK: "1" })).toBeNull();
  });
});
