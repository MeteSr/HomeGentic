/**
 * Ease-of-use step 4 ("more things you can just say"): record changes the
 * in-app assistant had no tool for, and two reads that are safe to answer by
 * voice. Like every agent tool they run in the browser as the signed-in user,
 * so each canister still decides what the user may change; the checks here
 * only catch input the canister would reject less clearly (bad dates, an id
 * from another home) before anything is saved.
 *
 * Writes ask first (capabilities.ts); a spoken "yes" approves the additions,
 * and the insurance policy, which replaces what's on file, needs a tap.
 */
import { billService, type BillType } from "./billService";
import { insurancePolicyService, isoDateMs, type InsurancePolicy, type HurricaneDeductible } from "./insurancePolicy";
import { roomService } from "./room";
import { maintenanceService } from "./maintenance";
import { moveInPlanService } from "./moveInPlan";
import { recurringService } from "./recurringService";
import { houseGuideService } from "./houseGuide";
import { fsboService } from "./fsbo";
import { listingService } from "./listing";
import { formatCents, formatCentsExact, formatDollars, formatIsoDate } from "@/utils/format";

interface RecordToolResult {
  success: boolean;
  data?: Record<string, unknown>;
  error?: string;
}

const BILL_TYPES: readonly BillType[] = ["Electric", "Gas", "Water", "Internet", "Telecom", "Other"];
const MAX_TEXT = 500;

const fail = (error: string): RecordToolResult => ({ success: false, error });
const text = (v: unknown): string => (v === undefined || v === null ? "" : String(v).trim().slice(0, MAX_TEXT));
const given = (v: unknown): boolean => v !== undefined && v !== null && v !== "";
const realDate = (v: unknown): boolean => isoDateMs(text(v)) !== null;

/**
 * The approval card shows the name the model gave, not the record id, so the
 * id must point at a record with that name (or the name left out).
 */
function nameMismatch(shown: unknown, actual: string, what: string): string | null {
  const name = text(shown).toLowerCase();
  if (!name || actual.toLowerCase().includes(name)) return null;
  return `That ${what} is "${actual}", not "${text(shown)}". Check which one the user means.`;
}

async function addBill(input: Record<string, unknown>): Promise<RecordToolResult> {
  const billType = text(input.bill_type) as BillType;
  if (!BILL_TYPES.includes(billType)) return fail(`The bill type must be one of ${BILL_TYPES.join(", ")}.`);
  const provider = text(input.provider);
  if (!provider) return fail("Say who the provider is (the company on the bill).");
  const start = text(input.period_start);
  const end = text(input.period_end);
  if (!realDate(start) || !realDate(end)) return fail("The billing period needs real dates, YYYY-MM-DD.");
  if (end < start) return fail("The billing period's end comes before its start.");
  const cents = Number(input.amount_cents);
  if (!Number.isInteger(cents) || cents <= 0) return fail("The amount must be a whole number of cents above zero.");
  const usage = given(input.usage_amount) ? Number(input.usage_amount) : undefined;

  const bill = await billService.addBill({
    propertyId: text(input.property_id),
    billType,
    provider,
    periodStart: start,
    periodEnd: end,
    amountCents: cents,
    usageAmount: usage !== undefined && Number.isFinite(usage) ? usage : undefined,
    usageUnit: given(input.usage_unit) ? text(input.usage_unit) : undefined,
  });
  const flag = bill.anomalyFlag
    ? ` It's flagged as unusually high: ${bill.anomalyReason ?? "above recent bills"}.`
    : "";
  return {
    success: true,
    data: {
      billId: bill.id,
      summary: `Saved the ${provider} ${billType.toLowerCase()} bill for ${formatCentsExact(cents)} (${formatIsoDate(start)} to ${formatIsoDate(end)}).${flag}`,
    },
  };
}

