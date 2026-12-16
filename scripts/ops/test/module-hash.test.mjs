// F2 (ICPSwap-style audit 2026-12-11): the deploy must prove the code it
// installed is the code it built. scripts/lib/module-hash.sh compares the
// sha256 of each built wasm with the module hash
// the IC reports, and release-manifest.sh publishes both. Run in a scratch
// directory with a stand-in icp. Run: npm test --prefix scripts/ops
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, mkdirSync, writeFileSync, copyFileSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(fileURLToPath(new URL(".", import.meta.url)), "../../..");
const hex = (s) => createHash("sha256").update(s).digest("hex");
const sha = (s) => "0x" + hex(s);

// icp-cli >= 1.9 keeps each built module once, at
// .icp/cache/artifacts/.modules/<sha256>.wasm, with .refs/<name> naming it.
function writeArtifact(dir, name, wasm) {
  const art = join(dir, ".icp/cache/artifacts");
  mkdirSync(join(art, ".modules"), { recursive: true });
  mkdirSync(join(art, ".refs"), { recursive: true });
  writeFileSync(join(art, ".modules", `${hex(wasm)}.wasm`), wasm);
  writeFileSync(join(art, ".refs", name), hex(wasm));
}

// Every canister gets a built wasm "<name>-wasm" and, unless overridden in
// running/<target>, reports its hash as the running module.
function scratch({ built = ["auth", "fee", "quote"], running = {} } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "hg-modhash-"));
  for (const f of ["scripts/lib/module-hash.sh", "scripts/lib/cycles.sh", "scripts/ops/release-manifest.sh"]) {
    mkdirSync(join(dir, f, ".."), { recursive: true });
    copyFileSync(join(ROOT, f), join(dir, f));
  }
  mkdirSync(join(dir, "running"));
  for (const c of built) {
    writeArtifact(dir, c, `${c}-wasm`);
    writeFileSync(join(dir, "running", c), sha(`${c}-wasm`));
    writeFileSync(join(dir, "running", `${c}-ic`), sha(`${c}-wasm`));
  }
  for (const [k, v] of Object.entries(running)) writeFileSync(join(dir, "running", k), v);
  writeFileSync(
    join(dir, "canister_ids.json"),
    JSON.stringify(Object.fromEntries(["auth", "fee", "quote", "frontend"].map((c) => [c, { ic: `${c}-ic` }]))),
  );
  const bin = join(dir, "bin");
  mkdirSync(bin);
  writeFileSync(
    join(bin, "icp"),
    `#!/usr/bin/env bash
echo "$*" >> "${dir}/icp.log"
[ "$2" = status ] || exit 1
f="${dir}/running/$3"
[ -f "$f" ] || { echo "connection refused" >&2; exit 1; }
echo "Status: Running"
echo "Module hash: $(cat "$f")"
`,
  );
  chmodSync(join(bin, "icp"), 0o755);
  return { dir, bin };
}

function bash(r, script, env = {}) {
  const res = spawnSync("bash", ["-c", script], {
    cwd: r.dir,
    encoding: "utf8",
    env: { PATH: `${r.bin}:${process.env.PATH}`, ...env },
  });
  return { code: res.status, out: res.stdout + res.stderr };
}
const verify = (r, names) =>
  bash(r, `source scripts/lib/module-hash.sh; verify_module_hashes testnet ${names.join(" ")}`);

test("built_hash is 0x + the sha256 of the built wasm, and empty when there is none", () => {
  const r = scratch();
  assert.equal(bash(r, "source scripts/lib/module-hash.sh; built_hash fee").out.trim(), sha("fee-wasm"));
  assert.equal(bash(r, "source scripts/lib/module-hash.sh; built_hash job").out.trim(), "");
});

test("built_hash hashes the module file itself, not the name its ref gives", () => {
  // A damaged module (its bytes no longer match its name) must not pass.
  const r = scratch();
  bash(r, `printf tampered > .icp/cache/artifacts/.modules/${hex("fee-wasm")}.wasm`);
  assert.equal(bash(r, "source scripts/lib/module-hash.sh; built_hash fee").out.trim(), sha("tampered"));
});

test("built_hash ignores the pre-1.9 layout (.icp/cache/artifacts/<name>), which icp-cli no longer reads", () => {
  const r = scratch({ built: [] });
  bash(r, "mkdir -p .icp/cache/artifacts && printf old > .icp/cache/artifacts/job");
  assert.equal(bash(r, "source scripts/lib/module-hash.sh; built_hash job").out.trim(), "");
});

test("verify_module_hashes passes when every installed module is the one built", () => {
  const r = scratch();
  const { code, out } = verify(r, ["auth", "fee", "quote"]);
  assert.equal(code, 0, out);
  assert.match(out, /✓ fee/);
  assert.match(bash(r, "cat icp.log").out, /canister status fee -e testnet/);
});

