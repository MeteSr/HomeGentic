/**
 * scripts/ci/check-knip-exports.mjs (clean-code audit 2026-11-30): knip's
 * file check misses a dead function whose file is still imported for
 * something else. The exports gate keeps a baseline of the unused exports
 * there are today and fails on a new one, or on a baseline entry that has
 * gone (so the baseline only shrinks).
 */

import { describe, it, expect } from "vitest";
// @ts-expect-error plain ESM module without types
import { unusedExports, compareWithBaseline } from "../../../../scripts/ci/check-knip-exports.mjs";

const REPORT = {
  issues: [
    {
      file: "frontend/src/services/a.ts",
      exports: [{ name: "deadFn", line: 3 }],
      types: [{ name: "DeadType", line: 9 }],
      files: [],
    },
    { file: "frontend/src/services/b.ts", exports: [], types: [], files: [] },
  ],
};

describe("unusedExports", () => {
  it("lists every unused export and type as file:name, sorted", () => {
    expect(unusedExports(REPORT)).toEqual([
      "frontend/src/services/a.ts:DeadType",
      "frontend/src/services/a.ts:deadFn",
    ]);
  });

  it("reads knip's keyed form too", () => {
    expect(unusedExports({ issues: [{ file: "x.ts", exports: { f: { name: "f" } }, types: {} }] })).toEqual(["x.ts:f"]);
  });
});

describe("compareWithBaseline", () => {
  it("passes when the report matches the baseline", () => {
    expect(compareWithBaseline(["a:x", "b:y"], ["a:x", "b:y"])).toEqual({ added: [], gone: [] });
  });

  it("reports a new unused export", () => {
    expect(compareWithBaseline(["a:x", "c:z"], ["a:x"]).added).toEqual(["c:z"]);
  });

  it("reports a baseline entry that is no longer unused, so the baseline shrinks", () => {
    expect(compareWithBaseline(["a:x"], ["a:x", "b:y"]).gone).toEqual(["b:y"]);
  });
});
