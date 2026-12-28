/**
 * @jest-environment node
 */
// The phone's home tabs read each home through update calls (about 1 to 2 s
// each on mainnet, slower under load). They now ask the composite queries the
// web app uses (PR #925) and fall back to the update call when the fast one is
// rejected, with one more try after a brief outage:
//  FR.1 jobs        job.getJobsForProperties          ← getJobsForProperty
//  FR.2 bills       bills.getBillsForProperties       ← getBillsForProperty
//  FR.3 recurring   recurring.getScheduleForProperties ← getByProperty + getVisitLogs
//  FR.4 schedule    maintenance.getScheduleForProperties ← getScheduleByProperty
//  FR.5 sensors     sensor.getEventsForProperties     ← getEventsForProperty
//  FR.6 documents   photo.getPhotosForJobs            ← getPhotosByJob × 2
//  FR.7 a brief outage gets one more try; a refusal doesn't
const mockActors: Record<string, any> = {};
jest.mock("../../services/canister", () => {
  const actual = jest.requireActual("../../services/canister");
  return { ...actual, actorFor: (_idl: unknown, id: string) => mockActors[id] };
});
jest.mock("../../services/icpAgent", () => ({ getIcpAgent: () => ({}) }));

const IDS = {
  JOB: "job-id",
  BILLS: "bills-id",
  RECURRING: "recurring-id",
  MAINTENANCE: "maintenance-id",
  SENSOR: "sensor-id",
  PHOTO: "photo-id",
  PROPERTY: "property-id",
};

function load<T>(path: string): T {
  for (const [k, v] of Object.entries(IDS)) process.env[`EXPO_PUBLIC_${k}_CANISTER_ID`] = v;
  let mod: T;
  jest.isolateModules(() => {
    mod = require(path);
  });
  return mod!;
}

const NS = 1_000_000n;
const rejected = () => jest.fn().mockRejectedValue(new Error("method not found"));

const RAW_JOB = {
  id: "j1",
  propertyId: "p1",
  homeowner: { toText: () => "me" },
  title: "Roof",
  serviceType: { Roofing: null },
  description: "Roof",
  contractorName: [],
  amountCents: 100n,
  completedDate: 1_700_000_000_000n * NS,
  permitNumber: [],
  warrantyMonths: [],
  isDiy: true,
  status: { Verified: null },
  verified: true,
  homeownerSigned: true,
  contractorSigned: false,
  createdAt: 0n,
  photos: [],
  contractor: [],
  sourceQuoteId: [],
};

const RAW_BILL = {
  id: "b1",
  propertyId: "p1",
  homeowner: { toText: () => "me" },
  billType: { Electric: null },
  provider: "Duke",
  periodStart: "2026-09-01",
  periodEnd: "2026-09-30",
  amountCents: 1n,
  usageAmount: [],
  usageUnit: [],
  uploadedAt: 0n,
  anomalyFlag: false,
  anomalyReason: [],
};

const RAW_SERVICE = (id: string, propertyId = "p1", status = "Active") => ({
  id,
  propertyId,
  serviceType: { LawnCare: null },
  providerName: "Green Co",
  providerPhone: [],
  frequency: { Monthly: null },
  startDate: "2026-01-01",
  notes: [],
  status: { [status]: null },
});

beforeEach(() => {
  for (const id of Object.values(IDS)) mockActors[id] = {};
});

describe("FR.1 jobs", () => {
  it("reads through the composite query", async () => {
    mockActors["job-id"] = {
      getJobsForProperties: jest.fn().mockResolvedValue([RAW_JOB]),
      getJobsForProperty: jest.fn(),
    };
    const { getJobs } = load<typeof import("../../services/jobService")>("../../services/jobService");
    expect((await getJobs("p1")).map((j) => j.id)).toEqual(["j1"]);
    expect(mockActors["job-id"].getJobsForProperties).toHaveBeenCalledWith(["p1"]);
    expect(mockActors["job-id"].getJobsForProperty).not.toHaveBeenCalled();
  });

  it("falls back to the update call, keeping its errors", async () => {
    mockActors["job-id"] = {
      getJobsForProperties: rejected(),
      getJobsForProperty: jest.fn().mockResolvedValue({ err: { NotAuthorized: null } }),
    };
    const { getJobs } = load<typeof import("../../services/jobService")>("../../services/jobService");
    await expect(getJobs("p1")).rejects.toMatchObject({ code: "NotAuthorized" });
    expect(mockActors["job-id"].getJobsForProperty).toHaveBeenCalledWith("p1");
  });
});

