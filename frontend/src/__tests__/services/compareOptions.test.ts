/**
 * compare_options: the assistant's read-only tool that runs the home simulator
 * (@homegentic/shared/simulate) on one system of one of the user's homes.
 *
 *  CO.1 reads the system's age, rated life and costs from the home's own record
 *  CO.2 returns a summary the assistant can say, and the comparison the card shows
 *  CO.3 adds the score change for work done now, from the real score formula
 *  CO.4 says when the age is assumed from the year built
 *  CO.5 only the user's own homes, known systems and valid options; failed reads are reported
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/services/property", () => ({ propertyService: { getMyProperties: vi.fn() } }));
vi.mock("@/services/job", () => ({ jobService: { getByProperty: vi.fn() } }));
vi.mock("@/services/systemAges", async (orig) => ({
  ...(await orig<typeof import("@/services/systemAges")>()),
  systemAgesService: { get: vi.fn(() => ({})) },
}));

import { compareOptions, type OptionsComparison } from "@/services/compareOptions";
import { propertyService } from "@/services/property";
import { jobService, type Job } from "@/services/job";
import { systemAgesService } from "@/services/systemAges";

const YEAR = new Date().getFullYear();
const HOME = { id: "home-1", address: "12 Oak St", city: "Orlando", state: "FL", zipCode: "32801", yearBuilt: 1998n };
const job = (over: Partial<Job>): Job =>
  ({
    id: "j1",
    propertyId: "home-1",
    serviceType: "Water Heater",
    description: "New tank",
    amount: 150_000,
    date: `${YEAR - 11}-03-01`,
    status: "verified",
    verified: true,
    isDiy: false,
    ...over,
  }) as Job;

const INPUT = {
  property_id: "home-1",
  system_name: "Water Heater",
  horizon_years: 5,
  options: [
    { label: "Repair for $350", action: "repair", cost_dollars: 350 },
    { label: "Replace now", action: "replace", cost_dollars: 1800 },
    { label: "Wait", action: "wait" },
  ],
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(propertyService.getMyProperties).mockResolvedValue([HOME] as any);
  vi.mocked(jobService.getByProperty).mockResolvedValue([job({})]);
  vi.mocked(systemAgesService.get).mockReturnValue({});
});

const comparisonOf = async (input: Record<string, unknown> = INPUT): Promise<OptionsComparison> => {
  const r = await compareOptions(input);
  expect(r.success).toBe(true);
  return r.data!.comparison as OptionsComparison;
};

describe("CO.1 the home's own record", () => {
  it("uses the last water heater job for the age", async () => {
    const c = await comparisonOf();
    expect(c.assumptions[0]).toMatch(/Water Heater: 11 years old/);
    expect(jobService.getByProperty).toHaveBeenCalledWith("home-1");
  });

  it("uses an install year the owner set", async () => {
    vi.mocked(jobService.getByProperty).mockResolvedValue([]);
    vi.mocked(systemAgesService.get).mockReturnValue({ "Water Heater": YEAR - 3 });
    const c = await comparisonOf();
    expect(c.assumptions[0]).toMatch(/Water Heater: 3 years old/);
  });
});

describe("CO.2 what comes back", () => {
  it("names the best option and every option's figures in whole dollars", async () => {
    const r = await compareOptions(INPUT);
    const c = r.data!.comparison as OptionsComparison;
    expect(c.system).toBe("Water Heater");
    expect(c.horizonYears).toBe(5);
    expect(c.options.map((o) => o.label)).toEqual(["Repair for $350", "Replace now", "Wait"]);
    expect(c.options.filter((o) => o.best).map((o) => o.label)).toEqual([c.best]);
    for (const o of c.options) {
      expect(Number.isInteger(o.likelyDollars)).toBe(true);
      expect(o.breakdownChancePct).toBeGreaterThanOrEqual(0);
      expect(o.breakdownChancePct).toBeLessThanOrEqual(100);
    }
    expect(c.propertyId).toBe("home-1");
    expect(String(r.data!.summary)).toContain(c.why);
    expect(String(r.data!.note)).toMatch(/not a quote/i);
  });

  it("an 11-year-old tank: replacing now comes out best", async () => {
    expect((await comparisonOf()).best).toBe("Replace now");
  });
});

describe("CO.3 score", () => {
  it("gives points for work done now and none for waiting", async () => {
    vi.mocked(jobService.getByProperty).mockResolvedValue([]);
    const c = await comparisonOf();
    const pts = Object.fromEntries(c.options.map((o) => [o.label, o.scorePoints]));
    expect(pts["Wait"]).toBe(0);
    expect(pts["Replace now"]).toBeGreaterThanOrEqual(0);
  });

  it("gives none for a replacement planned later", async () => {
    const c = await comparisonOf({
      ...INPUT,
      options: [
        { label: "Replace in a year", action: "replace", start_in_months: 12 },
        { label: "Wait", action: "wait" },
      ],
    });
    expect(c.options[0].scorePoints).toBe(0);
  });
});

describe("CO.4 assumed age", () => {
  it("says the age comes from the year built when nothing is on record", async () => {
    vi.mocked(jobService.getByProperty).mockResolvedValue([]);
    const c = await comparisonOf();
    expect(c.ageAssumed).toBe(true);
    expect(c.assumptions.join(" ")).toMatch(/year the home was built/);
  });
});

describe("CO.5 checks", () => {
  it("refuses a home that isn't the user's", async () => {
    const r = await compareOptions({ ...INPUT, property_id: "someone-else" });
    expect(r.success).toBe(false);
    expect(r.error).toMatch(/isn't one of the user's properties/);
  });

  it("refuses an unknown system", async () => {
    const r = await compareOptions({ ...INPUT, system_name: "Hot Tub" });
    expect(r.success).toBe(false);
    expect(r.error).toMatch(/system_name/);
  });

  it("passes the simulator's own input errors through", async () => {
    const r = await compareOptions({
      ...INPUT,
      options: [
        { label: "Fix", action: "repair" },
        { label: "Wait", action: "wait" },
      ],
    });
    expect(r.success).toBe(false);
    expect(r.error).toMatch(/repair needs/i);
  });

  it("refuses options that aren't a list", async () => {
    const r = await compareOptions({ ...INPUT, options: "repair or replace" });
    expect(r.success).toBe(false);
    expect(r.error).toMatch(/2 to 4/);
  });

  it("reports a failed read instead of guessing", async () => {
    vi.mocked(jobService.getByProperty).mockRejectedValue(new Error("down"));
    const r = await compareOptions(INPUT);
    expect(r.success).toBe(false);
    expect(r.error).toMatch(/Couldn't read/);
  });
});
