// icp-cli downloads the PocketIC network launcher (and checks for updates) from
// the GitHub API. Unauthenticated, that shares GitHub's 60-requests-an-hour
// limit per runner IP, and a 403 there failed `icp network start` in CI's
// motoko-compile-check on main (2026-12-17), so CI went red and Deploy Testnet,
// which only runs after a green CI on main, never started. icp-cli reads the
// token from ICP_CLI_GITHUB_TOKEN only; a plain GITHUB_TOKEN is ignored.
// So every workflow that runs icp-cli sets ICP_CLI_GITHUB_TOKEN for the whole
// workflow (a step-level env would miss the next step that starts a network).
// Run: npm test --prefix scripts/ops
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(fileURLToPath(new URL(".", import.meta.url)), "../../..");
const DIR = join(ROOT, ".github/workflows");
const workflows = readdirSync(DIR)
  .filter((f) => f.endsWith(".yml"))
  .map((f) => [f, readFileSync(join(DIR, f), "utf8")]);

// Installs icp-cli, or runs a script that drives it.
const USES_ICP = /@icp-sdk\/icp-cli|\bicp (network|deploy|build|canister)\b|scripts\/deploy\.sh/;
// A top-level `env:` block (no indent) that sets the token from GITHUB_TOKEN.
const TOP_LEVEL_TOKEN = /^env:\n(?:[ \t]+.*\n)*?[ \t]+ICP_CLI_GITHUB_TOKEN:\s*\$\{\{\s*secrets\.GITHUB_TOKEN\s*\}\}/m;

test("some workflows run icp-cli (the check below is not vacuous)", () => {
  assert.ok(workflows.filter(([, t]) => USES_ICP.test(t)).length >= 3);
});

test("every workflow that runs icp-cli sets ICP_CLI_GITHUB_TOKEN workflow-wide", () => {
  const missing = workflows.filter(([, t]) => USES_ICP.test(t) && !TOP_LEVEL_TOKEN.test(t)).map(([f]) => f);
  assert.deepEqual(missing, [], "add `env: ICP_CLI_GITHUB_TOKEN: ${{ secrets.GITHUB_TOKEN }}` at the top level");
});

test("no step passes the token as GITHUB_TOKEN to icp network start (icp-cli ignores that name)", () => {
  const wrong = workflows
    .filter(([, t]) => /run: icp network start[^\n]*\n\s+env:\n\s+GITHUB_TOKEN:/.test(t))
    .map(([f]) => f);
  assert.deepEqual(wrong, []);
});
