/**
 * Every process.env value the app reads is one vite.config.ts defines
 * (clean-code audit 2026-11-30). Vite swaps each defined name for its value
 * at build time; a name it doesn't define is undefined in the browser, so
 * cert.ts read VITE_CANISTER_ID_REPORT and never found the report canister.
 * Reads are plain `process.env.X` (typed by src/env.d.ts), not `as any`,
 * and never through an alias: Vite only swaps the whole `process.env.X`
 * expression, so `const env = process.env; env.X` builds to `({}).X`.
 * accountDeletion.ts did that, and in production builds "Delete my account"
 * skipped every canister.
 */

import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { resolve, relative } from "node:path";

const FRONTEND = resolve(__dirname, "../../..");
const SRC = resolve(FRONTEND, "src");

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = resolve(dir, f);
    if (f === "__tests__") return [];
    if (statSync(p).isDirectory()) return files(p);
    return /\.(ts|tsx)$/.test(f) && !/\.(test\.tsx?|d\.ts)$/.test(f) ? [p] : [];
  });
}

const defined = new Set(
  [...readFileSync(resolve(FRONTEND, "vite.config.ts"), "utf8").matchAll(/"process\.env\.([A-Z_]+)"\s*:/g)].map(
    (m) => m[1],
  ),
);
// Set by the runtime rather than by vite's define.
const RUNTIME = new Set(["NODE_ENV"]);

describe("process.env reads", () => {
  it("vite.config.ts defines the canister ids", () => {
    expect(defined.has("PROPERTY_CANISTER_ID")).toBe(true);
    expect(defined.has("REPORT_CANISTER_ID")).toBe(true);
  });

  it("read only names vite.config.ts defines", () => {
    const unknown = files(SRC).flatMap((f) =>
      [...readFileSync(f, "utf8").matchAll(/process\.env(?:\s+as\s+any\))?\??\.([A-Za-z_]+)/g)]
        .map((m) => m[1])
        .filter((name) => !defined.has(name) && !RUNTIME.has(name))
        .map((name) => `${relative(FRONTEND, f)}: ${name}`),
    );
    expect(unknown).toEqual([]);
  });

  it("are typed, not cast to any", () => {
    const casts = files(SRC).flatMap((f) =>
      readFileSync(f, "utf8")
        .split("\n")
        .flatMap((line, i) => (/process\.env\s+as\s+any/.test(line) ? [`${relative(FRONTEND, f)}:${i + 1}`] : [])),
    );
    expect(casts).toEqual([]);
  });

  it("are never read through an alias of process.env", () => {
    const aliases = files(SRC).flatMap((f) =>
      readFileSync(f, "utf8")
        .split("\n")
        .flatMap((line, i) =>
          /process\.env(?!\??\.[A-Za-z_])/.test(line) ? [`${relative(FRONTEND, f)}:${i + 1}`] : [],
        ),
    );
    expect(aliases).toEqual([]);
  });
});

/**
 * Every VITE_* value the app reads reaches the testnet and mainnet builds
 * (docs/SECRETS.md, 2026-12-01). A VITE_ name neither deploy workflow passes
 * is undefined in production: maintenance.ts read VITE_AGENT_URL and sent the
 * maintenance chat to http://localhost:8787, and monitoringService.ts read
 * VITE_MONITORING_CANISTER_ID, so the admin dashboard showed mock metrics.
 */
describe("import.meta.env VITE_* reads", () => {
  const REPO = resolve(FRONTEND, "..");
  const workflow = (name: string) => readFileSync(resolve(REPO, ".github/workflows", name), "utf8");
  const deploySh = readFileSync(resolve(REPO, "scripts/deploy.sh"), "utf8");
  const passedBy = (text: string, name: string) => new RegExp(`^\\s*${name}:`, "m").test(text);

  it("are each passed to the build by both deploy workflows (or exported by deploy.sh)", () => {
    const missing = files(SRC).flatMap((f) =>
      [...readFileSync(f, "utf8").matchAll(/import\.meta(?:\s+as\s+any\))?\.env\??\.(VITE_[A-Z0-9_]+)/g)]
        .map((m) => m[1])
        .filter((name) => !new RegExp(`export ${name}=`).test(deploySh))
        .filter((name) => !["deploy-testnet.yml", "deploy-mainnet.yml"].every((w) => passedBy(workflow(w), name)))
        .map((name) => `${relative(FRONTEND, f)}: ${name}`),
    );
    expect(missing).toEqual([]);
  });
});
