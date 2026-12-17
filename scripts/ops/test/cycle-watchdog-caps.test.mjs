// CD-21 (cycle-drain audit 2026-12-16): the hourly Cycle Watchdog refilled a
// draining canister with no ceiling, and nothing alerted on how fast cycles
// were going. top-up-canisters.sh now keeps a history (balances and top-ups,
// restored between runs from the Actions cache), tops up a canister by at
// most MAX_TOPUP_PER_DAY in any 24 hours, and fails (so the watchdog emails)
// when a canister's last-24h burn passes BURN_ALERT_PER_DAY or 3x its 7-day
// average. Run in a scratch copy with a stand-in icp.
// Run: npm test --prefix scripts/ops
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, copyFileSync, chmodSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(fileURLToPath(new URL(".", import.meta.url)), "../../..");
const T = 1_000_000_000_000;
const NOW = 1_900_000_000;
const H = 3600;

// balances: { name: cycles }. history: { balances: [[ageSeconds, name, cycles]], topups: [[ageSeconds, name, cycles]] }
function run({ balances, history = {}, args = [] }) {
  const dir = mkdtempSync(join(tmpdir(), "hg-watchdog-"));
  for (const f of ["scripts/top-up-canisters.sh", "scripts/lib/cycles.sh", "scripts/lib/cycle-history.sh"]) {
    mkdirSync(join(dir, f, ".."), { recursive: true });
    if (existsSync(join(ROOT, f))) copyFileSync(join(ROOT, f), join(dir, f));
  }
  writeFileSync(
    join(dir, "canister_ids.json"),
    JSON.stringify(Object.fromEntries(Object.keys(balances).map((c) => [c, { ic: `${c}-id` }]))),
  );
  mkdirSync(join(dir, "bal"));
  for (const [c, b] of Object.entries(balances)) writeFileSync(join(dir, "bal", `${c}-id`), String(Math.round(b)));
  const hist = join(dir, ".cycle-watchdog");
  mkdirSync(hist);
  const lines = (rows = []) => rows.map(([age, c, n]) => `${NOW - age} ${c} ${Math.round(n)}\n`).join("");
  writeFileSync(join(hist, "balances.log"), lines(history.balances));
  writeFileSync(join(hist, "topups.log"), lines(history.topups));
  const bin = join(dir, "bin");
  mkdirSync(bin);
  writeFileSync(
    join(bin, "icp"),
    `#!/usr/bin/env bash
if [ "$2" = status ]; then echo "Status: Running"; echo "  Cycles: $(cat "${dir}/bal/$3")"; echo "  Idle cycles burned per day: 0"; exit 0; fi
if [ "$2" = top-up ]; then echo "$3 $5" >> "${dir}/topped.log"; exit 0; fi
exit 1
`,
  );
  chmodSync(join(bin, "icp"), 0o755);
  const r = spawnSync("bash", [join(dir, "scripts/top-up-canisters.sh"), ...args], {
    cwd: dir,
    encoding: "utf8",
    env: {
      ...process.env,
      PATH: `${bin}:${process.env.PATH}`,
      ICP_ENV: "ic",
      WATCHDOG_NOW: String(NOW),
      DFX_WALLET_ID: "",
    },
  });
  const read = (f) => (existsSync(f) ? readFileSync(f, "utf8") : "");
  return {
    status: r.status,
    out: r.stdout + r.stderr,
    topped: read(join(dir, "topped.log")).trim().split("\n").filter(Boolean),
    topups: read(join(hist, "topups.log")),
    balancesLog: read(join(hist, "balances.log")),
  };
}

test("tops up a low canister and records it", () => {
  const r = run({ balances: { quote: 1 * T } });
  assert.equal(r.status, 0, r.out);
  assert.deepEqual(r.topped, [`quote-id ${4 * T}`]);
  assert.match(r.topups, new RegExp(`^${NOW} quote ${4 * T}$`, "m"));
  assert.match(r.balancesLog, new RegExp(`^${NOW} quote ${1 * T}$`, "m"));
});

test("tops up at most 5T per canister in 24 hours, then alerts", () => {
  const r = run({ balances: { quote: 1 * T }, history: { topups: [[2 * H, "quote", 4 * T]] } });
  assert.deepEqual(r.topped, [`quote-id ${1 * T}`]);
  assert.equal(r.status, 1);
  assert.match(r.out, /quote.*5\.00T in 24 hours/);
});

test("tops up nothing once the 24-hour cap is used", () => {
  const r = run({ balances: { quote: 1 * T }, history: { topups: [[1 * H, "quote", 5 * T]] } });
  assert.deepEqual(r.topped, []);
  assert.equal(r.status, 1);
});

test("top-ups older than 24 hours don't count", () => {
  const r = run({ balances: { quote: 1 * T }, history: { topups: [[25 * H, "quote", 5 * T]] } });
  assert.deepEqual(r.topped, [`quote-id ${4 * T}`]);
  assert.equal(r.status, 0, r.out);
});

test("alerts when a canister burned more than 1T in the last day", () => {
  const r = run({ balances: { photo: 7 * T }, history: { balances: [[24 * H, "photo", 10 * T]] } });
  assert.equal(r.status, 1);
  assert.match(r.out, /photo burned 3\.00T in the last day/);
});

test("counts top-ups as burn", () => {
  const r = run({
    balances: { photo: 9 * T },
    history: { balances: [[24 * H, "photo", 9 * T]], topups: [[12 * H, "photo", 2 * T]] },
  });
  assert.equal(r.status, 1);
  assert.match(r.out, /photo burned 2\.00T in the last day/);
});

test("alerts when the last day's burn is over 3x the 7-day average", () => {
  const r = run({
    balances: { job: 18.9 * T },
    history: {
      balances: [
        [7 * 24 * H, "job", 20 * T],
        [24 * H, "job", 19.4 * T],
      ],
    },
  });
  assert.equal(r.status, 1);
  assert.match(r.out, /job burned 0\.50T in the last day, over 3x/);
});

test("a steady small burn passes", () => {
  const r = run({
    balances: { job: 19.3 * T },
    history: {
      balances: [
        [7 * 24 * H, "job", 20 * T],
        [24 * H, "job", 19.4 * T],
      ],
    },
  });
  assert.equal(r.status, 0, r.out);
});

test("drops history older than 8 days", () => {
  const r = run({ balances: { job: 19 * T }, history: { balances: [[9 * 24 * H, "job", 30 * T]] } });
  assert.doesNotMatch(r.balancesLog, /30000000000000/);
});

test("a dry run tops up nothing and records no top-up", () => {
  const r = run({ balances: { quote: 1 * T }, args: ["--dry-run"] });
  assert.deepEqual(r.topped, []);
  assert.doesNotMatch(r.topups, /quote/);
});

test("the watchdog keeps the history between runs", () => {
  const wf = readFileSync(join(ROOT, ".github/workflows/cycle-watchdog.yml"), "utf8");
  assert.match(wf, /actions\/cache\/restore@/);
  assert.match(wf, /actions\/cache\/save@/);
  assert.match(wf, /path: \.cycle-watchdog/);
});

test("deploy.sh sets an explicit wasm memory limit", () => {
  const sh = readFileSync(join(ROOT, "scripts/deploy.sh"), "utf8");
  assert.match(sh, /_args=\(--freezing-threshold 90d --wasm-memory-limit \S+\)/);
});
