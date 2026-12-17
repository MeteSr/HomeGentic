/**
 * @jest-environment node
 */
/**
 * Ease-of-use step 5: the phone runs the everyday changes too (each after the
 * approval card in useAssistant), with the same checks as the website.
 *
 * AC.1 a job, a quote request, a planned task, a room and a recurring service go to their canisters
 * AC.2 bills, done tasks and service visits run the shared record tools with the phone's canister calls
 * AC.3 the house guide answer never carries the Wi-Fi password or alarm code
 * AC.4 a page only the user can use comes back as a link to homegentic.app
 * AC.5 tools the phone doesn't run return null
 */
const mockCreateJob = jest.fn();
const mockCreateQuote = jest.fn();
const mockCreateService = jest.fn();
const mockGetSchedule = jest.fn();
const mockCompleteEntry = jest.fn();
const mockAddBill = jest.fn();
const mockGetProperties = jest.fn();
const mockActor: Record<string, jest.Mock> = {};

jest.mock("../../services/jobService", () => ({ createJob: (...a: unknown[]) => mockCreateJob(...a) }));
jest.mock("../../services/quoteService", () => ({ createQuoteRequest: (...a: unknown[]) => mockCreateQuote(...a) }));
jest.mock("../../services/upkeepService", () => ({
  createRecurringService: (...a: unknown[]) => mockCreateService(...a),
  getSchedule: (...a: unknown[]) => mockGetSchedule(...a),
  completeScheduleEntry: (...a: unknown[]) => mockCompleteEntry(...a),
}));
jest.mock("../../services/billService", () => ({ addBill: (...a: unknown[]) => mockAddBill(...a) }));
jest.mock("../../services/propertyService", () => ({ getProperties: (...a: unknown[]) => mockGetProperties(...a) }));
jest.mock("../../services/canister", () => ({
  actorFor: () => mockActor,
  unwrap: (r: any) => {
    if ("err" in r) throw new Error("canister error");
    return r.ok;
  },
}));

import { runAssistantTool } from "../../services/assistantTools";

beforeEach(() => {
  jest.clearAllMocks();
  for (const k of Object.keys(mockActor)) delete mockActor[k];
});

describe("AC.1 changes with their own canister calls", () => {
  it("logs a job", async () => {
    mockCreateJob.mockResolvedValue({ id: "J1", serviceType: "Plumbing" });
    const r = await runAssistantTool("create_maintenance_job", {
      property_id: "P1",
      service_type: "Plumbing",
      description: "Fixed the leak",
      is_diy: false,
      contractor_name: "Pipe Pros",
      amount_cents: 30000,
      completed_date: "2026-12-15",
    });
    expect(mockCreateJob).toHaveBeenCalledWith({
      propertyId: "P1",
      serviceType: "Plumbing",
      description: "Fixed the leak",
      amountCents: 30000,
      completedDate: "2026-12-15",
      isDiy: false,
      contractorName: "Pipe Pros",
      permitNumber: null,
      warrantyMonths: null,
    });
    expect(r?.success).toBe(true);
    expect(String(r?.data?.summary)).toMatch(/\$300\.00/);
  });

  it("refuses a job without a real date or amount", async () => {
    expect(
      (
        await runAssistantTool("create_maintenance_job", {
          property_id: "P1",
          service_type: "HVAC",
          description: "x",
          amount_cents: 5,
          completed_date: "soon",
        })
      )?.success,
    ).toBe(false);
    expect(
      (
        await runAssistantTool("create_maintenance_job", {
          property_id: "P1",
          service_type: "HVAC",
          description: "x",
          amount_cents: -1,
          completed_date: "2026-12-15",
        })
      )?.success,
    ).toBe(false);
    expect(mockCreateJob).not.toHaveBeenCalled();
  });

  it("opens a quote request with the urgency the phone's form uses", async () => {
    mockCreateQuote.mockResolvedValue({ id: "Q1" });
    const r = await runAssistantTool("create_quote_request", {
      property_id: "P1",
      service_type: "Roofing",
      description: "Inspection",
      urgency: "Medium",
    });
    expect(mockCreateQuote).toHaveBeenCalledWith({
      propertyId: "P1",
      serviceType: "Roofing",
      description: "Inspection",
      urgency: "medium",
    });
    expect(r?.data?.requestId).toBe("Q1");
  });

  it("plans a task, adds a room and a recurring service", async () => {
    mockActor.createScheduleEntry = jest.fn().mockResolvedValue({ ok: { id: "T1" } });
    mockActor.createRoom = jest.fn().mockResolvedValue({ ok: { id: "R1", name: "Office" } });
    await runAssistantTool("schedule_maintenance_task", {
      property_id: "P1",
      system_name: "Gutters",
      task_description: "Clean gutters",
      planned_year: 2027,
      planned_month: 3,
      estimated_cost_dollars: 150,
    });
    expect(mockActor.createScheduleEntry).toHaveBeenCalledWith("P1", "Gutters", "Clean gutters", 2027n, [3n], [15000n]);
    await runAssistantTool("add_room", { property_id: "P1", room_name: "Office" });
    expect(mockActor.createRoom).toHaveBeenCalledWith(expect.objectContaining({ propertyId: "P1", name: "Office" }));
    await runAssistantTool("add_recurring_service", {
      property_id: "P1",
      service_type: "PestControl",
      provider_name: "Bug Busters",
      frequency: "Monthly",
      start_date: "2027-01-01",
    });
    expect(mockCreateService).toHaveBeenCalledWith("P1", {
      serviceType: "PestControl",
      providerName: "Bug Busters",
      providerPhone: null,
      frequency: "Monthly",
      startDate: "2027-01-01",
      notes: null,
    });
  });
});

