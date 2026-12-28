import { describe, it, expect, beforeEach, vi } from "vitest";

// ─── Stateful mock actor for the job canister ─────────────────────────────────
// Mirrors the in-memory mock that used to live inside job.ts.

let _mockJobs: any[] = [];
let _jobCounter = 0;

function makeRawJob(overrides: any = {}): any {
  _jobCounter++;
  const now = BigInt(Date.now()) * 1_000_000n;
  return {
    id:               `job-${_jobCounter}`,
    propertyId:       "prop-1",
    homeowner:        { toText: () => "local" },
    contractor:       [],
    serviceType:      { HVAC: null },
    title:            "HVAC",
    description:      "",
    contractorName:   [],
    amount:           BigInt(0),
    completedDate:    now,
    permitNumber:     [],
    warrantyMonths:   [],
    isDiy:            false,
    status:           { Pending: null },
    verified:         false,
    homeownerSigned:  false,
    contractorSigned: false,
    createdAt:        now,
    sourceQuoteId:    [],
    ...overrides,
  };
}

const mockJobActor = {
  updateJob: vi.fn(async (jobId: string, title: string, serviceType: any, description: string,
    contractorName: any[], amount: bigint, completedDate: bigint,
    permitNumber: any[], warrantyMonths: any[], isDiy: boolean) => {
    const i = _mockJobs.findIndex((j) => j.id === jobId);
    if (i < 0) return { err: { NotFound: null } };
    if (_mockJobs[i].homeownerSigned) return { err: { InvalidInput: "This record has been signed and can't be edited" } };
    _mockJobs[i] = { ..._mockJobs[i], title, serviceType, description, contractorName, amount, completedDate, permitNumber, warrantyMonths, isDiy, contractorSigned: isDiy };
    return { ok: _mockJobs[i] };
  }),

  createJob: vi.fn(async (propertyId: string, title: string, serviceType: any, description: string,
    contractorName: any[], amount: bigint, completedDate: bigint,
    permitNumber: any[], warrantyMonths: any[], isDiy: boolean, sourceQuoteId: any[]) => {
    const raw = makeRawJob({
      propertyId, title, serviceType, description,
      contractorName: contractorName.length ? contractorName : [],
      amount,
      completedDate,
      permitNumber: permitNumber.length ? permitNumber : [],
      warrantyMonths: warrantyMonths.length ? warrantyMonths : [],
      isDiy,
      status: isDiy ? { Pending: null } : { Pending: null },
      contractorSigned: isDiy,
      sourceQuoteId: sourceQuoteId.length ? sourceQuoteId : [],
    });
    _mockJobs.push(raw);
    return { ok: raw };
  }),

  getJobsForProperty: vi.fn(async (propertyId: string) => {
    const jobs = _mockJobs.filter((j) => j.propertyId === propertyId);
    return { ok: jobs };
  }),

  getJobsForProperties: vi.fn(async (propertyIds: string[]) =>
    _mockJobs.filter((j) => propertyIds.includes(j.propertyId))
  ),

  updateJobStatus: vi.fn(async (jobId: string, status: any) => {
    const job = _mockJobs.find((j) => j.id === jobId);
    if (!job) return { err: { NotFound: null } };
    job.status = status;
    return { ok: job };
  }),

  verifyJob: vi.fn(async (jobId: string) => {
    const job = _mockJobs.find((j) => j.id === jobId);
    if (!job) return { err: { NotFound: null } };
    job.homeownerSigned = true;
    if (job.isDiy || job.contractorSigned) {
      job.contractorSigned = true;
      job.verified = true;
      job.status = { Verified: null };
    }
    return { ok: job };
  }),

  linkContractor: vi.fn(async (jobId: string, principal: any) => {
    const job = _mockJobs.find((j) => j.id === jobId);
    if (!job) return { err: { NotFound: null } };
    job.contractor = [principal];
    return { ok: job };
  }),

  getJobsPendingMySignature: vi.fn(async () => {
    return [];
  }),

  getCertificationData: vi.fn(async (propertyId: string) => {
    const KEY_SYSTEMS = new Set(["HVAC", "Roofing", "Plumbing", "Electrical"]);
    const verified = _mockJobs.filter((j) => j.propertyId === propertyId && j.verified);
    const keySystems = [...new Set(
      verified
        .map((j) => Object.keys(j.serviceType)[0])
        .filter((k) => KEY_SYSTEMS.has(k))
    )];
    return {
      verifiedJobCount:   BigInt(verified.length),
      verifiedKeySystems: keySystems,
      meetsStructural:    verified.length >= 3 && keySystems.length >= 2,
    };
  }),

  createInviteToken: vi.fn(async (jobId: string, _address: string) => {
    return { ok: `MOCK_INV_${jobId}` };
  }),

  getJobByInviteToken: vi.fn(async (_token: string) => {
    return {
      ok: {
        jobId:           "MOCK_JOB",
        title:           "HVAC",
        serviceType:     { HVAC: null },
        description:     "Mock job",
        amount:          BigInt(120_000),
        completedDate:   BigInt(Date.now()) * 1_000_000n,
        propertyAddress: "123 Main St",
        contractorName:  [],
        expiresAt:       BigInt(Date.now() + 7 * 86_400_000) * 1_000_000n,
        alreadySigned:   false,
      },
    };
  }),

  redeemInviteToken: vi.fn(async (_token: string) => {
    return {
      ok: makeRawJob({
        id:               "MOCK_JOB",
        verified:         true,
        homeownerSigned:  true,
        contractorSigned: true,
        status:           { Verified: null },
      }),
    };
  }),

  getReferralJobs: vi.fn(async () => ({ ok: [] })),

  getMyReferralJobs: vi.fn(async () => {
    return _mockJobs.filter((j) => Array.isArray(j.sourceQuoteId) && j.sourceQuoteId.length > 0);
  }),

  createJobProposal: vi.fn(async (propertyId: string, title: string, serviceType: any, description: string,
    contractorName: any[], amount: bigint, completedDate: bigint,
    permitNumber: any[], warrantyMonths: any[]) => {
    const raw = makeRawJob({
      propertyId, title, serviceType, description,
      contractorName: contractorName.length ? contractorName : [],
      amount,
      completedDate,
      permitNumber: permitNumber.length ? permitNumber : [],
      warrantyMonths: warrantyMonths.length ? warrantyMonths : [],
      isDiy: false,
      status: { PendingHomeownerApproval: null },
      contractorSigned: true,
      homeownerSigned: false,
    });
    _mockJobs.push(raw);
    return { ok: raw };
  }),

  getPendingProposals: vi.fn(async () => {
    return _mockJobs.filter((j) => "PendingHomeownerApproval" in j.status);
  }),

  approveJobProposal: vi.fn(async (jobId: string) => {
    const job = _mockJobs.find((j) => j.id === jobId);
    if (!job) return { err: { NotFound: null } };
    job.homeownerSigned = true;
    job.status = { Pending: null };
    return { ok: job };
  }),

  rejectJobProposal: vi.fn(async (jobId: string) => {
    const idx = _mockJobs.findIndex((j) => j.id === jobId);
    if (idx === -1) return { err: { NotFound: null } };
    _mockJobs.splice(idx, 1);
    return { ok: null };
  }),

  // #713: improvement/repair marks, keyed by job id.
  _costCategories: new Map<string, any>(),
  setJobCostCategory: vi.fn(async (jobId: string, category: any[]) => {
    if (!_mockJobs.some((j) => j.id === jobId)) return { err: { NotFound: null } };
    if (category.length) mockJobActor._costCategories.set(jobId, category[0]);
    else mockJobActor._costCategories.delete(jobId);
    return { ok: null };
  }),
  getJobCostCategories: vi.fn(async (propertyIds: string[]) =>
    _mockJobs
      .filter((j) => propertyIds.includes(j.propertyId) && mockJobActor._costCategories.has(j.id))
      .map((j) => [j.id, mockJobActor._costCategories.get(j.id)])
  ),

  // #716: permit status and close-out papers, keyed by job id.
  _closeouts: new Map<string, { permitStatus: any[]; papers: any[] }>(),
  setPermitStatus: vi.fn(async (jobId: string, status: any[]) => {
    if (!_mockJobs.some((j) => j.id === jobId)) return { err: { NotFound: null } };
    const c = mockJobActor._closeouts.get(jobId) ?? { permitStatus: [], papers: [] };
    mockJobActor._closeouts.set(jobId, { ...c, permitStatus: status });
    return { ok: null };
  }),
  addJobPaper: vi.fn(async (jobId: string, kind: any, photoId: string) => {
    if (!_mockJobs.some((j) => j.id === jobId)) return { err: { NotFound: null } };
    const c = mockJobActor._closeouts.get(jobId) ?? { permitStatus: [], papers: [] };
    const paper = { kind, photoId, addedBy: { toText: () => "local" }, addedAt: 1_700_000_000_000_000_000n };
    mockJobActor._closeouts.set(jobId, { ...c, papers: [...c.papers.filter((p) => p.photoId !== photoId), paper] });
    return { ok: null };
  }),
  removeJobPaper: vi.fn(async (jobId: string, photoId: string) => {
    const c = mockJobActor._closeouts.get(jobId);
    if (!c || !c.papers.some((p) => p.photoId === photoId)) return { err: { NotFound: null } };
    mockJobActor._closeouts.set(jobId, { ...c, papers: c.papers.filter((p) => p.photoId !== photoId) });
    return { ok: null };
  }),
  getJobCloseouts: vi.fn(async (propertyIds: string[]) =>
    _mockJobs
      .filter((j) => propertyIds.includes(j.propertyId) && mockJobActor._closeouts.has(j.id))
      .map((j) => ({ jobId: j.id, ...mockJobActor._closeouts.get(j.id)! }))
      .filter((c) => c.permitStatus.length > 0 || c.papers.length > 0)
  ),

  getJobSnapshotsForProperty: vi.fn(async (propertyId: string) => {
    const secsPerYear = 31_536_000;
    return _mockJobs
      .filter((j) => j.propertyId === propertyId)
      .map((j) => {
        const secsSince1970 = Number(j.completedDate) / 1_000_000;
        const completedYear = 1970 + Math.floor(secsSince1970 / secsPerYear);
        const serviceTypeKey = Object.keys(j.serviceType)[0];
        return {
          serviceType:   serviceTypeKey,
          completedYear: BigInt(completedYear),
          amountCents:   j.amount,
          isDiy:         j.isDiy,
          isVerified:    j.verified,
        };
      });
  }),
};

