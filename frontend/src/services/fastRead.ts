/**
 * The web app's fastRead: the shared one (`@homegentic/shared/fastRead`),
 * counting retries and fallbacks into the journey timings.
 */
import { fastRead as sharedFastRead } from "@homegentic/shared/fastRead";
import { journeyCounters } from "./journeyTimings";

/** The composite query `fast`, else the update call `slow`; once more after a brief outage. */
export function fastRead<T>(fast: () => Promise<T>, slow: () => Promise<T>, options: { waitMs?: number } = {}): Promise<T> {
  return sharedFastRead(fast, slow, {
    ...options,
    onRetry: () => journeyCounters.retry(),
    onFallback: () => journeyCounters.fallback(),
  });
}
