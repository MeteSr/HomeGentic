/**
 * The demo agent's own HomeGentic calls, made with its agent key (the key the
 * contractor linked in Settings → AI agents): offering visit times on a quote
 * the homeowner accepted (quote.agentOfferVisitTimes). Loaded lazily, so the
 * unit tests and a demo without a key never pull in the IC agent.
 */
import type { Env } from "./index.ts";

interface Window {
  start: string;
  end: string;
}

const NS_PER_MS = 1_000_000n;

export function icOfferVisitTimes(env: Env) {
  return async (quoteId: string, windows: Window[], note: string): Promise<void> => {
    const [{ HttpAgent, Actor }, { Ed25519KeyIdentity }, { idlFactory }, { rootKeyFor }] = await Promise.all([
      import("@icp-sdk/core/agent"),
      import("@icp-sdk/core/identity"),
      import("../../../packages/shared/src/declarations/quote"),
      import("../../../packages/shared/src/rootKey"),
    ]);
    const hex = (env.AGENT_SECRET_KEY ?? "").trim();
    if (!/^[0-9a-fA-F]{64}$/.test(hex)) throw new Error("AGENT_SECRET_KEY must be 64 hex characters");
    const seed = new Uint8Array(32);
    for (let i = 0; i < 32; i++) seed[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
    const host = env.IC_HOST ?? "https://icp-api.io";
    const agent = await HttpAgent.create({
      host,
      identity: Ed25519KeyIdentity.fromSecretKey(seed),
      rootKey: rootKeyFor(host, env.ICP_ROOT_KEY),
    });
    const quote = Actor.createActor(idlFactory, { agent, canisterId: env.QUOTE_CANISTER_ID! }) as any;
    const slots = windows.map((w) => ({
      startsAt: BigInt(Date.parse(w.start)) * NS_PER_MS,
      endsAt: BigInt(Date.parse(w.end)) * NS_PER_MS,
    }));
    const r = await quote.agentOfferVisitTimes(quoteId, slots, note);
    if ("err" in r) {
      const [tag, detail] = Object.entries(r.err)[0] as [string, unknown];
      throw new Error(typeof detail === "string" ? detail : tag);
    }
  };
}