vi.mock("@/services/actor", () => ({
  getAgent: vi.fn().mockResolvedValue({}),
}));
vi.mock("@icp-sdk/core/agent", () => ({
  Actor: { createActor: vi.fn(() => mockJobActor) },
}));
vi.mock("@icp-sdk/core/principal", () => ({
  Principal: { fromText: vi.fn((t: string) => ({ toText: () => t })) },
}));

import { jobService, isInsuranceRelevant, isEditableRecord, INSURANCE_SERVICE_TYPES } from "@/services/job";
import { jobToInput } from "@/services/report";
import { computeScore } from "@/services/scoreService";
import type { Job } from "@/services/job";

// Ensure Date.now() always increments so consecutive create() calls get unique IDs.
let _nowCounter = 1_000_000_000;
vi.spyOn(Date, "now").mockImplementation(() => ++_nowCounter);

// Reset global mock state before each test so tests are isolated.
beforeEach(() => {
  _mockJobs = [];
  _jobCounter = 0;
  jobService.reset();
});

// ─── Fixtures ─────────────────────────────────────────────────────────────────

function makeJob(overrides: Partial<Job> = {}): Job {
  return {
    id:               "1",
    propertyId:       "prop-1",
    homeowner:        "test-principal",
    serviceType:      "HVAC",
    amount:           120_000,   // cents
    date:             "2024-06-15",
    description:      "HVAC replacement",
    isDiy:            false,
    status:           "verified",
    verified:         true,
    homeownerSigned:  true,
    contractorSigned: true,
    photos:           [],
    createdAt:        Date.now(),
    ...overrides,
  };
}

// ─── getTotalValue ────────────────────────────────────────────────────────────

describe("jobService.getTotalValue", () => {
  it("returns 0 for empty array", () => {
    expect(jobService.getTotalValue([])).toBe(0);
  });

  it("sums all amounts in cents", () => {
    const jobs = [
      makeJob({ amount: 120_000 }),
      makeJob({ amount: 850_000 }),
      makeJob({ amount:  65_000 }),
    ];
    expect(jobService.getTotalValue(jobs)).toBe(1_035_000);
  });

  it("handles a single job", () => {
    expect(jobService.getTotalValue([makeJob({ amount: 999 })])).toBe(999);
  });
});

// ─── getVerifiedCount ─────────────────────────────────────────────────────────

describe("jobService.getVerifiedCount", () => {
  it("returns 0 when no jobs are verified", () => {
    const jobs = [makeJob({ status: "pending" }), makeJob({ status: "completed" })];
    expect(jobService.getVerifiedCount(jobs)).toBe(0);
  });

  it("counts only verified jobs", () => {
    const jobs = [
      makeJob({ status: "verified"  }),
      makeJob({ status: "pending"   }),
      makeJob({ status: "verified"  }),
      makeJob({ status: "completed" }),
    ];
    expect(jobService.getVerifiedCount(jobs)).toBe(2);
  });

  it("returns total when all jobs are verified", () => {
    const jobs = [
      makeJob({ status: "verified" }),
      makeJob({ status: "verified" }),
    ];
    expect(jobService.getVerifiedCount(jobs)).toBe(2);
  });
});

// ─── isDiy ────────────────────────────────────────────────────────────────────

describe("jobService.isDiy", () => {
  it("returns true for DIY jobs", () => {
    expect(jobService.isDiy(makeJob({ isDiy: true }))).toBe(true);
  });

  it("returns false for contractor jobs", () => {
    expect(jobService.isDiy(makeJob({ isDiy: false }))).toBe(false);
  });
});

