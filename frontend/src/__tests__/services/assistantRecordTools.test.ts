/**
 * Ease-of-use step 4 ("more things you can just say"): record changes the
 * assistant had no tool for, plus two safe reads (house guide safety items,
 * selling status). Each runs in the browser under the user's own identity, so
 * the canisters still decide what the user may change.
 *
 * RW.1 add_bill stores a bill from numbers, checks dates and amount first
 * RW.2 save_insurance_policy changes only the fields given, needs the basics for a first policy
 * RW.3 add_appliance saves into the named room, creating the room when the home has none by that name
 * RW.4 complete_maintenance_task marks a planned task done, only on the home it belongs to
 * RW.5 complete_move_in_task ticks a move-in task on that home's plan
 * RW.6 log_service_visit logs a visit on a service of that home
 * RW.7 get_home_safety_info gives shutoffs, panel, pickup days and contacts, never Wi-Fi, alarm or notes
 * RW.8 get_selling_status reports the listing and Bid to List state, with a link to the selling page
 * RW.10 the name shown on the approval card must match the record the id points to
 * RW.9 scopes: the two reads run without asking, the writes ask; only the policy needs a tap
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const m = vi.hoisted(() => ({
  addBill: vi.fn(),
  getPolicy: vi.fn(),
  savePolicy: vi.fn(),
  getRooms: vi.fn(),
  createRoom: vi.fn(),
  addFixture: vi.fn(),
  getSchedule: vi.fn(),
  markCompleted: vi.fn(),
  getPlan: vi.fn(),
  setStep: vi.fn(),
  getService: vi.fn(),
  addVisitLog: vi.fn(),
  getGuide: vi.fn(),
  getFsbo: vi.fn(),
  getBidRequests: vi.fn(),
  getBidProgress: vi.fn(),
}));

vi.mock("@/services/billService", () => ({ billService: { addBill: m.addBill } }));
vi.mock("@/services/insurancePolicy", async (orig) => ({
  ...(await orig<typeof import("@/services/insurancePolicy")>()),
  insurancePolicyService: { get: m.getPolicy, save: m.savePolicy },
}));
vi.mock("@/services/room", () => ({
  roomService: { getRoomsByProperty: m.getRooms, createRoom: m.createRoom, addFixture: m.addFixture },
}));
vi.mock("@/services/maintenance", () => ({
  maintenanceService: { getScheduleByProperty: m.getSchedule, markCompleted: m.markCompleted },
}));
vi.mock("@/services/moveInPlan", () => ({ moveInPlanService: { get: m.getPlan, setStep: m.setStep } }));
vi.mock("@/services/recurringService", () => ({
  recurringService: { getById: m.getService, addVisitLog: m.addVisitLog },
}));
vi.mock("@/services/houseGuide", () => ({ houseGuideService: { get: m.getGuide } }));
vi.mock("@/services/fsbo", () => ({ fsboService: { getRecord: m.getFsbo } }));
vi.mock("@/services/listing", () => ({
  listingService: { getMyBidRequests: m.getBidRequests, getBidProgress: m.getBidProgress },
}));

import { executeTool, toolActionLabel, type ToolName } from "@/services/agentTools";
import { toolNeedsConfirmation } from "@/hooks/useVoiceAgent";
import { ASSISTANT_TOOL_SCOPES, VOICE_APPROVABLE_TOOLS } from "@homegentic/shared/capabilities";

const run = (name: string, input: Record<string, unknown>) => executeTool(name as ToolName, input);

beforeEach(() => {
  for (const f of Object.values(m)) f.mockReset();
});

// ── RW.1 ──────────────────────────────────────────────────────────────────────

describe("RW.1 add_bill", () => {
  const input = {
    property_id: "P1",
    bill_type: "Electric",
    provider: "FPL",
    period_start: "2026-11-01",
    period_end: "2026-11-30",
    amount_cents: 14250,
    usage_amount: 980,
    usage_unit: "kWh",
  };

  it("stores the bill and says the amount in dollars", async () => {
    m.addBill.mockResolvedValue({
      id: "B1",
      amountCents: 14250,
      anomalyFlag: false,
      provider: "FPL",
      billType: "Electric",
    });
    const r = await run("add_bill", input);
    expect(m.addBill).toHaveBeenCalledWith({
      propertyId: "P1",
      billType: "Electric",
      provider: "FPL",
      periodStart: "2026-11-01",
      periodEnd: "2026-11-30",
      amountCents: 14250,
      usageAmount: 980,
      usageUnit: "kWh",
    });
    expect(r.success).toBe(true);
    expect(r.data?.billId).toBe("B1");
    expect(String(r.data?.summary)).toContain("$142.50");
  });

  it("passes on the jump flag when the bill is unusually high", async () => {
    m.addBill.mockResolvedValue({
      id: "B2",
      amountCents: 30000,
      anomalyFlag: true,
      anomalyReason: "45% above your 3-month average",
      provider: "FPL",
      billType: "Electric",
    });
    const r = await run("add_bill", { ...input, amount_cents: 30000 });
    expect(String(r.data?.summary)).toContain("45% above your 3-month average");
  });

  it("leaves usage out when it wasn't given", async () => {
    m.addBill.mockResolvedValue({ id: "B3", amountCents: 5000, anomalyFlag: false });
    await run("add_bill", { ...input, usage_amount: undefined, usage_unit: undefined });
    const args = m.addBill.mock.calls[0][0];
    expect(args.usageAmount).toBeUndefined();
    expect(args.usageUnit).toBeUndefined();
  });

  it.each([
    [{ period_start: "11/01/2026" }, /date/i],
    [{ period_end: "2026-10-01" }, /end/i],
    [{ amount_cents: 0 }, /amount/i],
    [{ amount_cents: 12.5 }, /amount/i],
    [{ bill_type: "Cable" }, /type/i],
    [{ provider: "  " }, /provider/i],
  ])("refuses %o without saving", async (bad, message) => {
    const r = await run("add_bill", { ...input, ...bad });
    expect(r.success).toBe(false);
    expect(r.error).toMatch(message);
    expect(m.addBill).not.toHaveBeenCalled();
  });
});

// ── RW.2 ──────────────────────────────────────────────────────────────────────

describe("RW.2 save_insurance_policy", () => {
  const onFile = {
    carrier: "Citizens",
    policyNumber: "CIT-1",
    renewalDate: "2027-03-01",
    coverageA: 300000,
    hurricaneDeductible: { kind: "percent", percent: 2 },
  };

  it("changes only the fields given and keeps the rest", async () => {
    m.getPolicy.mockResolvedValue(onFile);
    const r = await run("save_insurance_policy", { property_id: "P1", renewal_date: "2027-04-15" });
    expect(m.savePolicy).toHaveBeenCalledWith("P1", {
      carrier: "Citizens",
      policyNumber: "CIT-1",
      renewalDate: "2027-04-15",
      coverageA: 300000,
      hurricaneDeductible: { kind: "percent", percent: 2 },
    });
    expect(r.success).toBe(true);
    expect(String(r.data?.summary)).toMatch(/Citizens/);
  });

  it("saves a first policy from carrier, number and renewal date", async () => {
    m.getPolicy.mockResolvedValue(null);
    await run("save_insurance_policy", {
      property_id: "P1",
      carrier: "Universal",
      policy_number: "U-9",
      renewal_date: "2027-06-30",
      coverage_a_dollars: 425000,
      hurricane_deductible_dollars: 5000,
    });
    expect(m.savePolicy).toHaveBeenCalledWith("P1", {
      carrier: "Universal",
      policyNumber: "U-9",
      renewalDate: "2027-06-30",
      coverageA: 425000,
      hurricaneDeductible: { kind: "amount", dollars: 5000 },
    });
  });

  it("asks for the basics when there's no policy on file yet", async () => {
    m.getPolicy.mockResolvedValue(null);
    const r = await run("save_insurance_policy", { property_id: "P1", carrier: "Universal" });
    expect(r.success).toBe(false);
    expect(r.error).toMatch(/policy number/i);
    expect(r.error).toMatch(/renewal date/i);
    expect(m.savePolicy).not.toHaveBeenCalled();
  });

  it.each([
    [{ renewal_date: "2027-02-30" }, /renewal date/i],
    [{ hurricane_deductible_percent: 2, hurricane_deductible_dollars: 500 }, /either/i],
    [{ hurricane_deductible_percent: 30 }, /percent/i],
    [{ coverage_a_dollars: -1 }, /coverage/i],
  ])("refuses %o without saving", async (bad, message) => {
    m.getPolicy.mockResolvedValue(onFile);
    const r = await run("save_insurance_policy", { property_id: "P1", ...bad });
    expect(r.success).toBe(false);
    expect(r.error).toMatch(message);
    expect(m.savePolicy).not.toHaveBeenCalled();
  });
});

// ── RW.3 ──────────────────────────────────────────────────────────────────────

describe("RW.3 add_appliance", () => {
  const input = {
    property_id: "P1",
    room_name: "kitchen",
    appliance: "Dishwasher",
    brand: "Bosch",
    model: "SHPM88Z75N",
    installed_date: "2026-12-01",
    warranty_expiry: "2027-12-01",
  };

  it("adds it to the room with that name, whatever the case", async () => {
    m.getRooms.mockResolvedValue([{ id: "R1", name: "Kitchen", propertyId: "P1" }]);
    m.addFixture.mockResolvedValue({ id: "R1", name: "Kitchen", fixtures: [{ id: "F1" }] });
    const r = await run("add_appliance", input);
    expect(m.getRooms).toHaveBeenCalledWith("P1");
    expect(m.createRoom).not.toHaveBeenCalled();
    expect(m.addFixture).toHaveBeenCalledWith("R1", {
      brand: "Bosch",
      model: "SHPM88Z75N",
      serialNumber: "",
      installedDate: "2026-12-01",
      warrantyExpiry: "2027-12-01",
      notes: "Dishwasher",
    });
    expect(r.success).toBe(true);
    expect(String(r.data?.summary)).toMatch(/Bosch.*Kitchen/);
  });

  it("creates the room first when the home has none by that name", async () => {
    m.getRooms.mockResolvedValue([{ id: "R1", name: "Kitchen", propertyId: "P1" }]);
    m.createRoom.mockResolvedValue({ id: "R2", name: "Garage", propertyId: "P1" });
    m.addFixture.mockResolvedValue({ id: "R2", name: "Garage", fixtures: [] });
    await run("add_appliance", { ...input, room_name: "Garage", appliance: "Water heater", notes: "50 gal" });
    expect(m.createRoom).toHaveBeenCalledWith(expect.objectContaining({ propertyId: "P1", name: "Garage" }));
    expect(m.addFixture).toHaveBeenCalledWith("R2", expect.objectContaining({ notes: "Water heater · 50 gal" }));
  });

  it("refuses a bad date or a missing brand without saving", async () => {
    m.getRooms.mockResolvedValue([]);
    expect((await run("add_appliance", { ...input, installed_date: "last year" })).success).toBe(false);
    expect((await run("add_appliance", { ...input, brand: "" })).success).toBe(false);
    expect(m.addFixture).not.toHaveBeenCalled();
    expect(m.createRoom).not.toHaveBeenCalled();
  });
});

// ── RW.4 ──────────────────────────────────────────────────────────────────────

describe("RW.4 complete_maintenance_task", () => {
  const task = {
    id: "T1",
    propertyId: "P1",
    systemName: "Gutters",
    taskDescription: "Clean gutters",
    plannedYear: 2027,
    isCompleted: false,
  };

  it("marks the task done", async () => {
    m.getSchedule.mockResolvedValue([task]);
    m.markCompleted.mockResolvedValue({ ...task, isCompleted: true });
    const r = await run("complete_maintenance_task", { property_id: "P1", task_id: "T1", task: "Clean gutters" });
    expect(m.getSchedule).toHaveBeenCalledWith("P1");
    expect(m.markCompleted).toHaveBeenCalledWith("T1");
    expect(r.success).toBe(true);
    expect(String(r.data?.summary)).toMatch(/Clean gutters/);
    expect(String(r.data?.summary)).toMatch(/log/i);
  });

  it("says so when it's already done, without calling again", async () => {
    m.getSchedule.mockResolvedValue([{ ...task, isCompleted: true }]);
    const r = await run("complete_maintenance_task", { property_id: "P1", task_id: "T1" });
    expect(r.success).toBe(true);
    expect(String(r.data?.summary)).toMatch(/already/i);
    expect(m.markCompleted).not.toHaveBeenCalled();
  });

  it("refuses a task that isn't on that home", async () => {
    m.getSchedule.mockResolvedValue([task]);
    const r = await run("complete_maintenance_task", { property_id: "P1", task_id: "T9" });
    expect(r.success).toBe(false);
    expect(m.markCompleted).not.toHaveBeenCalled();
  });

  it("fails plainly when the canister doesn't mark it", async () => {
    m.getSchedule.mockResolvedValue([task]);
    m.markCompleted.mockResolvedValue(null);
    expect((await run("complete_maintenance_task", { property_id: "P1", task_id: "T1" })).success).toBe(false);
  });
});

// ── RW.5 ──────────────────────────────────────────────────────────────────────

describe("RW.5 complete_move_in_task", () => {
  const plan = {
    startedAt: 0,
    doneSteps: [],
    tasks: [
      {
        id: "MT1",
        title: "Replace smoke detector batteries",
        detail: "",
        area: "Hall",
        urgency: "safety",
        createdAt: 0,
      },
    ],
    updatedAt: 0,
  };

  it("ticks the task on that home's plan", async () => {
    m.getPlan.mockResolvedValue(plan);
    m.setStep.mockResolvedValue({ ...plan, doneSteps: ["MT1"] });
    const r = await run("complete_move_in_task", { property_id: "P1", task_id: "MT1" });
    expect(m.setStep).toHaveBeenCalledWith("P1", "MT1", true);
    expect(String(r.data?.summary)).toMatch(/smoke detector/);
  });

  it("refuses a task the plan doesn't have, or a home with no plan", async () => {
    m.getPlan.mockResolvedValueOnce(plan).mockResolvedValueOnce(null);
    expect((await run("complete_move_in_task", { property_id: "P1", task_id: "nope" })).success).toBe(false);
    expect((await run("complete_move_in_task", { property_id: "P1", task_id: "MT1" })).success).toBe(false);
    expect(m.setStep).not.toHaveBeenCalled();
  });
});

// ── RW.6 ──────────────────────────────────────────────────────────────────────

describe("RW.6 log_service_visit", () => {
  const service = { id: "S1", propertyId: "P1", providerName: "Bug Busters", serviceType: "PestControl" };

  it("logs the visit with its note", async () => {
    m.getService.mockResolvedValue(service);
    m.addVisitLog.mockResolvedValue({ id: "V1", serviceId: "S1", visitDate: "2026-12-15" });
    const r = await run("log_service_visit", {
      property_id: "P1",
      service_id: "S1",
      provider_name: "Bug Busters",
      visit_date: "2026-12-15",
      note: "Sprayed the garage",
    });
    expect(m.addVisitLog).toHaveBeenCalledWith("S1", "2026-12-15", "Sprayed the garage");
    expect(String(r.data?.summary)).toMatch(/Bug Busters/);
  });

  it("refuses a service of another home, an unknown service or a bad date", async () => {
    m.getService.mockResolvedValueOnce({ ...service, propertyId: "P2" }).mockResolvedValueOnce(null);
    expect(
      (await run("log_service_visit", { property_id: "P1", service_id: "S1", visit_date: "2026-12-15" })).success,
    ).toBe(false);
    expect(
      (await run("log_service_visit", { property_id: "P1", service_id: "S9", visit_date: "2026-12-15" })).success,
    ).toBe(false);
    expect(
      (await run("log_service_visit", { property_id: "P1", service_id: "S1", visit_date: "yesterday" })).success,
    ).toBe(false);
    expect(m.addVisitLog).not.toHaveBeenCalled();
  });
});

// ── RW.7 ──────────────────────────────────────────────────────────────────────

describe("RW.7 get_home_safety_info", () => {
  const guide = {
    wifiName: "PalmNet",
    wifiPassword: "hunter2-secret",
    alarm: "Code 4321",
    trashDay: "Tuesday",
    recyclingDay: "Friday",
    waterShutoff: "Front yard, blue lid by the sidewalk",
    gasShutoff: "",
    electricPanel: "Garage, left wall",
    contacts: [{ name: "Ana", role: "Neighbor", phone: "555-0100" }],
    notes: "Spare key under the gnome",
    photoIds: [],
  };

  it("answers with shutoffs, panel, pickup days and contacts", async () => {
    m.getGuide.mockResolvedValue(guide);
    const r = await run("get_home_safety_info", { property_id: "P1" });
    expect(m.getGuide).toHaveBeenCalledWith("P1");
    const text = JSON.stringify(r.data);
    expect(text).toContain("blue lid");
    expect(text).toContain("Garage, left wall");
    expect(text).toContain("Tuesday");
    expect(text).toContain("555-0100");
  });

  it("never returns the Wi-Fi password, alarm code or free notes", async () => {
    m.getGuide.mockResolvedValue(guide);
    const text = JSON.stringify(await run("get_home_safety_info", { property_id: "P1" }));
    expect(text).not.toContain("hunter2");
    expect(text).not.toContain("4321");
    expect(text).not.toContain("gnome");
    expect(text).not.toContain("PalmNet");
  });

  it("points to the guide when nothing is written down", async () => {
    m.getGuide.mockResolvedValue(null);
    const r = await run("get_home_safety_info", { property_id: "P1" });
    expect(r.success).toBe(true);
    expect(r.data?.link).toEqual({ href: "/properties/P1?tab=guide", label: "Open the house guide" });
  });
});

// ── RW.8 ──────────────────────────────────────────────────────────────────────

describe("RW.8 get_selling_status", () => {
  it("reports a live listing and an open Bid to List request", async () => {
    m.getFsbo.mockResolvedValue({
      propertyId: "P1",
      isFsbo: true,
      listPriceCents: 45_000_000,
      step: "done",
      activatedAt: 0,
      hasReport: true,
    });
    m.getBidRequests.mockResolvedValue([
      { id: "BR1", propertyId: "P1", status: "Open", bidDeadline: Date.UTC(2026, 11, 20) },
      { id: "BR2", propertyId: "P2", status: "Open", bidDeadline: 0 },
    ]);
    m.getBidProgress.mockResolvedValue({ count: 3, sealed: true });
    const r = await run("get_selling_status", { property_id: "P1" });
    expect(m.getBidProgress).toHaveBeenCalledWith("BR1");
    expect(m.getBidProgress).toHaveBeenCalledTimes(1);
    expect(r.data?.forSaleByOwner).toMatchObject({ live: true, listPrice: "$450,000" });
    expect(r.data?.bidToList).toEqual([expect.objectContaining({ status: "Open", agentProposals: 3, sealed: true })]);
    expect(r.data?.link).toEqual({ href: "/my-listing/P1", label: "Open your listing" });
  });

  it("says when the home isn't for sale and nothing is under way", async () => {
    m.getFsbo.mockResolvedValue(null);
    m.getBidRequests.mockResolvedValue([]);
    const r = await run("get_selling_status", { property_id: "P1" });
    expect(r.success).toBe(true);
    expect(r.data?.forSaleByOwner).toBeNull();
    expect(String(r.data?.summary)).toMatch(/not listed/i);
  });
});

// ── RW.9 ──────────────────────────────────────────────────────────────────────

describe("RW.9 scopes and labels", () => {
  const writes = [
    "add_bill",
    "save_insurance_policy",
    "add_appliance",
    "complete_maintenance_task",
    "complete_move_in_task",
    "log_service_visit",
  ];
  const reads = ["get_home_safety_info", "get_selling_status"];

  it("runs the reads without asking and asks before every write", () => {
    for (const t of reads) {
      expect(ASSISTANT_TOOL_SCOPES[t], t).toBe("read");
      expect(toolNeedsConfirmation(t), t).toBe(false);
    }
    for (const t of writes) {
      expect(ASSISTANT_TOOL_SCOPES[t], t).toBe("ask");
      expect(toolNeedsConfirmation(t), t).toBe(true);
    }
  });

  it("lets a spoken yes approve the additions, but the policy (it replaces what's on file) needs a tap", () => {
    for (const t of writes.filter((w) => w !== "save_insurance_policy"))
      expect(VOICE_APPROVABLE_TOOLS.has(t), t).toBe(true);
    expect(VOICE_APPROVABLE_TOOLS.has("save_insurance_policy")).toBe(false);
  });

  it("names what each one is doing in plain words", () => {
    for (const t of [...writes, ...reads]) expect(toolActionLabel(t as ToolName)).not.toBe(t);
  });
});

// ── RW.10 ─────────────────────────────────────────────────────────────────────

describe("RW.10 the card's name must match the record", () => {
  it("refuses when the task id points at a different task than the card names", async () => {
    m.getSchedule.mockResolvedValue([
      { id: "T1", propertyId: "P1", taskDescription: "Replace roof", isCompleted: false },
    ]);
    const r = await run("complete_maintenance_task", { property_id: "P1", task_id: "T1", task: "Clean gutters" });
    expect(r.success).toBe(false);
    expect(r.error).toMatch(/Replace roof/);
    expect(m.markCompleted).not.toHaveBeenCalled();
  });

  it("accepts a shorter name the record contains, whatever the case", async () => {
    m.getSchedule.mockResolvedValue([
      { id: "T1", propertyId: "P1", taskDescription: "Clean gutters and downspouts", isCompleted: false },
    ]);
    m.markCompleted.mockResolvedValue({ id: "T1" });
    expect(
      (await run("complete_maintenance_task", { property_id: "P1", task_id: "T1", task: "clean gutters" })).success,
    ).toBe(true);
  });

  it("does the same for move-in tasks and service providers", async () => {
    m.getPlan.mockResolvedValue({ doneSteps: [], tasks: [{ id: "MT1", title: "Change the locks" }] });
    expect(
      (await run("complete_move_in_task", { property_id: "P1", task_id: "MT1", task: "Test smoke alarms" })).success,
    ).toBe(false);
    m.getService.mockResolvedValue({ id: "S1", propertyId: "P1", providerName: "Green Lawns" });
    const r = await run("log_service_visit", {
      property_id: "P1",
      service_id: "S1",
      provider_name: "Bug Busters",
      visit_date: "2026-12-15",
    });
    expect(r.success).toBe(false);
    expect(m.setStep).not.toHaveBeenCalled();
    expect(m.addVisitLog).not.toHaveBeenCalled();
  });
});
