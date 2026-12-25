/**
 * brokerageService — Bid to List through licensed brokerages:
 *   BR.1 Bid to List's own licence and open switch (listing.getBidToListInfo);
 *        without a listing canister it reads as open, or the injected mock
 *   BR.2 a brokerage signed up by its broker, on the current referral agreement
 *   BR.3 agents join, the broker approves or removes them
 *   BR.4 the referral fees the broker's brokerage owes (fee.getBrokerageFees)
 *   BR.5 whether an affiliated brokerage bid on a listing
 */

import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from "vitest";

vi.mock("@/services/actor", () => ({ getAgent: vi.fn().mockResolvedValue({}) }));
vi.mock("@icp-sdk/core/principal", () => ({
  Principal: { fromText: vi.fn((t: string) => ({ toText: () => t })) },
}));

const mockActor = {
  getBidToListInfo: vi.fn(),
  affiliateHasBid: vi.fn(),
  getReferralAgreementVersion: vi.fn(),
  registerBrokerage: vi.fn(),
  getMyBrokerage: vi.fn(),
  getBrokerage: vi.fn(),
  joinBrokerage: vi.fn(),
  leaveBrokerage: vi.fn(),
  getMyMembership: vi.fn(),
  approveAgent: vi.fn(),
  removeBrokerageAgent: vi.fn(),
  getBrokerageAgents: vi.fn(),
  getBrokerageFees: vi.fn(),
};
vi.mock("@icp-sdk/core/agent", () => ({
  Actor: { createActor: vi.fn(() => mockActor) },
  HttpAgent: vi.fn(),
}));

const NS = 1_000_000n;
const p = (t: string) => ({ toText: () => t });
let brokerageService: typeof import("@/services/brokerage").brokerageService;
let hasErrorCode: typeof import("@/services/candid").hasErrorCode;

beforeAll(async () => {
  vi.stubEnv("LISTING_CANISTER_ID", "aaaaa-aaaaa-aaaaa-aaaaa-cai");
  vi.stubEnv("AGENT_CANISTER_ID", "aaaaa-aaaaa-aaaaa-aaaaa-cai");
  vi.stubEnv("FEE_CANISTER_ID", "aaaaa-aaaaa-aaaaa-aaaaa-cai");
  vi.resetModules();
  brokerageService = (await import("@/services/brokerage")).brokerageService;
  ({ hasErrorCode } = await import("@/services/candid"));
});
afterAll(() => vi.unstubAllEnvs());
beforeEach(() => {
  vi.clearAllMocks();
  brokerageService.reset();
});

const BROKERAGE = {
  licenseNumber: "CQ1",
  name: "Sunshine Realty",
  brokerName: "Pat",
  brokerLicenseNumber: "BK1",
  billingEmail: "b@s.test",
  broker: p("broker-1"),
  agreementVersion: "2026-12-25",
  agreementAcceptedAt: 5n * NS,
  verified: false,
  createdAt: 5n * NS,
  updatedAt: 6n * NS,
};

