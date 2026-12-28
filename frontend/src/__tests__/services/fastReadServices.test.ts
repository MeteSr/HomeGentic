/**
 * The web app's per-home reads go through the composite queries first (no
 * consensus round) and fall back to the old update calls (fastRead.ts):
 * bills, recurring expenses, recurring services and their visits, the
 * maintenance schedule, sensor events and alerts, and photos.
 */
import { describe, it, expect, vi, beforeAll, beforeEach, afterAll } from "vitest";

const a = {
  // bills
  getBillsForProperty: vi.fn(),
  getBillsForProperties: vi.fn(),
  getRecurringExpensesForProperty: vi.fn(),
  getRecurringExpensesForProperties: vi.fn(),
  // recurring
  getByProperty: vi.fn(),
  getVisitLogs: vi.fn(),
  getScheduleForProperties: vi.fn(),
  // maintenance
  getScheduleByProperty: vi.fn(),
  // sensor
  getEventsForProperty: vi.fn(),
  getEventsForProperties: vi.fn(),
  getPendingAlerts: vi.fn(),
  getPendingAlertsForProperties: vi.fn(),
  // photo
  getPhotosByJob: vi.fn(),
  getPhotosByProperty: vi.fn(),
  getPhotosByRoom: vi.fn(),
  getPhotosForJobs: vi.fn(),
  getPhotosForProperties: vi.fn(),
  getPhotoDataBatch: vi.fn(async () => []),
};
vi.mock("@/services/actor", () => ({ getAgent: vi.fn().mockResolvedValue({}) }));
vi.mock("@icp-sdk/core/agent", () => ({ Actor: { createActor: vi.fn(() => a) }, HttpAgent: vi.fn() }));

const NS = 1_000_000n;
const rejected = () => Promise.reject(new Error("composite query rejected"));

const rawBill = (id: string) => ({
  id,
  propertyId: "p1",
  homeowner: { toText: () => "me" },
  billType: { Electric: null },
  provider: "FPL",
  periodStart: "2026-01-01",
  periodEnd: "2026-01-31",
  amountCents: 10_000n,
  usageAmount: [],
  usageUnit: [],
  uploadedAt: 1n * NS,
  anomalyFlag: false,
  anomalyReason: [],
});
const rawExpense = (id: string) => ({
  id,
  propertyId: "p1",
  homeowner: { toText: () => "me" },
  category: { HOA: null },
  provider: "HOA",
  amountCents: 5_000n,
  frequency: { Monthly: null },
  startDate: "2025-01-01",
  endDate: [],
  createdAt: 1n * NS,
});
const rawService = (id: string) => ({
  id,
  propertyId: "p1",
  homeowner: { toText: () => "me" },
  serviceType: { PestControl: null },
  providerName: "Bugs",
  providerLicense: [],
  providerPhone: [],
  frequency: { Quarterly: null },
  startDate: "2026-01-01",
  contractEndDate: [],
  notes: [],
  status: { Active: null },
  contractDocPhotoId: [],
  createdAt: 1n * NS,
});
const rawVisit = (id: string, serviceId: string, date: string) => ({
  id,
  serviceId,
  propertyId: "p1",
  visitDate: date,
  note: [],
  createdAt: 1n * NS,
});
const rawEntry = (id: string) => ({
  id,
  propertyId: "p1",
  systemName: "HVAC",
  taskDescription: "Filter",
  plannedYear: 2027n,
  plannedMonth: [],
  estimatedCostCents: [],
  isCompleted: false,
  createdBy: { toText: () => "me" },
  createdAt: 1n * NS,
});
const rawEvent = (id: string) => ({
  id,
  deviceId: "d1",
  propertyId: "p1",
  homeowner: { toText: () => "me" },
  eventType: { WaterLeak: null },
  value: 1,
  unit: "L/min",
  rawPayload: "{}",
  timestamp: 1n * NS,
  severity: { Critical: null },
  jobId: [],
});
const rawPhoto = (id: string) => ({
  id,
  jobId: "j1",
  propertyId: "p1",
  owner: { toText: () => "me" },
  phase: { PostConstruction: null },
  description: "",
  hash: "h",
  size: 3n,
  verified: false,
  approvals: [],
  createdAt: 1n * NS,
  offChain: true,
});

