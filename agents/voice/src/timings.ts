/**
 * POST /api/timings: how long the web app's main flows take from the user's
 * side, and whether they finish (frontend/src/services/journeyTimings.ts).
 * Each accepted sample becomes one Workers Logs line ({"event":"journey"}),
 * which the Workers Logs query builder can group by flow for p50/p95 and the
 * share that finished. Nothing is stored, and nothing calls a canister.
 */

/** The flows the web app times (journeyTimings.ts keeps the same list). */
export const JOURNEY_FLOWS = ["sign_in", "dashboard", "log_job", "sign_job"] as const;
export type JourneyFlow = (typeof JOURNEY_FLOWS)[number];

/** Samples one request may carry; the rest are dropped. */
export const MAX_TIMING_SAMPLES = 20;
const MAX_MS = 10 * 60_000;
const MAX_RETRIES = 10;
const MAX_FALLBACKS = 50;

export interface TimingSample {
  flow: JourneyFlow;
  ms: number;
  ok: boolean;
  retries: number;
  fallbacks: number;
}

const wholeIn = (v: unknown, max: number): v is number =>
  typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= max;

function parseSample(raw: unknown): TimingSample | null {
  if (!raw || typeof raw !== "object") return null;
  const s = raw as Record<string, unknown>;
  if (!(JOURNEY_FLOWS as readonly unknown[]).includes(s.flow)) return null;
  if (typeof s.ms !== "number" || !Number.isFinite(s.ms) || s.ms < 0 || s.ms > MAX_MS) return null;
  if (typeof s.ok !== "boolean") return null;
  if (!wholeIn(s.retries, MAX_RETRIES) || !wholeIn(s.fallbacks, MAX_FALLBACKS)) return null;
  return { flow: s.flow as JourneyFlow, ms: Math.round(s.ms), ok: s.ok, retries: s.retries, fallbacks: s.fallbacks };
}

/** The well-formed samples of a request body ({ samples: [...] }), at most MAX_TIMING_SAMPLES. */
export function parseTimings(body: unknown): TimingSample[] {
  const samples = (body as { samples?: unknown } | null | undefined)?.samples;
  if (!Array.isArray(samples)) return [];
  const out: TimingSample[] = [];
  for (const raw of samples.slice(0, MAX_TIMING_SAMPLES)) {
    const s = parseSample(raw);
    if (s) out.push(s);
  }
  return out;
}

/** One log line: the flow's numbers and the app release, never who or which home. */
export function timingLogLine(s: TimingSample, release?: string): string {
  return JSON.stringify({ event: "journey", ...s, ...(release && { release: release.slice(0, 50) }) });
}