// ─── score delta path (regression: #181 — getAll always returned []) ─────────
// JobCreatePage now calls getByProperty(propertyId) after a successful create.
// These tests verify that path produces a real score, not the old always-0 result.

describe("score delta — getByProperty feeds computeScore", () => {
  beforeEach(() => jobService.reset());

  it("computeScore returns > 0 after creating a valued job", async () => {
    await jobService.create({
      propertyId:  "score-delta-prop",
      serviceType: "HVAC",
      amount:      500_000,   // $5,000
      date:        "2024-01-01",
      description: "New HVAC unit",
      isDiy:       false,
    });
    const jobs = await jobService.getByProperty("score-delta-prop");
    expect(jobs).toHaveLength(1);
    expect(computeScore(jobs, [])).toBeGreaterThan(0);
  });

  it("computeScore returns 0 for a property with no jobs", async () => {
    const jobs = await jobService.getByProperty("score-delta-empty");
    expect(jobs).toHaveLength(0);
    expect(computeScore(jobs, [])).toBe(0);
  });

  it("score increases as more jobs are added to a property", async () => {
    await jobService.create({ propertyId: "score-grow", serviceType: "HVAC",    amount: 250_000, date: "2024-01-01", description: "d", isDiy: false });
    const after1 = computeScore(await jobService.getByProperty("score-grow"), []);

    await jobService.create({ propertyId: "score-grow", serviceType: "Roofing", amount: 500_000, date: "2024-02-01", description: "d", isDiy: false });
    const after2 = computeScore(await jobService.getByProperty("score-grow"), []);

    expect(after2).toBeGreaterThan(after1);
  });

  it("jobs for a different property do not affect the score", async () => {
    await jobService.create({ propertyId: "score-iso-A", serviceType: "HVAC", amount: 500_000, date: "2024-01-01", description: "d", isDiy: false });
    await jobService.create({ propertyId: "score-iso-B", serviceType: "HVAC", amount: 500_000, date: "2024-01-01", description: "d", isDiy: false });

    const scoreA = computeScore(await jobService.getByProperty("score-iso-A"), []);
    const scoreB = computeScore(await jobService.getByProperty("score-iso-B"), []);
    const scoreEmpty = computeScore(await jobService.getByProperty("score-iso-none"), []);

    expect(scoreA).toBeGreaterThan(0);
    expect(scoreB).toBeGreaterThan(0);
    expect(scoreEmpty).toBe(0);
  });
});

// ─── Mock-store lifecycle tests ───────────────────────────────────────────────
// Each describe block uses a unique propertyId so MOCK_JOBS doesn't bleed between suites
// (reset() only clears _actor, not MOCK_JOBS).

describe("jobService.create", () => {
  beforeEach(() => jobService.reset());

  it("returns a job with default fields", async () => {
    const job = await jobService.create({
      propertyId:  "create-prop-1",
      serviceType: "Plumbing",
      amount:      50_000,
      date:        "2024-05-01",
      description: "Fix leak",
      isDiy:       false,
    });
    expect(job.status).toBe("pending");
    expect(job.verified).toBe(false);
    expect(job.homeownerSigned).toBe(false);
    // photos is always [] on the Job record itself — photos live in the photo canister
    // and are retrieved separately via photoService.upload / getByJob, not embedded here.
    expect(job.photos).toEqual([]);
    expect(typeof job.id).toBe("string");
  });

  it("sets contractorSigned=true for DIY jobs", async () => {
    const job = await jobService.create({
      propertyId:  "create-prop-1",
      serviceType: "Painting",
      amount:      10_000,
      date:        "2024-06-01",
      description: "Painted walls",
      isDiy:       true,
    });
    expect(job.contractorSigned).toBe(true);
    expect(job.isDiy).toBe(true);
  });

  it("sets contractorSigned=false for contractor jobs", async () => {
    const job = await jobService.create({
      propertyId:   "create-prop-1",
      serviceType:  "HVAC",
      amount:       200_000,
      date:         "2024-07-01",
      description:  "New unit",
      isDiy:        false,
      contractorName: "Cool Air Inc",
    });
    expect(job.contractorSigned).toBe(false);
    expect(job.contractorName).toBe("Cool Air Inc");
  });

  it("stores optional permit and warranty fields", async () => {
    const job = await jobService.create({
      propertyId:    "create-prop-1",
      serviceType:   "Electrical",
      amount:        30_000,
      date:          "2024-08-01",
      description:   "Panel upgrade",
      isDiy:         false,
      permitNumber:  "ELEC-2024-99",
      warrantyMonths: 12,
    });
    expect(job.permitNumber).toBe("ELEC-2024-99");
    expect(job.warrantyMonths).toBe(12);
  });
});

describe("jobService.getByProperty", () => {
  beforeEach(() => jobService.reset());

  it("returns empty array when no jobs exist for a property", async () => {
    const result = await jobService.getByProperty("gbp-prop-no-match");
    expect(result).toEqual([]);
  });

  it("returns only jobs matching the requested propertyId", async () => {
    await jobService.create({ propertyId: "gbp-prop-A", serviceType: "HVAC",    amount: 1_000, date: "2024-01-01", description: "d", isDiy: false });
    await jobService.create({ propertyId: "gbp-prop-B", serviceType: "Roofing", amount: 2_000, date: "2024-01-02", description: "d", isDiy: false });
    await jobService.create({ propertyId: "gbp-prop-A", serviceType: "Plumbing",amount: 3_000, date: "2024-01-03", description: "d", isDiy: false });

    const result = await jobService.getByProperty("gbp-prop-A");
    expect(result).toHaveLength(2);
    result.forEach((j) => expect(j.propertyId).toBe("gbp-prop-A"));
  });
});

describe("jobService.updateJob", () => {
  it("sends every field to the canister and returns the corrected record", async () => {
    const created = await jobService.create({ propertyId: "edit-prop", serviceType: "HVAC", amount: 10_000, date: "2024-01-01", description: "old", isDiy: false, contractorName: "Cool Air" });
    const updated = await jobService.updateJob(created.id, {
      serviceType: "Plumbing", amount: 25_000, date: "2024-02-01", description: "new", isDiy: false,
      contractorName: "Pipe Co", permitNumber: "P-1", warrantyMonths: 12,
    });
    expect(updated.serviceType).toBe("Plumbing");
    expect(updated.amount).toBe(25_000);
    expect(updated.description).toBe("new");
    expect(updated.contractorName).toBe("Pipe Co");
    const args = mockJobActor.updateJob.mock.calls[mockJobActor.updateJob.mock.calls.length - 1];
    expect(args[0]).toBe(created.id);
    expect(args[4]).toEqual(["Pipe Co"]);
    expect(args[7]).toEqual(["P-1"]);
    expect(args[8]).toEqual([12n]);
  });

  it("drops the contractor name for a DIY record", async () => {
    const created = await jobService.create({ propertyId: "edit-prop", serviceType: "HVAC", amount: 10_000, date: "2024-01-01", description: "d", isDiy: false, contractorName: "Cool Air" });
    await jobService.updateJob(created.id, { serviceType: "HVAC", amount: 0, date: "2024-01-01", description: "d", isDiy: true, contractorName: "Cool Air" });
    expect(mockJobActor.updateJob.mock.calls[mockJobActor.updateJob.mock.calls.length - 1][4]).toEqual([]);
  });

  it("surfaces the canister's refusal for a signed record", async () => {
    const created = await jobService.create({ propertyId: "edit-prop", serviceType: "HVAC", amount: 10_000, date: "2024-01-01", description: "d", isDiy: false, contractorName: "A" });
    _mockJobs.find((j) => j.id === created.id).homeownerSigned = true;
    await expect(jobService.updateJob(created.id, { serviceType: "HVAC", amount: 1, date: "2024-01-01", description: "d", isDiy: false, contractorName: "A" }))
      .rejects.toThrow(/signed/);
  });
});

