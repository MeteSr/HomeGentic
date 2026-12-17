// The deploy docs must match what the workflows and scripts actually do
// (2026-12-17). docs/DEPLOY_CHECKLIST.md is the owner's ordered list for a
// launch and for every release; DEPLOYMENT.md, SECRETS.md and RELEASING.md
// explain each piece. These tests fail when the code moves and the docs don't:
//   - the checklist names every secret and variable the production workflows
//     read, and every secret the voice Worker's /health needs;
//   - the relay grants deploy.sh makes are the ones the docs list;
//   - every repo path and workflow the deploy docs name exists;
//   - the docs describe when Deploy Relays runs the way the workflow does.
// Run: node --test scripts/ops/test/deploy-docs.test.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";

const REPO = resolve(import.meta.dirname, "../../..");
const read = (p) => readFileSync(join(REPO, p), "utf8");

const CHECKLIST = "docs/DEPLOY_CHECKLIST.md";
const DEPLOY_DOCS = [
  CHECKLIST,
  "docs/DEPLOYMENT.md",
  "docs/SECRETS.md",
  "docs/RELEASING.md",
  "docs/UPGRADE_RUNBOOK.md",
  "docs/VERIFY_BUILD.md",
];

/** Names a workflow reads as `secrets.X` or `vars.X`. */
function workflowReads(file) {
  const text = read(`.github/workflows/${file}`);
  return [...new Set([...text.matchAll(/\b(?:secrets|vars)\.([A-Z][A-Z0-9_]+)/g)].map((m) => m[1]))];
}

/** A table row (or line) of `doc` that mentions `name` in backticks. */
function rowFor(doc, name) {
  return doc.split("\n").find((l) => l.startsWith("|") && l.includes(`\`${name}\``)) ?? "";
}

test("the checklist exists", () => {
  assert.ok(existsSync(join(REPO, CHECKLIST)), `${CHECKLIST} is missing`);
});

test("the checklist names every secret and variable the production workflows read", () => {
  const doc = read(CHECKLIST);
  const files = ["deploy-mainnet.yml", "deploy-relays.yml", "mobile-release.yml", "cycle-watchdog.yml", "backup.yml"];
  // Testnet-only names: the checklist names the production ones.
  const testnetOnly = new Set(["DFX_IDENTITY_PEM", "DFX_WALLET_ID"]);
  // GitHub provides GITHUB_TOKEN to every run; nobody sets it.
  const builtIn = new Set(["GITHUB_TOKEN"]);
  const missing = files.flatMap((f) =>
    workflowReads(f)
      .filter((n) => !testnetOnly.has(n) && !builtIn.has(n) && !doc.includes(`\`${n}\``))
      .map((n) => `${n} (${f})`),
  );
  assert.deepEqual(missing, [], `name these in ${CHECKLIST}`);
});

test("the checklist and DEPLOYMENT.md name every secret the voice Worker's /health needs", () => {
  const src = read("agents/voice/src/index.ts");
  const block = src.match(/path === "\/health"[\s\S]*?const required = \{([\s\S]*?)\};/);
  assert.ok(block, "couldn't find /health's required secrets in agents/voice/src/index.ts");
  const names = [...block[1].matchAll(/([A-Z][A-Z0-9_]+):/g)].map((m) => m[1]);
  assert.ok(names.length >= 5, `found only ${names}`);
  const deployment = read("docs/DEPLOYMENT.md");
  const setup = deployment.slice(deployment.indexOf("### First-time setup"), deployment.indexOf("### Secrets"));
  for (const [where, text] of [
    [CHECKLIST, read(CHECKLIST)],
    ["DEPLOYMENT.md → First-time setup", setup],
  ]) {
    const missing = names.filter((n) => !text.includes(`\`${n}\``));
    assert.deepEqual(missing, [], `${where} doesn't name these /health secrets`);
  }
});

/** grant <canister> <method> "$PRINCIPAL" lines in deploy.sh, by principal. */
function grants() {
  const sh = read("scripts/deploy.sh");
  const out = {};
  for (const m of sh.matchAll(/^\s*grant\s+(\w+|"\$c")\s+(\w+)\s+"\$([A-Z_]+)"/gm)) {
    (out[m[3]] ??= []).push([m[1], m[2]]);
  }
  // The notifier loop: for c in auth property …; do grant "$c" addNotifier …
  const loop = sh.match(/for c in ([a-z_ ]+); do\s*\n\s*grant "\$c" (\w+) "\$NOTIFIER_PRINCIPAL"/);
  assert.ok(loop, "couldn't find the NOTIFIER_PRINCIPAL grant loop in deploy.sh");
  out.NOTIFIER_PRINCIPAL = [
    ...loop[1]
      .trim()
      .split(/\s+/)
      .map((c) => [c, loop[2]]),
    ...out.NOTIFIER_PRINCIPAL.filter(([c]) => c !== '"$c"'),
  ];
  return out;
}

