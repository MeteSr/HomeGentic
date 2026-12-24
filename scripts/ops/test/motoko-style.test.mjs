// Motoko style gate (motoko-commandments 2 and 12): mo-fmt rewrites to the
// moc 2 forms and lintoko runs the rules in lint/, both pinned in mops.toml,
// and CI fails on a file either would change. Applied migration files are
// frozen (never edited), so the format check leaves migrations alone.
// Run: npm test --prefix scripts/ops
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(fileURLToPath(new URL(".", import.meta.url)), "../../..");
const read = (f) => readFileSync(join(ROOT, f), "utf8");
const toolchain = read("mops.toml").match(/^\[toolchain\]\n([^[]*)/m)?.[1] ?? "";

test("mops.toml pins mo-fmt and lintoko, and points mops lint at lint/", () => {
  assert.match(toolchain, /^mo-fmt = "\d+\.\d+\.\d+"$/m);
  assert.match(toolchain, /^lintoko = "\d+\.\d+\.\d+"$/m);
  assert.match(read("mops.toml"), /^\[lint\]\nrules = \[\s*"lint"\s*\]$/m);
  assert.ok(
    readdirSync(join(ROOT, "lint")).some((f) => f.endsWith(".toml")),
    "lint/ holds no rules",
  );
});

test("mo-fmt rewrites to moc 2 syntax", () => {
  assert.match(read("mo-fmt.toml"), /^syntax = "moc2"$/m);
});

test("the style check runs in CI, with the pinned tools, and skips migration files", () => {
  const script = read("scripts/ci/check-motoko-style.sh");
  assert.match(script, /mops toolchain bin mo-fmt/);
  assert.match(script, /mops toolchain bin lintoko/);
  assert.match(script, /--check/);
  assert.match(script, /\/migrations\//);
  assert.match(read(".github/workflows/ci.yml"), /bash scripts\/ci\/check-motoko-style\.sh/);
});

test("no actor keeps the moc 1 `persistent` keyword", () => {
  const mains = readdirSync(join(ROOT, "backend")).filter((d) => d !== "shared");
  const left = mains.filter((c) => /^persistent actor/m.test(read(`backend/${c}/main.mo`)));
  assert.deepEqual(left, []);
});