describe("isEditableRecord", () => {
  const base = { verified: false, homeownerSigned: false, contractorSigned: false, isDiy: false, contractor: undefined };
  it("allows an unsigned record, including a DIY one with its pre-signed contractor slot", () => {
    expect(isEditableRecord(base)).toBe(true);
    expect(isEditableRecord({ ...base, isDiy: true, contractorSigned: true })).toBe(true);
  });
  it("refuses once anyone signed, a contractor is linked or it is verified", () => {
    expect(isEditableRecord({ ...base, homeownerSigned: true })).toBe(false);
    expect(isEditableRecord({ ...base, contractorSigned: true })).toBe(false);
    expect(isEditableRecord({ ...base, contractor: "abc" })).toBe(false);
    expect(isEditableRecord({ ...base, verified: true })).toBe(false);
  });
});

describe("jobService.updateJobStatus", () => {
  beforeEach(() => jobService.reset());

  it("transitions through all four status values", async () => {
    const created = await jobService.create({ propertyId: "ust-prop-1", serviceType: "Flooring", amount: 8_000, date: "2024-01-01", description: "d", isDiy: false });
    for (const status of ["pending", "in_progress", "completed", "verified"] as const) {
      const j = await jobService.updateJobStatus(created.id, status);
      expect(j.status).toBe(status);
    }
  });

  it("throws for an unknown id", async () => {
    await expect(jobService.updateJobStatus("bad-id", "completed"))
      .rejects.toThrow();
  });
});

describe("jobService.verifyJob", () => {
  beforeEach(() => jobService.reset());

  it("fully verifies a DIY job on first call", async () => {
    const created = await jobService.create({ propertyId: "vj-prop-diy", serviceType: "Painting", amount: 1_000, date: "2024-01-01", description: "d", isDiy: true });
    const verified = await jobService.verifyJob(created.id);
    expect(verified.homeownerSigned).toBe(true);
    expect(verified.contractorSigned).toBe(true);
    expect(verified.verified).toBe(true);
    expect(verified.status).toBe("verified");
  });

  it("only sets homeownerSigned for a non-DIY job (contractor still unsigned)", async () => {
    const created = await jobService.create({ propertyId: "vj-prop-con", serviceType: "HVAC", amount: 1_000, date: "2024-01-01", description: "d", isDiy: false });
    const result = await jobService.verifyJob(created.id);
    expect(result.homeownerSigned).toBe(true);
    expect(result.contractorSigned).toBe(false);
    expect(result.verified).toBe(false);
  });

  it("throws for an unknown id", async () => {
    await expect(jobService.verifyJob("ghost-id")).rejects.toThrow();
  });
});

describe("jobService.linkContractor", () => {
  beforeEach(() => jobService.reset());

  it("sets the contractor field on a job", async () => {
    const created = await jobService.create({ propertyId: "lc-prop-1", serviceType: "Plumbing", amount: 1_000, date: "2024-01-01", description: "d", isDiy: false });
    const linked = await jobService.linkContractor(created.id, "contractor-principal-123");
    expect(linked.contractor).toBe("contractor-principal-123");
  });

  it("throws for an unknown id", async () => {
    await expect(jobService.linkContractor("no-such-id", "p")).rejects.toThrow();
  });
});

describe("jobService.getJobsPendingMySignature", () => {
  it("returns empty array when no canister ID is configured", async () => {
    const result = await jobService.getJobsPendingMySignature();
    expect(result).toEqual([]);
  });
});

describe("jobService.getCertificationData", () => {
  beforeEach(() => jobService.reset());

  it("returns zeros for a property with no jobs", async () => {
    const data = await jobService.getCertificationData("cert-prop-empty");
    expect(data.verifiedJobCount).toBe(0);
    expect(data.verifiedKeySystems).toEqual([]);
    expect(data.meetsStructural).toBe(false);
  });

  it("does not count unverified jobs", async () => {
    await jobService.create({ propertyId: "cert-prop-unver", serviceType: "HVAC", amount: 1_000, date: "2024-01-01", description: "d", isDiy: false });
    const data = await jobService.getCertificationData("cert-prop-unver");
    expect(data.verifiedJobCount).toBe(0);
    expect(data.meetsStructural).toBe(false);
  });

  it("meetsStructural=false with fewer than 3 verified jobs", async () => {
    const j1 = await jobService.create({ propertyId: "cert-prop-few", serviceType: "HVAC",    amount: 1_000, date: "2024-01-01", description: "d", isDiy: true });
    const j2 = await jobService.create({ propertyId: "cert-prop-few", serviceType: "Roofing", amount: 2_000, date: "2024-01-02", description: "d", isDiy: true });
    await jobService.verifyJob(j1.id);
    await jobService.verifyJob(j2.id);
    const data = await jobService.getCertificationData("cert-prop-few");
    expect(data.verifiedJobCount).toBe(2);
    expect(data.meetsStructural).toBe(false);
  });

  it("meetsStructural=true with 3 verified DIY jobs across 2+ key systems", async () => {
    const j1 = await jobService.create({ propertyId: "cert-prop-full", serviceType: "HVAC",      amount: 1_000, date: "2024-01-01", description: "d", isDiy: true });
    const j2 = await jobService.create({ propertyId: "cert-prop-full", serviceType: "Roofing",   amount: 2_000, date: "2024-01-02", description: "d", isDiy: true });
    const j3 = await jobService.create({ propertyId: "cert-prop-full", serviceType: "Electrical", amount: 3_000, date: "2024-01-03", description: "d", isDiy: true });
    await jobService.verifyJob(j1.id);
    await jobService.verifyJob(j2.id);
    await jobService.verifyJob(j3.id);
    const data = await jobService.getCertificationData("cert-prop-full");
    expect(data.verifiedJobCount).toBe(3);
    expect(data.verifiedKeySystems.length).toBeGreaterThanOrEqual(2);
    expect(data.meetsStructural).toBe(true);
  });

  it("only counts KEY_SYSTEMS (HVAC, Roofing, Plumbing, Electrical) in verifiedKeySystems", async () => {
    const j1 = await jobService.create({ propertyId: "cert-prop-keys", serviceType: "Painting", amount: 1_000, date: "2024-01-01", description: "d", isDiy: true });
    const j2 = await jobService.create({ propertyId: "cert-prop-keys", serviceType: "HVAC",     amount: 2_000, date: "2024-01-02", description: "d", isDiy: true });
    const j3 = await jobService.create({ propertyId: "cert-prop-keys", serviceType: "Roofing",  amount: 3_000, date: "2024-01-03", description: "d", isDiy: true });
    await jobService.verifyJob(j1.id);
    await jobService.verifyJob(j2.id);
    await jobService.verifyJob(j3.id);
    const data = await jobService.getCertificationData("cert-prop-keys");
    expect(data.verifiedKeySystems).not.toContain("Painting");
    expect(data.verifiedKeySystems).toContain("HVAC");
    expect(data.verifiedKeySystems).toContain("Roofing");
  });
});