test("DEPLOYMENT.md lists every canister.method deploy.sh grants each service", () => {
  const doc = read("docs/DEPLOYMENT.md");
  const table = doc.slice(doc.indexOf("## One-time canister configuration"));
  const g = grants();
  for (const principal of [
    "VOICE_WORKER_PRINCIPAL",
    "NOTIFIER_PRINCIPAL",
    "PHOTO_CRON_PRINCIPAL",
    "IOT_GATEWAY_PRINCIPAL",
  ]) {
    assert.ok(g[principal]?.length, `deploy.sh grants nothing to ${principal}?`);
    const row = rowFor(table, principal);
    assert.ok(row, `no ${principal} row under DEPLOYMENT.md → One-time canister configuration`);
    const missing = g[principal]
      .filter(([c, m]) => !row.includes(`${c}.${m}`) && !(row.includes(`\`${m}\``) && row.includes(`\`${c}\``)))
      .map(([c, m]) => `${c}.${m}`);
    assert.deepEqual(missing, [], `DEPLOYMENT.md's ${principal} row leaves these out`);
  }
});

test("SECRETS.md names every canister deploy.sh grants each service on", () => {
  const doc = read("docs/SECRETS.md");
  const g = grants();
  for (const principal of ["VOICE_WORKER_PRINCIPAL", "NOTIFIER_PRINCIPAL"]) {
    const row = rowFor(doc, principal);
    const missing = [...new Set(g[principal].map(([c]) => c))].filter((c) => !new RegExp(`\\b${c}\\b`).test(row));
    assert.deepEqual(missing, [], `SECRETS.md's ${principal} row leaves out these canisters`);
  }
});

test("every repo path the deploy docs name exists", () => {
  const prefixes = "(?:scripts|docs|agents|frontend|mobile|backend|packages|tests|\\.github)";
  const re = new RegExp(`\`(${prefixes}/[A-Za-z0-9_./-]+?)\``, "g");
  const missing = [];
  for (const file of DEPLOY_DOCS) {
    if (!existsSync(join(REPO, file))) continue;
    for (const [, p] of read(file).matchAll(re)) {
      // Globs and placeholders aren't single paths.
      if (/[*<>]/.test(p) || p.includes("…")) continue;
      if (!existsSync(join(REPO, p))) missing.push(`${p} (${file})`);
    }
  }
  assert.deepEqual(missing, [], "these paths don't exist");
});

test("every 'Actions → <workflow>' the deploy docs name is a real workflow", () => {
  const names = new Set(
    readdirSync(join(REPO, ".github/workflows"))
      .filter((f) => /\.ya?ml$/.test(f))
      .map((f) =>
        read(`.github/workflows/${f}`)
          .match(/^name:\s*(.+)$/m)?.[1]
          .trim()
          .replace(/^['"]|['"]$/g, ""),
      ),
  );
  const missing = [];
  for (const file of DEPLOY_DOCS) {
    if (!existsSync(join(REPO, file))) continue;
    for (const [, n] of read(file).matchAll(/Actions → ([A-Z][A-Za-z ]+?)(?= →|\*\*|\)|,|\.|$)/gm)) {
      if (!names.has(n.trim())) missing.push(`${n.trim()} (${file})`);
    }
  }
  assert.deepEqual(missing, [], `not a workflow name; workflows are: ${[...names].join(", ")}`);
});

test("the docs say Deploy Relays reaches testnet after Deploy Testnet, as the workflow does", () => {
  const wf = read(".github/workflows/deploy-relays.yml");
  assert.match(
    wf,
    /workflow_run:\s*\n\s*workflows: \[Deploy Testnet\]/,
    "deploy-relays.yml trigger changed: update the docs and this test",
  );
  for (const file of ["docs/RELEASING.md", "docs/DEPLOYMENT.md", CHECKLIST]) {
    const text = read(file);
    assert.doesNotMatch(text, /push to `main` that touches them deploys to testnet/, `${file} has the old trigger`);
    assert.match(
      text,
      /after (each|every) successful \*{0,2}Deploy\s+Testnet/,
      `${file} should say relays reach testnet after each successful Deploy Testnet`,
    );
  }
});

test("DEPLOYMENT.md's controller section matches deploy.sh (it adds the backup controller itself)", () => {
  const sh = read("scripts/deploy.sh");
  assert.match(sh, /--add-controller "\$BACKUP_CONTROLLER_PRINCIPAL"/);
  const doc = read("docs/DEPLOYMENT.md");
  assert.doesNotMatch(doc, /--add-controller` is not yet\s+documented/, "stale: deploy.sh adds the controller now");
});

/** GitHub's heading anchors for a markdown file. */
function anchors(file) {
  const out = new Set();
  for (const [, h] of read(file).matchAll(/^#{1,6} (.+)$/gm)) {
    out.add(
      h
        .trim()
        .toLowerCase()
        .replace(/[^\p{L}\p{N} _-]/gu, "")
        .replace(/ /g, "-"),
    );
  }
  return out;
}

test("every #anchor link in the deploy docs points at a real heading", () => {
  const broken = [];
  for (const file of DEPLOY_DOCS) {
    if (!existsSync(join(REPO, file))) continue;
    for (const [, target, anchor] of read(file).matchAll(/\]\(([A-Za-z_]*\.md)?#([^)\s]+)\)/g)) {
      const doc = target ? `docs/${target}` : file;
      if (!existsSync(join(REPO, doc))) continue;
      if (!anchors(doc).has(anchor)) broken.push(`${target ?? ""}#${anchor} (${file})`);
    }
  }
  assert.deepEqual(broken, [], "these links point at no heading");
});
