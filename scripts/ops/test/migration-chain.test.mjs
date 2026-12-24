// Every canister keeps its stable state in a mops migration chain
// (backend/<name>/migrations, decided 2026-12-16 before the first mainnet
// install), so every tool that compiles a canister must pass moc
// --enhanced-migration=<that dir>. This checks the layout and that each build
// path knows about it. Run: npm test --prefix scripts/ops
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(fileURLToPath(new URL(".", import.meta.url)), "../../..");
const read = (f) => readFileSync(join(ROOT, f), "utf8");
const mops = read("mops.toml");
const CANISTERS = [...mops.matchAll(/^\[canisters\.(\w+)\]\s*\nmain = "backend\/\1\/main\.mo"/gm)].map((m) => m[1]);

test("mops.toml lists all 20 canisters", () => {
  assert.equal(CANISTERS.length, 20);
});

for (const c of CANISTERS) {
  test(`${c}: mops.toml points its migration chain at backend/${c}/migrations`, () => {
    const section = mops.match(new RegExp(`^\\[canisters\\.${c}\\.migrations\\]\\s*\\n([^\\[]*)`, "m"));
    assert.ok(section, `no [canisters.${c}.migrations] section`);
    assert.match(section[1], new RegExp(`^chain = "backend/${c}/migrations"$`, "m"));
  });

  test(`${c}: the chain starts from an empty canister and every file is self-contained`, () => {
    const dir = join(ROOT, "backend", c, "migrations");
    assert.ok(existsSync(dir), `backend/${c}/migrations is missing`);
    const files = readdirSync(dir)
      .filter((f) => f.endsWith(".mo"))
      .sort();
    assert.ok(files.length > 0, "no migration files");
    for (const f of files) {
      assert.match(f, /^\d{8}_\d{6}\.mo$/, `${f}: name must be the bare UTC timestamp YYYYMMDD_HHMMSS.mo`);
      const src = readFileSync(join(dir, f), "utf8");
      assert.match(src, /public func migration\(/, `${f}: no public func migration`);
      for (const m of src.matchAll(/^import \w+ "([^"]+)"/gm)) {
        assert.match(m[1], /^mo:/, `${f}: imports ${m[1]}; a migration may import only packages (mo:...)`);
      }
    }
    assert.match(
      readFileSync(join(dir, files[0]), "utf8"),
      /type OldActor = \{\};/,
      "the first migration's OldActor must be {}",
    );
  });

  test(`${c}: dfx.json builds it with its migration chain`, () => {
    const dfx = JSON.parse(read("dfx.json"));
    assert.ok(
      (dfx.canisters[c].args ?? "").includes(`--enhanced-migration=backend/${c}/migrations`),
      `dfx.json canisters.${c}.args`,
    );
  });
}

test("every script that runs moc on a canister passes its migration chain", () => {
  for (const f of [
    "scripts/ci/build-upgrade-wasms.sh",
    "scripts/ci/check-stable-compat.sh",
    "scripts/ci/check-motoko-warnings.sh",
    "scripts/ci/check-declarations.sh",
    "scripts/ci/check-canister-calls.sh",
  ]) {
    assert.match(read(f), /scripts\/lib\/moc-migration\.sh/, `${f} must source scripts/lib/moc-migration.sh`);
  }
  assert.match(read("scripts/ci/check-canister-calls.mjs"), /--enhanced-migration=/);
});

test("no canister has a preupgrade or postupgrade hook (motoko-commandments 6)", () => {
  // State comes from the chain and persists across upgrades; a hook that walks
  // state on every upgrade spends the upgrade's instruction budget and fails
  // it once the data is large enough. A data change goes in a migration file.
  const hooks = CANISTERS.filter((c) => /system\s+func\s+(pre|post)upgrade\b/.test(read(`backend/${c}/main.mo`)));
  assert.deepEqual(hooks, []);
});
