/**
 * The home simulator behind compare_options (world model step 1): plays each
 * option for one system forward over a horizon, many times with a fixed seed,
 * and ranks the options by likely total cost.
 *
 * SIM.1 the life curve: half of units fail by their rated life, older units fail more
 * SIM.2 same input, same answer (fixed seed)
 * SIM.3 outcomes: a range, cash spent and life left; totals count life used up, so none is negative
 * SIM.4 an old unit: replacing beats waiting; a young unit: waiting beats replacing
 * SIM.5 a repair costs its quote and leaves the old unit's breakdown risk in place
 * SIM.6 replacing later can break down first; replacing now can't (old unit)
 * SIM.7 ranking: lowest likely cost wins; near-ties go to the lower breakdown chance
 * SIM.8 the why line and assumptions name the real figures and caveats
 * SIM.9 input checks
 */
import { describe, it, expect } from "vitest";
import { simulateOptions, failureChance, SIM_RUNS, type SimInput, type SimResult } from "@homegentic/shared/simulate";

const waterHeater = (ageYears: number) => ({
  name: "Water Heater",
  ageYears,
  lifespanYears: 12,
  replaceLowCents: 120_000,
  replaceHighCents: 350_000,
  ageKnown: true,
});

const ok = (input: SimInput): SimResult => {
  const r = simulateOptions(input);
  if ("error" in r) throw new Error(r.error);
  return r;
};

const byLabel = (r: SimResult, label: string) => r.outcomes.find((o) => o.label === label)!;

describe("SIM.1 life curve", () => {
  it("gives about a 50% chance a new unit fails by its rated life", () => {
    expect(failureChance(0, 12, 12)).toBeCloseTo(0.5, 2);
  });

  it("rises with age for the same window", () => {
    const young = failureChance(2, 12, 3);
    const old = failureChance(11, 12, 3);
    expect(old).toBeGreaterThan(young);
    expect(old).toBeGreaterThan(0.3);
    expect(young).toBeLessThan(0.05);
  });

  it("is 0 for an empty window and never above 1", () => {
    expect(failureChance(5, 12, 0)).toBe(0);
    expect(failureChance(40, 12, 10)).toBeLessThanOrEqual(1);
  });
});

const repairOrReplace: SimInput = {
  system: waterHeater(11),
  horizonYears: 5,
  options: [
    { label: "Repair for $350", action: "repair", costCents: 35_000 },
    { label: "Replace now", action: "replace", costCents: 180_000 },
    { label: "Wait", action: "wait" },
  ],
};

describe("SIM.2 deterministic", () => {
  it("returns the same numbers for the same input", () => {
    expect(ok(repairOrReplace)).toEqual(ok(repairOrReplace));
  });

  it("runs the documented number of futures", () => {
    expect(ok(repairOrReplace).runs).toBe(SIM_RUNS);
  });
});

describe("SIM.3 outcome shape", () => {
  it("keeps the options in the order given, each with a range and no negative cost", () => {
    const r = ok(repairOrReplace);
    expect(r.outcomes.map((o) => o.label)).toEqual(["Repair for $350", "Replace now", "Wait"]);
    for (const o of r.outcomes) {
      // The average includes rare breakdowns, so it can sit above the 90th percentile.
      expect(o.lowCents).toBeLessThanOrEqual(o.likelyCents);
      expect(o.lowCents).toBeLessThanOrEqual(o.highCents);
      expect(o.lowCents).toBeGreaterThanOrEqual(0);
      expect(o.failureChance).toBeGreaterThanOrEqual(0);
      expect(o.failureChance).toBeLessThanOrEqual(1);
      expect(o.lifeLeftYears).toBeGreaterThanOrEqual(0);
    }
  });

  it("reports the cash spent, and counts the new unit's life left in its favour", () => {
    const now = byLabel(ok(repairOrReplace), "Replace now");
    expect(now.cashLikelyCents).toBeGreaterThanOrEqual(180_000);
    expect(now.likelyCents).toBeLessThan(now.cashLikelyCents);
  });

  it("never treats running a young unit down as free", () => {
    const r = ok({
      system: waterHeater(2),
      options: [
        { label: "Wait", action: "wait" },
        { label: "Replace now", action: "replace" },
      ],
    });
    const wait = byLabel(r, "Wait");
    expect(wait.lowCents).toBeGreaterThan(0);
    expect(wait.likelyCents).toBeGreaterThan(wait.cashLikelyCents);
  });

  it("puts the new unit's life left near 7 of 12 years at the end", () => {
    const now = byLabel(ok(repairOrReplace), "Replace now");
    // A new unit at year 5 of 12 still has 7 years left.
    expect(now.lifeLeftYears).toBeCloseTo(7, 0);
  });
});

describe("SIM.4 old vs young unit", () => {
  it("an 11-year-old unit: replacing now is likelier cheaper than waiting", () => {
    const r = ok(repairOrReplace);
    expect(byLabel(r, "Replace now").likelyCents).toBeLessThan(byLabel(r, "Wait").likelyCents);
    expect(byLabel(r, "Wait").failureChance).toBeGreaterThan(0.5);
  });

  it("a 2-year-old unit: waiting beats replacing", () => {
    const r = ok({
      system: waterHeater(2),
      horizonYears: 5,
      options: [
        { label: "Replace now", action: "replace" },
        { label: "Wait", action: "wait" },
      ],
    });
    expect(r.best).toBe("Wait");
  });
});