// ─── isInsuranceRelevant ──────────────────────────────────────────────────────

describe("isInsuranceRelevant", () => {
  it("returns true for all five insurance-relevant service types", () => {
    const relevant = ["Roofing", "HVAC", "Electrical", "Plumbing", "Foundation"];
    relevant.forEach((t) => expect(isInsuranceRelevant(t)).toBe(true));
  });

  it("returns false for non-insurance service types", () => {
    const irrelevant = ["Painting", "Flooring", "Landscaping", "Windows"];
    irrelevant.forEach((t) => expect(isInsuranceRelevant(t)).toBe(false));
  });
});

describe("INSURANCE_SERVICE_TYPES", () => {
  it("contains exactly the five expected types", () => {
    expect(INSURANCE_SERVICE_TYPES.has("Roofing")).toBe(true);
    expect(INSURANCE_SERVICE_TYPES.has("HVAC")).toBe(true);
    expect(INSURANCE_SERVICE_TYPES.has("Electrical")).toBe(true);
    expect(INSURANCE_SERVICE_TYPES.has("Plumbing")).toBe(true);
    expect(INSURANCE_SERVICE_TYPES.has("Foundation")).toBe(true);
  });

  it("does not contain non-insurance types", () => {
    expect(INSURANCE_SERVICE_TYPES.has("Painting")).toBe(false);
    expect(INSURANCE_SERVICE_TYPES.has("Flooring")).toBe(false);
  });
});

// ─── createInviteToken ────────────────────────────────────────────────────────

describe("jobService.createInviteToken", () => {
  it("returns a MOCK_INV_ prefixed token in mock mode", async () => {
    const token = await jobService.createInviteToken("job-abc", "123 Main St");
    expect(token).toBe("MOCK_INV_job-abc");
  });
});

// ─── getJobByInviteToken ──────────────────────────────────────────────────────

describe("jobService.getJobByInviteToken", () => {
  it("returns a preview with jobId, serviceType, and amount in mock mode", async () => {
    const preview = await jobService.getJobByInviteToken("any-token");
    expect(preview.jobId).toBe("MOCK_JOB");
    expect(typeof preview.serviceType).toBe("string");
    expect(preview.amount).toBeGreaterThan(0);
    expect(preview.alreadySigned).toBe(false);
    expect(preview.expiresAt).toBeGreaterThan(Date.now());
  });
});

// ─── redeemInviteToken ────────────────────────────────────────────────────────

describe("jobService.redeemInviteToken", () => {
  it("returns a mock verified job in mock mode", async () => {
    const job = await jobService.redeemInviteToken("any-token", {
      contractorName: "Jane Contractor",
      phone: "+15125551234",
      email: "jane@example.com",
    });
    expect(job.id).toBe("MOCK_JOB");
    expect(job.verified).toBe(true);
    expect(job.homeownerSigned).toBe(true);
    expect(job.contractorSigned).toBe(true);
  });
});

// ─── getReferralJobs ──────────────────────────────────────────────────────────

describe("jobService.getReferralJobs", () => {
  it("returns empty array in mock mode (no canister ID)", async () => {
    const result = await jobService.getReferralJobs();
    expect(result).toEqual([]);
  });
});

// ─── getMyReferralJobs ────────────────────────────────────────────────────────

describe("jobService.getMyReferralJobs", () => {
  beforeEach(() => jobService.reset());

  it("returns empty array when no jobs exist", async () => {
    const result = await jobService.getMyReferralJobs();
    expect(result).toEqual([]);
  });

  it("returns only jobs sourced via a HomeGentic quote request", async () => {
    await jobService.create({
      propertyId: "mrj-prop-1", serviceType: "HVAC", amount: 100_000,
      date: "2024-01-01", description: "Referred job", isDiy: false,
      sourceQuoteId: "QUOTE-1",
    });
    await jobService.create({
      propertyId: "mrj-prop-1", serviceType: "Roofing", amount: 50_000,
      date: "2024-01-02", description: "Direct job, not sourced via a quote", isDiy: false,
    });

    const result = await jobService.getMyReferralJobs();
    expect(result).toHaveLength(1);
    expect(result[0].sourceQuoteId).toBe("QUOTE-1");
    expect(result[0].description).toBe("Referred job");
  });

  it("does not include a job with an empty sourceQuoteId", async () => {
    await jobService.create({
      propertyId: "mrj-prop-2", serviceType: "Plumbing", amount: 20_000,
      date: "2024-01-01", description: "Edge case", isDiy: false,
      sourceQuoteId: "",
    });
    const result = await jobService.getMyReferralJobs();
    expect(result).toEqual([]);
  });
});

// ─── createJobProposal ────────────────────────────────────────────────────────

describe("jobService.createJobProposal", () => {
  beforeEach(() => jobService.reset());

  it("creates a proposal with status pending_homeowner_approval", async () => {
    const proposal = await jobService.createJobProposal({
      propertyId:     "proposal-prop-1",
      serviceType:    "Plumbing",
      description:    "Fix kitchen leak",
      contractorName: "Pipes Inc",
      amountCents:    35_000,
      completedDate:  "2024-09-01",
    });
    expect(proposal.status).toBe("pending_homeowner_approval");
    expect(proposal.contractorSigned).toBe(true);
    expect(proposal.homeownerSigned).toBe(false);
    expect(proposal.isDiy).toBe(false);
    expect(proposal.contractorName).toBe("Pipes Inc");
    expect(proposal.amount).toBe(35_000);
  });

  it("stores optional permit and warranty on proposal", async () => {
    const proposal = await jobService.createJobProposal({
      propertyId:     "proposal-prop-2",
      serviceType:    "Electrical",
      description:    "Panel upgrade",
      contractorName: "Sparks LLC",
      amountCents:    75_000,
      completedDate:  "2024-10-01",
      permitNumber:   "ELEC-2024-77",
      warrantyMonths: 24,
    });
    expect(proposal.permitNumber).toBe("ELEC-2024-77");
    expect(proposal.warrantyMonths).toBe(24);
  });
});

