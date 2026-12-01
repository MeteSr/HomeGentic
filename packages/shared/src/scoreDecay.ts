/**
 * Score decay — what the web dashboard and the mobile app subtract from the
 * shared score (./score.ts) as a home's record goes stale. One copy, so the
 * same home shows the same number on every screen.
 *
 *   • System age: a system past 80 % of its rated life loses 1 point per 8 %
 *     more, at most 5. Only systems whose install year the owner gave count.
 *   • Lapsed warranty: 2 points per job whose warranty has run out.
 *   • Inactivity: 1 point per whole month past 6 months without a verified
 *     job, at most 6.
 *   • Overdue maintenance: 1 point per overdue task, at most 5.
 *
 * Decay never takes a score below zero: when it would, the score shows the
 * floor (30) instead. Dependency-free: plain numbers in, plain numbers out.
 */
import { SYSTEM_LIFESPANS } from "./score";

export const SCORE_DECAY_FLOOR = 30;
export const INACTIVITY_GRACE_MONTHS = 6;
export const INACTIVITY_MAX_DECAY = 6;
export const MAINTENANCE_GAP_MAX_DECAY = 5;
export const WARRANTY_LAPSE_PTS = 2;
export const SYSTEM_AGE_MAX_DECAY = 5;

export const DAY_MS = 24 * 60 * 60 * 1000;
export const MONTH_MS = 30 * DAY_MS;

/**
 * Rated life in years per system. The systems the score formula rates use its
 * lifespans; the rest use the maintenance canister's.
 */
export const DECAY_LIFESPAN_YEARS: Readonly<Record<string, number>> = {
  ...Object.fromEntries(SYSTEM_LIFESPANS.map((s) => [s.system, s.lifespanYears])),
  "Water Heater": 12,
  Insulation: 30,
  "Solar Panels": 25,
};

/** Points lost by one system of the given age (0 up to 80 % of its life). */
export function systemAgeDecayPts(ageYears: number, lifespanYears: number): number {
  if (lifespanYears <= 0 || ageYears < 0) return 0;
  const pct = ageYears / lifespanYears;
  if (pct <= 0.8) return 0;
  return Math.min(Math.ceil((pct - 0.8) * 12.5), SYSTEM_AGE_MAX_DECAY);
}

export interface SystemAgeDecay {
  system: string;
  ageYears: number;
  lifespanYears: number;
  pts: number; // points lost, positive
}

/** Every system with a known install year and a rated life that has started to decay. */
export function systemAgeDecays(
  installYears: Readonly<Record<string, number | undefined>>,
  currentYear: number,
): SystemAgeDecay[] {
  const out: SystemAgeDecay[] = [];
  for (const [system, installYear] of Object.entries(installYears)) {
    const lifespanYears = DECAY_LIFESPAN_YEARS[system];
    if (!lifespanYears || installYear == null) continue;
    const ageYears = currentYear - installYear;
    const pts = systemAgeDecayPts(ageYears, lifespanYears);
    if (pts > 0) out.push({ system, ageYears, lifespanYears, pts });
  }
  return out;
}

/** When a warranty that started at `startMs` runs out (30-day months). */
export function warrantyExpiryMs(startMs: number, warrantyMonths: number): number {
  return startMs + warrantyMonths * MONTH_MS;
}

/** Points lost to inactivity, given when the last verified job was done (null: none yet). */
export function inactivityDecayPts(lastVerifiedMs: number | null, now: number): number {
  if (lastVerifiedMs == null) return 0;
  const monthsAgo = (now - lastVerifiedMs) / MONTH_MS;
  if (monthsAgo <= INACTIVITY_GRACE_MONTHS) return 0;
  return Math.min(Math.floor(monthsAgo - INACTIVITY_GRACE_MONTHS), INACTIVITY_MAX_DECAY);
}

/** Points lost to overdue maintenance tasks. */
export function maintenanceGapDecayPts(overdueTasks: number): number {
  return Math.min(Math.max(overdueTasks, 0), MAINTENANCE_GAP_MAX_DECAY);
}

/** The score after decay: the floor applies only when decay would take it to zero or below. */
export function applyDecay(rawScore: number, decayPts: number): number {
  if (decayPts === 0) return rawScore;
  return decayPts >= rawScore ? SCORE_DECAY_FLOOR : rawScore - decayPts;
}
