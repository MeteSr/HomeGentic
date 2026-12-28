/**
 * fastRead: a home's reads go through a composite query (no consensus round),
 * fall back to the update call when the query is rejected, and try once more
 * when the failure is a brief outage (a canister stopped for an upgrade, a
 * dropped connection). Writes never go through it.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { fastRead } from "@/services/fastRead";
import { journeyCounters } from "@/services/journeyTimings";
import { canisterError } from "@/services/candid";
import { isBriefOutage } from "@homegentic/shared/canisterError";

beforeEach(() => {
  journeyCounters.reset();
});

const noWait = { waitMs: 0 };

describe("fastRead", () => {
  it("answers from the fast query and never calls the update", async () => {
    const slow = vi.fn(async () => ["slow"]);
    expect(await fastRead(async () => ["fast"], slow, noWait)).toEqual(["fast"]);
    expect(slow).not.toHaveBeenCalled();
    expect(journeyCounters.snapshot()).toEqual({ retries: 0, fallbacks: 0 });
  });

  it("falls back to the update call when the query is rejected, and counts it", async () => {
    const out = await fastRead(
      async () => {
        throw new Error("composite query rejected");
      },
      async () => ["slow"],
      noWait,
    );
    expect(out).toEqual(["slow"]);
    expect(journeyCounters.snapshot().fallbacks).toBe(1);
  });

  it("tries once more after a brief outage", async () => {
    let calls = 0;
    const slow = async () => {
      calls++;
      if (calls === 1) throw canisterError({ Unavailable: "property is not answering" });
      return ["slow"];
    };
    const out = await fastRead(
      async () => {
        throw new Error("rejected");
      },
      slow,
      noWait,
    );
    expect(out).toEqual(["slow"]);
    expect(calls).toBe(2);
    expect(journeyCounters.snapshot().retries).toBe(1);
  });

  it("tries only once more", async () => {
    const slow = vi.fn(async () => {
      throw canisterError({ Unavailable: "down" });
    });
    await expect(
      fastRead(
        async () => {
          throw new Error("rejected");
        },
        slow,
        noWait,
      ),
    ).rejects.toThrow();
    expect(slow).toHaveBeenCalledTimes(2);
  });

  it("doesn't retry what can't succeed by trying again", async () => {
    const slow = vi.fn(async () => {
      throw canisterError({ NotAuthorized: null });
    });
    await expect(
      fastRead(
        async () => {
          throw new Error("rejected");
        },
        slow,
        noWait,
      ),
    ).rejects.toThrow();
    expect(slow).toHaveBeenCalledTimes(1);
    expect(journeyCounters.snapshot().retries).toBe(0);
  });
});

describe("a dropped connection", () => {
  it("gets one more try", async () => {
    let calls = 0;
    const out = await fastRead(
      async () => {
        throw new Error("rejected");
      },
      async () => {
        if (++calls === 1) throw new TypeError("Failed to fetch");
        return 7;
      },
      noWait,
    );
    expect(out).toBe(7);
    expect(calls).toBe(2);
  });
});

describe("isBriefOutage", () => {
  it("is true for an unavailable callee, a stopped canister, an overloaded replica and a dropped connection", () => {
    expect(isBriefOutage(canisterError({ Unavailable: "x" }))).toBe(true);
    expect(isBriefOutage(new Error("Reject code: 5 ... IC0508: Canister abc is stopped"))).toBe(true);
    expect(isBriefOutage(new Error("IC0515: canister queue is full"))).toBe(true);
    expect(isBriefOutage(new Error("Server returned an error: Code: 503 (Service Unavailable)"))).toBe(true);
    expect(isBriefOutage(new TypeError("Failed to fetch"))).toBe(true);
  });

  it("is false for errors a retry a second later can't fix", () => {
    expect(isBriefOutage(canisterError({ NotAuthorized: null }))).toBe(false);
    expect(isBriefOutage(canisterError({ InvalidInput: "bad" }))).toBe(false);
    // A per-minute limit or a pause doesn't clear in a second.
    expect(isBriefOutage(canisterError({ RateLimited: null }))).toBe(false);
    expect(isBriefOutage(canisterError({ Paused: null }))).toBe(false);
    expect(isBriefOutage(new Error("IC0503: Canister trapped explicitly"))).toBe(false);
  });
});
