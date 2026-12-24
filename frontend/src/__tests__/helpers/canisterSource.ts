/**
 * A canister's whole Motoko source for tests that read it: main.mo, then
 * Types.mo and every mixins/*.mo file (the split canisters keep their public
 * methods in mixins and their types in Types.mo).
 */
import { existsSync, readFileSync, readdirSync } from "fs";
import { join, resolve } from "path";

const BACKEND = resolve(__dirname, "../../../../backend");

export function canisterSource(canister: string): string {
  const dir = join(BACKEND, canister);
  const parts = [readFileSync(join(dir, "main.mo"), "utf-8")];
  if (existsSync(join(dir, "Types.mo"))) parts.push(readFileSync(join(dir, "Types.mo"), "utf-8"));
  const mixins = join(dir, "mixins");
  if (existsSync(mixins)) {
    for (const f of readdirSync(mixins)
      .filter((f) => f.endsWith(".mo"))
      .sort()) {
      parts.push(readFileSync(join(mixins, f), "utf-8"));
    }
  }
  return parts.join("\n");
}
