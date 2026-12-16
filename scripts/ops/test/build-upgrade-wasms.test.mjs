// The PocketIC upgrade tests upgrade from a base (or deployed) build to this
// checkout. When a PR changes the compiler (moc 1 -> moc 2), the base must be
// built with the moc *its* mops.toml pins, or the test upgrades from a build
// that never ran anywhere. scripts/ci/build-upgrade-wasms.sh resolves moc per
// tree. Run with stand-in moc and mops. Run: npm test --prefix scripts/ops
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync, execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, copyFileSync, chmodSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(fileURLToPath(new URL(".", import.meta.url)), "../../..");

const mopsToml = (moc) =>
  `[toolchain]\nmoc = "${moc}"\n\n[canisters.fee]\nmain = "backend/fee/main.mo"\n\n[canisters.auth]\nmain = "backend/auth/main.mo"\n`;

function scratch() {
  const dir = mkdtempSync(join(tmpdir(), "hg-upwasm-"));
  const git = (...a) => execFileSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", ...a], { cwd: dir });
  mkdirSync(join(dir, "scripts/ci"), { recursive: true });
  mkdirSync(join(dir, "scripts/lib"), { recursive: true });
  for (const f of ["scripts/ci/build-upgrade-wasms.sh", "scripts/lib/moc-migration.sh"]) {
    if (existsSync(join(ROOT, f))) copyFileSync(join(ROOT, f), join(dir, f));
  }
  for (const c of ["fee", "auth"]) {
    mkdirSync(join(dir, "backend", c), { recursive: true });
    writeFileSync(join(dir, "backend", c, "main.mo"), `actor {}`);
  }
  mkdirSync(join(dir, "tests/upgrade/mocks"), { recursive: true });
  writeFileSync(join(dir, "tests/upgrade/mocks/xrc.mo"), `actor {}`);
  writeFileSync(join(dir, ".gitignore"), ".dfx/\nbin/\n");
  writeFileSync(join(dir, "mops.toml"), mopsToml("1.16.1"));
  git("init", "-q");
  git("add", ".");
  git("commit", "-qm", "base on moc 1");
  git("tag", "base");
  writeFileSync(join(dir, "mops.toml"), mopsToml("2.3.1"));
  // This checkout moves fee (only) to a migration chain.
  mkdirSync(join(dir, "backend/fee/migrations"));
  writeFileSync(join(dir, "backend/fee/migrations/20261216_000000.mo"), "module {}");
  git("add", ".");
  git("commit", "-qm", "moc 2");

  // Fake moc per version: writes "<version> <tree>" as the wasm.
  const bin = join(dir, "bin");
  for (const v of ["1.16.1", "2.3.1", "9.9.9"]) {
    mkdirSync(join(bin, v), { recursive: true });
    const moc = join(bin, v, "moc");
    writeFileSync(
      moc,
      `#!/usr/bin/env bash
out=""; mig=""; while [ $# -gt 0 ]; do [ "$1" = -o ] && out="$2"; case "$1" in --enhanced-migration=*) mig="$1";; esac; shift; done
printf '%s %s %s' "${v}" "$PWD" "$mig" > "$out"
`,
    );
    chmodSync(moc, 0o755);
  }
  // Fake mops: `toolchain bin moc` answers from the mops.toml in the cwd.
  writeFileSync(
    join(bin, "mops"),
    `#!/usr/bin/env bash
case "$1 $2" in
  "toolchain bin") v=$(sed -n 's/^moc = "\\(.*\\)"/\\1/p' mops.toml); echo "${bin}/$v/moc" ;;
  "sources ") ;;
  *) ;;
esac
`,
  );
  chmodSync(join(bin, "mops"), 0o755);
  return { dir, bin };
}

function build(r, args, env = {}) {
  const res = spawnSync("bash", ["scripts/ci/build-upgrade-wasms.sh", ...args], {
    cwd: r.dir,
    encoding: "utf8",
    env: { PATH: `${r.bin}:${process.env.PATH}`, HOME: process.env.HOME, ...env },
  });
  return { code: res.status, out: res.stdout + res.stderr };
}
const wasm = (r, root, name) => readFileSync(join(r.dir, ".dfx", root, "canisters", name, `${name}.wasm`), "utf8");

test("builds this checkout with its moc and the base with the moc the base pins", () => {
  const r = scratch();
  const { code, out } = build(r, ["base"]);
  assert.equal(code, 0, out);
  assert.match(wasm(r, "local", "fee"), /^2\.3\.1 /);
  assert.match(wasm(r, "local", "mock_xrc"), /^2\.3\.1 /);
  assert.match(wasm(r, "base", "fee"), /^1\.16\.1 /);
  assert.match(wasm(r, "base", "auth"), /^1\.16\.1 /);
});

test("the deployed ref is built with its own moc too", () => {
  const r = scratch();
  const { code, out } = build(r, [], { DEPLOYED_REF: "base" });
  assert.equal(code, 0, out);
  assert.match(wasm(r, "deployed", "fee"), /^1\.16\.1 /);
  assert.match(wasm(r, "local", "fee"), /^2\.3\.1 /);
});

test("MOC set by hand still overrides every tree", () => {
  const r = scratch();
  const { code, out } = build(r, ["base"], { MOC: join(r.bin, "9.9.9", "moc") });
  assert.equal(code, 0, out);
  assert.match(wasm(r, "local", "fee"), /^9\.9\.9 /);
  assert.match(wasm(r, "base", "fee"), /^9\.9\.9 /);
  assert.ok(existsSync(join(r.dir, ".dfx/base/canisters/auth/auth.wasm")));
});

test("a canister with backend/<name>/migrations is built with its chain, and marked so", () => {
  const r = scratch();
  const { code, out } = build(r, ["base"]);
  assert.equal(code, 0, out);
  assert.match(wasm(r, "local", "fee"), / --enhanced-migration=backend\/fee\/migrations$/);
  assert.doesNotMatch(wasm(r, "local", "auth"), /enhanced-migration/);
  assert.doesNotMatch(wasm(r, "base", "fee"), /enhanced-migration/, "the base tree has no chain yet");
  assert.ok(existsSync(join(r.dir, ".dfx/local/canisters/fee/migration-chain")));
  assert.ok(!existsSync(join(r.dir, ".dfx/local/canisters/auth/migration-chain")));
  assert.ok(!existsSync(join(r.dir, ".dfx/base/canisters/fee/migration-chain")));
});
