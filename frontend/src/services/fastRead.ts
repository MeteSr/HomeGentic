/**
 * Reads for a home's pages, fast first.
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
import { isBriefOutage } from "./candid";
import { journeyCounters } from "./journeyTimings";

interface RetryOptions {
  /** Wait before the second try (jittered by up to half again). */
  waitMs?: number;
}

const DEFAULT_WAIT_MS = 600;

/** Runs a read, and once more after a brief outage. */
async function readRetry<T>(read: () => Promise<T>, { waitMs = DEFAULT_WAIT_MS }: RetryOptions = {}): Promise<T> {
  try {
    return await read();
  } catch (err) {
    if (!isBriefOutage(err)) throw err;
    journeyCounters.retry();
    if (waitMs > 0) await new Promise((r) => setTimeout(r, waitMs + Math.random() * waitMs * 0.5));
    return read();
  }
}

/** The composite query `fast`, else the update call `slow`; with readRetry. */
export function fastRead<T>(fast: () => Promise<T>, slow: () => Promise<T>, options: RetryOptions = {}): Promise<T> {
  return readRetry(async () => {
    try {
      return await fast();
    } catch {
      journeyCounters.fallback();
      return slow();
    }
  }, options);
}
