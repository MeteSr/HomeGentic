// Cycle-drain audit 2026-12-16, CD-19: anyone can send a query method as an
// update call, which runs it on every replica at our cost, and nothing in
// query code is rate-limited. Each canister's `system func inspect` refuses
// that for the queries that scan whole tables (HEAVY below). Clients call them
// as queries, which stay free.
//
// This keeps the list honest: every HEAVY method is a public query of its
// canister and is refused in that canister's inspect, every canister's
// inspect names all of its public methods (so the refusal can be added to any
// of them), and no client declares a HEAVY method as an update.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../../..");

export const HEAVY = {
  agent: ["metrics", "getAllProfiles", "getProfilesByCounty", "getAgentsForCity", "countVerifiedAgentsForCities"],
  ai_proxy: ["getMetrics"],
  audit: ["metrics"],
  auth: ["getMetrics", "getUserStats"],
  bills: ["metrics"],
  contractor: ["getMetrics", "getAll", "getPage", "getByZip", "getBySpecialty"],
  fee: ["metrics"],
  job: ["getMetrics"],
  listing: ["metrics", "listActiveFsboListings", "listActiveFsboListingsPage", "getOpenBidRequestsPage"],
  maintenance: ["getMetrics"],
  market: ["getMetrics"],
  monitoring: ["getMetrics"],
  payment: ["getMetrics", "getSubscriptionStats"],
  photo: ["getMetrics", "getListingPhotoDataBatch"],
  property: ["getMetrics", "execute"],
  quote: ["getMetrics"],
  recurring: ["getMetrics"],
  referrals: ["metrics"],
  report: ["getMetrics"],
  sensor: ["getMetrics"],
};

const METHOD =
  /^\s*public\s+((?:shared\s*(?:\([^)]*\))?\s*)?(?:composite\s+)?(?:query\s*(?:\([^)]*\))?\s*)?)func\s+([A-Za-z_][A-Za-z0-9_]*)/gm;

function publicMethods(src) {
  return [...src.matchAll(METHOD)].map((m) => ({ name: m[2], query: /\bquery\b/.test(m[1]) }));
}

function inspectBlock(src) {
  const start = src.indexOf("system func inspect");
  assert.ok(start >= 0, "no system func inspect");
  const end = src.indexOf("\n  };", start);
  return src.slice(start, end);
}

const canisters = readdirSync(join(ROOT, "backend")).filter(
  (d) => d !== "shared" && statSync(join(ROOT, "backend", d)).isDirectory(),
);

test("HEAVY covers every canister", () => {
  assert.deepEqual([...canisters].sort(), Object.keys(HEAVY).sort());
});

for (const c of canisters) {
  const src = readFileSync(join(ROOT, "backend", c, "main.mo"), "utf8");
  const methods = publicMethods(src);
  const block = inspectBlock(src);

  test(`${c}: inspect lists every public method`, () => {
    const listed = new Set([...block.matchAll(/#([A-Za-z_][A-Za-z0-9_]*)\s*:\s*Any/g)].map((m) => m[1]));
    assert.deepEqual([...listed].sort(), methods.map((m) => m.name).sort());
  });

  test(`${c}: inspect refuses its whole-table queries sent as updates`, () => {
    const refusal = block.match(/CD-19[\s\S]*?case\s*\(([^)]*)\)\s*return false;/);
    assert.ok(refusal, "no CD-19 refusal case in inspect");
    const refused = new Set([...refusal[1].matchAll(/#([A-Za-z_][A-Za-z0-9_]*)/g)].map((m) => m[1]));
    assert.deepEqual([...refused].sort(), [...HEAVY[c]].sort());
    for (const name of HEAVY[c]) {
      const m = methods.find((x) => x.name === name);
      assert.ok(m, `${name} is not a public method of ${c}`);
      assert.ok(m.query, `${name} is not a query; refusing it in inspect would break update calls`);
    }
  });
}

// A client that declared one of these as an update would be refused.
function* sourceFiles(dir) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name === "node_modules" || e.name === "__tests__" || e.name.startsWith(".")) continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) yield* sourceFiles(p);
    else if (/\.(ts|tsx|mjs|js)$/.test(e.name)) yield p;
  }
}

test("no client declares a whole-table query as an update", () => {
  const names = new Set(Object.values(HEAVY).flat());
  const bad = [];
  for (const root of ["agents", "packages/shared/src", "mobile/src", "dashboard/src", "frontend/src", "scripts"]) {
    for (const file of sourceFiles(join(ROOT, root))) {
      const src = readFileSync(file, "utf8");
      for (const m of src.matchAll(/\b([A-Za-z_]+)\s*:\s*IDL\.Func\(/g)) {
        if (!names.has(m[1])) continue;
        let i = m.index + m[0].length;
        for (let depth = 1; depth > 0 && i < src.length; i++) {
          if (src[i] === "(") depth++;
          else if (src[i] === ")") depth--;
        }
        if (!/["'](query|composite_query)["']/.test(src.slice(m.index, i))) bad.push(`${file}: ${m[1]}`);
      }
    }
  }
  assert.deepEqual(bad, []);
});
