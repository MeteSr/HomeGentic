/**
 * The changes the phone's assistant can make (ease-of-use step 5), each run
 * only after the user approves its card (hooks/useAssistant.ts). The record
 * tools (bills, the insurance policy, appliances, done tasks, service visits,
 * the house guide's safety items and selling status) are the website's own,
 * from @homegentic/shared/assistantRecordTools, run here with the phone's
 * canister calls; the rest call the phone's services. Every call is made as
 * the signed-in user, so the canisters decide what the user may change.
 */
import {
  runRecordTool,
  type RecordPolicy,
  type RecordToolPorts,
  type RecordToolResult,
} from "@homegentic/shared/assistantRecordTools";
import { appOnlyActions, appOnlyPath } from "@homegentic/shared/capabilities";
import { formatCentsExact, isoDateMs } from "@homegentic/shared/format";
import { idlFactory as propertyIdl } from "@homegentic/shared/declarations/property";
import { idlFactory as recurringIdl } from "@homegentic/shared/declarations/recurring";
import { idlFactory as maintenanceIdl } from "@homegentic/shared/declarations/maintenance";
import { idlFactory as listingIdl } from "@homegentic/shared/declarations/listing";
import type { _SERVICE as PropertyCanister } from "@homegentic/shared/types/property";
import type * as PropertyTypes from "@homegentic/shared/types/property";
import type { _SERVICE as RecurringCanister } from "@homegentic/shared/types/recurring";
import type { _SERVICE as MaintenanceCanister } from "@homegentic/shared/types/maintenance";
import type { _SERVICE as ListingCanister } from "@homegentic/shared/types/listing";
import { actorFor, unwrap } from "./canister";
import { createJob } from "./jobService";
import { createQuoteRequest } from "./quoteService";
import { createRecurringService, getSchedule, completeScheduleEntry } from "./upkeepService";
import { addBill } from "./billService";
import { getProperties } from "./propertyService";
import { HOMEGENTIC_WEB_URL } from "./reportService";
import type { Urgency } from "./quoteFormService";
import type { Frequency, RecurringServiceType } from "./upkeepService";

// Written out in full: Expo inlines EXPO_PUBLIC_* only when named literally.
const PROPERTY_CANISTER_ID = process.env.EXPO_PUBLIC_PROPERTY_CANISTER_ID ?? "";
const RECURRING_CANISTER_ID = process.env.EXPO_PUBLIC_RECURRING_CANISTER_ID ?? "";
const MAINTENANCE_CANISTER_ID = process.env.EXPO_PUBLIC_MAINTENANCE_CANISTER_ID ?? "";
const LISTING_CANISTER_ID = process.env.EXPO_PUBLIC_LISTING_CANISTER_ID ?? "";

const property = () => actorFor<PropertyCanister>(propertyIdl, PROPERTY_CANISTER_ID);
const recurring = () => actorFor<RecurringCanister>(recurringIdl, RECURRING_CANISTER_ID);
const maintenance = () => actorFor<MaintenanceCanister>(maintenanceIdl, MAINTENANCE_CANISTER_ID);
const listing = () => actorFor<ListingCanister>(listingIdl, LISTING_CANISTER_ID);

const text = (v: unknown) => (v === undefined || v === null ? "" : String(v).trim().slice(0, 500));
const fail = (error: string): RecordToolResult => ({ success: false, error });
const nsToMs = (ns: bigint) => Math.floor(Number(ns) / 1_000_000);

function policyFrom(raw: PropertyTypes.InsurancePolicy): RecordPolicy {
  const d = raw.hurricaneDeductible[0];
  return {
    carrier: raw.carrier,
    policyNumber: raw.policyNumber,
    renewalDate: raw.renewalDate,
    coverageA: raw.coverageACents.length ? Number(raw.coverageACents[0]) / 100 : null,
    hurricaneDeductible: !d
      ? null
      : "PercentOfCoverageA" in d
        ? { kind: "percent", percent: Number(d.PercentOfCoverageA) }
        : { kind: "amount", dollars: Number(d.Amount) / 100 },
  };
}

