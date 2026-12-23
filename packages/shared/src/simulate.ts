/**
 * The home simulator (world model step 1): plays a few options for one home
 * system forward over a horizon and ranks them by likely total cost, so the
 * assistant can compare "repair, replace or wait" from the home's own record
 * instead of guessing.
 *
 * Each option is run SIM_RUNS times with a fixed seed, so the same question
 * gets the same answer and tests can pin the numbers. In every run the unit
 * may break down: the chance rises with age on a Weibull curve (shape 3)
 * scaled so that half of units fail by their rated life. A breakdown means an
 * emergency replacement (typical price plus a rush premium) and, for systems
 * that leak, some damage. An option's total is the cash it spends plus the
 * system life it uses up (life left now minus life left at the end, valued at
 * the replacement price), so an option that leaves a newer unit isn't
 * penalised for outlasting the window and one that runs the old unit down
 * isn't treated as free.
 *
 * Pure and dependency-free: the web app runs it today; the phone, the voice
 * Worker and the MCP server can run the same code later. It is an estimate
 * from system ages and typical costs, not a quote and not financial advice.
 */

import { formatCents } from "./format";

export const SIM_ACTIONS = ["repair", "replace", "wait"] as const;
export type SimAction = (typeof SIM_ACTIONS)[number];

export const SIM_RUNS = 500;
export const SIM_DEFAULT_HORIZON = 5;
const SEED = 20261223;
const SHAPE = 3;
/** An emergency replacement costs this much more than a planned one (low..high). */
const RUSH_PREMIUM = [0.15, 0.35] as const;
/** Two likely costs this close (5%, or $100) count as a tie, broken on breakdown chance. */
const TIE_SHARE = 0.05;
const TIE_CENTS = 10_000;
const MAX_PRICE_CENTS = 100_000_000; // $1,000,000

/** Typical damage when a system fails and leaks (low..high cents); others cause none. */
const BREAKDOWN_DAMAGE_CENTS: Record<string, readonly [number, number]> = {
  "Water Heater": [50_000, 300_000],
  Roofing: [100_000, 800_000],
  Plumbing: [50_000, 500_000],
};

export interface SimSystem {
  name: string;
  ageYears: number;
  /** Rated life for this home (climate and material already applied). */
  lifespanYears: number;
  replaceLowCents: number;
  replaceHighCents: number;
  /** false when the install year is assumed from the year the home was built. */
  ageKnown: boolean;
}

export interface SimOption {
  label: string;
  action: SimAction;
  /** The quoted price; a repair needs one, a replacement falls back to the typical range. */
  costCents?: number;
  /** Replace only: months from now (0 = now). */
  startInMonths?: number;
}

export interface SimInput {
  system: SimSystem;
  options: SimOption[];
  horizonYears?: number;
}

export interface SimOutcome {
  label: string;
  action: SimAction;
  /** Average total over the runs: cash spent plus system life used up. */
  likelyCents: number;
  /** 10th and 90th percentile of the same total. */
  lowCents: number;
  highCents: number;
  /** Average cash spent inside the horizon. */
  cashLikelyCents: number;
  /** Share of runs with at least one breakdown. */
  failureChance: number;
  /** Average rated life left in the installed unit at the end. */
  lifeLeftYears: number;
  best: boolean;
}

export interface SimResult {
  system: string;
  horizonYears: number;
  runs: number;
  outcomes: SimOutcome[];
  /** The best option's label. */
  best: string;
  why: string;
  assumptions: string[];
}

/** Weibull scale that puts the median life at the rated life. */
function scale(lifespanYears: number): number {
  return lifespanYears / Math.pow(Math.LN2, 1 / SHAPE);
}

/** Chance a unit aged `age` breaks down within the next `years`. */
export function failureChance(age: number, lifespanYears: number, years: number): number {
  if (years <= 0) return 0;
  const l = scale(lifespanYears);
  const h = (t: number) => Math.pow(t / l, SHAPE);
  return Math.min(1, 1 - Math.exp(h(age) - h(age + years)));
}