async function saveInsurancePolicy(input: Record<string, unknown>): Promise<RecordToolResult> {
  const propertyId = text(input.property_id);
  if (given(input.renewal_date) && !realDate(input.renewal_date))
    return fail("The renewal date must be a real date, YYYY-MM-DD.");
  if (given(input.hurricane_deductible_percent) && given(input.hurricane_deductible_dollars)) {
    return fail("Give the hurricane deductible either as a percent or in dollars, not both.");
  }
  const coverage = given(input.coverage_a_dollars) ? Number(input.coverage_a_dollars) : undefined;
  if (coverage !== undefined && !(Number.isFinite(coverage) && coverage > 0))
    return fail("Dwelling coverage must be a dollar amount above zero.");
  let deductible: HurricaneDeductible | undefined;
  if (given(input.hurricane_deductible_percent)) {
    const pct = Number(input.hurricane_deductible_percent);
    if (!Number.isInteger(pct) || pct < 1 || pct > 25)
      return fail("A hurricane deductible percent is a whole number from 1 to 25.");
    deductible = { kind: "percent", percent: pct };
  } else if (given(input.hurricane_deductible_dollars)) {
    const dollars = Number(input.hurricane_deductible_dollars);
    if (!(Number.isFinite(dollars) && dollars > 0))
      return fail("A hurricane deductible in dollars must be above zero.");
    deductible = { kind: "amount", dollars };
  }

  const current = await insurancePolicyService.get(propertyId);
  const next: InsurancePolicy = {
    carrier: given(input.carrier) ? text(input.carrier) : (current?.carrier ?? ""),
    policyNumber: given(input.policy_number) ? text(input.policy_number) : (current?.policyNumber ?? ""),
    renewalDate: given(input.renewal_date) ? text(input.renewal_date) : (current?.renewalDate ?? ""),
    coverageA: coverage ?? current?.coverageA ?? null,
    hurricaneDeductible: deductible ?? current?.hurricaneDeductible ?? null,
  };
  const missing = [
    !next.carrier && "the insurance company",
    !next.policyNumber && "the policy number",
    !next.renewalDate && "the renewal date",
  ].filter(Boolean);
  if (missing.length) return fail(`To save a policy I need ${missing.join(", ")}.`);

  await insurancePolicyService.save(propertyId, next);
  return {
    success: true,
    data: {
      summary: `${current ? "Updated" : "Saved"} the ${next.carrier} policy ${next.policyNumber}, renewing ${formatIsoDate(next.renewalDate)}${next.coverageA ? `, dwelling coverage ${formatDollars(next.coverageA)}` : ""}. It's your own record; nothing is sent to the insurer.`,
    },
  };
}

async function addAppliance(input: Record<string, unknown>): Promise<RecordToolResult> {
  const propertyId = text(input.property_id);
  const roomName = text(input.room_name);
  const appliance = text(input.appliance);
  const brand = text(input.brand);
  if (!roomName) return fail("Say which room it's in.");
  if (!appliance || !brand) return fail("Say what the appliance is and its brand.");
  for (const key of ["installed_date", "warranty_expiry"]) {
    if (given(input[key]) && !realDate(input[key])) return fail("Dates must be real dates, YYYY-MM-DD.");
  }

  const rooms = await roomService.getRoomsByProperty(propertyId);
  const room =
    rooms.find((r) => r.name.trim().toLowerCase() === roomName.toLowerCase()) ??
    (await roomService.createRoom({
      propertyId,
      name: roomName,
      floorName: "",
      floorType: "",
      paintColor: "",
      paintBrand: "",
      paintCode: "",
      notes: "",
    }));
  await roomService.addFixture(room.id, {
    brand,
    model: text(input.model),
    serialNumber: text(input.serial_number),
    installedDate: text(input.installed_date),
    warrantyExpiry: text(input.warranty_expiry),
    notes: [appliance, text(input.notes)].filter(Boolean).join(" · ").slice(0, MAX_TEXT),
  });
  return {
    success: true,
    data: {
      roomId: room.id,
      summary: `Added the ${brand} ${appliance.toLowerCase()} to the ${room.name}. It's now checked for recalls with the home's other appliances.`,
    },
  };
}

async function completeMaintenanceTask(input: Record<string, unknown>): Promise<RecordToolResult> {
  const taskId = text(input.task_id);
  const task = (await maintenanceService.getScheduleByProperty(text(input.property_id))).find((t) => t.id === taskId);
  if (!task) return fail("That task isn't on this home's maintenance plan.");
  const mismatch = nameMismatch(input.task, task.taskDescription, "task");
  if (mismatch) return fail(mismatch);
  if (task.isCompleted)
    return { success: true, data: { summary: `"${task.taskDescription}" was already marked done.` } };
  const done = await maintenanceService.markCompleted(task.id);
  if (!done) return fail("The task couldn't be marked done. Try again from the maintenance page.");
  return {
    success: true,
    data: {
      summary: `Marked "${task.taskDescription}" done. Marking it done doesn't add a job to the home's record; offer to log the work as a job if someone did it.`,
    },
  };
}

async function completeMoveInTask(input: Record<string, unknown>): Promise<RecordToolResult> {
  const propertyId = text(input.property_id);
  const plan = await moveInPlanService.get(propertyId);
  if (!plan) return fail("This home has no move-in plan.");
  const task = plan.tasks.find((t) => t.id === text(input.task_id));
  if (!task) return fail("That task isn't on this home's move-in plan.");
  const mismatch = nameMismatch(input.task, task.title, "task");
  if (mismatch) return fail(mismatch);
  await moveInPlanService.setStep(propertyId, task.id, true);
  return { success: true, data: { summary: `Ticked off "${task.title}" on the move-in plan.` } };
}

async function logServiceVisit(input: Record<string, unknown>): Promise<RecordToolResult> {
  const date = text(input.visit_date);
  if (!realDate(date)) return fail("The visit date must be a real date, YYYY-MM-DD.");
  const service = await recurringService.getById(text(input.service_id));
  if (!service || String(service.propertyId) !== text(input.property_id)) {
    return fail("That service isn't on this home's list of recurring services.");
  }
  const mismatch = nameMismatch(input.provider_name, service.providerName, "service's provider");
  if (mismatch) return fail(mismatch);
  const note = text(input.note);
  await recurringService.addVisitLog(service.id, date, note || undefined);
  return {
    success: true,
    data: { summary: `Logged a ${service.providerName} visit on ${formatIsoDate(date)}${note ? ` (${note})` : ""}.` },
  };
}