function policyTo(p: RecordPolicy): PropertyTypes.InsurancePolicyInput {
  const cents = (dollars: number) => BigInt(Math.round(dollars * 100));
  const d = p.hurricaneDeductible;
  return {
    carrier: p.carrier,
    policyNumber: p.policyNumber,
    renewalDate: p.renewalDate,
    coverageACents: p.coverageA === null ? [] : [cents(p.coverageA)],
    hurricaneDeductible: !d
      ? []
      : [d.kind === "percent" ? { PercentOfCoverageA: BigInt(d.percent) } : { Amount: cents(d.dollars) }],
  };
}

const EMPTY_ROOM = { floorName: "", floorType: "", paintColor: "", paintBrand: "", paintCode: "", notes: "" };

const phonePorts: RecordToolPorts = {
  addBill: (args) => addBill(args),
  getPolicy: async (propertyId) => {
    const raw = unwrap(await property().getInsurancePolicy(propertyId));
    return raw.length ? policyFrom(raw[0]) : null;
  },
  savePolicy: async (propertyId, policy) => {
    unwrap(await property().setInsurancePolicy(propertyId, [policyTo(policy)]));
  },
  getRooms: async (propertyId) =>
    (await property().getRoomsByProperty(propertyId)).map((r) => ({ id: r.id, name: r.name })),
  createRoom: async (propertyId, name) => {
    const room = unwrap(await property().createRoom({ propertyId, name, ...EMPTY_ROOM }));
    return { id: room.id, name: room.name };
  },
  addFixture: async (roomId, fixture) => unwrap(await property().addFixture(roomId, fixture)),
  getSchedule: (propertyId) => getSchedule(propertyId),
  markTaskDone: async (taskId) => {
    await completeScheduleEntry(taskId);
    return true;
  },
  getMoveInTasks: async (propertyId) => {
    const plan = unwrap(await property().getMoveInPlan(propertyId));
    return plan.length ? plan[0].tasks.map((t) => ({ id: t.id, title: t.title })) : null;
  },
  tickMoveInTask: async (propertyId, taskId) => {
    unwrap(await property().setMoveInStep(propertyId, taskId, true));
  },
  getService: async (serviceId) => {
    const res = await recurring().getRecurringService(serviceId);
    if ("err" in res) return null;
    return { id: res.ok.id, propertyId: res.ok.propertyId, providerName: res.ok.providerName };
  },
  logVisit: async (serviceId, date, note) => {
    unwrap(await recurring().addVisitLog(serviceId, date, note ? [note] : []));
  },
  getHouseGuide: async (propertyId) => {
    const raw = unwrap(await property().getHouseGuide(propertyId));
    return raw.length ? raw[0] : null;
  },
  getListing: async (propertyId) => {
    if (!LISTING_CANISTER_ID) return null;
    const live = await listing().getFsboListing(propertyId);
    return live.length ? { isFsbo: true, step: "done", listPriceCents: Number(live[0].listPriceCents) } : null;
  },
  getBidRequests: async () => {
    if (!LISTING_CANISTER_ID) return [];
    return (await listing().getMyBidRequests()).map((r) => ({
      id: r.id,
      propertyId: r.propertyId,
      status: Object.keys(r.status)[0],
      bidDeadline: nsToMs(r.bidDeadline),
    }));
  },
  getBidProgress: async (requestId) => {
    const p = unwrap(await listing().getBidProgress(requestId));
    return { count: Number(p.count), sealed: p.sealed };
  },
};

async function logJob(input: Record<string, unknown>): Promise<RecordToolResult> {
  const date = text(input.completed_date);
  const cents = Number(input.amount_cents);
  if (isoDateMs(date) === null) return fail("The date the work was done must be a real date, YYYY-MM-DD.");
  if (!Number.isInteger(cents) || cents < 0) return fail("The amount must be a whole number of cents.");
  const isDiy = Boolean(input.is_diy);
  const job = await createJob({
    propertyId: text(input.property_id),
    serviceType: text(input.service_type),
    description: text(input.description),
    amountCents: cents,
    completedDate: date,
    isDiy,
    contractorName: isDiy ? null : text(input.contractor_name) || null,
    permitNumber: text(input.permit_number) || null,
    warrantyMonths: input.warranty_months ? Number(input.warranty_months) : null,
  });
  return {
    success: true,
    data: { jobId: job.id, summary: `${job.serviceType} job recorded for ${formatCentsExact(cents)}.` },
  };
}

