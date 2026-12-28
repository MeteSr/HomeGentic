/**
 * journeyTimings: how long the main flows take from the user's side (sign in,
 * open the dashboard, log a job, sign a job), whether they finished, and how
 * many retries and update-call fallbacks they needed. Samples go in batches
 * of 10 to the voice Worker's /api/timings, which logs them for the Workers
 * Logs query (p50/p95 per flow). No principal, address or record id.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

let now = 1_000;
let fetchSpy: ReturnType<typeof vi.fn>;

/** A fresh module (its per-page-load cap starts at zero) in a production build. */
async function fresh() {
  vi.resetModules();
  return import("@/services/journeyTimings");
}
/** The samples of each batch posted so far. */
const batches = () => fetchSpy.mock.calls.map((c: any[]) => JSON.parse(String((c[1] as RequestInit).body)).samples);

beforeEach(() => {
  now = 1_000;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  vi.stubEnv("PROD", true);
  fetchSpy = vi.fn(async () => new Response(null, { status: 204 }));
  vi.stubGlobal("fetch", fetchSpy);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("journeyTimings", () => {
  it("times a flow that finishes and sends the sample when flushed", async () => {
    const { journeyTimings } = await fresh();
    const out = await journeyTimings.time("dashboard", async () => {
      now += 840;
      return "loaded";
    });
    expect(out).toBe("loaded");
    expect(fetchSpy).not.toHaveBeenCalled();
    journeyTimings.flush();
    expect(batches()).toEqual([[{ flow: "dashboard", ms: 840, ok: true, retries: 0, fallbacks: 0 }]]);
  });

  it("records a failed flow as not ok and rethrows its error", async () => {
    const { journeyTimings } = await fresh();
    await expect(
      journeyTimings.time("log_job", async () => {
        now += 2_000;
        throw new Error("nope");
      }),
    ).rejects.toThrow("nope");
    journeyTimings.flush();
    expect(batches()[0]).toEqual([{ flow: "log_job", ms: 2_000, ok: false, retries: 0, fallbacks: 0 }]);
  });

  it("counts the retries and fallbacks that happened during the flow", async () => {
    const { journeyTimings, journeyCounters } = await fresh();
    journeyCounters.retry(); // before the flow: not counted
    await journeyTimings.time("sign_job", async () => {
      journeyCounters.retry();
      journeyCounters.fallback();
      journeyCounters.fallback();
    });
    journeyTimings.flush();
    expect(batches()[0][0]).toMatchObject({ retries: 1, fallbacks: 2 });
  });

  it("start/end times a flow that isn't one function call, once", async () => {
    const { journeyTimings } = await fresh();
    const end = journeyTimings.start("dashboard");
    now += 1_250;
    end(true);
    end(true); // a second end is ignored
    journeyTimings.flush();
    expect(batches()).toEqual([[{ flow: "dashboard", ms: 1_250, ok: true, retries: 0, fallbacks: 0 }]]);
  });

  it("sends a batch on its own once 10 samples are held, and nothing when empty", async () => {
    const { journeyTimings } = await fresh();
    journeyTimings.flush();
    expect(fetchSpy).not.toHaveBeenCalled();
    for (let i = 0; i < 9; i++) await journeyTimings.time("sign_in", async () => {});
    expect(fetchSpy).not.toHaveBeenCalled();
    await journeyTimings.time("sign_in", async () => {});
    expect(batches().map((b: unknown[]) => b.length)).toEqual([10]);
  });

  it("stops at 100 samples a page load", async () => {
    const { journeyTimings } = await fresh();
    for (let i = 0; i < 120; i++) await journeyTimings.time("dashboard", async () => {});
    journeyTimings.flush();
    expect(batches().flat()).toHaveLength(100);
  });

  it("posts to the Worker's /api/timings without the caller's principal", async () => {
    const { useAuthStore } = await import("@/store/authStore");
    useAuthStore.setState({ principal: "someone-aaaaa" } as any);
    const { journeyTimings } = await fresh();
    await journeyTimings.time("sign_job", async () => {});
    journeyTimings.flush();
    const [url, init] = fetchSpy.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toMatch(/\/api\/timings$/);
    expect(init.headers).not.toHaveProperty("x-icp-principal");
    expect(init.keepalive).toBe(true);
  });

  it("sends nothing from a dev build", async () => {
    vi.stubEnv("PROD", false);
    const { journeyTimings } = await fresh();
    await journeyTimings.time("sign_in", async () => {});
    journeyTimings.flush();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("flushes when the page is hidden", async () => {
    const { journeyTimings } = await fresh();
    await journeyTimings.time("dashboard", async () => {});
    window.dispatchEvent(new Event("pagehide"));
    expect(batches().flat().length).toBeGreaterThanOrEqual(1);
  });
});