describe("BR.1 Bid to List info", () => {
  it("reads the licence, the switch and the affiliated brokerages", async () => {
    mockActor.getBidToListInfo.mockResolvedValue({
      open: true,
      brokerageName: "HomeGentic, Inc.",
      brokerageLicense: "CQ9",
      brokerOfRecord: "Mete",
      affiliatedBrokerages: [{ licenseNumber: "CQ2", name: "Lake Homes" }],
    });
    expect(await brokerageService.getBidToListInfo()).toEqual({
      open: true,
      brokerageName: "HomeGentic, Inc.",
      brokerageLicense: "CQ9",
      brokerOfRecord: "Mete",
      affiliatedBrokerages: [{ licenseNumber: "CQ2", name: "Lake Homes" }],
    });
  });

  it("reads as open with no listing canister, unless a test injects it", async () => {
    vi.stubEnv("LISTING_CANISTER_ID", "");
    vi.resetModules();
    const svc = (await import("@/services/brokerage")).brokerageService;
    expect((await svc.getBidToListInfo()).open).toBe(true);
    expect(await svc.affiliateHasBid("BID_1")).toBe(false);
    (window as any).__e2e_bidtolist_info = { open: false };
    expect((await svc.getBidToListInfo()).open).toBe(false);
    delete (window as any).__e2e_bidtolist_info;
    vi.stubEnv("LISTING_CANISTER_ID", "aaaaa-aaaaa-aaaaa-aaaaa-cai");
  });

  it("reads the injected brokerage mocks with no agent or fee canister", async () => {
    vi.stubEnv("AGENT_CANISTER_ID", "");
    vi.stubEnv("FEE_CANISTER_ID", "");
    vi.resetModules();
    const svc = (await import("@/services/brokerage")).brokerageService;
    expect(await svc.getMyBrokerage()).toBeNull();
    expect(await svc.getMyMembership()).toBeNull();
    expect(await svc.getBrokerage("CQ1")).toBeNull();
    expect(await svc.getBrokerageAgents()).toEqual([]);
    expect(await svc.getBrokerageFees()).toEqual([]);
    (window as any).__e2e_brokerage_agents = [
      { agentId: "a", name: "Ann", licenseNumber: "", approved: true, requestedAt: 1 },
    ];
    (window as any).__e2e_affiliate_bid = true;
    expect((await svc.getBrokerageAgents())[0].name).toBe("Ann");
    expect(await svc.affiliateHasBid("BID_1")).toBe(true);
    delete (window as any).__e2e_brokerage_agents;
    delete (window as any).__e2e_affiliate_bid;
    vi.stubEnv("AGENT_CANISTER_ID", "aaaaa-aaaaa-aaaaa-aaaaa-cai");
    vi.stubEnv("FEE_CANISTER_ID", "aaaaa-aaaaa-aaaaa-aaaaa-cai");
  });
});

describe("BR.2 brokerage sign-up", () => {
  it("signs up on the current agreement and converts the record", async () => {
    mockActor.getReferralAgreementVersion.mockResolvedValue("2026-12-25");
    mockActor.registerBrokerage.mockResolvedValue({ ok: BROKERAGE });
    const b = await brokerageService.registerBrokerage({
      licenseNumber: "CQ1",
      name: "Sunshine Realty",
      brokerName: "Pat",
      brokerLicenseNumber: "BK1",
      billingEmail: "b@s.test",
    });
    expect(mockActor.registerBrokerage).toHaveBeenCalledWith(
      expect.objectContaining({ agreementVersion: "2026-12-25" }),
    );
    expect(b).toMatchObject({ broker: "broker-1", verified: false, agreementAcceptedAt: 5 });
  });

  it("throws the canister's error", async () => {
    mockActor.getReferralAgreementVersion.mockResolvedValue("v");
    mockActor.registerBrokerage.mockResolvedValue({ err: { AlreadyExists: null } });
    await expect(
      brokerageService.registerBrokerage({
        licenseNumber: "CQ1",
        name: "x",
        brokerName: "x",
        brokerLicenseNumber: "x",
        billingEmail: "x@y.z",
      }),
    ).rejects.toSatisfy((e: unknown) => hasErrorCode(e, "AlreadyExists"));
  });

  it("reads the caller's brokerage and a public one", async () => {
    mockActor.getMyBrokerage.mockResolvedValue([BROKERAGE]);
    expect((await brokerageService.getMyBrokerage())?.name).toBe("Sunshine Realty");
    mockActor.getMyBrokerage.mockResolvedValue([]);
    expect(await brokerageService.getMyBrokerage()).toBeNull();
    mockActor.getBrokerage.mockResolvedValue([{ licenseNumber: "CQ1", name: "Sunshine Realty", verified: true }]);
    expect(await brokerageService.getBrokerage("CQ1")).toEqual({
      licenseNumber: "CQ1",
      name: "Sunshine Realty",
      verified: true,
    });
    mockActor.getBrokerage.mockResolvedValue([]);
    expect(await brokerageService.getBrokerage("CQ0")).toBeNull();
  });
});