let billService: typeof import("@/services/billService").billService;
let recurringService: typeof import("@/services/recurringService").recurringService;
let maintenanceService: typeof import("@/services/maintenance").maintenanceService;
let sensorService: typeof import("@/services/sensor").sensorService;
let photoService: typeof import("@/services/photo").photoService;

beforeAll(async () => {
  for (const name of ["BILLS", "RECURRING", "MAINTENANCE", "SENSOR", "PHOTO"])
    vi.stubEnv(`${name}_CANISTER_ID`, "aaaaa-aaaaa-aaaaa-aaaaa-cai");
  vi.resetModules();
  billService = (await import("@/services/billService")).billService;
  recurringService = (await import("@/services/recurringService")).recurringService;
  maintenanceService = (await import("@/services/maintenance")).maintenanceService;
  sensorService = (await import("@/services/sensor")).sensorService;
  photoService = (await import("@/services/photo")).photoService;
});
afterAll(() => vi.unstubAllEnvs());
beforeEach(() => {
  vi.clearAllMocks();
  billService.reset?.();
  recurringService.reset?.();
});

describe("bills", () => {
  it("reads a home's bills through getBillsForProperties", async () => {
    a.getBillsForProperties.mockResolvedValue([rawBill("b1")]);
    expect((await billService.getBillsForProperty("p1")).map((b) => b.id)).toEqual(["b1"]);
    expect(a.getBillsForProperties).toHaveBeenCalledWith(["p1"]);
    expect(a.getBillsForProperty).not.toHaveBeenCalled();
  });

  it("falls back to getBillsForProperty", async () => {
    a.getBillsForProperties.mockImplementation(rejected);
    a.getBillsForProperty.mockResolvedValue({ ok: [rawBill("b2")] });
    expect((await billService.getBillsForProperty("p1")).map((b) => b.id)).toEqual(["b2"]);
  });

  it("reads recurring expenses through getRecurringExpensesForProperties, with the same fallback", async () => {
    a.getRecurringExpensesForProperties.mockResolvedValue([rawExpense("e1")]);
    expect((await billService.getRecurringExpensesForProperty("p1")).map((e) => e.id)).toEqual(["e1"]);
    expect(a.getRecurringExpensesForProperty).not.toHaveBeenCalled();
    a.getRecurringExpensesForProperties.mockImplementation(rejected);
    a.getRecurringExpensesForProperty.mockResolvedValue({ ok: [rawExpense("e2")] });
    expect((await billService.getRecurringExpensesForProperty("p1")).map((e) => e.id)).toEqual(["e2"]);
  });
});

describe("recurring services", () => {
  it("reads a home's services through getScheduleForProperties", async () => {
    a.getScheduleForProperties.mockResolvedValue({ services: [rawService("s1")], visits: [] });
    expect((await recurringService.getByProperty("p1")).map((s) => s.id)).toEqual(["s1"]);
    expect(a.getScheduleForProperties).toHaveBeenCalledWith(["p1"]);
    expect(a.getByProperty).not.toHaveBeenCalled();
  });

  it("falls back to getByProperty", async () => {
    a.getScheduleForProperties.mockImplementation(rejected);
    a.getByProperty.mockResolvedValue([rawService("s2")]);
    expect((await recurringService.getByProperty("p1")).map((s) => s.id)).toEqual(["s2"]);
  });

  it("reads a service's visits from its home's schedule, newest first, when the home is known", async () => {
    a.getScheduleForProperties.mockResolvedValue({
      services: [rawService("s1"), rawService("s9")],
      visits: [
        rawVisit("v1", "s1", "2026-03-01"),
        rawVisit("v9", "s9", "2026-04-01"),
        rawVisit("v2", "s1", "2026-05-01"),
      ],
    });
    const visits = await recurringService.getVisitLogs("s1", "p1");
    expect(visits.map((v) => v.id)).toEqual(["v2", "v1"]);
    expect(a.getVisitLogs).not.toHaveBeenCalled();
  });

  it("asks getVisitLogs when the home isn't known, or the query is rejected", async () => {
    a.getVisitLogs.mockResolvedValue([rawVisit("v3", "s1", "2026-01-01")]);
    expect((await recurringService.getVisitLogs("s1")).map((v) => v.id)).toEqual(["v3"]);
    a.getScheduleForProperties.mockImplementation(rejected);
    expect((await recurringService.getVisitLogs("s1", "p1")).map((v) => v.id)).toEqual(["v3"]);
  });
});

