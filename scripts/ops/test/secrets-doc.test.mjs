// docs/SECRETS.md is the one list of every secret and setting an operator
// sets (2026-12-01). These tests keep it complete and current:
//   - every name the code, Worker configs, Fly configs, EAS config and
//     workflows read must be listed in it, and
//   - every name it lists must still be read somewhere.
// Run: node --test scripts/ops/test/secrets-doc.test.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync, existsSync } from "node:fs";
import { join, relative, resolve } from "node:path";

const REPO = resolve(import.meta.dirname, "../../..");
const DOC = join(REPO, "docs/SECRETS.md");

const SKIP_DIRS = new Set([
  "node_modules",
  "dist",
  "build",
  "coverage",
  "__tests__",
  "test",
  "tests",
  ".expo",
  "evals",
]);

function walk(dir, exts) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) return SKIP_DIRS.has(f) ? [] : walk(p, exts);
    if (!exts.some((e) => f.endsWith(e))) return [];
    if (/\.(test|spec)\.[cm]?[jt]sx?$/.test(f) || f.endsWith(".d.ts")) return [];
    return [p];
  });
}

const read = (p) => readFileSync(p, "utf8");
const CODE = [".ts", ".tsx", ".js", ".mjs", ".cjs"];
const NAME = "[A-Z][A-Z0-9_]*[A-Z0-9]";

/** All matches of `re` (first group) across `files`, as [name, file]. */
function scan(files, ...res) {
  return files.flatMap((f) => {
    const text = read(f);
    return res.flatMap((re) => [...text.matchAll(re)].map((m) => [m[1], relative(REPO, f)]));
  });
}

/** Keys of a TOML table (e.g. `vars`, `env`, `env.testnet.vars`) and binding names. */
function tomlNames(file) {
  const out = [];
  let section = "";
  for (const raw of read(file).split("\n")) {
    const line = raw.replace(/#.*/, "").trim();
    const head = line.match(/^\[\[?([^\]]+)\]\]?$/);
    if (head) {
      section = head[1];
      continue;
    }
    const kv = line.match(new RegExp(`^(${NAME})\\s*=`));
    if (kv && /(^|\.)(vars|env)$/.test(section)) out.push([kv[1], relative(REPO, file)]);
    const binding = line.match(/^(?:binding|name)\s*=\s*"([A-Z][A-Z0-9_]+)"/);
    if (binding) out.push([binding[1], relative(REPO, file)]);
  }
  return out;
}

/** Names the deployed code and its configuration read, as [name, where]. */
function namesRead() {
  const envProp = new RegExp(`\\benv\\??\\.(${NAME})\\b`, "g");
  const envIndex = new RegExp(`\\benv\\[["'\`](${NAME})["'\`]\\]`, "g");
  const procEnv = new RegExp(`process\\.env\\??\\.(${NAME})\\b`, "g");
  const procIndex = new RegExp(`process\\.env\\[["'\`](${NAME})["'\`]\\]`, "g");
  const canisterLiteral = /["'`](CANISTER_ID_[A-Z_]+)["'`]/g;
  const viteMeta = /import\.meta(?:\s+as\s+any\))?\.env\??\.(VITE_[A-Z0-9_]+)/g;

  const names = [
    // GitHub Actions secrets and variables
    ...scan(
      walk(join(REPO, ".github/workflows"), [".yml", ".yaml"]),
      new RegExp(`\\b(?:secrets|vars)\\.(${NAME})\\b`, "g"),
    ),
    // Cloudflare Workers: env bindings, secrets and vars
    ...scan(
      ["agents/voice/src", "agents/email/src", "agents/demo-contractor/src"].flatMap((d) => walk(join(REPO, d), CODE)),
      envProp,
      envIndex,
      canisterLiteral,
    ),
    ...["agents/voice", "agents/email", "agents/demo-contractor"].flatMap((d) =>
      existsSync(join(REPO, d, "wrangler.toml")) ? tomlNames(join(REPO, d, "wrangler.toml")) : [],
    ),
    // Fly.io relays
    ...scan(
      ["agents/notifications", "agents/iot-gateway"].flatMap((d) => walk(join(REPO, d), CODE)),
      procEnv,
      procIndex,
      canisterLiteral,
    ),
    ...["agents/notifications", "agents/iot-gateway"].flatMap((d) => tomlNames(join(REPO, d, "fly.toml"))),
    // Web frontend and admin dashboard builds
    ...scan(walk(join(REPO, "frontend/src"), CODE), viteMeta),
    ...scan(walk(join(REPO, "frontend/scripts"), CODE), envProp, procEnv),
    ...scan([join(REPO, "frontend/vite.config.ts"), join(REPO, "dashboard/vite.config.ts")], envProp),
    // Mobile (EAS)
    ...scan(walk(join(REPO, "mobile/src"), CODE), new RegExp(`process\\.env\\.(EXPO_PUBLIC_${"[A-Z0-9_]+"})`, "g")),
    ...Object.values(JSON.parse(read(join(REPO, "mobile/eas.json"))).build ?? {}).flatMap((p) =>
      Object.keys(p.env ?? {}).map((k) => [k, "mobile/eas.json"]),
    ),
    // Shared package
    ...scan(walk(join(REPO, "packages/shared/src"), CODE), procEnv),
  ];

  // Vite build-time flags, and the token GitHub provides itself.
  const BUILT_IN = new Set(["DEV", "PROD", "MODE", "SSR", "BASE_URL", "GITHUB_TOKEN"]);
  return names.filter(([n]) => !BUILT_IN.has(n));
}

