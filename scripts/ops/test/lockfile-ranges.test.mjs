// A lockfile can pin a version its package.json range no longer allows (for
// example after a hand-edited range): `npm ci` installs the locked version and
// exits 0, so the app quietly runs something other than what package.json
// says. The web app shipped @icp-sdk/auth 10.0.2 under "^11.1.0" this way.
// This fails on any such drift in a committed package-lock.json.
// Run: npm test --prefix scripts/ops
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { satisfies, lockDrift } from "../../ci/check-lockfile-ranges.mjs";

const ROOT = resolve(fileURLToPath(new URL(".", import.meta.url)), "../../..");

test("satisfies: caret, tilde, exact, comparators and alternatives", () => {
  assert.equal(satisfies("11.3.0", "^11.1.0"), true);
  assert.equal(satisfies("10.0.2", "^11.1.0"), false);
  assert.equal(satisfies("12.0.0", "^11.1.0"), false);
  assert.equal(satisfies("0.7.4", "^0.7.0"), true);
  assert.equal(satisfies("0.8.0", "^0.7.0"), false);
  assert.equal(satisfies("1.2.9", "~1.2.3"), true);
  assert.equal(satisfies("1.3.0", "~1.2.3"), false);
  assert.equal(satisfies("0.7.0", "0.7.0"), true);
  assert.equal(satisfies("0.7.1", "0.7.0"), false);
  assert.equal(satisfies("22.1.0", ">=20 <23"), true);
  assert.equal(satisfies("23.0.0", ">=20 <23"), false);
  assert.equal(satisfies("2.0.0", "^1.0.0 || ^2.0.0"), true);
  assert.equal(satisfies("1.0.0", "*"), true);
  assert.equal(satisfies("1.0.0", "file:../shared"), null);
});

test("lockDrift finds a workspace dependency locked outside its range", () => {
  const lock = {
    packages: {
      "": { dependencies: { a: "^1.0.0" } },
      web: { dependencies: { b: "^11.1.0", a: "^1.2.0" } },
      "node_modules/a": { version: "1.3.0" },
      "web/node_modules/b": { version: "10.0.2" },
      "node_modules/b": { version: "11.3.0" },
    },
  };
  assert.deepEqual(lockDrift(lock), [{ where: "web", dep: "b", range: "^11.1.0", locked: "10.0.2" }]);
});

test("every committed package-lock.json installs versions its package.json allows", () => {
  const locks = execFileSync("git", ["ls-files", "*package-lock.json"], { cwd: ROOT, encoding: "utf8" })
    .split("\n")
    .filter(Boolean);
  assert.ok(locks.length > 0);
  const bad = locks.flatMap((f) =>
    lockDrift(JSON.parse(readFileSync(join(ROOT, f), "utf8"))).map(
      (d) => `${f} ${d.where}: ${d.dep} ${d.range} is locked at ${d.locked}`,
    ),
  );
  assert.deepEqual(bad, [], "re-resolve these with npm install in the workspace");
});