describe("maintenance schedule", () => {
  it("reads through getScheduleForProperties and falls back to getScheduleByProperty", async () => {
    a.getScheduleForProperties.mockResolvedValue([rawEntry("m1")]);
    expect((await maintenanceService.getScheduleByProperty("p1")).map((e) => e.id)).toEqual(["m1"]);
    expect(a.getScheduleByProperty).not.toHaveBeenCalled();
    a.getScheduleForProperties.mockImplementation(rejected);
    a.getScheduleByProperty.mockResolvedValue([rawEntry("m2")]);
    expect((await maintenanceService.getScheduleByProperty("p1")).map((e) => e.id)).toEqual(["m2"]);
  });
});

describe("sensors", () => {
  it("reads events through getEventsForProperties and falls back to getEventsForProperty", async () => {
    a.getEventsForProperties.mockResolvedValue([rawEvent("x1")]);
    expect((await sensorService.getEventsForProperty("p1", 10)).map((e) => e.id)).toEqual(["x1"]);
    expect(a.getEventsForProperties).toHaveBeenCalledWith(["p1"], 10n);
    expect(a.getEventsForProperty).not.toHaveBeenCalled();
    a.getEventsForProperties.mockImplementation(rejected);
    a.getEventsForProperty.mockResolvedValue([rawEvent("x2")]);
    expect((await sensorService.getEventsForProperty("p1", 10)).map((e) => e.id)).toEqual(["x2"]);
  });

  it("reads alerts through getPendingAlertsForProperties and falls back to getPendingAlerts", async () => {
    a.getPendingAlertsForProperties.mockResolvedValue([rawEvent("x3")]);
    expect((await sensorService.getPendingAlerts("p1")).map((e) => e.id)).toEqual(["x3"]);
    expect(a.getPendingAlerts).not.toHaveBeenCalled();
    a.getPendingAlertsForProperties.mockImplementation(rejected);
    a.getPendingAlerts.mockResolvedValue([rawEvent("x4")]);
    expect((await sensorService.getPendingAlerts("p1")).map((e) => e.id)).toEqual(["x4"]);
  });
});

describe("photos", () => {
  it("reads a job's, a home's and a room's photos through the composite queries", async () => {
    a.getPhotosForJobs.mockResolvedValue([rawPhoto("ph1")]);
    a.getPhotosForProperties.mockResolvedValue([rawPhoto("ph2")]);
    expect((await photoService.listByJob("j1")).map((p) => p.id)).toEqual(["ph1"]);
    expect(a.getPhotosForJobs).toHaveBeenLastCalledWith(["j1"]);
    expect((await photoService.getByJob("j1")).map((p) => p.id)).toEqual(["ph1"]);
    expect((await photoService.getByRoom("r1")).map((p) => p.id)).toEqual(["ph1"]);
    expect(a.getPhotosForJobs).toHaveBeenLastCalledWith(["ROOM_r1"]);
    expect((await photoService.getByProperty("p1")).map((p) => p.id)).toEqual(["ph2"]);
    for (const m of [a.getPhotosByJob, a.getPhotosByProperty, a.getPhotosByRoom]) expect(m).not.toHaveBeenCalled();
  });

  it("falls back to the update calls", async () => {
    for (const m of [a.getPhotosForJobs, a.getPhotosForProperties]) m.mockImplementation(rejected);
    a.getPhotosByJob.mockResolvedValue([rawPhoto("ph3")]);
    a.getPhotosByProperty.mockResolvedValue([rawPhoto("ph4")]);
    a.getPhotosByRoom.mockResolvedValue([rawPhoto("ph5")]);
    expect((await photoService.listByJob("j1")).map((p) => p.id)).toEqual(["ph3"]);
    expect((await photoService.getByProperty("p1")).map((p) => p.id)).toEqual(["ph4"]);
    expect((await photoService.getByRoom("r1")).map((p) => p.id)).toEqual(["ph5"]);
  });
});
