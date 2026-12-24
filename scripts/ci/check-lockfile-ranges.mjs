// Fails when a committed package-lock.json locks a dependency at a version its
// package.json range doesn't allow. `npm ci` installs the locked version
// without complaint, so this is the only thing that notices.
// Usage: node scripts/ci/check-lockfile-ranges.mjs [lockfile ...]
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const parts = (v) =>
  v
    .split(/[-+]/)[0]
    .split(".")
    .map((n) => Number(n) || 0);
function cmp(a, b) {
  for (let i = 0; i < 3; i++) if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) - (b[i] ?? 0);
  return 0;
}

/** true / false, or null for a range this check doesn't judge (file:, npm:, git, …). */
export function satisfies(version, range) {
  const r = range.trim();
  if (r === "" || r === "*" || r === "latest" || r === "x") return true;
  if (r.includes("||")) {
    const each = r.split("||").map((x) => satisfies(version, x));
    return each.includes(true) ? true : each.includes(null) ? null : false;
  }
  if (/^(file:|npm:|git|https?:|workspace:|link:)/.test(r)) return null;
  const terms = r.split(/\s+/);
  if (terms.length > 1) {
    const each = terms.map((t) => satisfies(version, t));
    return each.includes(false) ? false : each.includes(null) ? null : true;
  }
  const v = parts(version);
  let m;
  if ((m = r.match(/^\^(.+)$/))) {
    const lo = parts(m[1]);
    if (cmp(v, lo) < 0) return false;
    const fixed = lo[0] ? 1 : lo[1] ? 2 : 3; // leading components that must match
    return v.slice(0, fixed).every((x, i) => x === lo[i]);
  }
  if ((m = r.match(/^~(.+)$/))) {
    const lo = parts(m[1]);
    return cmp(v, lo) >= 0 && v[0] === lo[0] && v[1] === lo[1];
  }
  if ((m = r.match(/^>=(.+)$/))) return cmp(v, parts(m[1])) >= 0;
  if ((m = r.match(/^>(.+)$/))) return cmp(v, parts(m[1])) > 0;
  if ((m = r.match(/^<=(.+)$/))) return cmp(v, parts(m[1])) <= 0;
  if ((m = r.match(/^<(.+)$/))) return cmp(v, parts(m[1])) < 0;
  if (/^\d+\.\d+\.\d+/.test(r)) return cmp(v, parts(r)) === 0;
  return null;
}

/** Every direct dependency of the lock's root and workspaces locked outside its range. */
export function lockDrift(lock) {
  const pkgs = lock.packages ?? {};
  const out = [];
  for (const [where, pkg] of Object.entries(pkgs)) {
    if (where.includes("node_modules")) continue;
    for (const kind of ["dependencies", "devDependencies", "optionalDependencies"]) {
      for (const [dep, range] of Object.entries(pkg[kind] ?? {})) {
        const hit = (where && pkgs[`${where}/node_modules/${dep}`]) || pkgs[`node_modules/${dep}`];
        if (!hit || hit.link || !hit.version) continue;
        if (satisfies(hit.version, range) === false) {
          out.push({ where: where || ".", dep, range, locked: hit.version });
        }
      }
    }
  }
  return out;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  let failed = false;
  for (const f of process.argv.slice(2)) {
    for (const d of lockDrift(JSON.parse(readFileSync(f, "utf8")))) {
      console.error(`${f} ${d.where}: ${d.dep} ${d.range} is locked at ${d.locked}`);
      failed = true;
    }
  }
  process.exit(failed ? 1 : 0);
}
