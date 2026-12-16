// The testnet reinstall allow-list in scripts/deploy.sh wipes a canister's data
// when its upgrade is memory-incompatible. It must stay empty between planned
// one-off reinstalls, so a later stable break stops the deploy instead.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const deploy = readFileSync(new URL("../../deploy.sh", import.meta.url), "utf8");

test("TESTNET_REINSTALL_OK is empty", () => {
  const m = deploy.match(/^\s*TESTNET_REINSTALL_OK="([^"]*)"/m);
  assert.ok(m, "TESTNET_REINSTALL_OK assignment not found in scripts/deploy.sh");
  assert.equal(m[1].trim(), "", `testnet would reinstall (wipe): ${m[1].trim()}`);
});
