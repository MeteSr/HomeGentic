// The stable-compat CI check compares each canister's stable types at the PR's
// base with HEAD. Across a compiler change (moc 1 -> moc 2) the base's .most
// must come from the moc the base pins (what is running), and the comparison
// must use HEAD's moc, the one that will judge the upgrade. Run with stand-in
// moc and mops. Run: npm test --prefix scripts/ops
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync, execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, copyFileSync, chmodSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(fileURLToPath(new URL(".", import.meta.url)), "../../..");
const mopsToml = (moc) => `[toolchain]\nmoc = "${moc}"\n\n[canisters.fee]\nmain = "backend/fee/main.mo"\n`;

function scratch() {
  const dir = mkdtempSync(join(tmpdir(), "hg-stable-"));
  const git = (...a) => execFileSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", ...a], { cwd: dir });
  mkdirSync(join(dir, "scripts/ci"), { recursive: true });
  mkdirSync(join(dir, "scripts/lib"), { recursive: true });
  for (const f of ["scripts/ci/check-stable-compat.sh", "scripts/lib/moc-migration.sh"]) {
    if (existsSync(join(ROOT, f))) copyFileSync(join(ROOT, f), join(dir, f));
  }
  mkdirSync(join(dir, "backend/fee"), { recursive: true });
  writeFileSync(join(dir, "backend/fee/main.mo"), "actor {}");
  writeFileSync(join(dir, ".gitignore"), "bin/\nmoc.log\n");
  writeFileSync(join(dir, "mops.toml"), mopsToml("1.16.1"));
  git("init", "-q");
  git("add", ".");
  git("commit", "-qm", "base on moc 1");
  git("tag", "base");
  writeFileSync(join(dir, "mops.toml"), mopsToml("2.3.1"));
  mkdirSync(join(dir, "backend/fee/migrations"));
  writeFileSync(join(dir, "backend/fee/migrations/20261216_000000.mo"), "module {}");
  git("add", ".");
  git("commit", "-qm", "moc 2 + migration chain");

  const bin = join(dir, "bin");
  for (const v of ["1.16.1", "2.3.1"]) {
    mkdirSync(join(bin, v), { recursive: true });
    // --stable-types: writes <out>.most holding the version. --stable-compatible:
    // logs which moc compared which files.
    writeFileSync(
      join(bin, v, "moc"),
      `#!/usr/bin/env bash
if [ "$1" = --stable-compatible ]; then echo "${v} compares $(cat "$2") -> $(cat "$3")" >> "${dir}/moc.log"; exit 0; fi
out=""; mig=""; while [ $# -gt 0 ]; do [ "$1" = -o ] && out="$2"; case "$1" in --enhanced-migration=*) mig="+chain";; esac; shift; done
printf '%s%s' "${v}" "$mig" > "\${out%.wasm}.most"
`,
    );
    chmodSync(join(bin, v, "moc"), 0o755);
  }
  writeFileSync(
    join(bin, "mops"),
    `#!/usr/bin/env bash
[ "$1 $2" = "toolchain bin" ] && echo "${bin}/$(sed -n 's/^moc = "\\(.*\\)"/\\1/p' mops.toml)/moc"
exit 0
`,
  );
  chmodSync(join(bin, "mops"), 0o755);
  return { dir, bin };
}

test("base stable types come from the base's moc; HEAD's moc, with HEAD's migration chain, judges compatibility", () => {
  const r = scratch();
  const res = spawnSync("bash", ["scripts/ci/check-stable-compat.sh", "base"], {
    cwd: r.dir,
    encoding: "utf8",
    env: { PATH: `${r.bin}:${process.env.PATH}`, HOME: process.env.HOME },
  });
  assert.equal(res.status, 0, res.stdout + res.stderr);
  assert.equal(readFileSync(join(r.dir, "moc.log"), "utf8").trim(), "2.3.1 compares 1.16.1 -> 2.3.1+chain");
});