async function openQuote(input: Record<string, unknown>): Promise<RecordToolResult> {
  const request = await createQuoteRequest({
    propertyId: text(input.property_id),
    serviceType: text(input.service_type),
    description: text(input.description),
    urgency: text(input.urgency).toLowerCase() as Urgency,
  });
  return {
    success: true,
    data: {
      requestId: request.id,
      summary: `Quote request opened for ${text(input.service_type)}: contractors can now send bids.`,
    },
  };
}

async function planTask(input: Record<string, unknown>): Promise<RecordToolResult> {
  const month = Number(input.planned_month);
  const dollars = Number(input.estimated_cost_dollars);
  const entry = unwrap(
    await maintenance().createScheduleEntry(
      text(input.property_id),
      text(input.system_name),
      text(input.task_description),
      BigInt(Math.trunc(Number(input.planned_year))),
      month >= 1 && month <= 12 ? [BigInt(month)] : [],
      dollars > 0 ? [BigInt(Math.round(dollars * 100))] : [],
    ),
  );
  return { success: true, data: { entryId: entry.id, summary: `Planned: ${text(input.task_description)}.` } };
}

async function addRoom(input: Record<string, unknown>): Promise<RecordToolResult> {
  const room = unwrap(
    await property().createRoom({
      ...EMPTY_ROOM,
      propertyId: text(input.property_id),
      name: text(input.room_name),
      floorType: text(input.floor_type),
      paintColor: text(input.paint_color),
      paintBrand: text(input.paint_brand),
      paintCode: text(input.paint_code),
      notes: text(input.notes),
    }),
  );
  return { success: true, data: { roomId: room.id, summary: `Room "${room.name}" added to the home.` } };
}

async function addService(input: Record<string, unknown>): Promise<RecordToolResult> {
  if (isoDateMs(text(input.start_date)) === null) return fail("The start date must be a real date, YYYY-MM-DD.");
  await createRecurringService(text(input.property_id), {
    serviceType: text(input.service_type) as RecurringServiceType,
    providerName: text(input.provider_name),
    providerPhone: text(input.provider_phone) || null,
    frequency: text(input.frequency) as Frequency,
    startDate: text(input.start_date),
    notes: text(input.notes) || null,
  });
  return { success: true, data: { summary: `${text(input.provider_name)} added as a recurring service.` } };
}

/** A page only the user can use, as a link to it on the website. */
async function openAppPage(input: Record<string, unknown>): Promise<RecordToolResult> {
  const action = text(input.action);
  if (!appOnlyActions().includes(action)) {
    return fail("That isn't one of the pages I can open. Say what you want to do in other words.");
  }
  const quote = text(input.quote_id) || undefined;
  let home: string | undefined;
  if (appOnlyPath(action, { quote, home: "x" }) !== appOnlyPath(action, { quote })) {
    const homes = await getProperties();
    const wanted = text(input.property_id);
    home = (wanted ? homes.find((h) => String(h.id) === wanted) : homes[0])?.id;
    if (!home) return fail(wanted ? "I couldn't find that home on your account." : "Add a home first, then ask again.");
  }
  const path = appOnlyPath(action, { home, quote });
  if (!path) return fail("Add a home first, then ask again.");
  return {
    success: true,
    data: {
      link: { href: `${HOMEGENTIC_WEB_URL.replace(/\/$/, "")}${path}`, label: action },
      summary: "A button under the answer opens that page on homegentic.app, where the user does it.",
    },
  };
}

const CHANGES: Record<string, (input: Record<string, unknown>) => Promise<RecordToolResult>> = {
  create_maintenance_job: logJob,
  create_quote_request: openQuote,
  schedule_maintenance_task: planTask,
  add_room: addRoom,
  add_recurring_service: addService,
  open_app_page: openAppPage,
};

/** Runs one of the phone's change tools (or its links), or returns null when `name` isn't one. */
export function runChangeTool(name: string, input: Record<string, unknown>): Promise<RecordToolResult> | null {
  const record = runRecordTool(name, input, phonePorts);
  if (record) return record;
  const change = CHANGES[name];
  return change ? change(input) : null;
}
