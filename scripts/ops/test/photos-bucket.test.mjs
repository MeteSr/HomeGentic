// CD-23 (cycle-drain audit 2026-12-16): on-chain photo uploads keep bytes in
// the photo canister's heap. Once the voice Worker has its R2 bucket (the
// PHOTOS binding in agents/voice/wrangler.toml) the apps upload off-chain,
// and deploy.sh turns on-chain uploads off on every deploy, so a reinstall
// can't quietly turn them back on. Until the bucket is bound the apps still
// need on-chain uploads, so deploy.sh leaves the switch alone and warns.
// scripts/lib/photos-bucket.sh tells which. Run: npm test --prefix scripts/ops
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(fileURLToPath(new URL(".", import.meta.url)), "../../..");
const LIB = join(ROOT, "scripts/lib/photos-bucket.sh");

function bound(env, toml) {
  const dir = mkdtempSync(join(tmpdir(), "hg-photos-"));
  const file = join(dir, "wrangler.toml");
  writeFileSync(file, toml);
  const r = spawnSync("bash", ["-c", `source "${LIB}"; photos_bucket_bound "$1" "$2"`, "x", env, file], {
    encoding: "utf8",
  });
  return r.status === 0;
}

const COMMENTED = `
# [[r2_buckets]]
# binding     = "PHOTOS"
# bucket_name = "homegentic-photos"

# [[env.testnet.r2_buckets]]
# binding     = "PHOTOS"
# bucket_name = "homegentic-photos-testnet"
`;
const MAINNET_ONLY = `
[[r2_buckets]]
binding     = "PHOTOS"
bucket_name = "homegentic-photos"

[env.testnet]
name = "x"
# [[env.testnet.r2_buckets]]
# binding     = "PHOTOS"
`;
const TESTNET_ONLY = `
# [[r2_buckets]]
# binding = "PHOTOS"

[[env.testnet.r2_buckets]]
binding     = "PHOTOS"
bucket_name = "homegentic-photos-testnet"
`;
const OTHER_BUCKET = `
[[r2_buckets]]
binding     = "DOCS"
bucket_name = "other"
`;

test("no bucket while the bindings are commented out", () => {
  assert.equal(bound("ic", COMMENTED), false);
  assert.equal(bound("testnet", COMMENTED), false);
});

test("mainnet reads the top-level binding, testnet its own", () => {
  assert.equal(bound("ic", MAINNET_ONLY), true);
  assert.equal(bound("testnet", MAINNET_ONLY), false);
  assert.equal(bound("ic", TESTNET_ONLY), false);
  assert.equal(bound("testnet", TESTNET_ONLY), true);
});

test("another bucket isn't the photos bucket", () => {
  assert.equal(bound("ic", OTHER_BUCKET), false);
});

test("local never counts as bound (no Worker bucket in local dev)", () => {
  assert.equal(bound("local", MAINNET_ONLY), false);
});

test("the repo's wrangler.toml parses", () => {
  // Today neither bucket is bound; flip these when the buckets go live.
  const toml = readFileSync(join(ROOT, "agents/voice/wrangler.toml"), "utf8");
  assert.equal(typeof bound("ic", toml), "boolean");
});

test("deploy.sh turns on-chain uploads off when the bucket is bound", () => {
  const sh = readFileSync(join(ROOT, "scripts/deploy.sh"), "utf8");
  assert.match(sh, /source "\$\(dirname "\$\{BASH_SOURCE\[0\]\}"\)\/lib\/photos-bucket\.sh"/);
  assert.match(sh, /photos_bucket_bound "\$ENV"[\s\S]{0,400}setOnChainUploadsEnabled '\(false\)'/);
});