// ─── getPendingProposals ──────────────────────────────────────────────────────

describe("jobService.getPendingProposals", () => {
  beforeEach(() => jobService.reset());

  it("returns empty array when no proposals exist", async () => {
    const result = await jobService.getPendingProposals();
    expect(result).toEqual([]);
  });

  it("returns only jobs with pending_homeowner_approval status", async () => {
    await jobService.create({ propertyId: "pp-prop-1", serviceType: "HVAC", amount: 1_000, date: "2024-01-01", description: "d", isDiy: false });
    await jobService.createJobProposal({ propertyId: "pp-prop-1", serviceType: "Roofing", description: "d", contractorName: "X", amountCents: 5_000, completedDate: "2024-01-02" });
    const proposals = await jobService.getPendingProposals();
    expect(proposals.every((j) => j.status === "pending_homeowner_approval")).toBe(true);
    expect(proposals.length).toBeGreaterThanOrEqual(1);
  });
});

// ─── approveJobProposal ───────────────────────────────────────────────────────

describe("jobService.approveJobProposal", () => {
  beforeEach(() => jobService.reset());

  it("sets homeownerSigned=true and status='pending' on approval", async () => {
    const proposal = await jobService.createJobProposal({
      propertyId: "approve-prop-1", serviceType: "Plumbing", description: "d",
      contractorName: "X", amountCents: 10_000, completedDate: "2024-01-01",
    });
    const approved = await jobService.approveJobProposal(proposal.id);
    expect(approved.homeownerSigned).toBe(true);
    expect(approved.status).toBe("pending");
  });

  it("throws for an unknown proposal id", async () => {
    await expect(jobService.approveJobProposal("ghost-id")).rejects.toThrow();
  });
});

// ─── rejectJobProposal ────────────────────────────────────────────────────────

describe("jobService.rejectJobProposal", () => {
  beforeEach(() => jobService.reset());

  it("removes the proposal from the store on rejection", async () => {
    const proposal = await jobService.createJobProposal({
      propertyId: "reject-prop-1", serviceType: "Roofing", description: "d",
      contractorName: "Y", amountCents: 20_000, completedDate: "2024-01-01",
    });
    await expect(jobService.rejectJobProposal(proposal.id)).resolves.toBeUndefined();
    const proposals = await jobService.getPendingProposals();
    expect(proposals.find((j) => j.id === proposal.id)).toBeUndefined();
  });

  it("throws for an unknown proposal id", async () => {
    await expect(jobService.rejectJobProposal("ghost-id")).rejects.toThrow();
  });
});

// ─── updateJobStatus — pending_homeowner_approval and rejected_by_homeowner ──

describe("jobService.updateJobStatus — extended statuses", () => {
  beforeEach(() => jobService.reset());

  it("transitions to pending_homeowner_approval", async () => {
    const j = await jobService.create({ propertyId: "ext-status-1", serviceType: "Plumbing", amount: 1_000, date: "2024-01-01", description: "d", isDiy: false });
    const updated = await jobService.updateJobStatus(j.id, "pending_homeowner_approval");
    expect(updated.status).toBe("pending_homeowner_approval");
  });

  it("transitions to rejected_by_homeowner", async () => {
    const j = await jobService.create({ propertyId: "ext-status-2", serviceType: "Roofing", amount: 1_000, date: "2024-01-01", description: "d", isDiy: false });
    const updated = await jobService.updateJobStatus(j.id, "rejected_by_homeowner");
    expect(updated.status).toBe("rejected_by_homeowner");
  });
});

// ─── jobToInput adapter ───────────────────────────────────────────────────────

describe("jobToInput (report adapter)", () => {
  it("extracts completedYear from the date string", () => {
    const input = jobToInput(makeJob({ date: "2023-08-20" }));
    expect(input.completedYear).toBe(2023);
  });

  it("uses the verified field when present", () => {
    expect(jobToInput(makeJob({ verified: true  })).isVerified).toBe(true);
    expect(jobToInput(makeJob({ verified: false })).isVerified).toBe(false);
  });

  it("falls back to status === 'verified' when verified field is absent", () => {
    const withoutVerified = makeJob({ status: "verified" });
    delete (withoutVerified as any).verified;
    expect(jobToInput(withoutVerified).isVerified).toBe(true);

    const completed = makeJob({ status: "completed" });
    delete (completed as any).verified;
    expect(jobToInput(completed).isVerified).toBe(false);
  });

  it("explicit verified=false overrides a 'verified' status", () => {
    // verified field is the authoritative signal — status is a display concern
    expect(jobToInput(makeJob({ status: "verified", verified: false })).isVerified).toBe(false);
  });

  it("passes amountCents through unchanged", () => {
    const input = jobToInput(makeJob({ amount: 240_000 }));
    expect(input.amountCents).toBe(240_000);
  });

  it("maps isDiy and contractorName", () => {
    const contractor = jobToInput(makeJob({ isDiy: false, contractorName: "ABC Plumbing" }));
    const diy        = jobToInput(makeJob({ isDiy: true,  contractorName: undefined       }));

    expect(contractor.isDiy).toBe(false);
    expect(contractor.contractorName).toBe("ABC Plumbing");
    expect(diy.isDiy).toBe(true);
    expect(diy.contractorName).toBeUndefined();
  });

  it("maps optional permit and warranty fields", () => {
    const withExtras = jobToInput(makeJob({ permitNumber: "HVAC-001", warrantyMonths: 24 }));
    const noExtras   = jobToInput(makeJob({ permitNumber: undefined,  warrantyMonths: undefined }));

    expect(withExtras.permitNumber).toBe("HVAC-001");
    expect(withExtras.warrantyMonths).toBe(24);
    expect(noExtras.permitNumber).toBeUndefined();
    expect(noExtras.warrantyMonths).toBeUndefined();
  });
});

// ─── getJobSnapshotsForProperty ────────────────────────────────────────────────