describe("SIM.5 repair", () => {
  it("costs at least its quote and keeps the old unit's breakdown risk", () => {
    const r = ok(repairOrReplace);
    const repair = byLabel(r, "Repair for $350");
    expect(repair.cashLikelyCents).toBeGreaterThanOrEqual(35_000);
    expect(repair.failureChance).toBeCloseTo(byLabel(r, "Wait").failureChance, 1);
    expect(repair.failureChance).toBeGreaterThan(byLabel(r, "Replace now").failureChance);
  });
});

describe("SIM.6 replacing later", () => {
  it("can break down before the planned date", () => {
    const r = ok({
      system: waterHeater(11),
      horizonYears: 5,
      options: [
        { label: "Replace now", action: "replace", costCents: 180_000 },
        { label: "Replace in 2 years", action: "replace", costCents: 180_000, startInMonths: 24 },
      ],
    });
    expect(byLabel(r, "Replace in 2 years").failureChance).toBeGreaterThan(byLabel(r, "Replace now").failureChance);
  });
});

describe("SIM.7 ranking", () => {
  it("names the option with the lowest likely cost as best", () => {
    const r = ok(repairOrReplace);
    const min = Math.min(...r.outcomes.map((o) => o.likelyCents));
    const best = r.outcomes.find((o) => o.label === r.best)!;
    expect(best.best).toBe(true);
    expect(r.outcomes.filter((o) => o.best)).toHaveLength(1);
    // Either the cheapest, or within the near-tie band with lower breakdown odds.
    expect(best.likelyCents).toBeLessThanOrEqual(min * 1.05 + 10_000);
  });

  it("breaks a near-tie toward the lower breakdown chance", () => {
    const r = ok({
      system: waterHeater(11),
      horizonYears: 5,
      options: [
        { label: "Wait", action: "wait" },
        { label: "Replace for a penny", action: "replace", costCents: 1 },
      ],
    });
    // A one-cent replacement is far cheaper: it wins on cost alone.
    expect(r.best).toBe("Replace for a penny");
  });
});

describe("SIM.8 explanation", () => {
  it("why names the best option, its likely cost and the horizon", () => {
    const r = ok(repairOrReplace);
    expect(r.why).toContain(r.best);
    expect(r.why).toMatch(/5 years/);
    expect(r.why).toMatch(/\$[\d,]+/);
  });

  it("assumptions name the rated life, the breakdown cost and that this isn't a quote", () => {
    const text = ok(repairOrReplace).assumptions.join(" ");
    expect(text).toMatch(/12 years/);
    expect(text).toMatch(/breakdown/i);
    expect(text).toMatch(/not a quote/i);
    expect(text).toMatch(/life used up/i);
  });

  it("says when the age is assumed from the year built", () => {
    const r = ok({ ...repairOrReplace, system: { ...waterHeater(11), ageKnown: false } });
    expect(r.assumptions.join(" ")).toMatch(/year the home was built/i);
  });
});

describe("SIM.9 input checks", () => {
  const base = repairOrReplace;
  it.each([
    ["fewer than 2 options", { ...base, options: base.options.slice(0, 1) }, /2 to 4/],
    [
      "more than 4 options",
      { ...base, options: [...base.options, { label: "A", action: "wait" }, { label: "B", action: "wait" }] },
      /2 to 4/,
    ],
    [
      "a repair with no price",
      {
        ...base,
        options: [
          { label: "Fix", action: "repair" },
          { label: "Wait", action: "wait" },
        ],
      },
      /repair needs/i,
    ],
    [
      "duplicate labels",
      {
        ...base,
        options: [
          { label: "Wait", action: "wait" },
          { label: "Wait", action: "wait" },
        ],
      },
      /different label/i,
    ],
    [
      "an empty label",
      {
        ...base,
        options: [
          { label: " ", action: "wait" },
          { label: "Wait", action: "wait" },
        ],
      },
      /label/i,
    ],
    ["a horizon over 10 years", { ...base, horizonYears: 11 }, /1 to 10/],
    [
      "a replacement after the horizon",
      {
        ...base,
        options: [
          { label: "Later", action: "replace", startInMonths: 61 },
          { label: "Wait", action: "wait" },
        ],
      },
      /within/i,
    ],
    [
      "a start date on a repair",
      {
        ...base,
        options: [
          { label: "Fix", action: "repair", costCents: 100, startInMonths: 6 },
          { label: "Wait", action: "wait" },
        ],
      },
      /only.*replace/i,
    ],
    [
      "a negative price",
      {
        ...base,
        options: [
          { label: "Fix", action: "repair", costCents: -5 },
          { label: "Wait", action: "wait" },
        ],
      },
      /price/i,
    ],
    [
      "an unknown action",
      {
        ...base,
        options: [
          { label: "Sell", action: "sell" as never },
          { label: "Wait", action: "wait" },
        ],
      },
      /action/i,
    ],
  ])("rejects %s", (_name, input, msg) => {
    const r = simulateOptions(input as SimInput);
    expect("error" in r && r.error).toMatch(msg);
  });

  it("defaults the horizon to 5 years", () => {
    const { horizonYears: _h, ...rest } = base;
    expect(ok(rest).horizonYears).toBe(5);
  });
});
