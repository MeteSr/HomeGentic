import { fastRead } from "./fastRead";
import { lazyActor } from "./lazyActor";
import { idlFactory } from "@homegentic/shared/declarations/recurring";
import type { _SERVICE as RecurringCanister } from "@homegentic/shared/types/recurring";
import { canisterError, variant, unwrap } from "./candid";
import type * as RecurringTypes from "@homegentic/shared/types/recurring";
import { e2eMock } from "@/utils/e2eMock";
export { idlFactory };

const RECURRING_CANISTER_ID = process.env.RECURRING_CANISTER_ID || "";

// ─── TypeScript types ─────────────────────────────────────────────────────────

export type RecurringServiceType =
  | "LawnCare" | "PestControl" | "PoolMaintenance"
  | "GutterCleaning" | "PressureWashing" | "Other";

export type Frequency =
  | "Weekly" | "BiWeekly" | "Monthly"
  | "Quarterly" | "SemiAnnually" | "Annually";

export type ServiceStatus = "Active" | "Paused" | "Cancelled";

export interface RecurringService {
  id:                 string;
  propertyId:         string;
  homeowner:          string;
  serviceType:        RecurringServiceType;
  providerName:       string;
  providerLicense?:   string;
  providerPhone?:     string;
  frequency:          Frequency;
  startDate:          string;   // YYYY-MM-DD
  contractEndDate?:   string;   // YYYY-MM-DD
  notes?:             string;
  status:             ServiceStatus;
  contractDocPhotoId?: string;
  createdAt:          number;   // ms
}

export interface VisitLog {
  id:         string;
  serviceId:  string;
  propertyId: string;
  visitDate:  string;   // YYYY-MM-DD
  note?:      string;
  createdAt:  number;   // ms
}

export interface CreateRecurringServiceInput {
  propertyId:       string;
  serviceType:      RecurringServiceType;
  providerName:     string;
  providerLicense?: string;
  providerPhone?:   string;
  frequency:        Frequency;
  startDate:        string;
  contractEndDate?: string;
  notes?:           string;
}

// For the report snapshot — buyer-facing summary
export interface RecurringServiceSummary {
  serviceType:   string;
  providerName:  string;
  frequency:     string;
  status:        string;
  startDate:     string;
  lastVisitDate?: string;
  totalVisits:   number;
}

// ─── Human-readable labels ────────────────────────────────────────────────────

export const SERVICE_TYPE_LABELS: Record<RecurringServiceType, string> = {
  LawnCare:        "Lawn Care",
  PestControl:     "Pest Control",
  PoolMaintenance: "Pool Maintenance",
  GutterCleaning:  "Gutter Cleaning",
  PressureWashing: "Pressure Washing",
  Other:           "Other",
};

export const FREQUENCY_LABELS: Record<Frequency, string> = {
  Weekly:       "Weekly",
  BiWeekly:     "Bi-Weekly",
  Monthly:      "Monthly",
  Quarterly:    "Quarterly",
  SemiAnnually: "Semi-Annually",
  Annually:     "Annually",
};

// ─── Converters ───────────────────────────────────────────────────────────────

function fromService(raw: RecurringTypes.RecurringService): RecurringService {
  return {
    id:                 raw.id,
    propertyId:         raw.propertyId,
    homeowner:          raw.homeowner.toText(),
    serviceType:        Object.keys(raw.serviceType)[0] as RecurringServiceType,
    providerName:       raw.providerName,
    providerLicense:    raw.providerLicense[0] ?? undefined,
    providerPhone:      raw.providerPhone[0] ?? undefined,
    frequency:          Object.keys(raw.frequency)[0] as Frequency,
    startDate:          raw.startDate,
    contractEndDate:    raw.contractEndDate[0] ?? undefined,
    notes:              raw.notes[0] ?? undefined,
    status:             Object.keys(raw.status)[0] as ServiceStatus,
    contractDocPhotoId: raw.contractDocPhotoId[0] ?? undefined,
    createdAt:          Number(raw.createdAt) / 1_000_000,
  };
}

function fromVisitLog(raw: RecurringTypes.VisitLog): VisitLog {
  return {
    id:         raw.id,
    serviceId:  raw.serviceId,
    propertyId: raw.propertyId,
    visitDate:  raw.visitDate,
    note:       raw.note[0] ?? undefined,
    createdAt:  Number(raw.createdAt) / 1_000_000,
  };
}

function unwrapService(result: { ok: Parameters<typeof fromService>[0] } | { err: object }): RecurringService {
  return fromService(unwrap(result));
}

function unwrapVisit(result: { ok: Parameters<typeof fromVisitLog>[0] } | { err: object }): VisitLog {
  return fromVisitLog(unwrap(result));
}

// ─── Service factory ──────────────────────────────────────────────────────────

