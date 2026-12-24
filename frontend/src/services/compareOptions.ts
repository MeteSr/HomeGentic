/**
 * compare_options: the assistant's read-only tool for "repair, replace or
 * wait?" on one system of one home (world model step 1).
 *
 * It reads the system's age, rated life and typical costs from the same
 * forecast the app's pages use (predictMaintenance, with the owner's install
 * years and the home's jobs), runs the home simulator
 * (@homegentic/shared/simulate) on the options the assistant names, and adds
 * the score change for work done now from the real score formula. It runs in
 * the browser under the signed-in user's identity and changes nothing.
 *
 * Every figure the assistant may quote comes back here, and the same
 * comparison is shown on the "Your options" card, so the two can't disagree.
 */
import { propertyService } from "./property";
import { jobService } from "./job";
import { predictMaintenance } from "./maintenance";
import { systemAgesService, TRACKED_SYSTEMS } from "./systemAges";
import { scoreGainIfDone } from "./scoreService";
import { simulateOptions, type SimAction, type SimOption } from "@homegentic/shared/simulate";
import type { ToolCallResult } from "./agentTools";
import { formatDollars } from "@/utils/format";

const COMPARE_NOTE = "An estimate from the system's age and typical costs, not a quote and not financial advice.";

interface ComparedOption {
  label: string;
  action: SimAction;
  likelyDollars: number;
  lowDollars: number;
  highDollars: number;
  cashDollars: number;
  breakdownChancePct: number;
  lifeLeftYears: number;
  /** Points the score gains today if this is done now; 0 for waiting or later work. */
  scorePoints: number;
  best: boolean;
}

export interface OptionsComparison {
  propertyId: string;
  system: string;
  horizonYears: number;
  best: string;
  bestAction: SimAction;
  why: string;
  ageAssumed: boolean;
  options: ComparedOption[];
  assumptions: string[];
}

const fail = (error: string): ToolCallResult => ({ success: false, error });
const dollars = (cents: number) => Math.round(cents / 100);

function toOption(raw: unknown): SimOption {
  const o = (raw ?? {}) as Record<string, unknown>;
  const cost = o.cost_dollars === undefined || o.cost_dollars === null ? undefined : Number(o.cost_dollars);
  const start = o.start_in_months === undefined || o.start_in_months === null ? undefined : Number(o.start_in_months);
  return {
    label: String(o.label ?? "").slice(0, 60),
    action: String(o.action ?? "") as SimAction,
    ...(cost !== undefined ? { costCents: Number.isFinite(cost) ? Math.round(cost * 100) : NaN } : {}),
    ...(start !== undefined ? { startInMonths: start } : {}),
  };
}

export async function compareOptions(input: Record<string, unknown>): Promise<ToolCallResult> {
  const systemName = String(input.system_name ?? "");
  if (!(TRACKED_SYSTEMS as readonly string[]).includes(systemName))
    return fail(`Unknown system_name. Use one of: ${TRACKED_SYSTEMS.join(", ")}`);
  if (!Array.isArray(input.options)) return fail("Compare 2 to 4 options, as a list.");
  const propertyId = String(input.property_id ?? "");
  const property = (await propertyService.getMyProperties()).find((p) => String(p.id) === propertyId);
  if (!property) return fail("That home isn't one of the user's properties. Use an [ID: ...] from the property list.");

  let jobs;
  try {
    jobs = await jobService.getByProperty(propertyId);
  } catch {
    return fail("Couldn't read the home's jobs just now, so the options can't be compared. Try again shortly.");
  }
  const ages = systemAgesService.get(propertyId);
  const report = predictMaintenance(Number(property.yearBuilt), jobs, ages, property.state);
  const pred = report.systemPredictions.find((p) => p.systemName === systemName);
  if (!pred) return fail(`This home has no ${systemName} on record.`);

  const ageYears = Math.max(0, new Date().getFullYear() - pred.lastServiceYear);
  const ageKnown =
    ages[systemName as keyof typeof ages] !== undefined || jobs.some((j) => j.serviceType === systemName);
  const options = input.options.map(toOption);
  const sim = simulateOptions({
    system: {
      name: systemName,
      ageYears,
      lifespanYears: ageYears + pred.yearsRemaining,
      replaceLowCents: pred.estimatedCostLowCents,
      replaceHighCents: pred.estimatedCostHighCents,
      ageKnown,
    },
    options,
    horizonYears: input.horizon_years === undefined ? undefined : Number(input.horizon_years),
  });
  if ("error" in sim) return fail(sim.error);

  const typicalCents = (pred.estimatedCostLowCents + pred.estimatedCostHighCents) / 2;
  const compared: ComparedOption[] = sim.outcomes.map((o, i) => {
    const opt = options[i];
    const now = o.action !== "wait" && !opt.startInMonths;
    const amount = opt.costCents ?? (o.action === "replace" ? typicalCents : 0);
    return {
      label: o.label,
      action: o.action,
      likelyDollars: dollars(o.likelyCents),
      lowDollars: dollars(o.lowCents),
      highDollars: dollars(o.highCents),
      cashDollars: dollars(o.cashLikelyCents),
      breakdownChancePct: Math.round(o.failureChance * 100),
      lifeLeftYears: o.lifeLeftYears,
      scorePoints: now ? Math.max(0, scoreGainIfDone(jobs, property, systemName, Math.round(amount))) : 0,
      best: o.best,
    };
  });

  const comparison: OptionsComparison = {
    propertyId,
    system: systemName,
    horizonYears: sim.horizonYears,
    best: sim.best,
    bestAction: sim.outcomes.find((o) => o.best)!.action,
    why: sim.why,
    ageAssumed: !ageKnown,
    options: compared,
    assumptions: sim.assumptions,
  };
  const lines = compared.map(
    (o) =>
      `${o.label}: likely ${formatDollars(o.likelyDollars)} (8 in 10 futures ${formatDollars(o.lowDollars)}–${formatDollars(o.highDollars)}), ${o.breakdownChancePct}% chance of a breakdown` +
      (o.scorePoints > 0 ? `, +${o.scorePoints} score points` : ""),
  );
  return {
    success: true,
    data: {
      summary: `${sim.why} ${lines.join("; ")}.`,
      comparison,
      note: `${COMPARE_NOTE} The user sees this comparison on a card; quote only these figures.`,
    },
  };
}