describe("BR.3 agents", () => {
  it("joins, reads the membership and leaves", async () => {
    mockActor.joinBrokerage.mockResolvedValue({ ok: { brokerage: "CQ1", approved: false, requestedAt: 7n * NS } });
    expect(await brokerageService.joinBrokerage("CQ1")).toEqual({ brokerage: "CQ1", approved: false, requestedAt: 7 });
    mockActor.getMyMembership.mockResolvedValue([{ brokerage: "CQ1", approved: true, requestedAt: 7n * NS }]);
    expect((await brokerageService.getMyMembership())?.approved).toBe(true);
    mockActor.getMyMembership.mockResolvedValue([]);
    expect(await brokerageService.getMyMembership()).toBeNull();
    mockActor.leaveBrokerage.mockResolvedValue({ ok: null });
    await brokerageService.leaveBrokerage();
    mockActor.joinBrokerage.mockResolvedValue({ err: { NotFound: null } });
    await expect(brokerageService.joinBrokerage("CQ0")).rejects.toSatisfy((e: unknown) => hasErrorCode(e, "NotFound"));
  });

  it("lets the broker list, approve and remove agents", async () => {
    mockActor.getBrokerageAgents.mockResolvedValue([
      { agentId: p("a-1"), name: "Ann", licenseNumber: "SL1", approved: false, requestedAt: 8n * NS },
    ]);
    expect(await brokerageService.getBrokerageAgents()).toEqual([
      { agentId: "a-1", name: "Ann", licenseNumber: "SL1", approved: false, requestedAt: 8 },
    ]);
    mockActor.approveAgent.mockResolvedValue({ ok: null });
    await brokerageService.approveAgent("a-1");
    expect(mockActor.approveAgent).toHaveBeenCalledWith(expect.objectContaining({ toText: expect.any(Function) }));
    mockActor.removeBrokerageAgent.mockResolvedValue({ err: { NotAuthorized: null } });
    await expect(brokerageService.removeBrokerageAgent("a-1")).rejects.toSatisfy((e: unknown) =>
      hasErrorCode(e, "NotAuthorized"),
    );
    mockActor.leaveBrokerage.mockResolvedValue({ err: { NotFound: null } });
    await expect(brokerageService.leaveBrokerage()).rejects.toSatisfy((e: unknown) => hasErrorCode(e, "NotFound"));
    mockActor.approveAgent.mockResolvedValue({ err: { NotAuthorized: null } });
    await expect(brokerageService.approveAgent("a-1")).rejects.toThrow();
  });
});

describe("BR.4 fees", () => {
  it("lists the brokerage's referral fees", async () => {
    mockActor.getBrokerageFees.mockResolvedValue([
      {
        id: "FEE_1",
        requestId: "BID_1",
        proposalId: "PROP_1",
        agentId: p("a-1"),
        homeownerId: p("h-1"),
        amountCents: 39_900n,
        status: { Owed: null },
        createdAt: 9n * NS,
        updatedAt: 9n * NS,
      },
    ]);
    expect(await brokerageService.getBrokerageFees()).toEqual([
      {
        id: "FEE_1",
        requestId: "BID_1",
        proposalId: "PROP_1",
        agentId: "a-1",
        homeownerId: "h-1",
        amountCents: 39_900,
        status: "Owed",
        createdAt: 9,
        updatedAt: 9,
      },
    ]);
  });
});

describe("BR.5 affiliate disclosure", () => {
  it("asks the listing canister whether an affiliated brokerage bid", async () => {
    mockActor.affiliateHasBid.mockResolvedValue(true);
    expect(await brokerageService.affiliateHasBid("BID_1")).toBe(true);
    expect(mockActor.affiliateHasBid).toHaveBeenCalledWith("BID_1");
  });
});
