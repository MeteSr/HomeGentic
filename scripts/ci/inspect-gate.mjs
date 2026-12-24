// What each canister's `system func inspect` must refuse or cap, worked out
// from the canister's own source. scripts/ops/test/inspect-gate.test.mjs
// checks every inspect against it; read the rules there.
//
//   node scripts/ci/inspect-gate.mjs [canister...]   prints the expected lists
//
// - plainQueries: public `query` methods that aren't `composite`. Anyone can
//   send one as an update call, which runs on every replica at our cost, so
//   inspect refuses all of them. (Composite queries can't be sent as updates.)
// - updates: every other public method, split by the largest argument it can
//   legitimately take: `small` when every parameter is a scalar, an ID-like
//   Text, or a variant with no payloads (8 KiB, Inspect.MAX_SMALL_ARG_BYTES),
//   `large` otherwise (free text, records, lists: 64 KiB, Inspect.MAX_ARG_BYTES).
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");

const METHOD =
  /^\s*public\s+((?:shared\s*(?:\([^)]*\))?\s*)?(?:composite\s+)?(?:query\s*(?:\([^)]*\))?\s*)?)func\s+([A-Za-z_][A-Za-z0-9_]*)\s*(?:<[^>]*>)?\s*\(/gm;

const SCALAR = new Set([
  "Nat",
  "Nat8",
  "Nat16",
  "Nat32",
  "Nat64",
  "Int",
  "Int8",
  "Int16",
  "Int32",
  "Int64",
  "Bool",
  "Principal",
  "Float",
  "Time.Time",
  "Time",
  "()",
]);

// A Text parameter with one of these names holds an ID, a key or a short
// label, never prose.
const ID_LIKE =
  /(^|[a-z])(Id|id|ID|Ids?|token|Token|code|Code|nonce|Nonce|key|Key|zip|Zip|zipCode|city|City|state|State|county|County|tier|Tier|role|Role|kind|Kind|status|Status|fingerprint|Fingerprint|hash|Hash|sha256|name|Name|email|Email|phone|Phone|period|month|year|label|specialty|Specialty|category|Category|scope|Scope|section|Section)$/;

export function canisters() {
  return readdirSync(join(ROOT, "backend")).filter(
    (d) => d !== "shared" && statSync(join(ROOT, "backend", d)).isDirectory(),
  );
}

function closingParen(src, open) {
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    const c = src[i];
    if (c === "(" || c === "{" || c === "[" || c === "<") depth++;
    else if (c === ")" || c === "}" || c === "]" || c === ">") {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function splitTopLevel(s) {
  const parts = [];
  let depth = 0;
  let cur = "";
  for (const c of s) {
    if ("({[<".includes(c)) depth++;
    if (")}]>".includes(c)) depth--;
    if ((c === "," || c === ";") && depth === 0) {
      parts.push(cur);
      cur = "";
    } else cur += c;
  }
  if (cur.trim()) parts.push(cur);
  return parts.map((p) => p.replace(/\/\/[^\n]*/g, "").trim()).filter(Boolean);
}

/** The type declared as `type <name> = …` in `src`, or null. */
function typeBody(src, name) {
  const m = new RegExp(`\\btype\\s+${name}\\s*(?:<[^>]*>)?\\s*=\\s*`).exec(src);
  if (!m) return null;
  const start = m.index + m[0].length;
  if (src[start] === "{") return src.slice(start, closingParen(src, start) + 1);
  return src.slice(start, src.indexOf(";", start)).trim();
}

/** True when a value of `type` is always short (no free text, record or list). */
function smallType(type, paramName, src, seen = new Set()) {
  let t = type.replace(/\s+/g, " ").trim();
  if (t.startsWith("?")) t = t.slice(1).trim();
  if (SCALAR.has(t)) return true;
  if (t === "Text") return ID_LIKE.test(paramName);
  if (/^[A-Z][A-Za-z0-9_]*$/.test(t) && !seen.has(t)) {
    seen.add(t);
    const body = typeBody(src, t);
    if (body == null) return false;
    if (body.startsWith("{")) {
      // A variant whose tags carry nothing.
      return /^\{\s*#/.test(body) && !body.slice(1, -1).includes(":");
    }
    return smallType(body, paramName, src, seen);
  }
  return false;
}

/**
 * A canister's public methods live in main.mo and in its mixins/*.mo files;
 * its types in Types.mo (main.mo keeps aliases to them).
 */
export function canisterSource(canister) {
  const dir = join(ROOT, "backend", canister);
  const read = (f) => readFileSync(join(dir, f), "utf8");
  const mixins = existsSync(join(dir, "mixins"))
    ? readdirSync(join(dir, "mixins"))
        .filter((f) => f.endsWith(".mo"))
        .sort()
        .map((f) => read(join("mixins", f)))
    : [];
  const types = existsSync(join(dir, "Types.mo")) ? read("Types.mo") : "";
  return { src: [read("main.mo"), ...mixins].join("\n"), typeSrc: `${types}\n${read("main.mo")}` };
}

export function analyse(canister) {
  const { src, typeSrc } = canisterSource(canister);
  const plainQueries = [];
  const composite = [];
  const small = [];
  const large = [];
  for (const m of src.matchAll(METHOD)) {
    const mods = m[1];
    const name = m[2];
    if (/\bquery\b/.test(mods)) {
      (/\bcomposite\b/.test(mods) ? composite : plainQueries).push(name);
      continue;
    }
    const open = m.index + m[0].length - 1;
    const params = splitTopLevel(src.slice(open + 1, closingParen(src, open)));
    const isSmall = params.every((p) => {
      const i = p.indexOf(":");
      if (i < 0) return false;
      return smallType(p.slice(i + 1).replace(/\bTypes\./g, ""), p.slice(0, i).trim(), typeSrc);
    });
    (isSmall ? small : large).push(name);
  }
  return { src, plainQueries, composite, small, large };
}

/** The `system func inspect` block of a canister's source. */
export function inspectBlock(src) {
  const start = src.indexOf("system func inspect");
  if (start < 0) return null;
  return src.slice(start, src.indexOf("\n  };", start));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const want = process.argv.slice(2);
  for (const c of canisters().filter((c) => want.length === 0 || want.includes(c))) {
    const a = analyse(c);
    console.log(
      `${c}\n  refuse as update: ${a.plainQueries.join(" ")}\n  64 KiB: ${a.large.join(" ")}\n  8 KiB: ${a.small.join(" ")}`,
    );
  }
}
