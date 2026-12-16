import { existsSync } from "fs";
import { join } from "path";

const warned = new Set<string>();

/**
 * The base build of `name` for an upgrade test, or null when there is none.
 *
 * scripts/ci/build-upgrade-wasms.sh marks a build made with a migration chain
 * (canisters/<name>/migration-chain). A base without the chain can't upgrade
 * to a head with one: moc refuses it ("Memory-incompatible program upgrade"),
 * so that move is a reinstall. With ALLOW_STABLE_BREAK=1 (the
 * allow-stable-break label, or a deploy's allow_upgrade_break input) the base
 * is dropped and the tests upgrade the head to itself; without it the base is
 * kept and the test fails, as an unplanned break should.
 */
export function baseFor(
  name: string,
  headDir: string,
  baseDir: string,
  env: Record<string, string | undefined> = process.env,
): string | null {
  const base = join(baseDir, "canisters", name, `${name}.wasm`);
  if (!existsSync(base)) return null;
  const chain = (dir: string) => existsSync(join(dir, "canisters", name, "migration-chain"));
  if (chain(headDir) && !chain(baseDir) && env.ALLOW_STABLE_BREAK === "1") {
    if (!warned.has(name)) {
      warned.add(name);
      console.warn(
        `${name}: the base has no migration chain, so it can only be reinstalled; upgrading this build to itself instead (ALLOW_STABLE_BREAK=1).`,
      );
    }
    return null;
  }
  return base;
}