/**
 * The house guide's safety items only. The guide also holds the Wi-Fi
 * password, alarm code and free notes (where people write door codes), which
 * never reach the model.
 */
async function getHomeSafetyInfo(input: Record<string, unknown>): Promise<RecordToolResult> {
  const propertyId = text(input.property_id);
  const guide = await houseGuideService.get(propertyId);
  const link = { href: `/properties/${encodeURIComponent(propertyId)}?tab=guide`, label: "Open the house guide" };
  const info = guide && {
    waterShutoff: guide.waterShutoff,
    gasShutoff: guide.gasShutoff,
    electricPanel: guide.electricPanel,
    trashDay: guide.trashDay,
    recyclingDay: guide.recyclingDay,
    contacts: guide.contacts.map((c) => ({ name: c.name, role: c.role, phone: c.phone })),
  };
  const empty = !info || Object.values(info).every((v) => v === "" || (Array.isArray(v) && v.length === 0));
  if (empty) {
    return {
      success: true,
      data: {
        link,
        summary:
          "Nothing is written down for this home yet. The house guide is where the household notes shutoffs, the panel and who to call.",
      },
    };
  }
  return {
    success: true,
    data: {
      ...info,
      link,
      summary:
        "From the household's house guide. Blank items haven't been written down. Wi-Fi, alarm codes and notes are left out on purpose; they're in the guide itself.",
    },
  };
}

async function getSellingStatus(input: Record<string, unknown>): Promise<RecordToolResult> {
  const propertyId = text(input.property_id);
  const [record, requests] = await Promise.all([fsboService.getRecord(propertyId), listingService.getMyBidRequests()]);
  const mine = requests.filter((r) => String(r.propertyId) === propertyId);
  const bidToList = await Promise.all(
    mine.map(async (r) => {
      const progress = r.status === "Open" ? await listingService.getBidProgress(r.id) : null;
      return {
        status: r.status,
        bidDeadline: new Date(r.bidDeadline).toISOString().slice(0, 10),
        ...(progress ? { agentProposals: progress.count, sealed: progress.sealed } : {}),
      };
    }),
  );
  const forSaleByOwner = record && {
    live: record.isFsbo,
    setupStep: record.step,
    listPrice: record.listPriceCents > 0 ? formatCents(record.listPriceCents) : null,
  };
  const parts = [
    !record
      ? "The home is not listed for sale by owner."
      : record.isFsbo
        ? `It's listed for sale by owner at ${forSaleByOwner?.listPrice}.`
        : "A for-sale-by-owner listing is being set up but isn't live.",
    mine.length
      ? `${mine.length} Bid to List request${mine.length === 1 ? "" : "s"} on record.`
      : "No Bid to List request yet.",
  ];
  return {
    success: true,
    data: {
      forSaleByOwner,
      bidToList,
      link: { href: `/my-listing/${encodeURIComponent(propertyId)}`, label: "Open your listing" },
      summary: `${parts.join(" ")} Agents' proposals stay sealed until the deadline; starting or changing a listing happens on the listing page.`,
    },
  };
}

export type RecordToolName =
  | "add_bill"
  | "save_insurance_policy"
  | "add_appliance"
  | "complete_maintenance_task"
  | "complete_move_in_task"
  | "log_service_visit"
  | "get_home_safety_info"
  | "get_selling_status";

const RUNNERS: Record<RecordToolName, (input: Record<string, unknown>) => Promise<RecordToolResult>> = {
  add_bill: addBill,
  save_insurance_policy: saveInsurancePolicy,
  add_appliance: addAppliance,
  complete_maintenance_task: completeMaintenanceTask,
  complete_move_in_task: completeMoveInTask,
  log_service_visit: logServiceVisit,
  get_home_safety_info: getHomeSafetyInfo,
  get_selling_status: getSellingStatus,
};

export const RECORD_TOOL_LABELS: Record<RecordToolName, string> = {
  add_bill: "saving the bill",
  save_insurance_policy: "saving the insurance policy",
  add_appliance: "adding the appliance",
  complete_maintenance_task: "marking the task done",
  complete_move_in_task: "ticking off the move-in task",
  log_service_visit: "logging the service visit",
  get_home_safety_info: "checking the house guide",
  get_selling_status: "checking your listing",
};

/** Runs one of these tools, or returns null when `name` isn't one of them. */
export function runRecordTool(name: string, input: Record<string, unknown>): Promise<RecordToolResult> | null {
  const runner = (RUNNERS as Record<string, (typeof RUNNERS)[RecordToolName] | undefined>)[name];
  return runner ? runner(input) : null;
}
