/**
 * Account deletion — removes the signed-in user's data from every canister.
 *
 * Order matters:
 *   1. Stop Stripe renewals first (the Worker authenticates the call with an
 *      agent session that the auth canister issues, so it must run while the
 *      profile still exists).
 *   2. Records that hang off a property (jobs, photos, bills, …), then the
 *      properties themselves, then the auth profile last.
 * Each canister's `deleteMyData()` is idempotent, so a failed run can simply be
 * retried; we stop at the first failure so the profile (and the retry path)
 * survives until everything else is gone.
 *
 * Kept on purpose: payment, fee, referral and audit records (billing, tax and
 * fraud records), and jobs on a home the caller doesn't own: one they sold,
 * helped manage or worked on as a contractor (SA-2).
 */
import { lazyActor } from "./lazyActor";
import { voiceAgentFetch } from "./voiceAgentHeaders";
import { idlFactory as jobIdl }         from "@homegentic/shared/declarations/job";
import { idlFactory as photoIdl }       from "@homegentic/shared/declarations/photo";
import { idlFactory as billsIdl }       from "@homegentic/shared/declarations/bills";
import { idlFactory as recurringIdl }   from "@homegentic/shared/declarations/recurring";
import { idlFactory as maintenanceIdl } from "@homegentic/shared/declarations/maintenance";
import { idlFactory as sensorIdl }      from "@homegentic/shared/declarations/sensor";
import { idlFactory as reportIdl }      from "@homegentic/shared/declarations/report";
import { idlFactory as quoteIdl }       from "@homegentic/shared/declarations/quote";
import { idlFactory as listingIdl }     from "@homegentic/shared/declarations/listing";
import { idlFactory as contractorIdl }  from "@homegentic/shared/declarations/contractor";
import { idlFactory as agentIdl }       from "@homegentic/shared/declarations/agent";
import { idlFactory as propertyIdl }    from "@homegentic/shared/declarations/property";
import { idlFactory as authIdl }        from "@homegentic/shared/declarations/auth";
import { idlFactory as marketIdl }     from "@homegentic/shared/declarations/market";
import { forgetNotificationAccount } from "./notificationPrefs";
import type { ActorMethod } from "@icp-sdk/core/agent";


const VOICE_AGENT_URL = (import.meta as any).env?.VITE_VOICE_AGENT_URL ?? "http://localhost:8787";

/**
 * The part of each canister's interface this flow calls. Every listed
 * declaration has `deleteMyData`; only photo has `getMyOffChainPhotoIds`.
 */
type DeleteMyData = {
  deleteMyData: ActorMethod<[], { ok: unknown } | { err: object }>;
  getMyOffChainPhotoIds: ActorMethod<[], string[]>;
};

/** Deletion order: dependents first, property next to last, auth last. */
const STEPS = [
  { label: "jobs",                 idl: jobIdl,         id: process.env.JOB_CANISTER_ID },
  { label: "photos",               idl: photoIdl,       id: process.env.PHOTO_CANISTER_ID },
  { label: "bills",                idl: billsIdl,       id: process.env.BILLS_CANISTER_ID },
  { label: "recurring services",   idl: recurringIdl,   id: process.env.RECURRING_CANISTER_ID },
  { label: "maintenance schedule", idl: maintenanceIdl, id: process.env.MAINTENANCE_CANISTER_ID },
  { label: "smart-home devices",   idl: sensorIdl,      id: process.env.SENSOR_CANISTER_ID },
  { label: "reports",              idl: reportIdl,      id: process.env.REPORT_CANISTER_ID },
  { label: "quote requests",       idl: quoteIdl,       id: process.env.QUOTE_CANISTER_ID },
  { label: "listings",             idl: listingIdl,     id: process.env.LISTING_CANISTER_ID },
  { label: "contractor profile",   idl: contractorIdl,  id: process.env.CONTRACTOR_CANISTER_ID },
  { label: "agent profile",        idl: agentIdl,       id: process.env.AGENT_CANISTER_ID },
  { label: "neighborhood score",   idl: marketIdl,      id: process.env.MARKET_CANISTER_ID },
  { label: "properties",           idl: propertyIdl,    id: process.env.PROPERTY_CANISTER_ID },
  { label: "profile",              idl: authIdl,        id: process.env.AUTH_CANISTER_ID },
].map((s) => ({ ...s, actor: lazyActor<DeleteMyData>(s.idl, s.id || "") }));

export type DeletionStep = (typeof STEPS)[number]["label"] | "subscription" | "notification settings";

function errText(err: any): string {
  const key = Object.keys(err ?? {})[0] ?? "error";
  const detail = err?.[key];
  return typeof detail === "string" ? detail : key;
}

export const accountDeletionService = {
  /**
   * Deletes the caller's account. Throws (naming the step) on the first
   * failure; nothing after it has run, so calling again resumes safely.
   */
  async deleteMyAccount(onStep?: (step: DeletionStep) => void): Promise<void> {
    if (process.env.PAYMENT_CANISTER_ID) {
      onStep?.("subscription");
      const resp = await voiceAgentFetch(`${VOICE_AGENT_URL}/api/stripe/cancel-subscription`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: "{}",
      });
      if (!resp.ok) {
        const data = await resp.json().catch(() => ({}));
        throw new Error(`Couldn't stop your subscription: ${data.error ?? resp.status}`);
      }
    }
    // The notification relay checks the session against the auth canister, so
    // it must run before the profile goes.
    onStep?.("notification settings");
    await forgetNotificationAccount();
    for (const step of STEPS) {
      if (!step.id) continue;                 // canister not deployed (mock/dev)
      onStep?.(step.label);
      const a = await step.actor();
      // L-1 (2026-10-28 audit): photo bytes kept off-chain go too. Read the ids
      // first; the Worker drops bytes only once their record is gone.
      const offChain: string[] = step.label === "photos" ? await a.getMyOffChainPhotoIds() : [];
      const result = await a.deleteMyData();
      if ("err" in result) throw new Error(`Couldn't delete your ${step.label}: ${errText(result.err)}`);
      for (const id of offChain) {
        const resp = await voiceAgentFetch(`${VOICE_AGENT_URL}/photos/${encodeURIComponent(id)}`, { method: "DELETE" });
        // A failed delete leaves bytes nobody can read (no record); the planned R2 orphan sweep removes them.
        if (!resp.ok && resp.status !== 404) console.warn(`[accountDeletion] photo ${id} bytes not deleted (${resp.status})`);
      }
    }
  },
};
