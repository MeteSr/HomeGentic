/**
 * Copy the Worker bindings a handler needs into process.env, where the
 * canister modules (paymentCanister, photoCanister, …) read them at call time.
 * List only the bindings that handler should hold: the photo cron gets its
 * own key and never DFX_IDENTITY_PEM (X-1).
 *
 * A missing binding becomes "" (assigning undefined would store the text
 * "undefined"); DFX_NETWORK defaults to "ic".
 */
const DEFAULTS: Readonly<Record<string, string>> = { DFX_NETWORK: "ic" };

export function bindProcessEnv(env: object, keys: readonly string[]): void {
  const bindings = env as Record<string, unknown>;
  for (const key of keys) {
    const value = bindings[key];
    process.env[key] = typeof value === "string" ? value : (DEFAULTS[key] ?? "");
  }
}
