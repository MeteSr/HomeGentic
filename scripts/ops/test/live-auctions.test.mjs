// A mainnet deploy that would change the listing canister's code while Bid to
// List bids are still sealed stops unless the operator says so in writing
// (ALLOW_LIVE_AUCTION_UPGRADE=1, the deploy workflow's allow_live_auction_upgrade
// input). The public deploy log then records the upgrade and how many auctions
// were live. scripts/lib/live-auctions.sh, run in a scratch directory with a
// stand-in icp. Run: npm test --prefix scripts/ops
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, copyFileSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(fileURLToPath(new URL(".", import.meta.url)), "../../..");
const hex = (s) => createHash("sha256").update(s).digest("hex");

function scratch({ built = "new-listing", running = "old-listing", live = "2 : nat", callFails = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "hg-live-"));
  for (const f of ["scripts/lib/module-hash.sh", "scripts/lib/live-auctions.sh"]) {
    mkdirSync(join(dir, f, ".."), { recursive: true });
    copyFileSync(join(ROOT, f), join(dir, f));
  }
  const art = join(dir, ".icp/cache/artifacts");
  mkdirSync(join(art, ".modules"), { recursive: true });
  mkdirSync(join(art, ".refs"), { recursive: true });
  writeFileSync(join(art, ".modules", `${hex(built)}.wasm`), built);
  writeFileSync(join(art, ".refs", "listing"), hex(built));
  const bin = join(dir, "bin");
  mkdirSync(bin);
  writeFileSync(
    join(bin, "icp"),
    `#!/usr/bin/env bash
echo "$*" >> "${dir}/icp.log"
if [ "$1" = build ]; then exit 0; fi
if [ "$2" = status ]; then echo "Status: Running"; echo "Module hash: 0x${hex(running)}"; exit 0; fi
if [ "$2" = call ] && [ "$4" = liveAuctionCount ]; then ${callFails ? 'echo "rejected" >&2; exit 1' : `echo "(${live})"; exit 0`}; fi
exit 1
`,
  );
  chmodSync(join(bin, "icp"), 0o755);
  return { dir, bin };
}

const run = ({ dir, bin }, env, extra = {}) =>
  spawnSync(
    "bash",
    ["-c", `source scripts/lib/module-hash.sh; source scripts/lib/live-auctions.sh; live_auction_guard ${env}`],
    {
      cwd: dir,
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, ALLOW_LIVE_AUCTION_UPGRADE: "", ...extra },
      encoding: "utf8",
    },
  );

test("stops a mainnet deploy that changes listing while auctions are live", () => {
  const r = run(scratch(), "ic");
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /2 Bid to List auctions/);
  assert.match(r.stdout, /allow_live_auction_upgrade/);
});

test("goes ahead, and says so in the log, when the operator allows it", () => {
  const r = run(scratch(), "ic", { ALLOW_LIVE_AUCTION_UPGRADE: "1" });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /upgrading listing while 2 Bid to List auctions are live/i);
});

test("goes ahead when no auction is live", () => {
  assert.equal(run(scratch({ live: "0 : nat" }), "ic").status, 0);
});

test("goes ahead when listing's code doesn't change", () => {
  const s = scratch({ built: "same", running: "same" });
  const r = run(s, "ic");
  assert.equal(r.status, 0, r.stdout + r.stderr);
});

test("fails closed when the live count can't be read", () => {
  const r = run(scratch({ callFails: true }), "ic");
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /couldn't read/i);
});

test("doesn't apply on testnet or locally", () => {
  assert.equal(run(scratch(), "testnet").status, 0);
  assert.equal(run(scratch(), "local").status, 0);
});

// A snapshot of listing holds every sealed bid in plain form, and controllers
// can download one. So while auctions are live on mainnet, a deploy that
// doesn't change listing leaves it alone: no stop, no snapshot.
const skip = ({ dir, bin }, env) =>
  spawnSync(
    "bash",
    ["-c", `source scripts/lib/module-hash.sh; source scripts/lib/live-auctions.sh; listing_untouched_while_sealed ${env}`],
    { cwd: dir, env: { ...process.env, PATH: `${bin}:${process.env.PATH}` }, encoding: "utf8" },
  );

test("leaves an unchanged listing unsnapshotted while auctions are live", () => {
  const r = skip(scratch({ built: "same", running: "same" }), "ic");
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /no snapshot/i);
});

test("leaves an unchanged listing alone when the live count can't be read", () => {
  assert.equal(skip(scratch({ built: "same", running: "same", callFails: true }), "ic").status, 0);
});

test("snapshots listing as usual when no auction is live, its code changes, or off mainnet", () => {
  assert.equal(skip(scratch({ built: "same", running: "same", live: "0 : nat" }), "ic").status, 1);
  assert.equal(skip(scratch(), "ic").status, 1);
  assert.equal(skip(scratch({ built: "same", running: "same" }), "testnet").status, 1);
});

test("deploy.sh skips listing's stop and snapshot when it is untouched while sealed", () => {
  const src = readFileSync(join(ROOT, "scripts/deploy.sh"), "utf8");
  const loop = src.slice(src.indexOf("SNAPSHOTS=()"), src.indexOf("icp canister snapshot create"));
  assert.match(loop, /listing_untouched_while_sealed "\$ENV"/);
});

// `make deploy-one CANISTER=listing NETWORK=ic` used to call `icp deploy`
// straight, past the guard.
test("make deploy-one goes through the live-auction guard", () => {
  const mk = readFileSync(join(ROOT, "Makefile"), "utf8");
  assert.match(mk, /deploy-one:[\s\S]*?bash scripts\/deploy-one\.sh \$\(CANISTER\) \$\(NETWORK\)/);
  const s = scratch();
  for (const f of ["scripts/deploy-one.sh"]) copyFileSync(join(ROOT, f), join(s.dir, f));
  const r = spawnSync("bash", ["scripts/deploy-one.sh", "listing", "ic"], {
    cwd: s.dir,
    env: { ...process.env, PATH: `${s.bin}:${process.env.PATH}`, ALLOW_LIVE_AUCTION_UPGRADE: "" },
    encoding: "utf8",
  });
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /2 Bid to List auctions/);
  assert.doesNotMatch(readFileSync(join(s.dir, "icp.log"), "utf8"), /^deploy /m);
});
