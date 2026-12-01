/**
 * The shared decay rules (packages/shared/src/scoreDecay.ts). The web
 * dashboard and the mobile app both subtract these from the shared score, so
 * the same home shows the same number everywhere.
 */
import { describe, it, expect } from "vitest";
import { SYSTEM_LIFESPANS } from "@homegentic/shared/score";
import {
  DECAY_LIFESPAN_YEARS,
  SCORE_DECAY_FLOOR,
  INACTIVITY_MAX_DECAY,
  MAINTENANCE_GAP_MAX_DECAY,
  MONTH_MS,
  systemAgeDecayPts,
  systemAgeDecays,
  inactivityDecayPts,
  maintenanceGapDecayPts,
  applyDecay,
} from "@homegentic/shared/scoreDecay";

describe("decay lifespans", () => {
  it("use the score formula's lifespans for every system the formula rates", () => {
    for (const { system, lifespanYears } of SYSTEM_LIFESPANS) {
      expect(DECAY_LIFESPAN_YEARS[system]).toBe(lifespanYears);
    }
  });

  it("rate the systems the formula leaves out the way the maintenance canister does", () => {
    expect(DECAY_LIFESPAN_YEARS["Water Heater"]).toBe(12);
    expect(DECAY_LIFESPAN_YEARS["Insulation"]).toBe(30);
    expect(DECAY_LIFESPAN_YEARS["Solar Panels"]).toBe(25);
  });
});

describe("systemAgeDecayPts", () => {
  it("is 0 up to 80% of the rated life, then 1 point per 8%, at most 5", () => {
    expect(systemAgeDecayPts(14, 18)).toBe(0); // 78%
    expect(systemAgeDecayPts(17, 18)).toBe(2); // 94%
    expect(systemAgeDecayPts(18, 18)).toBe(3); // 100%
    expect(systemAgeDecayPts(40, 18)).toBe(5); // capped
    expect(systemAgeDecayPts(5, 0)).toBe(0);
    expect(systemAgeDecayPts(-1, 18)).toBe(0);
  });
});

describe("systemAgeDecays", () => {
  it("lists only systems with a rated life that have started to decay", () => {
    expect(systemAgeDecays({ HVAC: 2008, Plumbing: 2000, "Water Heater": 2010, Hottub: 1950 }, 2025)).toEqual([
      { system: "HVAC", ageYears: 17, lifespanYears: 18, pts: 2 },
      { system: "Water Heater", ageYears: 15, lifespanYears: 12, pts: 5 },
    ]);
  });

  it("is empty when no years are known", () => {
    expect(systemAgeDecays({}, 2025)).toEqual([]);
  });
});

describe("inactivityDecayPts", () => {
  const now = Date.UTC(2026, 0, 1);
  it("is 0 with no verified job, or within the 6-month grace", () => {
    expect(inactivityDecayPts(null, now)).toBe(0);
    expect(inactivityDecayPts(now - 5 * MONTH_MS, now)).toBe(0);
  });
  it("is 1 point per whole month after the grace, capped", () => {
    expect(inactivityDecayPts(now - 8.5 * MONTH_MS, now)).toBe(2);
    expect(inactivityDecayPts(now - 40 * MONTH_MS, now)).toBe(INACTIVITY_MAX_DECAY);
  });
});

describe("maintenanceGapDecayPts", () => {
  it("is 1 point per overdue task, capped, never negative", () => {
    expect(maintenanceGapDecayPts(-3)).toBe(0);
    expect(maintenanceGapDecayPts(2)).toBe(2);
    expect(maintenanceGapDecayPts(50)).toBe(MAINTENANCE_GAP_MAX_DECAY);
  });
});

describe("applyDecay", () => {
  it("subtracts decay, flooring only when decay would wipe out the score", () => {
    expect(applyDecay(60, 0)).toBe(60);
    expect(applyDecay(60, 7)).toBe(53);
    expect(applyDecay(10, 0)).toBe(10);
    expect(applyDecay(10, 12)).toBe(SCORE_DECAY_FLOOR);
  });
});
