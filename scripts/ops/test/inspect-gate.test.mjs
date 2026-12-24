// Each canister's `system func inspect` is where an ingress message is
// cheapest to refuse: it runs before the ingress fee is charged. Not a
// security boundary (it runs on one replica and never for inter-canister
// calls), so every method keeps its own checks; this only saves cycles.
// The lists it checks against come from scripts/ci/inspect-gate.mjs, worked
// out from each canister's source, so a new method is covered without
// editing this file.
//
// 1. CD-19 (cycle-drain audit 2026-12-16, widened 2026-12-17): anyone can send
//    a query method as an update call, which runs it on every replica at our
//    cost, and nothing in query code is rate-limited. inspect refuses that for
//    every plain query. CERTIFIED lists the few a client calls as an update on
//    purpose, for a certified answer.
// 2. A caller that has used its per-minute update allowance is refused in
//    inspect (read-only check of the same window the methods use), so its
//    further messages cost us no ingress fee.
// 3. CD-26: arguments are capped per method: 8 KiB for methods that take only
//    IDs, numbers and plain variants, 64 KiB for free text, records and lists,
//    2 MiB for uploads.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { ROOT, canisters, analyse, inspectBlock } from "../../ci/inspect-gate.mjs";

/** Plain queries a client deliberately sends as update calls (certified answers). */
const CERTIFIED = {
  auth: ["resolveAgentSession", "resolveServiceSession"], // packages/shared/src/sessionLookup.ts
};

// A case pattern lists methods as `#name(_)` (mo-fmt's moc 2 form) or, in a
// parenthesised pattern that spans lines, `#name _`.
const names = (s) => new Set([...s.matchAll(/#([A-Za-z_][A-Za-z0-9_]*)(?:\(_\)|\s+_)/g)].map((m) => m[1]));
// One `case <pattern> { <body> }` pattern: parenthesised (may span lines) or bare.
const PAT = String.raw`(\([^)]*\)|[^{\n]*)`;
const sorted = (xs) => [...xs].sort();

for (const c of canisters()) {
  const a = analyse(c);
  const block = inspectBlock(a.src);
  const certified = CERTIFIED[c] ?? [];

  test(`${c}: inspect lists every public method`, () => {
    assert.ok(block, "no system func inspect");
    const listed = [...block.matchAll(/#([A-Za-z_][A-Za-z0-9_]*)\s*:\s*Any/g)].map((m) => m[1]);
    assert.deepEqual(sorted(listed), sorted([...a.plainQueries, ...a.composite, ...a.small, ...a.large]));
  });

  test(`${c}: inspect refuses every plain query sent as an update`, () => {
    const refusal = block.match(new RegExp(String.raw`CD-19[\s\S]*?case ${PAT} \{ return false \}`));
    assert.ok(refusal, "no CD-19 refusal case in inspect");
    const want = a.plainQueries.filter((q) => !certified.includes(q));
    assert.deepEqual(sorted(names(refusal[1])), sorted(want));
    for (const q of certified) assert.ok(a.plainQueries.includes(q), `${q} in CERTIFIED is not a plain query of ${c}`);
  });

  const limited = /private func tryConsumeUpdateSlot/.test(a.src);
  test(
    `${c}: inspect refuses a caller over its per-minute update limit`,
    { skip: !limited && "no update limiter" },
    () => {
      const consume = a.src.match(
        /private func tryConsumeUpdateSlot\(caller : Principal\) : Bool \{\s*if ([^\n]*) \{ return true \};/,
      );
      assert.ok(consume, "tryConsumeUpdateSlot has an unexpected shape");
      const over = a.src.match(
        /private func overUpdateLimit\(caller : Principal\) : Bool \{\s*if ([^\n]*) \{ return false \};\s*RateLimit\.isOver\(updateCallLimits, caller\.toText\(\), Time\.now\(\), (?:settings\.)?maxUpdatesPerMin\)/,
      );
      assert.ok(over, "no overUpdateLimit reading updateCallLimits with RateLimit.isOver");
      assert.equal(over[1], consume[1], "overUpdateLimit must exempt the same callers as tryConsumeUpdateSlot");
      assert.match(block, /if overUpdateLimit\(caller\) \{ return false \};/);
    },
  );

  test(`${c}: inspect caps each method's argument by what it takes`, () => {
    const sizes = block.match(/let max = switch msg \{([\s\S]*?)\n    \};/);
    assert.ok(sizes, "no `let max = switch msg` in inspect");
    const body = sizes[1];
    assert.match(body, /case _ \{ Inspect\.MAX_SMALL_ARG_BYTES \}/, "the default must be the 8 KiB cap");
    const at = (cap) =>
      new Set(
        [...body.matchAll(new RegExp(String.raw`case ${PAT} \{ Inspect\.${cap} \}`, "g"))].flatMap((m) => [...names(m[1])]),
      );
    const upload = at("MAX_UPLOAD_ARG_BYTES");
    const special = new Set([...body.matchAll(new RegExp(String.raw`case ${PAT} \{ return `, "g"))].flatMap((m) => [...names(m[1])]));
    const wide = at("MAX_ARG_BYTES");
    const want = a.large.filter((m) => !upload.has(m) && !special.has(m));
    assert.deepEqual(
      sorted(wide),
      sorted(want),
      "64 KiB list must be exactly the methods that take free text, records or lists",
    );
    for (const m of [...upload, ...special])
      assert.ok([...a.small, ...a.large].includes(m), `${m} is not an update method of ${c}`);
  });
}

// A client that declared a refused query as an update would be refused.
function* sourceFiles(dir) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name === "node_modules" || e.name === "__tests__" || e.name.startsWith(".")) continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) yield* sourceFiles(p);
    else if (/\.(ts|tsx|mjs|js)$/.test(e.name)) yield p;
  }
}

const refusedNames = new Set(
  canisters().flatMap((c) => analyse(c).plainQueries.filter((q) => !(CERTIFIED[c] ?? []).includes(q))),
);
const updateNames = new Set(canisters().flatMap((c) => [...analyse(c).small, ...analyse(c).large]));

test("no client declares a refused query as an update", () => {
  const bad = [];
  for (const root of ["agents", "packages/shared/src", "mobile/src", "dashboard/src", "frontend/src", "scripts"]) {
    for (const file of sourceFiles(join(ROOT, root))) {
      const src = readFileSync(file, "utf8");
      for (const m of src.matchAll(/\b([A-Za-z_]+)\s*:\s*IDL\.Func\(/g)) {
        if (!refusedNames.has(m[1])) continue;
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

// `icp canister call` sends an update unless given --query.
test("no script or doc calls a refused query without --query", () => {
  const out = execFileSync(
    "git",
    ["grep", "-n", "icp canister call", "--", "scripts", ".github", "docs", "Makefile", "README.md", "CLAUDE.md"],
    { cwd: ROOT, encoding: "utf8" },
  );
  const bad = out
    .split("\n")
    .filter((l) => l && !/--query/.test(l) && !/\.test\.mjs:/.test(l))
    .filter((l) => l.split(/[\s"'`]+/).some((w) => refusedNames.has(w) && !updateNames.has(w)));
  assert.deepEqual(bad, []);
});