describe("AC.2 shared record tools with the phone's calls", () => {
  it("saves a bill", async () => {
    mockAddBill.mockResolvedValue({ id: "B1", anomalyFlag: false });
    const r = await runAssistantTool("add_bill", {
      property_id: "P1",
      bill_type: "Electric",
      provider: "FPL",
      period_start: "2026-11-01",
      period_end: "2026-11-30",
      amount_cents: 14250,
    });
    expect(mockAddBill).toHaveBeenCalledWith(expect.objectContaining({ propertyId: "P1", amountCents: 14250 }));
    expect(String(r?.data?.summary)).toContain("$142.50");
  });

  it("marks a planned task done only when its name matches", async () => {
    mockGetSchedule.mockResolvedValue([{ id: "T1", taskDescription: "Clean gutters", isCompleted: false }]);
    expect(
      (await runAssistantTool("complete_maintenance_task", { property_id: "P1", task_id: "T1", task: "Replace roof" }))
        ?.success,
    ).toBe(false);
    expect(mockCompleteEntry).not.toHaveBeenCalled();
    const r = await runAssistantTool("complete_maintenance_task", {
      property_id: "P1",
      task_id: "T1",
      task: "Clean gutters",
    });
    expect(mockCompleteEntry).toHaveBeenCalledWith("T1");
    expect(r?.success).toBe(true);
  });

  it("logs a visit on a service of that home", async () => {
    mockActor.getRecurringService = jest
      .fn()
      .mockResolvedValue({ ok: { id: "S1", propertyId: "P1", providerName: "Bug Busters" } });
    mockActor.addVisitLog = jest.fn().mockResolvedValue({ ok: { id: "V1" } });
    const r = await runAssistantTool("log_service_visit", {
      property_id: "P1",
      service_id: "S1",
      provider_name: "Bug Busters",
      visit_date: "2026-12-15",
      note: "Garage",
    });
    expect(mockActor.addVisitLog).toHaveBeenCalledWith("S1", "2026-12-15", ["Garage"]);
    expect(r?.success).toBe(true);
  });

  it("updates the insurance policy, keeping what wasn't said", async () => {
    mockActor.getInsurancePolicy = jest.fn().mockResolvedValue({
      ok: [
        {
          carrier: "Citizens",
          policyNumber: "C-1",
          renewalDate: "2027-03-01",
          coverageACents: [30_000_000n],
          hurricaneDeductible: [],
          updatedAt: 0n,
        },
      ],
    });
    mockActor.setInsurancePolicy = jest.fn().mockResolvedValue({ ok: null });
    await runAssistantTool("save_insurance_policy", { property_id: "P1", renewal_date: "2027-06-30" });
    expect(mockActor.setInsurancePolicy).toHaveBeenCalledWith("P1", [
      {
        carrier: "Citizens",
        policyNumber: "C-1",
        renewalDate: "2027-06-30",
        coverageACents: [30_000_000n],
        hurricaneDeductible: [],
      },
    ]);
  });
});

describe("AC.3 house guide", () => {
  it("answers with the shutoffs, never the Wi-Fi password or alarm code", async () => {
    mockActor.getHouseGuide = jest.fn().mockResolvedValue({
      ok: [
        {
          wifiName: "Net",
          wifiPassword: "hunter2",
          alarm: "4321",
          trashDay: "Tue",
          recyclingDay: "",
          waterShutoff: "Blue lid",
          gasShutoff: "",
          electricPanel: "Garage",
          contacts: [],
          notes: "key under mat",
          photoIds: [],
          updatedAt: 0n,
        },
      ],
    });
    const r = await runAssistantTool("get_home_safety_info", { property_id: "P1" });
    const text = JSON.stringify(r);
    expect(text).toContain("Blue lid");
    expect(text).not.toMatch(/hunter2|4321|key under mat/);
  });
});

describe("AC.4 pages only the user can use", () => {
  it("links to the page on homegentic.app", async () => {
    mockGetProperties.mockResolvedValue([{ id: "P1" }]);
    const r = await runAssistantTool("open_app_page", { action: "Pay a contractor", quote_id: "Q 9" });
    expect(r?.data?.link).toEqual({ href: "https://homegentic.app/quotes/Q%209", label: "Pay a contractor" });
    expect((await runAssistantTool("open_app_page", { action: "Wire money" }))?.success).toBe(false);
  });
});

describe("AC.5 what the phone doesn't run", () => {
  it("returns null for money, bids, signatures and plans", async () => {
    for (const t of ["accept_bid", "sign_job_verification", "share_report", "propose_plan"]) {
      expect(await runAssistantTool(t, {})).toBeNull();
    }
  });
});
