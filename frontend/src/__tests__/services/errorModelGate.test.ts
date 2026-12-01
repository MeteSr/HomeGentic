/**
 * Gate (test-gap audit 2026-11-03): client services turn a canister's #err
 * into a typed CanisterError (CLAUDE.md, "Errors"), never an Error whose
 * message is the variant serialised as JSON. That JSON reached toasts as
 * `{"InvalidInput":"…"}` and defeated hasErrorCode / isRetryable.
 */

import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync, statSync } from "fs";
import { resolve, relative } from "path";

const ROOT = resolve(__dirname, "../../../..");
const DIRS = ["frontend/src/services", "mobile/src", "dashboard/src", "packages/shared/src"];
const BANNED = /new Error\(\s*JSON\.stringify\(/;
/** A local copy of the shared unwrap, or an unwrap that takes `any` (clean-code audit 2026-11-30). */
const LOCAL_UNWRAP = /function unwrap\w*(<\w+>)?\(\s*\w+\s*:\s*any\b|function unwrap<T>\(/;
/** A raw exception message shown to a person: agent rejects and traps reach the page. */
const RAW_MESSAGE = /setError\([^;]*\b(e|err|error)\??\.message\b/;
// The admin dashboard is left out: its operators want the raw detail.
const UI_DIRS = ["frontend/src", "mobile/src"];

function hitsFor(dirs: string[], pattern: RegExp, skip: (path: string) => boolean = () => false): string[] {
  return dirs.flatMap((d) => files(resolve(ROOT, d))).flatMap((f) =>
    skip(relative(ROOT, f))
      ? []
      : readFileSync(f, "utf8")
          .split("\n")
          .flatMap((line, i) => (pattern.test(line) ? [`${relative(ROOT, f)}:${i + 1}`] : [])),
  );
}

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = resolve(dir, f);
    if (f === "__tests__" || f === "node_modules") return [];
    if (statSync(p).isDirectory()) return files(p);
    return /\.(ts|tsx)$/.test(f) && !/\.test\.tsx?$/.test(f) ? [p] : [];
  });
}

describe("error model gate", () => {
  it("no client code throws a canister error as JSON text", () => {
    const hits = DIRS.flatMap((d) => files(resolve(ROOT, d))).flatMap((f) =>
      readFileSync(f, "utf8")
        .split("\n")
        .flatMap((line, i) => (BANNED.test(line) ? [`${relative(ROOT, f)}:${i + 1}`] : [])),
    );
    expect(hits, "throw canisterError(result.err) instead").toEqual([]);
  });

  it("services use the shared unwrap instead of their own copy", () => {
    const hits = hitsFor(DIRS, LOCAL_UNWRAP, (f) => f === "packages/shared/src/canisterError.ts");
    expect(hits, "import { unwrap } from @homegentic/shared/canisterError").toEqual([]);
  });

  it("pages show errorMessage(e, fallback), never a raw exception message", () => {
    expect(hitsFor(UI_DIRS, RAW_MESSAGE), "setError(errorMessage(e, \"…\")) instead").toEqual([]);
  });
});