/** Years until a unit aged `age` breaks down, drawn from the curve with u in (0,1). */
function drawFailureIn(age: number, lifespanYears: number, u: number): number {
  const l = scale(lifespanYears);
  return l * Math.pow(Math.pow(age / l, SHAPE) - Math.log(u), 1 / SHAPE) - age;
}

/** mulberry32: small, fast, seeded. */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    const r = ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    return r === 0 ? Number.EPSILON : r;
  };
}

const between = (r: () => number, lo: number, hi: number) => lo + (hi - lo) * r();

const dollars = formatCents;

function check(input: SimInput): string | null {
  const h = input.horizonYears ?? SIM_DEFAULT_HORIZON;
  if (!Number.isInteger(h) || h < 1 || h > 10) return "The horizon must be a whole number of years, 1 to 10.";
  const { options, system } = input;
  if (!Array.isArray(options) || options.length < 2 || options.length > 4) return "Compare 2 to 4 options.";
  if (!(system.lifespanYears > 0) || system.ageYears < 0) return "The system's age and rated life are missing.";
  const seen = new Set<string>();
  for (const o of options) {
    const label = typeof o.label === "string" ? o.label.trim() : "";
    if (!label) return "Each option needs a short label.";
    if (seen.has(label.toLowerCase())) return "Give each option a different label.";
    seen.add(label.toLowerCase());
    if (!SIM_ACTIONS.includes(o.action))
      return `Unknown action "${String(o.action)}". Use one of: ${SIM_ACTIONS.join(", ")}.`;
    if (
      o.costCents !== undefined &&
      !(Number.isFinite(o.costCents) && o.costCents >= 0 && o.costCents <= MAX_PRICE_CENTS)
    )
      return `The price for "${label}" isn't a valid amount.`;
    if (o.action === "repair" && !(o.costCents && o.costCents > 0))
      return `A repair needs its quoted price ("${label}").`;
    if (o.startInMonths !== undefined) {
      if (o.action !== "replace") return `A start date works only for replace ("${label}").`;
      if (!Number.isInteger(o.startInMonths) || o.startInMonths < 0 || o.startInMonths >= h * 12)
        return `"${label}" must start within the ${h}-year horizon.`;
    }
  }
  return null;
}

interface Run {
  total: number;
  cash: number;
  failed: boolean;
  lifeLeft: number;
}

function runOnce(sys: SimSystem, o: SimOption, horizon: number, lifePrice: number, r: () => number): Run {
  const L = sys.lifespanYears;
  const [dmgLo, dmgHi] = BREAKDOWN_DAMAGE_CENTS[sys.name] ?? [0, 0];
  const emergency = () =>
    between(r, sys.replaceLowCents, sys.replaceHighCents) * (1 + between(r, RUSH_PREMIUM[0], RUSH_PREMIUM[1])) +
    between(r, dmgLo, dmgHi);

  let cash = 0;
  let failed = false;
  let t = 0;
  let age = sys.ageYears;
  // A planned replacement still to happen, in years from now.
  let plannedAt = o.action === "replace" ? (o.startInMonths ?? 0) / 12 : Infinity;
  if (o.action === "repair") cash += o.costCents!;

  while (t < horizon) {
    if (plannedAt <= t) {
      cash += o.costCents ?? between(r, sys.replaceLowCents, sys.replaceHighCents);
      age = 0;
      plannedAt = Infinity;
    }
    const failIn = drawFailureIn(age, L, r());
    const until = Math.min(horizon, plannedAt);
    if (t + failIn < until) {
      failed = true;
      cash += emergency();
      t += failIn;
      age = 0;
      plannedAt = Infinity; // the breakdown replaced it already
      continue;
    }
    age += until - t;
    t = until;
  }
  const lifeLeft = Math.max(0, L - age);
  const lifeLeftNow = Math.max(0, L - sys.ageYears);
  return { total: cash + lifePrice * ((lifeLeftNow - lifeLeft) / L), cash, failed, lifeLeft };
}

const pct = (sorted: number[], p: number) => sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))];