function createRecurringService() {
  // Seed from Playwright test globals if present (window.__e2e_recurring set by addInitScript)
  const mockServices: RecurringService[] =
    e2eMock("recurring")
      ? [...e2eMock("recurring")]
      : [];
  const mockVisits: VisitLog[] = [];

  const getActor = lazyActor<RecurringCanister>(idlFactory, RECURRING_CANISTER_ID);

  return {
  async getById(serviceId: string): Promise<RecurringService | null> {
    if (mockServices.length > 0) return mockServices.find((s) => s.id === serviceId) ?? null;
    const a = await getActor();
    const result = await a.getRecurringService(serviceId);
    if ("ok" in result) return fromService(result.ok);
    if ("NotFound" in result.err) return null;
    throw canisterError(result.err);
  },

  async getByProperty(propertyId: string): Promise<RecurringService[]> {
    if (mockServices.length > 0) return mockServices.filter((s) => s.propertyId === propertyId);
    if (!RECURRING_CANISTER_ID) return [];
    const a = await getActor();
    return fastRead(
      async () => ((await a.getScheduleForProperties([propertyId])) as { services: any[] }).services.map(fromService),
      async () => (await a.getByProperty(propertyId) as any[]).map(fromService),
    );
  },

  /**
   * Services on several properties plus all their visit logs, in one query
   * call. Falls back to getByProperty / getVisitLogs per item when the
   * recurring canister predates the batch call.
   */
  async getScheduleForProperties(propertyIds: string[]): Promise<{ services: RecurringService[]; visitLogs: Record<string, VisitLog[]> }> {
    if (propertyIds.length === 0) return { services: [], visitLogs: {} };
    if (mockServices.length > 0 || !RECURRING_CANISTER_ID) {
      const ids = new Set(propertyIds);
      return { services: mockServices.filter((s) => ids.has(s.propertyId)), visitLogs: {} };
    }
    const a = await getActor();
    try {
      const raw = await a.getScheduleForProperties(propertyIds) as { services: any[]; visits: any[] };
      const services = raw.services.map(fromService);
      const visitLogs: Record<string, VisitLog[]> = Object.fromEntries(services.map((s) => [s.id, [] as VisitLog[]]));
      for (const v of raw.visits.map(fromVisitLog)) (visitLogs[v.serviceId] ??= []).push(v);
      return { services, visitLogs };
    } catch {
      const services = (await Promise.all(
        propertyIds.map(async (id) => (await a.getByProperty(id) as any[]).map(fromService))
      )).flat();
      const visitLogs = Object.fromEntries(await Promise.all(services.map(async (s) => {
        const logs = await (a.getVisitLogs(s.id) as Promise<any[]>).then((l) => l.map(fromVisitLog)).catch(() => [] as VisitLog[]);
        return [s.id, logs] as [string, VisitLog[]];
      })));
      return { services, visitLogs };
    }
  },

  async create(input: CreateRecurringServiceInput): Promise<RecurringService> {
    const a = await getActor();
    const result = await a.createRecurringService(
      input.propertyId,
      variant(input.serviceType),
      input.providerName,
      input.providerLicense ? [input.providerLicense] : [],
      input.providerPhone   ? [input.providerPhone]   : [],
      variant(input.frequency),
      input.startDate,
      input.contractEndDate ? [input.contractEndDate] : [],
      input.notes           ? [input.notes]           : [],
    );
    return unwrapService(result);
  },

  async updateStatus(serviceId: string, status: ServiceStatus): Promise<RecurringService> {
    const a = await getActor();
    const result = await a.updateStatus(serviceId, variant(status));
    return unwrapService(result);
  },

  async attachContractDoc(serviceId: string, photoId: string): Promise<RecurringService> {
    const a = await getActor();
    const result = await a.attachContractDoc(serviceId, photoId);
    return unwrapService(result);
  },

  async addVisitLog(serviceId: string, visitDate: string, note?: string): Promise<VisitLog> {
    const a = await getActor();
    const result = await a.addVisitLog(serviceId, visitDate, note ? [note] : []);
    return unwrapVisit(result);
  },

  /**
   * A service's visits, newest first. With its home's id they come from that
   * home's schedule, a composite query (fastRead.ts); without it, from the
   * getVisitLogs update call.
   */
  async getVisitLogs(serviceId: string, propertyId?: string): Promise<VisitLog[]> {
    if (!RECURRING_CANISTER_ID) return [];
    const a = await getActor();
    const slow = async () => (await a.getVisitLogs(serviceId) as any[]).map(fromVisitLog);
    if (!propertyId) return slow();
    return fastRead(async () => {
      const raw = (await a.getScheduleForProperties([propertyId])) as { visits: any[] };
      return raw.visits.map(fromVisitLog)
        .filter((v) => v.serviceId === serviceId)
        .sort((x, y) => y.visitDate.localeCompare(x.visitDate));
    }, slow);
  },

  /** Build a buyer-facing summary for a service + its visit log. */
  toSummary(svc: RecurringService, visits: VisitLog[]): RecurringServiceSummary {
    const sorted = [...visits].sort((a, b) => b.visitDate.localeCompare(a.visitDate));
    return {
      serviceType:   SERVICE_TYPE_LABELS[svc.serviceType] ?? svc.serviceType,
      providerName:  svc.providerName,
      frequency:     FREQUENCY_LABELS[svc.frequency] ?? svc.frequency,
      status:        svc.status,
      startDate:     svc.startDate,
      lastVisitDate: sorted[0]?.visitDate,
      totalVisits:   visits.length,
    };
  },

  reset() {
    getActor.reset();
    mockServices.length = 0;
    mockVisits.length = 0;
  },
  };
}

export const recurringService = createRecurringService();
