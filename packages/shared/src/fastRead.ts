/**
 * Reads for a home's pages, fast first (shared by the web and phone apps).
 *
 * A composite query answers without a consensus round (a fraction of a
 * second, where an update call takes about 1 to 2 s on mainnet and queues up
 * under load). `fastRead` asks the composite query and falls back to the
 * update call when it's rejected (a canister that predates it, or one that
 * isn't on the property canister's subnet). Either way, a brief outage (a
 * canister stopped for an upgrade, a dropped connection) gets one more try.
 *
 * Reads only: a write that failed may still have happened, so trying it
 * again could do it twice.
 */
import { isBriefOutage } from "./canisterError";

export interface FastReadOptions {
  /** Wait before the second try (jittered by up to half again). */
  waitMs?: number;
  /** Called before the second try. */
  onRetry?: () => void;
  /** Called when the composite query is rejected and the update call is used. */
  onFallback?: () => void;
}

const DEFAULT_WAIT_MS = 600;

/** The composite query `fast`, else the update call `slow`; once more after a brief outage. */
export async function fastRead<T>(
  fast: () => Promise<T>,
  slow: () => Promise<T>,
  { waitMs = DEFAULT_WAIT_MS, onRetry, onFallback }: FastReadOptions = {},
): Promise<T> {
  const read = async () => {
    try {
      return await fast();
    } catch {
      onFallback?.();
      return slow();
    }
  };
  try {
    return await read();
  } catch (err) {
    if (!isBriefOutage(err)) throw err;
    onRetry?.();
    if (waitMs > 0) await new Promise((r) => setTimeout(r, waitMs + Math.random() * waitMs * 0.5));
    return read();
  }
}
