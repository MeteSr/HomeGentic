// The canister toolchain (icp-cli, ic-wasm, mops, moc) is pinned in many
// places: every workflow, the deploy scripts, scripts/ops and the rebuild
// instructions in docs/VERIFY_BUILD.md. A release is only reproducible if they
// all name the same versions, so this fails on any drift.
// Run: npm test --prefix scripts/ops
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(fileURLToPath(new URL(".", import.meta.url)), "../../..");
const read = (f) => readFileSync(join(ROOT, f), "utf8");

const WORKFLOWS = readdirSync(join(ROOT, ".github/workflows"))
  .filter((f) => f.endsWith(".yml"))
  .map((f) => `.github/workflows/${f}`);
const SCRIPTS = ["scripts/deploy.sh", "scripts/deploy-dev.sh"];
const FILES = [...WORKFLOWS, ...SCRIPTS, "docs/VERIFY_BUILD.md"];

// Every match of `re` (first group = version) in `files`, as "file: version".
function pins(re, files = FILES) {
  const out = [];
  for (const f of files) {
    for (const m of read(f).matchAll(re)) out.push([f, m[1]]);
  }
  return out;
}
function assertAll(found, expected, what) {
  assert.ok(found.length > 0, `no ${what} pin found`);
  const wrong = found.filter(([, v]) => v !== expected).map(([f, v]) => `${f}: ${v}`);
  assert.deepEqual(wrong, [], `${what} must be ${expected} everywhere`);
}

const opsPkg = JSON.parse(read("scripts/ops/package.json"));
const ICP_CLI = opsPkg.devDependencies["@icp-sdk/icp-cli"];
const MOC = read("mops.toml").match(/^\[toolchain\][^[]*?^moc = "([^"]+)"/m)[1];

test("icp-cli is 1.11.0 or later in scripts/ops (1.9 moved build artifacts, 1.10 changed --mode auto)", () => {
  const [maj, min] = ICP_CLI.split(".").map(Number);
  assert.ok(maj > 1 || (maj === 1 && min >= 11), `scripts/ops pins icp-cli ${ICP_CLI}`);
  const lock = JSON.parse(read("scripts/ops/package-lock.json"));
  assert.equal(lock.packages["node_modules/@icp-sdk/icp-cli"].version, ICP_CLI, "package-lock.json matches");
});

test("every workflow installs the icp-cli that scripts/ops pins", () => {
  assertAll(pins(/@icp-sdk\/icp-cli@([0-9][^\s'"]*)/g), ICP_CLI, "icp-cli");
});

test("ic-wasm is the same version in CI, the deploy scripts and VERIFY_BUILD.md", () => {
  const found = [
    ...pins(/ic-wasm\/releases\/download\/([^/]+)\//g),
    ...pins(/ic-wasm not found — downloading ([0-9]+\.[0-9]+\.[0-9]+)/g, SCRIPTS),
    ...pins(/`ic-wasm` ([0-9]+\.[0-9]+\.[0-9]+)/g, ["docs/VERIFY_BUILD.md"]),
  ];
  assert.ok(
    found.some(([f]) => f === "docs/VERIFY_BUILD.md"),
    "VERIFY_BUILD.md names the ic-wasm version",
  );
  assertAll(found, "1.0.0", "ic-wasm");
});

test("every workflow installs the same mops CLI", () => {
  const found = pins(/ic-mops@([0-9][^\s'"]*)/g);
  assertAll(found, found[0]?.[1], "ic-mops");
});

test("moc is 2.3.1 or later (2.2.x had GC and upgrade bugs; the ICP skills assume moc 2)", () => {
  const [maj, min, patch] = MOC.split(".").map(Number);
  assert.ok(maj > 2 || (maj === 2 && (min > 3 || (min === 3 && patch >= 1))), `mops.toml pins moc ${MOC}`);
});

test("every `mops toolchain use moc` and VERIFY_BUILD.md use mops.toml's moc", () => {
  assertAll(
    [...pins(/mops toolchain use moc ([0-9][^\s'"]*)/g), ...pins(/\(moc ([0-9][^\s)]*)\)/g, ["docs/VERIFY_BUILD.md"])],
    MOC,
    "moc",
  );
});

test("the frontend uses the static-site recipe the skills name (v1.1.0 or later)", () => {
  // static-site skill: v0.4.x and v1.0.x upgrade to v1.1.0 in place with a
  // plain `icp deploy` (no reinstall), which deploy.sh does.
  const m = read("icp.yaml").match(/"@dfinity\/static-site@v(\d+)\.(\d+)\.(\d+)"/);
  assert.ok(m, "icp.yaml names no @dfinity/static-site recipe");
  const [maj, min] = [Number(m[1]), Number(m[2])];
  assert.ok(maj > 1 || (maj === 1 && min >= 1), `icp.yaml pins static-site v${m[1]}.${m[2]}.${m[3]}`);
});
