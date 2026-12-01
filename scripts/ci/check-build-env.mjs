#!/usr/bin/env node
/**
 * Production-bundle check for canister ids. Vite bakes each id in by
 * replacing the exact text `process.env.<NAME>_CANISTER_ID`; a read written
 * any other way (`const env = process.env; env.JOB_CANISTER_ID`) is left as
 * a property read on an empty object, so the built page has no id. That is
 * how "Delete my account" came to delete nothing, while unit tests (Node's
 * real process.env) and e2e (mock mode) passed.
 *
 * Builds frontend/ with a made-up id for every canister the app reads, then
 * fails when a canister id read is left in the bundle or an id never got in.
 *
 *   node scripts/ci/check-build-env.mjs
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** A made-up id for one canister, distinct per canister and easy to find in the bundle. */
export function sentinelId(name) {
  return `buildcheck-${name.toLowerCase().replace(/_/g, "-")}-cai`;
}

/**
 * Problems in a bundle's JavaScript, given the ids the build was given
 * ({ JOB: "buildcheck-job-cai", … }).
 */
export function checkBundle(js, ids) {
  const problems = [];
  for (const m of new Set(js.match(/[\w$]+\.[A-Z][A-Z0-9_]*_CANISTER_ID\b/g) ?? [])) {
    problems.push(`a canister id read was left in the bundle (${m}): read process.env.X directly`);
  }
  for (const [name, id] of Object.entries(ids)) {
    if (!js.includes(id)) problems.push(`${name}_CANISTER_ID never reached the bundle`);
  }
  return problems;
}

/** Canister names the app reads as process.env.<NAME>_CANISTER_ID. */
function canistersRead(srcDir) {
  const names = new Set();
  const walk = (dir) => {
    for (const f of readdirSync(dir)) {
      const p = join(dir, f);
      if (f === "__tests__") continue;
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.(ts|tsx)$/.test(f) && !/\.(test\.tsx?|d\.ts)$/.test(f)) {
        for (const m of readFileSync(p, "utf8").matchAll(/process\.env\.([A-Z][A-Z0-9_]*)_CANISTER_ID\b/g))
          names.add(m[1]);
      }
    }
  };
  walk(srcDir);
  return [...names].sort();
}

function bundleJs(dir) {
  return readdirSync(dir)
    .flatMap((f) => {
      const p = join(dir, f);
      if (statSync(p).isDirectory()) return [bundleJs(p)];
      return f.endsWith(".js") ? [readFileSync(p, "utf8")] : [];
    })
    .join("\n");
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const frontend = resolve(fileURLToPath(new URL(".", import.meta.url)), "../../frontend");
  const ids = Object.fromEntries(canistersRead(join(frontend, "src")).map((n) => [n, sentinelId(n)]));
  const outDir = mkdtempSync(join(tmpdir(), "build-env-"));
  try {
    execFileSync("npx", ["vite", "build", "--outDir", outDir, "--emptyOutDir", "--logLevel", "error"], {
      cwd: frontend,
      stdio: "inherit",
      env: {
        ...process.env,
        DFX_NETWORK: "ic",
        ...Object.fromEntries(Object.entries(ids).map(([n, id]) => [`CANISTER_ID_${n}`, id])),
      },
    });
    const problems = checkBundle(bundleJs(outDir), ids);
    if (problems.length) {
      for (const p of problems) console.error(p);
      process.exit(1);
    }
    console.log(`All ${Object.keys(ids).length} canister ids are baked into the production bundle.`);
  } finally {
    rmSync(outDir, { recursive: true, force: true });
  }
}