describe("FR.2 bills", () => {
  it("reads through the composite query, else the update call", async () => {
    mockActors["bills-id"] = {
      getBillsForProperties: jest.fn().mockResolvedValue([RAW_BILL]),
      getBillsForProperty: jest.fn(),
    };
    let svc = load<typeof import("../../services/billService")>("../../services/billService");
    expect((await svc.getBillsForProperty("p1")).map((b) => b.id)).toEqual(["b1"]);
    expect(mockActors["bills-id"].getBillsForProperties).toHaveBeenCalledWith(["p1"]);
    expect(mockActors["bills-id"].getBillsForProperty).not.toHaveBeenCalled();

    mockActors["bills-id"] = {
      getBillsForProperties: rejected(),
      getBillsForProperty: jest.fn().mockResolvedValue({ ok: [RAW_BILL] }),
    };
    svc = load<typeof import("../../services/billService")>("../../services/billService");
    expect((await svc.getBillsForProperty("p1")).map((b) => b.id)).toEqual(["b1"]);
  });
});

describe("FR.3 recurring services", () => {
  it("reads services and their visits in one composite query", async () => {
    mockActors["recurring-id"] = {
      getScheduleForProperties: jest.fn().mockResolvedValue({
        services: [RAW_SERVICE("s1"), RAW_SERVICE("s2", "p1", "Cancelled")],
        visits: [
          { id: "v1", serviceId: "s1", visitDate: "2026-03-01" },
          { id: "v2", serviceId: "s1", visitDate: "2026-05-01" },
          { id: "v3", serviceId: "s2", visitDate: "2026-06-01" },
        ],
      }),
      getByProperty: jest.fn(),
      getVisitLogs: jest.fn(),
    };
    const { getRecurringServices } =
      load<typeof import("../../services/upkeepService")>("../../services/upkeepService");
    const list = await getRecurringServices("p1");
    expect(list.map((s) => [s.id, s.lastVisit])).toEqual([["s1", "2026-05-01"]]);
    expect(mockActors["recurring-id"].getScheduleForProperties).toHaveBeenCalledWith(["p1"]);
    expect(mockActors["recurring-id"].getByProperty).not.toHaveBeenCalled();
    expect(mockActors["recurring-id"].getVisitLogs).not.toHaveBeenCalled();
  });

  it("falls back to the update calls", async () => {
    mockActors["recurring-id"] = {
      getScheduleForProperties: rejected(),
      getByProperty: jest.fn().mockResolvedValue([RAW_SERVICE("s1")]),
      getVisitLogs: jest.fn().mockResolvedValue([{ visitDate: "2026-04-01" }]),
    };
    const { getRecurringServices } =
      load<typeof import("../../services/upkeepService")>("../../services/upkeepService");
    expect((await getRecurringServices("p1")).map((s) => s.lastVisit)).toEqual(["2026-04-01"]);
  });
});

describe("FR.4 maintenance schedule", () => {
  const ENTRY = {
    id: "e1",
    systemName: "HVAC",
    taskDescription: "Filter",
    plannedYear: 2027n,
    plannedMonth: [3n],
    isCompleted: false,
  };

  it("reads through the composite query, else the update call", async () => {
    mockActors["maintenance-id"] = {
      getScheduleForProperties: jest.fn().mockResolvedValue([ENTRY]),
      getScheduleByProperty: jest.fn(),
    };
    let svc = load<typeof import("../../services/upkeepService")>("../../services/upkeepService");
    expect((await svc.getSchedule("p1")).map((e) => e.id)).toEqual(["e1"]);
    expect(mockActors["maintenance-id"].getScheduleForProperties).toHaveBeenCalledWith(["p1"]);
    expect(mockActors["maintenance-id"].getScheduleByProperty).not.toHaveBeenCalled();

    mockActors["maintenance-id"] = {
      getScheduleForProperties: rejected(),
      getScheduleByProperty: jest.fn().mockResolvedValue([ENTRY]),
    };
    svc = load<typeof import("../../services/upkeepService")>("../../services/upkeepService");
    expect((await svc.getSchedule("p1")).map((e) => e.id)).toEqual(["e1"]);
  });
});

