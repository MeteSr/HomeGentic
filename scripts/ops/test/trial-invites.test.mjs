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
    .filter((l) => l.includes("hgt2-"));
  assert.equal(rows.length, 2);
  const [jane, bob] = rows.map((l) => l.split("\t"));
  assert.equal(jane[0], "jane2026");
  assert.equal(jane[1], "Pro");
  const janeInvite = await verifyTrialInvite(jane[2], SECRET);
  assert.equal(janeInvite.tier, "Pro");
  assert.equal(janeInvite.id, "jane2026");
  // 30 days by default, printed so the owner knows when to re-issue.
  const in30 = new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10);
  assert.equal(janeInvite.expiresOn, in30);
  assert.equal(jane[4], in30);
  assert.equal(jane[3], `https://homegentic.app/trial?code=${jane[2]}`);
  assert.equal(bob[1], "ContractorPro");
  assert.equal((await verifyTrialInvite(bob[2], SECRET)).id, "bobroof1");
});

test("--days sets how long the codes last", async () => {
  const { verifyTrialInvite } = await import("../../../packages/shared/src/trialInvite.ts");
  const r = run(["--days", "7", "pro:jane2026"]);
  assert.equal(r.status, 0, r.stderr);
  const row = r.stdout.trim().split("\n").find((l) => l.includes("hgt2-")).split("\t");
  const in7 = new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10);
  assert.equal((await verifyTrialInvite(row[2], SECRET)).expiresOn, in7);
  assert.notEqual(run(["--days", "0", "pro:jane2026"]).status, 0);
  assert.notEqual(run(["--days", "abc", "pro:jane2026"]).status, 0);
});

test("refuses to run without the secret, or with a bad person", () => {
  assert.notEqual(run(["pro:jane2026"], {}).status, 0);
  assert.notEqual(run(["boss:jane2026"]).status, 0);
  assert.notEqual(run(["pro:x"]).status, 0);
  assert.notEqual(run([]).status, 0);
});
