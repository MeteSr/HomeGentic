/**
 * journeyTimings: how long the main flows take from the user's side (sign in,
 * open the dashboard, log a job, sign a job), whether they finished, and how
 * many retries and update-call fallbacks they needed. Samples go in small
 * batches to the voice Worker's /api/timings, which logs them for the
 * Workers Logs query (p50/p95 per flow). No principal, address or record id.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { createJourneyTimings, journeyCounters, JOURNEY_FLOWS } from "@/services/journeyTimings";

let now = 1_000;
const clock = () => now;

beforeEach(() => {
  now = 1_000;
  journeyCounters.reset();
});

describe("journeyTimings", () => {
  it("times a flow that finishes and sends the sample when flushed", async () => {
    const send = vi.fn();
    const t = createJourneyTimings({ send, clock, batchSize: 10 });
    const out = await t.time("dashboard", async () => {
      now += 840;
      return "loaded";
    });
    expect(out).toBe("loaded");
    t.flush();
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][0]).toEqual([{ flow: "dashboard", ms: 840, ok: true, retries: 0, fallbacks: 0 }]);
  });

  it("records a failed flow as not ok and rethrows its error", async () => {
    const send = vi.fn();
    const t = createJourneyTimings({ send, clock, batchSize: 10 });
    await expect(t.time("log_job", async () => {
      now += 2_000;
      throw new Error("nope");
    })).rejects.toThrow("nope");
    t.flush();
    expect(send.mock.calls[0][0]).toEqual([{ flow: "log_job", ms: 2_000, ok: false, retries: 0, fallbacks: 0 }]);
  });

  it("counts the retries and fallbacks that happened during the flow", async () => {
    const send = vi.fn();
    const t = createJourneyTimings({ send, clock, batchSize: 10 });
    journeyCounters.retry(); // before the flow: not counted
    await t.time("sign_job", async () => {
      journeyCounters.retry();
      journeyCounters.fallback();
      journeyCounters.fallback();
    });
    t.flush();
    expect(send.mock.calls[0][0][0]).toMatchObject({ retries: 1, fallbacks: 2 });
  });

  it("sends a batch on its own once it's full, and nothing when empty", async () => {
    const send = vi.fn();
    const t = createJourneyTimings({ send, clock, batchSize: 2 });
    t.flush();
    expect(send).not.toHaveBeenCalled();
    await t.time("sign_in", async () => {});
    expect(send).not.toHaveBeenCalled();
    await t.time("sign_in", async () => {});
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][0]).toHaveLength(2);
  });

  it("stops sending after the per-session cap", async () => {
    const send = vi.fn();
    const t = createJourneyTimings({ send, clock, batchSize: 1, maxPerSession: 3 });
    for (let i = 0; i < 5; i++) await t.time("dashboard", async () => {});
    expect(send).toHaveBeenCalledTimes(3);
  });

  it("start/end times a flow that isn't one function call, once", () => {
    const send = vi.fn();
    const t = createJourneyTimings({ send, clock, batchSize: 10 });
    const end = t.start("dashboard");
    now += 1_250;
    end(true);
    end(true); // a second end is ignored
    t.flush();
    expect(send.mock.calls[0][0]).toEqual([{ flow: "dashboard", ms: 1_250, ok: true, retries: 0, fallbacks: 0 }]);
  });

  it("names only the flows the Worker accepts", () => {
    expect([...JOURNEY_FLOWS].sort()).toEqual(["dashboard", "log_job", "sign_in", "sign_job"]);
  });
});

describe("journeyTimings in a production build", () => {
  it("posts batches to the Worker's /api/timings without the caller's principal", async () => {
    vi.stubEnv("PROD", true);
    const fetchSpy = vi.fn(async () => new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", fetchSpy);
    const { useAuthStore } = await import("@/store/authStore");
    useAuthStore.setState({ principal: "someone-aaaaa" } as any);
    const { journeyTimings } = await import("@/services/journeyTimings");
    await journeyTimings.time("sign_job", async () => {});
    journeyTimings.flush();
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [url, init] = fetchSpy.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toMatch(/\/api\/timings$/);
    expect(init.headers).not.toHaveProperty("x-icp-principal");
    expect(JSON.parse(String(init.body)).samples[0]).toMatchObject({ flow: "sign_job", ok: true });
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });
});
