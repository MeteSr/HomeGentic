// F2 (ICPSwap-style audit 2026-12-11): anyone must be able to rebuild a tag
// and get the module hash running on mainnet. scripts/ci/check-reproducible-
// build.sh builds every canister again in a fresh worktree at another path and
// fails if any wasm differs from the first build. Run with a stand-in icp and
// mops. Run: npm test --prefix scripts/ops
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync, execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, copyFileSync, chmodSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(fileURLToPath(new URL(".", import.meta.url)), "../../..");

function scratch() {
  const dir = mkdtempSync(join(tmpdir(), "hg-repro-"));
  mkdirSync(join(dir, "scripts/ci"), { recursive: true });
  mkdirSync(join(dir, "scripts/lib"), { recursive: true });
  for (const f of ["scripts/ci/check-reproducible-build.sh", "scripts/lib/module-hash.sh"]) {
    copyFileSync(join(ROOT, f), join(dir, f));
  }
  writeFileSync(
    join(dir, "icp.yaml"),
    ["canisters:", "  - name: auth", "  - name: fee", "  - name: frontend", "networks:", "  - name: local", ""].join(
      "\n",
    ),
  );
  const git = (...a) => execFileSync("git", a, { cwd: dir, stdio: "pipe" });
  git("init", "-q");
  git("-c", "user.email=t@t", "-c", "user.name=t", "add", ".");
  git("-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "init");

  const bin = join(dir, "bin");
  mkdirSync(bin);
  // icp build <name>, as icp-cli >= 1.9 lays it out: the module at
  // .icp/cache/artifacts/.modules/<sha256>.wasm and .refs/<name> naming it.
  // With FAKE_PATH_IN_WASM set, the wasm embeds the checkout path (a
  // non-reproducible build).
  writeFileSync(
    join(bin, "icp"),
    `#!/usr/bin/env bash
echo "$PWD $*" >> "${dir}/icp.log"
[ "$1" = build ] || exit 1
A=.icp/cache/artifacts
mkdir -p "$A/.modules" "$A/.refs"
if [ -n "\${FAKE_PATH_IN_WASM:-}" ] && [ "$2" = "$FAKE_PATH_IN_WASM" ]; then printf '%s %s' "$2" "$PWD" > "$A/tmp"
else printf '%s-wasm' "$2" > "$A/tmp"; fi
h=$(sha256sum "$A/tmp" | awk '{print $1}')
mv "$A/tmp" "$A/.modules/$h.wasm"
printf '%s' "$h" > "$A/.refs/$2"
`,
  );
  writeFileSync(join(bin, "mops"), `#!/usr/bin/env bash\necho "$PWD mops $*" >> "${dir}/icp.log"\n`);
  chmodSync(join(bin, "icp"), 0o755);
  chmodSync(join(bin, "mops"), 0o755);
  return { dir, bin };
}

function run(r, env = {}) {
  // The first build, as CI's compile step leaves it.
  spawnSync("bash", ["-c", "icp build auth && icp build fee"], {
    cwd: r.dir,
    env: { PATH: `${r.bin}:${process.env.PATH}`, ...env },
  });
  const res = spawnSync("bash", ["scripts/ci/check-reproducible-build.sh"], {
    cwd: r.dir,
    encoding: "utf8",
    env: { PATH: `${r.bin}:${process.env.PATH}`, REBUILD_DIR: join(r.dir, "..", `rebuild-${Date.now()}`), ...env },
  });
  return { code: res.status, out: res.stdout + res.stderr };
}

test("reproducible build: passes when a second build in another directory gives the same wasm", () => {
  const r = scratch();
  const { code, out } = run(r);
  assert.equal(code, 0, out);
  assert.match(out, /✓ auth 0x[0-9a-f]{64}/);
  assert.match(out, /✓ fee/);
  assert.doesNotMatch(out, /frontend/);
  const log = readFileSync(join(r.dir, "icp.log"), "utf8");
  assert.match(log, /rebuild-\d+ mops install/);
  assert.match(log, /rebuild-\d+ build fee/);
});

test("reproducible build: fails and names the canister whose wasm differs", () => {
  const { code, out } = run(scratch(), { FAKE_PATH_IN_WASM: "fee" });
  assert.equal(code, 1);
  assert.match(out, /✗ fee: first build 0x[0-9a-f]{64}, rebuild 0x[0-9a-f]{64}/);
  assert.match(out, /✓ auth/);
});

test("reproducible build: fails when the first build is missing a canister", () => {
  const r = scratch();
  const res = spawnSync("bash", ["scripts/ci/check-reproducible-build.sh"], {
    cwd: r.dir,
    encoding: "utf8",
    env: { PATH: `${r.bin}:${process.env.PATH}`, REBUILD_DIR: join(r.dir, "..", `rebuild-x${Date.now()}`) },
  });
  assert.equal(res.status, 1);
  assert.match(res.stdout + res.stderr, /✗ auth: no first build/);
});

test("ci.yml rebuilds every canister after the compile step and fails on a difference", () => {
  const yml = readFileSync(join(ROOT, ".github/workflows/ci.yml"), "utf8");
  const compile = yml.indexOf("- name: Compile all Motoko canisters");
  const repro = yml.indexOf("run: bash scripts/ci/check-reproducible-build.sh");
  assert.ok(compile > 0 && repro > compile, "reproducible-build check runs after the first build");
  const next = yml.indexOf("\n  test-upgrade:");
  assert.ok(repro < next, "in the same job, so the first build's artifacts are there");
  assert.doesNotMatch(yml.slice(compile, next), /continue-on-error/);
});