/** Names the doc lists: every `UPPER_SNAKE` in backticks. */
function namesListed() {
  const doc = read(DOC);
  return new Set([...doc.matchAll(new RegExp(`\`(${NAME})(?:=[^\`]*)?\``, "g"))].map((m) => m[1]));
}

/**
 * The vite configs map `CANISTER_ID_X` (written by deploy.sh) to the
 * `X_CANISTER_ID` the app reads, and accept the latter as a fallback; listing
 * `CANISTER_ID_X` covers both.
 */
const covered = (listed, name) =>
  listed.has(name) ||
  (/^[A-Z_]+_CANISTER_ID$/.test(name) && listed.has(`CANISTER_ID_${name.replace(/_CANISTER_ID$/, "")}`));

test("docs/SECRETS.md exists", () => {
  assert.ok(existsSync(DOC), "docs/SECRETS.md is missing");
});

test("every variable the code, configs and workflows read is listed in docs/SECRETS.md", () => {
  const listed = namesListed();
  const missing = new Map();
  for (const [name, where] of namesRead()) {
    if (covered(listed, name)) continue;
    if (!missing.has(name)) missing.set(name, where);
  }
  assert.deepEqual(
    [...missing].map(([n, w]) => `${n} (read in ${w})`).sort(),
    [],
    "Add these to docs/SECRETS.md: where each is set, what it does, how to make it, and what stays off without it",
  );
});

test("every variable docs/SECRETS.md lists is still read somewhere", () => {
  const sources = [
    ".github",
    "agents",
    "frontend/src",
    "frontend/scripts",
    "frontend/vite.config.ts",
    "dashboard",
    "mobile/src",
    "mobile/eas.json",
    "mobile/app.json",
    "packages/shared/src",
    "scripts",
    "Makefile",
    "icp.yaml",
    "tests/upgrade",
    "playwright.config.ts",
  ]
    .map((p) => join(REPO, p))
    .flatMap((p) =>
      !existsSync(p)
        ? []
        : statSync(p).isDirectory()
          ? walk(p, [...CODE, ".sh", ".yml", ".yaml", ".toml", ".json"])
          : [p],
    )
    .filter((p) => !p.endsWith("secrets-doc.test.mjs"))
    .map(read)
    .join("\n");
  // Read by third-party build tools, not by this repo's code: the Sentry Expo
  // plugin uploads source maps with these during an EAS build.
  const READ_BY_TOOLS = new Set(["SENTRY_ORG", "SENTRY_PROJECT", "SENTRY_AUTH_TOKEN"]);
  const stale = [...namesListed()].filter((n) => !READ_BY_TOOLS.has(n) && !new RegExp(`\\b${n}\\b`).test(sources));
  assert.deepEqual(stale.sort(), [], "docs/SECRETS.md lists names nothing reads any more: remove them");
});
