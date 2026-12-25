// scripts/ops/trial-invites.mjs: the owner's tool for making the pilot's
// free-trial invite codes. Each code it prints must verify with the same
// secret in the voice Worker (packages/shared/src/trialInvite.ts).
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const SCRIPT = resolve(here, "../trial-invites.mjs");
const SECRET = "ops-test-secret-at-least-32-characters";

function run(args, env = { TRIAL_INVITE_SECRET: SECRET }) {
  return spawnSync(process.execPath, ["--experimental-strip-types", "--no-warnings", SCRIPT, ...args], {
    encoding: "utf8",
    env: { PATH: process.env.PATH, ...env },
  });
}

test("prints one verifiable code and link per invited person", async () => {
  const { verifyTrialInvite } = await import("../../../packages/shared/src/trialInvite.ts");
  const r = run(["--app", "https://homegentic.app", "pro:jane2026", "contractor:bobroof1"]);
  assert.equal(r.status, 0, r.stderr);
  const rows = r.stdout
    .trim()
    .split("\n")
    .filter((l) => l.includes("hgt1-"));
  assert.equal(rows.length, 2);
  const [jane, bob] = rows.map((l) => l.split("\t"));
  assert.equal(jane[0], "jane2026");
  assert.equal(jane[1], "Pro");
  assert.deepEqual(await verifyTrialInvite(jane[2], SECRET), { tier: "Pro", id: "jane2026" });
  assert.equal(jane[3], `https://homegentic.app/trial?code=${jane[2]}`);
  assert.equal(bob[1], "ContractorPro");
  assert.deepEqual(await verifyTrialInvite(bob[2], SECRET), { tier: "ContractorPro", id: "bobroof1" });
});

test("refuses to run without the secret, or with a bad person", () => {
  assert.notEqual(run(["pro:jane2026"], {}).status, 0);
  assert.notEqual(run(["boss:jane2026"]).status, 0);
  assert.notEqual(run(["pro:x"]).status, 0);
  assert.notEqual(run([]).status, 0);
});