export function simulateOptions(input: SimInput): SimResult | { error: string } {
  const problem = check(input);
  if (problem) return { error: problem };
  const horizon = input.horizonYears ?? SIM_DEFAULT_HORIZON;
  const sys = input.system;
  const typical = (sys.replaceLowCents + sys.replaceHighCents) / 2;
  // A full life is worth what a replacement actually costs here: a quote if one was given.
  const quoted = input.options.find((o) => o.action === "replace" && o.costCents)?.costCents;
  const lifePrice = quoted ?? typical;

  const outcomes: SimOutcome[] = input.options.map((o) => {
    // The same random draws for every option, so differences come from the options, not the dice.
    const r = rng(SEED);
    const runs: Run[] = [];
    for (let n = 0; n < SIM_RUNS; n++) runs.push(runOnce(sys, o, horizon, lifePrice, r));
    const totals = runs.map((x) => x.total).sort((a, b) => a - b);
    const mean = (f: (x: Run) => number) => runs.reduce((s, x) => s + f(x), 0) / runs.length;
    return {
      label: o.label.trim(),
      action: o.action,
      likelyCents: Math.round(mean((x) => x.total)),
      lowCents: Math.round(pct(totals, 0.1)),
      highCents: Math.round(pct(totals, 0.9)),
      cashLikelyCents: Math.round(mean((x) => x.cash)),
      failureChance: Math.round(mean((x) => (x.failed ? 1 : 0)) * 100) / 100,
      lifeLeftYears: Math.round(mean((x) => x.lifeLeft) * 10) / 10,
      best: false,
    };
  });

  const cheapest = Math.min(...outcomes.map((o) => o.likelyCents));
  const band = Math.max(Math.abs(cheapest) * TIE_SHARE, TIE_CENTS);
  const best = outcomes
    .filter((o) => o.likelyCents <= cheapest + band)
    .sort((a, b) => a.failureChance - b.failureChance || a.likelyCents - b.likelyCents)[0];
  best.best = true;

  const next = outcomes.filter((o) => o !== best).sort((a, b) => a.likelyCents - b.likelyCents)[0];
  const years = `${horizon} year${horizon === 1 ? "" : "s"}`;
  const odds = `${Math.round(best.failureChance * 100)}% chance of a breakdown`;
  const why =
    best.likelyCents === cheapest
      ? `${best.label} has the lowest likely cost over ${years}: ${dollars(best.likelyCents)}, against ${dollars(next.likelyCents)} for ${next.label}, with a ${odds}.`
      : `${best.label} costs about the same as the cheapest option over ${years} (${dollars(best.likelyCents)} against ${dollars(cheapest)}) and has a lower ${odds}.`;

  const [dmgLo, dmgHi] = BREAKDOWN_DAMAGE_CENTS[sys.name] ?? [0, 0];
  const assumptions = [
    sys.ageKnown
      ? `${sys.name}: ${Math.round(sys.ageYears)} years old, rated for about ${Math.round(sys.lifespanYears)} years here.`
      : `${sys.name}: about ${Math.round(sys.ageYears)} years old, assumed from the year the home was built (set the install year for a better estimate), rated for about ${Math.round(sys.lifespanYears)} years here.`,
    "Breakdown odds rise with age: about half of units like this fail by their rated life.",
    `A breakdown means an emergency replacement at the typical ${dollars(sys.replaceLowCents)}–${dollars(sys.replaceHighCents)} plus 15–35% for the rush` +
      (dmgHi > 0 ? `, and ${dollars(dmgLo)}–${dollars(dmgHi)} of water damage.` : "."),
    `Each total is the cash spent plus the system life used up, valued at ${dollars(lifePrice)} for a full life, so an option that leaves you a newer unit with more life left isn't penalised for outlasting the ${years}.`,
    `Likely cost is the average of ${SIM_RUNS} simulated futures, rare breakdowns included; 8 in 10 of them fall in the range shown.`,
    "An estimate from your system's age and typical costs, not a quote and not financial advice.",
  ];

  return { system: sys.name, horizonYears: horizon, runs: SIM_RUNS, outcomes, best: best.label, why, assumptions };
}