describe("FR.5 sensors", () => {
  const DEVICE = { id: "d1", name: "Leak sensor", isActive: true, registeredAt: 0n };

  it("reads events through the composite query, else the update call", async () => {
    mockActors["sensor-id"] = {
      getDevicesForProperty: jest.fn().mockResolvedValue([DEVICE]),
      getEventsForProperties: jest.fn().mockResolvedValue([]),
      getEventsForProperty: jest.fn(),
    };
    let svc = load<typeof import("../../services/upkeepService")>("../../services/upkeepService");
    expect(await svc.getSensorSummaries("p1")).toHaveLength(1);
    expect(mockActors["sensor-id"].getEventsForProperties).toHaveBeenCalledWith(["p1"], 50n);
    expect(mockActors["sensor-id"].getEventsForProperty).not.toHaveBeenCalled();

    mockActors["sensor-id"] = {
      getDevicesForProperty: jest.fn().mockResolvedValue([DEVICE]),
      getEventsForProperties: rejected(),
      getEventsForProperty: jest.fn().mockResolvedValue([]),
    };
    svc = load<typeof import("../../services/upkeepService")>("../../services/upkeepService");
    expect(await svc.getSensorSummaries("p1")).toHaveLength(1);
    expect(mockActors["sensor-id"].getEventsForProperty).toHaveBeenCalledWith("p1", 50n);
  });
});

describe("FR.6 assistant document check", () => {
  it("reads both vault folders in one composite query", async () => {
    mockActors["photo-id"] = {
      getPhotosForJobs: jest
        .fn()
        .mockResolvedValue([
          { id: "d1", description: "[Warranty] roof.pdf", createdAt: BigInt(Date.UTC(2025, 0, 5)) * NS },
        ]),
      getPhotosByJob: jest.fn(),
    };
    const { runAssistantTool } = load<typeof import("../../services/assistantTools")>("../../services/assistantTools");
    const r = await runAssistantTool("get_home_checkup", { check: "documents", property_id: "home-1" });
    expect(mockActors["photo-id"].getPhotosForJobs).toHaveBeenCalledWith(["receipts_home-1", "docs_home-1"]);
    expect(mockActors["photo-id"].getPhotosByJob).not.toHaveBeenCalled();
    expect(r).toMatchObject({ success: true, data: { total: 1 } });
  });
});

describe("FR.7 retry", () => {
  it("tries once more after a brief outage", async () => {
    // (an agent reject; jest.isolateModules gives each load its own CanisterError class)
    const outage = new Error("Reject code: 5, IC0508: Canister job-id is stopped");
    mockActors["job-id"] = {
      getJobsForProperties: jest.fn().mockRejectedValueOnce(outage).mockResolvedValue([RAW_JOB]),
      getJobsForProperty: jest
        .fn()
        .mockRejectedValueOnce(outage)
        .mockResolvedValue({ ok: [RAW_JOB] }),
    };
    const { getJobs } = load<typeof import("../../services/jobService")>("../../services/jobService");
    expect((await getJobs("p1")).map((j) => j.id)).toEqual(["j1"]);
  });

  it("doesn't retry a refusal", async () => {
    mockActors["job-id"] = {
      getJobsForProperties: rejected(),
      getJobsForProperty: jest.fn().mockResolvedValue({ err: { NotAuthorized: null } }),
    };
    const { getJobs } = load<typeof import("../../services/jobService")>("../../services/jobService");
    await expect(getJobs("p1")).rejects.toMatchObject({ code: "NotAuthorized" });
    expect(mockActors["job-id"].getJobsForProperty).toHaveBeenCalledTimes(1);
  });
});
