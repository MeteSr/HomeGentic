/**
 * How long the main flows take from the user's side, and whether they finish.
 *
 * Cycle counts say what a call costs; they don't say how long a person waits
 * or how often a flow fails under load. Each sample here is one flow (sign
 * in, open the dashboard, log a job, sign a job): its time, whether it
 * finished, and how many read retries and update-call fallbacks it needed.
 * Samples go in small batches to the voice Worker's POST /api/timings, which
 * writes one log line per sample for the Workers Logs query (p50/p95 per
 * flow). A sample carries no principal, address or record id.
 */

import { voiceAgentHeaders } from "./voiceAgentHeaders";

const AGENT_URL = (import.meta as any).env?.VITE_VOICE_AGENT_URL ?? "http://localhost:8787";

/** The flows the Worker accepts (agents/voice/src/timings.ts keeps the same list). */
const JOURNEY_FLOWS = ["sign_in", "dashboard", "log_job", "sign_job"] as const;
type JourneyFlow = (typeof JOURNEY_FLOWS)[number];

interface JourneySample {
  flow: JourneyFlow;
  ms: number;
  ok: boolean;
  retries: number;
  fallbacks: number;
}

/** Read retries and fast-read fallbacks, counted as they happen (fastRead.ts). */
function createCounters() {
  let retries = 0;
  let fallbacks = 0;
  return {
    retry: () => {
      retries++;
    },
    fallback: () => {
      fallbacks++;
    },
    snapshot: () => ({ retries, fallbacks }),
    reset: () => {
      retries = 0;
      fallbacks = 0;
    },
  };
}
export const journeyCounters = createCounters();

interface Options {
  send: (batch: JourneySample[]) => void;
  clock?: () => number;
  /** Samples held before a batch is sent. */
  batchSize?: number;
  /** Samples one page load sends at most. */
  maxPerSession?: number;
}

function createJourneyTimings({ send, clock = () => performance.now(), batchSize = 10, maxPerSession = 100 }: Options) {
  let buffer: JourneySample[] = [];
  let sent = 0;

  function flush() {
    if (buffer.length === 0) return;
    const batch = buffer;
    buffer = [];
    try {
      send(batch);
    } catch {
      /* best effort */
    }
  }

  function record(sample: JourneySample) {
    if (sent >= maxPerSession) return;
    sent++;
    buffer.push(sample);
    if (buffer.length >= batchSize) flush();
  }

  /** Starts a sample of `flow`; the function it returns ends it (only the first call counts). */
  function start(flow: JourneyFlow): (ok: boolean) => void {
    const began = clock();
    const before = journeyCounters.snapshot();
    let done = false;
    return (ok: boolean) => {
      if (done) return;
      done = true;
      const after = journeyCounters.snapshot();
      record({
        flow,
        ms: Math.max(0, Math.round(clock() - began)),
        ok,
        retries: after.retries - before.retries,
        fallbacks: after.fallbacks - before.fallbacks,
      });
    };
  }

  /** Runs `fn` as one sample of `flow`; its result and errors pass through. */
  async function time<T>(flow: JourneyFlow, fn: () => Promise<T>): Promise<T> {
    const finish = start(flow);
    try {
      const out = await fn();
      finish(true);
      return out;
    } catch (err) {
      finish(false);
      throw err;
    }
  }

  return { start, time, flush };
}

const RELEASE = (import.meta as any).env?.VITE_APP_VERSION as string | undefined;

/** The Worker's headers without the caller's principal: a sample names no one. */
function anonymousHeaders(): Record<string, string> {
  const { "x-icp-principal": _who, ...rest } = voiceAgentHeaders();
  return rest;
}

/** Posts a batch to the Worker; nothing leaves a dev build or a test run. */
function postBatch(batch: JourneySample[]) {
  if (!import.meta.env.PROD) return;
  void fetch(`${AGENT_URL}/api/timings`, {
    method: "POST",
    headers: anonymousHeaders(),
    body: JSON.stringify({ samples: batch, release: RELEASE }),
    keepalive: true,
  }).catch(() => {});
}

export const journeyTimings = createJourneyTimings({ send: postBatch });

if (typeof window !== "undefined") {
  // Send what's left when the tab is hidden or closed.
  window.addEventListener("pagehide", () => journeyTimings.flush());
}