test("verify_module_hashes fails on a canister running a different module", () => {
  const r = scratch({ running: { quote: sha("old-quote-wasm") } });
  const { code, out } = verify(r, ["auth", "fee", "quote"]);
  assert.equal(code, 1);
  assert.match(out, /✗ quote: running 0x[0-9a-f]{64}, built 0x[0-9a-f]{64}/);
  assert.match(out, /✓ fee/);
});

test("verify_module_hashes compares hashes case-insensitively", () => {
  const r = scratch({ running: { fee: sha("fee-wasm").toUpperCase().replace("0X", "0x") } });
  assert.equal(verify(r, ["fee"]).code, 0);
});

test("verify_module_hashes fails when a canister has no build output or can't be read", () => {
  const r = scratch({ built: ["auth"] });
  const { code, out } = verify(r, ["auth", "fee"]);
  assert.equal(code, 1);
  assert.match(out, /✗ fee: no build output/);

  const r2 = scratch();
  bash(r2, "rm running/fee");
  const res = verify(r2, ["fee"]);
  assert.equal(res.code, 1);
  assert.match(res.out, /✗ fee: running module hash unknown/);
});

test("release-manifest: publishes the built hash next to the running one", () => {
  const r = scratch();
  const { code, out } = bash(r, "bash scripts/ops/release-manifest.sh", { ICP_ENV: "ic" });
  assert.equal(code, 0, out);
  const rows = out
    .trim()
    .split("\n")
    .map((l) => l.split("\t"));
  assert.deepEqual(rows[0], ["canister", "canister_id", "module_hash", "built_hash"]);
  assert.deepEqual(
    rows.find((x) => x[0] === "fee"),
    ["fee", "fee-ic", sha("fee-wasm"), sha("fee-wasm")],
  );
  // The frontend runs DFINITY's prebuilt asset canister: no build of ours to compare.
  assert.deepEqual(
    rows.find((x) => x[0] === "frontend"),
    ["frontend", "frontend-ic", "unknown", "-"],
  );
});

test("release-manifest: VERIFY=1 fails when a backend canister runs something other than its build", () => {
  const ok = bash(scratch(), "bash scripts/ops/release-manifest.sh", { ICP_ENV: "ic", VERIFY: "1" });
  assert.equal(ok.code, 0, ok.out);

  const r = scratch({ running: { "quote-ic": sha("tampered") } });
  const bad = bash(r, "bash scripts/ops/release-manifest.sh", { ICP_ENV: "ic", VERIFY: "1" });
  assert.equal(bad.code, 1);
  assert.match(bad.out, /quote is running 0x[0-9a-f]{64}, not the build 0x[0-9a-f]{64}/);

  // Without VERIFY the manifest is still written (the mismatch is visible in it).
  assert.equal(bash(r, "bash scripts/ops/release-manifest.sh", { ICP_ENV: "ic" }).code, 0);
});

// ── Wiring: the deploy fails on a mismatch, before anything is tagged ──────
import { readFileSync } from "node:fs";
const read = (f) => readFileSync(join(ROOT, f), "utf8");

test("deploy.sh checks every installed module against its build before reporting success", () => {
  const sh = read("scripts/deploy.sh");
  assert.match(sh, /source scripts\/lib\/module-hash\.sh/);
  const install = sh.indexOf("Phase 3/3");
  const check = sh.indexOf('verify_module_hashes "$ENV" "${CANISTERS[@]}"');
  const report = sh.indexOf("Deployed Canister IDs");
  assert.ok(install > 0 && check > install && check < report, "hash check runs after install, before the report");
  assert.match(sh.slice(check, report), /exit 1/);
});

for (const [wf, env] of [
  [".github/workflows/deploy-mainnet.yml", "ic"],
  [".github/workflows/deploy-testnet.yml", "testnet"],
]) {
  test(`${wf}: a blocking module-hash check runs before the release tag`, () => {
    const yml = read(wf);
    const verifyAt = yml.indexOf("- name: Verify running modules match the build");
    const tagAt = yml.search(/- name: Tag the (release|deployed commit)/);
    assert.ok(verifyAt > 0 && tagAt > verifyAt, "verify step comes before the tag");
    const step = yml.slice(verifyAt, tagAt);
    assert.match(step, /VERIFY: '1'/);
    assert.match(step, /bash scripts\/ops\/release-manifest\.sh/);
    assert.match(step, new RegExp(`ICP_ENV: ${env}`));
    assert.doesNotMatch(step, /continue-on-error/);
  });
}

test("the release-tag ruleset blocks moving or deleting testnet-* and mainnet-* tags, but not creating them", () => {
  const rs = JSON.parse(read(".github/rulesets/release-tags.json"));
  assert.equal(rs.target, "tag");
  assert.equal(rs.enforcement, "active");
  assert.deepEqual([...rs.conditions.ref_name.include].sort(), ["refs/tags/mainnet-*", "refs/tags/testnet-*"]);
  const types = rs.rules.map((r) => r.type).sort();
  assert.deepEqual(types, ["deletion", "update"]);
  assert.ok(!types.includes("creation"), "CI must still be able to create release tags");
  assert.deepEqual(rs.bypass_actors, []);
});
