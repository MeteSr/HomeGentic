/**
 * POST /api/timings: the web app's flow timings (sign in, open the dashboard,
 * log a job, sign a job), written as one Workers Logs line per sample so the
 * owner can read p50/p95 and how often each flow finishes. Pure helpers plus
 * static checks on the route; the global per-IP limit and the x-api-key check
 * in front of every /api/ route cover abuse.
 *
 *  TIM.1 parseTimings keeps well-formed samples, whole milliseconds, capped
 *  TIM.2 it drops samples with an unknown flow or a value out of range
 *  TIM.3 it caps a batch at 20 and reads junk as no samples
 *  TIM.4 a log line names no person, address or record
 *  TIM.5 the route is registered, and its flows match the web app's list
 */
import { describe, it, expect } from "@jest/globals";
import { readFileSync } from "fs";
import { resolve } from "path";
import { parseTimings, timingLogLine, JOURNEY_FLOWS, MAX_TIMING_SAMPLES } from "../src/timings";

const good = { flow: "dashboard", ms: 840.6, ok: true, retries: 1, fallbacks: 0 };

describe("parseTimings", () => {
  it("TIM.1 keeps well-formed samples, rounding milliseconds", () => {
    expect(parseTimings({ samples: [good] })).toEqual([
      { flow: "dashboard", ms: 841, ok: true, retries: 1, fallbacks: 0 },
    ]);
  });

  it("TIM.2 drops unknown flows and out-of-range values", () => {
    const bad = [
      { ...good, flow: "drop_tables" },
      { ...good, ms: -1 },
      { ...good, ms: 10 * 60_000 + 1 },
      { ...good, ms: "fast" },
      { ...good, ok: "yes" },
      { ...good, retries: 11 },
      { ...good, fallbacks: -2 },
      { ...good, retries: 1.5 },
      null,
      "dashboard",
    ];
    expect(parseTimings({ samples: [...bad, good] })).toHaveLength(1);
  });

  it("TIM.3 caps a batch and reads junk as no samples", () => {
    const many = Array.from({ length: 50 }, () => good);
    expect(parseTimings({ samples: many })).toHaveLength(MAX_TIMING_SAMPLES);
    expect(MAX_TIMING_SAMPLES).toBe(20);
    for (const junk of [null, undefined, 42, "x", {}, { samples: "no" }]) expect(parseTimings(junk)).toEqual([]);
  });
});

describe("timingLogLine", () => {
  it("TIM.4 writes only the flow's numbers, under event journey", () => {
    const line = JSON.parse(timingLogLine(parseTimings({ samples: [good] })[0], "v1.2.3"));
    expect(line).toEqual({
      event: "journey",
      flow: "dashboard",
      ms: 841,
      ok: true,
      retries: 1,
      fallbacks: 0,
      release: "v1.2.3",
    });
  });
});

describe("route", () => {
  const src = readFileSync(resolve(__dirname, "../src/index.ts"), "utf8");
  it("TIM.5 /api/timings is registered and its flows match the web app's", () => {
    expect(src).toMatch(/path === "\/api\/timings" && method === "POST"/);
    const web = readFileSync(resolve(__dirname, "../../../frontend/src/services/journeyTimings.ts"), "utf8");
    const listed = /JOURNEY_FLOWS = \[([^\]]*)\]/
      .exec(web)![1]
      .match(/"[a-z_]+"/g)!
      .map((s) => s.slice(1, -1));
    expect([...JOURNEY_FLOWS].sort()).toEqual(listed.sort());
  });
});
