/**
 * Many homeowners using the app at once, through the same agent library and
 * canister calls the web app makes: sign in (register, read the profile), add
 * a home, open the dashboard (the composite-query reads), log a job and sign
 * it. Every user runs at the same time. Each call that hits a brief outage is
 * tried once more, as the web app's fastRead does, and counted.
 *
 * Reports, per flow: how many ran and finished, p50, p95 and max
 * milliseconds, and retries. canister-journeys.canister.test.ts runs it on
 * PocketIC (a smoke run in CI; LOAD_USERS for a bigger one in the Load Tests
 * workflow). PocketIC's timings are for comparing runs, not mainnet's.
 */
import { Actor, HttpAgent, type ActorSubclass } from "@icp-sdk/core/agent";
import { Ed25519KeyIdentity } from "@icp-sdk/core/identity";
import { isBriefOutage } from "../../../packages/shared/src/canisterError";
import { idlFactory as authIdl } from "../../../packages/shared/src/declarations/auth";
import { idlFactory as propertyIdl } from "../../../packages/shared/src/declarations/property";
import { idlFactory as jobIdl } from "../../../packages/shared/src/declarations/job";
import { idlFactory as billsIdl } from "../../../packages/shared/src/declarations/bills";
import { idlFactory as recurringIdl } from "../../../packages/shared/src/declarations/recurring";
import { idlFactory as maintenanceIdl } from "../../../packages/shared/src/declarations/maintenance";
import { idlFactory as sensorIdl } from "../../../packages/shared/src/declarations/sensor";
import { idlFactory as photoIdl } from "../../../packages/shared/src/declarations/photo";

export const JOURNEY_CANISTERS = [
  "auth",
  "property",
  "job",
  "bills",
  "recurring",
  "maintenance",
  "sensor",
  "photo",
] as const;
export type JourneyCanister = (typeof JOURNEY_CANISTERS)[number];
export const FLOWS = ["sign_in", "add_home", "dashboard", "log_job", "sign_job"] as const;
export type Flow = (typeof FLOWS)[number];

export interface FlowStats {
  runs: number;
  finished: number;
  p50: number;
  p95: number;
  max: number;
  retries: number;
}

const IDLS: Record<JourneyCanister, any> = {
  auth: authIdl,
  property: propertyIdl,
  job: jobIdl,
  bills: billsIdl,
  recurring: recurringIdl,
  maintenance: maintenanceIdl,
  sensor: sensorIdl,
  photo: photoIdl,
};

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  return sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)];
}

function unwrap<T>(r: any): T {
  if (r && typeof r === "object" && "err" in r) throw new Error(`canister error: ${Object.keys(r.err)[0]}`);
  return (r && typeof r === "object" && "ok" in r ? r.ok : r) as T;
}

export async function runJourneys(opts: {
  host: string;
  ids: Record<JourneyCanister, string>;
  users: number;
}): Promise<Record<Flow, FlowStats>> {
  const samples: Record<Flow, { ms: number; ok: boolean; retries: number }[]> = Object.fromEntries(
    FLOWS.map((f) => [f, []]),
  ) as any;

  async function user(n: number) {
    const identity = Ed25519KeyIdentity.generate();
    const agent = await HttpAgent.create({ host: opts.host, identity, shouldFetchRootKey: true });
    const a = Object.fromEntries(
      JOURNEY_CANISTERS.map((c) => [c, Actor.createActor(IDLS[c], { agent, canisterId: opts.ids[c] })]),
    ) as Record<JourneyCanister, ActorSubclass<any>>;

    let retries = 0;
    /** A read or a write, tried once more after a brief outage (reads and our own fresh records only). */
    const call = async <T>(fn: () => Promise<T>): Promise<T> => {
      try {
        return await fn();
      } catch (e) {
        if (!isBriefOutage(e)) throw e;
        retries++;
        return fn();
      }
    };
    const flow = async <T>(name: Flow, fn: () => Promise<T>): Promise<T> => {
      const start = performance.now();
      const before = retries;
      try {
        const out = await fn();
        samples[name].push({ ms: performance.now() - start, ok: true, retries: retries - before });
        return out;
      } catch (e) {
        samples[name].push({ ms: performance.now() - start, ok: false, retries: retries - before });
        throw e;
      }
    };

    await flow("sign_in", async () => {
      unwrap(await a.auth.register({ role: { Homeowner: null }, email: `load${n}@example.com`, phone: "555-0100" }));
      return unwrap(await call(() => a.auth.getProfile()));
    });
    const home = await flow(
      "add_home",
      async () =>
        unwrap<any>(
          await a.property.registerProperty({
            address: `${n} Load Test Lane`,
            city: "Orlando",
            state: "FL",
            zipCode: "32801",
            propertyType: { SingleFamily: null },
            yearBuilt: 2001n,
            squareFeet: 1500n,
            tier: { Free: null },
          }),
        ).id as string,
    );
    await flow("dashboard", async () => {
      const homes = [home];
      await Promise.all([
        call(() => a.property.getMyProperties()),
        call(() => a.job.getJobsForProperties(homes)),
        call(() => a.bills.getBillsForProperties(homes)),
        call(() => a.bills.getRecurringExpensesForProperties(homes)),
        call(() => a.recurring.getScheduleForProperties(homes)),
        call(() => a.maintenance.getScheduleForProperties(homes)),
        call(() => a.sensor.getPendingAlertsForProperties(homes)),
        call(() => a.photo.getPhotosForProperties(homes)),
      ]);
    });
    const job = await flow("log_job", async () =>
      unwrap<any>(
        await a.job.createJob(
          home,
          "Water heater",
          { Plumbing: null },
          "Replaced it.",
          [],
          120_000n,
          0n,
          [],
          [],
          true,
          [],
        ),
      ),
    );
    await flow("sign_job", async () => unwrap(await a.job.verifyJob(job.id)));
  }

  await Promise.allSettled(Array.from({ length: opts.users }, (_, i) => user(i)));

  return Object.fromEntries(
    FLOWS.map((f) => {
      const list = samples[f];
      const times = list
        .filter((s) => s.ok)
        .map((s) => s.ms)
        .sort((x, y) => x - y);
      return [
        f,
        {
          runs: list.length,
          finished: times.length,
          p50: Math.round(percentile(times, 50)),
          p95: Math.round(percentile(times, 95)),
          max: Math.round(times[times.length - 1] ?? 0),
          retries: list.reduce((t, s) => t + s.retries, 0),
        },
      ];
    }),
  ) as Record<Flow, FlowStats>;
}

/** A Markdown table of the stats, for the console and the Load Tests job summary. */
export function journeyReport(stats: Record<Flow, FlowStats>, users: number): string {
  const rows = FLOWS.map((f) => {
    const s = stats[f];
    return `| ${f} | ${s.finished}/${s.runs} | ${s.p50} | ${s.p95} | ${s.max} | ${s.retries} |`;
  });
  return [
    `### Canister journeys: ${users} users at once (PocketIC)`,
    "",
    "| Flow | Finished | p50 ms | p95 ms | max ms | Retries |",
    "|---|---|---|---|---|---|",
    ...rows,
  ].join("\n");
}
