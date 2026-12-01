/**
 * Package caches stay out of git (clean-code audit 2026-11-30: .mops/ was
 * committed by accident). CI and the deploy scripts run `mops install
 * --locked`, which rebuilds .mops/ from mops.lock.
 */

import { describe, it, expect } from "vitest";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const ROOT = resolve(__dirname, "../../../../");

describe("package caches", () => {
  it(".gitignore lists .mops/", () => {
    const lines = readFileSync(resolve(ROOT, ".gitignore"), "utf8")
      .split("\n")
      .map((l) => l.trim());
    expect(lines).toContain(".mops/");
  });

  it("no file under .mops/ is tracked", () => {
    const tracked = execFileSync("git", ["ls-files", ".mops"], { cwd: ROOT, encoding: "utf8" }).trim();
    expect(tracked).toBe("");
  });

  it("mops.lock is tracked, so `mops install --locked` can rebuild it", () => {
    const tracked = execFileSync("git", ["ls-files", "mops.lock"], { cwd: ROOT, encoding: "utf8" }).trim();
    expect(tracked).toBe("mops.lock");
  });
});
