#!/usr/bin/env node
/**
 * Unused frontend exports gate. `npm run knip` fails on a file nothing
 * imports; this fails on a new export or exported type nothing in the app
 * imports (tests don't count), compared with scripts/ci/knip-exports-baseline.json.
 *
 * The baseline holds the unused exports that existed when the gate was added.
 * It only shrinks: when one is deleted or put to use, the gate fails until it
 * is removed from the baseline too. Regenerate with:
 *
 *   node scripts/ci/check-knip-exports.mjs --update
 */
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** Every unused export and type in a knip JSON report, as sorted "file:name". */
export function unusedExports(report) {
  const out = [];
  for (const issue of report.issues ?? []) {
    for (const kind of ["exports", "types"]) {
      for (const e of Object.values(issue[kind] ?? {})) out.push(`${issue.file}:${e.name}`);
    }
  }
  return out.sort();
}

/** What the report has that the baseline lacks (added) and the reverse (gone). */
export function compareWithBaseline(current, baseline) {
  const cur = new Set(current);
  const base = new Set(baseline);
  return {
    added: current.filter((e) => !base.has(e)),
    gone: baseline.filter((e) => !cur.has(e)),
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const repoRoot = resolve(fileURLToPath(new URL(".", import.meta.url)), "../..");
  const baselinePath = resolve(repoRoot, "scripts/ci/knip-exports-baseline.json");
  let json;
  try {
    json = execFileSync(
      "npx",
      ["knip", "--workspace", "frontend", "--production", "--include", "exports,types", "--reporter", "json"],
      { cwd: repoRoot, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
    );
  } catch (e) {
    // knip exits 1 when it finds issues; the report is still on stdout.
    if (!e.stdout) throw e;
    json = e.stdout;
  }
  const current = unusedExports(JSON.parse(json));

  if (process.argv.includes("--update")) {
    writeFileSync(baselinePath, JSON.stringify(current, null, 2) + "\n");
    console.log(`Wrote ${current.length} entries to scripts/ci/knip-exports-baseline.json`);
    process.exit(0);
  }

  const baseline = JSON.parse(readFileSync(baselinePath, "utf8"));
  const { added, gone } = compareWithBaseline(current, baseline);
  if (added.length) {
    console.error("New exports nothing in the app imports. Delete them, or stop exporting them:");
    for (const e of added) console.error(`  ${e}`);
  }
  if (gone.length) {
    console.error("No longer unused. Remove them from scripts/ci/knip-exports-baseline.json (or run with --update):");
    for (const e of gone) console.error(`  ${e}`);
  }
  if (added.length || gone.length) process.exit(1);
  console.log(`No new unused exports (${baseline.length} in the baseline).`);
}