describe("jobService.getJobSnapshotsForProperty", () => {
  it("returns empty array when property has no jobs", async () => {
    const snapshots = await jobService.getJobSnapshotsForProperty("prop-no-jobs");
    expect(snapshots).toEqual([]);
  });

  it("returns a snapshot for each job belonging to the property", async () => {
    await jobService.create({ propertyId: "prop-snap", serviceType: "HVAC",    amount: 120_000, date: "2023-06-15", description: "", isDiy: false, contractorName: "X" });
    await jobService.create({ propertyId: "prop-snap", serviceType: "Roofing", amount: 800_000, date: "2022-04-01", description: "", isDiy: false, contractorName: "Y" });
    await jobService.create({ propertyId: "other-prop", serviceType: "Plumbing", amount: 50_000, date: "2024-01-01", description: "", isDiy: true });

    const snapshots = await jobService.getJobSnapshotsForProperty("prop-snap");
    expect(snapshots).toHaveLength(2);
    expect(snapshots.every((s) => typeof s.serviceType === "string")).toBe(true);
    expect(snapshots.every((s) => typeof s.completedYear === "number")).toBe(true);
    expect(snapshots.every((s) => typeof s.amountCents === "number")).toBe(true);
    expect(snapshots.every((s) => typeof s.isDiy === "boolean")).toBe(true);
    expect(snapshots.every((s) => typeof s.isVerified === "boolean")).toBe(true);
  });

  it("serviceType is a plain string (not a Candid variant object)", async () => {
    await jobService.create({ propertyId: "prop-stype", serviceType: "Electrical", amount: 30_000, date: "2024-01-01", description: "", isDiy: false, contractorName: "Z" });

    const snapshots = await jobService.getJobSnapshotsForProperty("prop-stype");
    expect(snapshots[0].serviceType).toBe("Electrical");
  });

  it("isVerified reflects verified status", async () => {
    const job = await jobService.create({ propertyId: "prop-verify", serviceType: "HVAC", amount: 10_000, date: "2024-01-01", description: "", isDiy: true });
    await jobService.verifyJob(job.id);

    const snapshots = await jobService.getJobSnapshotsForProperty("prop-verify");
    expect(snapshots[0].isVerified).toBe(true);
  });

  it("does not include jobs from other properties", async () => {
    await jobService.create({ propertyId: "prop-a", serviceType: "HVAC",    amount: 5_000, date: "2024-01-01", description: "", isDiy: true });
    await jobService.create({ propertyId: "prop-b", serviceType: "Roofing", amount: 5_000, date: "2024-01-01", description: "", isDiy: true });

    const snapsA = await jobService.getJobSnapshotsForProperty("prop-a");
    const snapsB = await jobService.getJobSnapshotsForProperty("prop-b");
    expect(snapsA).toHaveLength(1);
    expect(snapsB).toHaveLength(1);
  });
});

// ─── getByProperties: one query call for the dashboard ───────────────────────

describe("jobService.getByProperties", () => {
  beforeEach(() => jobService.reset());

  const create = (propertyId: string) => jobService.create({
    propertyId, serviceType: "HVAC", amount: 100_000, date: "2024-01-01", description: "d", isDiy: false,
  });

  it("reads every property's jobs in one getJobsForProperties call", async () => {
    await create("batch-A");
    await create("batch-B");
    await create("batch-C");
    mockJobActor.getJobsForProperties.mockClear();
    mockJobActor.getJobsForProperty.mockClear();
    const jobs = await jobService.getByProperties(["batch-A", "batch-B"]);
    expect(jobs.map((j) => j.propertyId).sort()).toEqual(["batch-A", "batch-B"]);
    expect(mockJobActor.getJobsForProperties).toHaveBeenCalledTimes(1);
    expect(mockJobActor.getJobsForProperty).not.toHaveBeenCalled();
  });

  it("falls back to one call per property when the canister lacks the batch call", async () => {
    await create("fallback-A");
    await create("fallback-B");
    mockJobActor.getJobsForProperties.mockRejectedValueOnce(new Error("method not found"));
    const jobs = await jobService.getByProperties(["fallback-A", "fallback-B"]);
    expect(jobs).toHaveLength(2);
  });

  it("makes no call for an empty list", async () => {
    mockJobActor.getJobsForProperties.mockClear();
    expect(await jobService.getByProperties([])).toEqual([]);
    expect(mockJobActor.getJobsForProperties).not.toHaveBeenCalled();
  });
});

describe("jobService times logging and signing a job", () => {
  beforeEach(() => jobService.reset());

  it("records log_job and sign_job samples", async () => {
    const { journeyTimings } = await import("@/services/journeyTimings");
    const spy = vi.spyOn(journeyTimings, "time");
    const job = await jobService.create({ propertyId: "timed-A", serviceType: "HVAC", amount: 100_000, date: "2024-01-01", description: "d", isDiy: true });
    expect(spy).toHaveBeenCalledWith("log_job", expect.any(Function));
    await jobService.verifyJob(job.id).catch(() => {});
    expect(spy).toHaveBeenCalledWith("sign_job", expect.any(Function));
    spy.mockRestore();
  });
});

describe("jobService.getByProperty reads through the fast query", () => {
  beforeEach(() => jobService.reset());

  it("asks getJobsForProperties (a composite query), not the update call", async () => {
    await jobService.create({ propertyId: "fast-A", serviceType: "HVAC", amount: 100_000, date: "2024-01-01", description: "d", isDiy: false });
    mockJobActor.getJobsForProperties.mockClear();
    mockJobActor.getJobsForProperty.mockClear();
    const jobs = await jobService.getByProperty("fast-A");
    expect(jobs.map((j) => j.propertyId)).toEqual(["fast-A"]);
    expect(mockJobActor.getJobsForProperties).toHaveBeenCalledWith(["fast-A"]);
    expect(mockJobActor.getJobsForProperty).not.toHaveBeenCalled();
  });

  it("falls back to the update call when the query is rejected, and keeps its errors", async () => {
    await jobService.create({ propertyId: "fast-B", serviceType: "HVAC", amount: 100_000, date: "2024-01-01", description: "d", isDiy: false });
    mockJobActor.getJobsForProperties.mockRejectedValueOnce(new Error("composite query unavailable"));
    expect(await jobService.getByProperty("fast-B")).toHaveLength(1);
    mockJobActor.getJobsForProperties.mockRejectedValueOnce(new Error("composite query unavailable"));
    mockJobActor.getJobsForProperty.mockResolvedValueOnce({ err: { NotAuthorized: null } } as any);
    await expect(jobService.getByProperty("fast-B")).rejects.toThrow();
  });
});

describe("jobService cost categories (#713)", () => {
  beforeEach(() => { jobService.reset(); mockJobActor._costCategories.clear(); delete (window as any).__e2e_job_cost_categories; });

  const create = (propertyId: string) => jobService.create({
    propertyId, serviceType: "Roofing", amount: 1_500_000, date: "2024-01-01", description: "New roof", isDiy: false, contractorName: "Acme Roofing",
  });

  it("sends the mark as a Candid variant and reads it back by job id", async () => {
    const roof = await create("cc-A");
    const paint = await create("cc-A");
    await jobService.setCostCategory(roof.id, "improvement");
    await jobService.setCostCategory(paint.id, "repair");
    expect(mockJobActor.setJobCostCategory).toHaveBeenCalledWith(roof.id, [{ Improvement: null }]);
    expect(await jobService.getCostCategories(["cc-A"])).toEqual({ [roof.id]: "improvement", [paint.id]: "repair" });
  });

  it("clears a mark with null", async () => {
    const roof = await create("cc-B");
    await jobService.setCostCategory(roof.id, "improvement");
    await jobService.setCostCategory(roof.id, null);
    expect(mockJobActor.setJobCostCategory).toHaveBeenLastCalledWith(roof.id, []);
    expect(await jobService.getCostCategories(["cc-B"])).toEqual({});
  });

  it("throws a canister error when the canister refuses", async () => {
    await expect(jobService.setCostCategory("missing", "repair")).rejects.toMatchObject({ code: "NotFound" });
  });

  it("reads no marks, without a call, for an empty list", async () => {
    mockJobActor.getJobCostCategories.mockClear();
    expect(await jobService.getCostCategories([])).toEqual({});
    expect(mockJobActor.getJobCostCategories).not.toHaveBeenCalled();
  });

  it("reads no marks when the canister predates the method", async () => {
    mockJobActor.getJobCostCategories.mockRejectedValueOnce(new Error("method not found"));
    expect(await jobService.getCostCategories(["cc-C"])).toEqual({});
  });

  it("uses the e2e marks when they are injected", async () => {
    (window as any).__e2e_job_cost_categories = { j1: "improvement" };
    expect(await jobService.getCostCategories(["any"])).toEqual({ j1: "improvement" });
    await jobService.setCostCategory("j2", "repair");
    await jobService.setCostCategory("j1", null);
    expect((window as any).__e2e_job_cost_categories).toEqual({ j2: "repair" });
  });
});

