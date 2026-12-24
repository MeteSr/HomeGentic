// A split canister keeps its types in backend/<c>/Types.mo and its public
// methods in backend/<c>/mixins/*.mo, and main.mo includes each mixin
// (writing-motoko: types.mo / mixins / main.mo).
//
// A mixin is handed everything it shares with the rest of the canister by
// its `include` in main.mo. An argument has to be declared in main.mo itself.
// A value private to another mixin compiles when it's passed along, but the
// mixin that receives it doesn't get that mixin's live value. Stable state
// stays in main.mo; a value a mixin reads or changes is a `var` field of a
// record main.mo declares once (motoko-commandments 9), never a bare actor
// var behind read/write functions.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(fileURLToPath(new URL(".", import.meta.url)), "../../..");
const BACKEND = join(ROOT, "backend");
const SPLIT = readdirSync(BACKEND).filter((c) => existsSync(join(BACKEND, c, "mixins")));

/** Names main.mo declares at the top level of the actor. */
function declared(main) {
  return new Set(
    [...main.matchAll(/^ {2}(?:private |public )?(?:transient )?(?:func|let|var) (\w+)/gm)].map((m) => m[1]),
  );
}

/** Each `include X(args)` in main.mo: the mixin's import name and its arguments. */
function includes(main) {
  return [...main.matchAll(/^ {2}include (\w+)\(([^;]*?)\);/gms)].map((m) => ({
    name: m[1],
    args: m[2]
      .split(",")
      .map((a) => a.trim())
      .filter(Boolean),
  }));
}

test("the five largest canisters are split", () => {
  for (const c of ["property", "job", "quote", "listing", "report"])
    assert.ok(SPLIT.includes(c), `${c} has no mixins/`);
});

for (const c of SPLIT) {
  const dir = join(BACKEND, c);
  const main = readFileSync(join(dir, "main.mo"), "utf8");
  const files = readdirSync(join(dir, "mixins")).filter((f) => f.endsWith(".mo"));

  test(`${c}: every mixin file is imported and included by main.mo`, () => {
    const incs = includes(main).map((i) => i.name);
    for (const f of files) {
      const imp = main.match(new RegExp(`^import (\\w+) "mixins/${f.replace(/\.mo$/, "")}";`, "m"));
      assert.ok(imp, `main.mo doesn't import mixins/${f}`);
      assert.equal(incs.filter((n) => n === imp[1]).length, 1, `main.mo must include ${imp[1]} once`);
    }
  });

  test(`${c}: every include argument is declared in main.mo`, () => {
    const names = declared(main);
    const missing = includes(main).flatMap((i) => i.args.filter((a) => !names.has(a)).map((a) => `${i.name}: ${a}`));
    assert.deepEqual(missing, []);
  });

  test(`${c}: mixins reach actor vars through records, not read/write functions`, () => {
    const accessors = [...main.matchAll(/^ {2}(?:private )?func ((?:read|write)[A-Z]\w*)\(/gm)].map((m) => m[1]);
    assert.deepEqual(accessors, []);
  });

  test(`${c}: mixins declare no stable fields, and types live in Types.mo`, () => {
    assert.ok(existsSync(join(dir, "Types.mo")), "no Types.mo");
    for (const f of files) {
      const src = readFileSync(join(dir, "mixins", f), "utf8");
      assert.match(src, /^mixin \(/m, `${f} is not a mixin`);
      const stable = [...src.matchAll(/^ {2}(?:private )?(let|var) (\w+)/gm)].map((m) => m[2]);
      assert.deepEqual(stable, [], `${f} declares stable fields`);
      const types = [...src.matchAll(/^ {2}(?:public |private )?type (\w+)/gm)].map((m) => m[1]);
      assert.deepEqual(types, [], `${f} declares types; put them in Types.mo`);
    }
  });
}
