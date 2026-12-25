/**
 * @jest-environment node
 */
// The phone's plan line for a plan nobody is paying for: the pilot's free
// trial, an admin grant or a handoff year never reads "renews".
const mockActor = { getMySubscription: jest.fn(), getMyFreePlan: jest.fn() };
jest.mock("../../services/canister", () => {
  const actual = jest.requireActual("../../services/canister");
  return { ...actual, actorFor: jest.fn(() => mockActor) };
});
jest.mock("@react-navigation/native", () => ({ useNavigation: () => ({ navigate: jest.fn() }) }));
jest.mock("../../context/AppData", () => ({ useAppData: jest.fn() }));

function load() {
  process.env.EXPO_PUBLIC_PAYMENT_CANISTER_ID = "pay-id";
  let mod: typeof import("../../services/planService");
  jest.isolateModules(() => {
    mod = require("../../services/planService");
  });
  return mod!;
}

const DAY_NS = 86_400_000_000_000n;
const nowNs = () => BigInt(Date.now()) * 1_000_000n;
const sub = (tier: string, expiresAt: bigint) => ({
  ok: { tier: { [tier]: null }, expiresAt, createdAt: 0n, cancelledAt: [], owner: {} },
});

beforeEach(() => jest.clearAllMocks());

describe("getMySubscription — free plans", () => {
  it("reads why a running paid plan is free", async () => {
    mockActor.getMySubscription.mockResolvedValue(sub("Pro", nowNs() + 30n * DAY_NS));
    mockActor.getMyFreePlan.mockResolvedValue([{ Trial: null }]);
    expect((await load().getMySubscription()).freePlan).toBe("Trial");
  });

  it("a paid plan has none, and a missing method doesn't break the plan", async () => {
    mockActor.getMySubscription.mockResolvedValue(sub("Pro", nowNs() + 30n * DAY_NS));
    mockActor.getMyFreePlan.mockResolvedValue([]);
    expect((await load().getMySubscription()).freePlan).toBeNull();
    mockActor.getMyFreePlan.mockRejectedValue(new Error("no such method"));
    const s = await load().getMySubscription();
    expect(s.tier).toBe("Pro");
    expect(s.freePlan).toBeNull();
  });
});

describe("planUsage — free plans", () => {
  const { planUsage } = require("../../components/PlanCard");
  const base = { properties: [], limits: { propertyLimit: 20 }, usage: null };
  const exp = new Date(2027, 2, 25).getTime();
  const when = new Date(exp).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });

  it("a homeowner's trial or grant says when it ends, not 'renews'", () => {
    expect(
      planUsage({
        ...base,
        contractor: false,
        pro: true,
        subscription: { tier: "Pro", expiresAt: exp, cancelled: false, freePlan: "Trial" },
      }),
    ).toBe(`0 of 20 properties · free trial ends ${when}`);
    expect(
      planUsage({
        ...base,
        contractor: false,
        pro: true,
        subscription: { tier: "Pro", expiresAt: exp, cancelled: false, freePlan: "Grant" },
      }),
    ).toBe(`0 of 20 properties · free until ${when}`);
    expect(
      planUsage({
        ...base,
        contractor: false,
        pro: true,
        subscription: { tier: "Pro", expiresAt: exp, cancelled: false, freePlan: null },
      }),
    ).toBe(`0 of 20 properties · renews ${when}`);
  });

  it("a contractor's trial says when it ends instead of the monthly price", () => {
    expect(
      planUsage({
        ...base,
        contractor: true,
        pro: true,
        subscription: { tier: "ContractorPro", expiresAt: exp, cancelled: false, freePlan: "Trial" },
      }),
    ).toBe(`Free trial ends ${when}`);
  });
});