// #721: a subtype of Other travels as the job's title (which the web app
// already sets to the service label), so the job canister is unchanged.
describe("jobService subtypes of Other (#721)", () => {
  const base = {
    propertyId: "prop-1", amount: 35_000, date: "2025-06-01", description: "Pumped the tank",
    isDiy: false, contractorName: "Acme Septic",
  };

  it("creates a septic job as Other titled Septic, and reads it back as Septic", async () => {
    const created = await jobService.create({ ...base, serviceType: "Septic" });
    const call = mockJobActor.createJob.mock.lastCall!;
    expect(call[1]).toBe("Septic");
    expect(call[2]).toEqual({ Other: null });
    expect(created.serviceType).toBe("Septic");
    const [listed] = await jobService.getByProperty("prop-1");
    expect(listed.serviceType).toBe("Septic");
  });

  it("keeps a plain Other job as Other", async () => {
    const created = await jobService.create({ ...base, serviceType: "Other" });
    expect(created.serviceType).toBe("Other");
  });

  it("moves a job between a subtype and a named type on edit", async () => {
    const created = await jobService.create({ ...base, serviceType: "Inspection" });
    const asSeptic = await jobService.updateJob(created.id, { ...base, serviceType: "Septic" });
    expect(asSeptic.serviceType).toBe("Septic");
    const asPlumbing = await jobService.updateJob(created.id, { ...base, serviceType: "Plumbing" });
    expect(mockJobActor.updateJob.mock.lastCall![2]).toEqual({ Plumbing: null });
    expect(asPlumbing.serviceType).toBe("Plumbing");
  });

  it("labels a contractor's proposal by its subtype too", async () => {
    const proposed = await jobService.createJobProposal({
      propertyId: "prop-1", serviceType: "Garage Door", description: "New opener",
      contractorName: "Door Co", amountCents: 60_000, completedDate: "2025-05-01",
    });
    expect(mockJobActor.createJobProposal.mock.lastCall![2]).toEqual({ Other: null });
    expect(proposed.serviceType).toBe("Garage Door");
  });
});

describe("jobService close-out (#716)", () => {
  beforeEach(() => { jobService.reset(); mockJobActor._closeouts.clear(); delete (window as any).__e2e_job_closeouts; });

  const create = (propertyId: string) => jobService.create({
    propertyId, serviceType: "Roofing", amount: 1_500_000, date: "2024-01-01", description: "New roof", isDiy: false, contractorName: "Acme Roofing",
  });

  it("sends the permit status as a Candid variant and reads it back", async () => {
    const roof = await create("co-A");
    await jobService.setPermitStatus(roof.id, "closed");
    expect(mockJobActor.setPermitStatus).toHaveBeenCalledWith(roof.id, [{ Closed: null }]);
    expect(await jobService.getCloseouts(["co-A"])).toEqual([{ jobId: roof.id, permitStatus: "closed", papers: [] }]);
    await jobService.setPermitStatus(roof.id, null);
    expect(mockJobActor.setPermitStatus).toHaveBeenLastCalledWith(roof.id, []);
    expect(await jobService.getCloseouts(["co-A"])).toEqual([]);
  });

  it("files and removes a lien waiver and a Notice of Commencement", async () => {
    const roof = await create("co-B");
    await jobService.addPaper(roof.id, "lienWaiver", "PHOTO_1");
    await jobService.addPaper(roof.id, "noticeOfCommencement", "PHOTO_2");
    expect(mockJobActor.addJobPaper).toHaveBeenCalledWith(roof.id, { FinalLienWaiver: null }, "PHOTO_1");
    expect(mockJobActor.addJobPaper).toHaveBeenCalledWith(roof.id, { NoticeOfCommencement: null }, "PHOTO_2");
    const [c] = await jobService.getCloseouts(["co-B"]);
    expect(c.permitStatus).toBeUndefined();
    expect(c.papers).toEqual([
      { kind: "lienWaiver", photoId: "PHOTO_1", addedBy: "local", addedAt: 1_700_000_000_000 },
      { kind: "noticeOfCommencement", photoId: "PHOTO_2", addedBy: "local", addedAt: 1_700_000_000_000 },
    ]);
    await jobService.removePaper(roof.id, "PHOTO_1");
    expect((await jobService.getCloseouts(["co-B"]))[0].papers.map((p) => p.photoId)).toEqual(["PHOTO_2"]);
  });

  it("throws a canister error when the canister refuses", async () => {
    await expect(jobService.setPermitStatus("missing", "open")).rejects.toMatchObject({ code: "NotFound" });
    await expect(jobService.addPaper("missing", "lienWaiver", "P")).rejects.toMatchObject({ code: "NotFound" });
    await expect(jobService.removePaper("missing", "P")).rejects.toMatchObject({ code: "NotFound" });
  });

  it("reads nothing without a call for an empty list, and nothing from an older canister", async () => {
    mockJobActor.getJobCloseouts.mockClear();
    expect(await jobService.getCloseouts([])).toEqual([]);
    expect(mockJobActor.getJobCloseouts).not.toHaveBeenCalled();
    mockJobActor.getJobCloseouts.mockRejectedValueOnce(new Error("no such method"));
    expect(await jobService.getCloseouts(["co-C"])).toEqual([]);
  });

  it("uses window.__e2e_job_closeouts when a test sets it", async () => {
    (window as any).__e2e_job_closeouts = [{ jobId: "j1", papers: [] }];
    await jobService.setPermitStatus("j1", "expired");
    await jobService.addPaper("j1", "lienWaiver", "PHOTO_9");
    expect(await jobService.getCloseouts(["anything"])).toEqual([
      { jobId: "j1", permitStatus: "expired", papers: [expect.objectContaining({ kind: "lienWaiver", photoId: "PHOTO_9" })] },
    ]);
    await jobService.removePaper("j1", "PHOTO_9");
    await jobService.setPermitStatus("j1", null);
    expect(await jobService.getCloseouts(["anything"])).toEqual([]);
    expect(mockJobActor.setPermitStatus).not.toHaveBeenCalledWith("j1", expect.anything());
  });
});
