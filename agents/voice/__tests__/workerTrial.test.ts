/**
 * The pilot's 90-day free trial in the voice Worker.
 *
 * WTRIAL.1 a plain checkout never carries a trial
 * WTRIAL.2 a signed invite starts a 90-day Stripe trial on the normal price,
 *          with no card up front, cancelled at the end when no card was added
 * WTRIAL.3 bad, unconfigured or mismatched invites start nothing
 * WTRIAL.4 one trial per invite and per account; none for someone already paying
 * WTRIAL.5 a finished trial checkout (nothing paid yet) is activated as a trial
 * WTRIAL.6 Stripe events: trialing records a trial, active records a paid plan
 * WTRIAL.7 trial-status says when the trial ends and whether a card is on file
 * WTRIAL.8 trial-card opens Stripe's page for adding a card
 * WTRIAL.9 an expired or revoked invite starts nothing
 * WTRIAL.10 two accounts using one code at once: only one gets the trial
 */

const mockSessionsCreate = jest.fn();
const mockSessionsRetrieve = jest.fn();
const mockSubsSearch = jest.fn();
const mockSubsRetrieve = jest.fn();
const mockCustRetrieve = jest.fn();
const mockPortalCreate = jest.fn();
const mockConstructEvent = jest.fn();

jest.mock("stripe", () => {
  const Stripe: any = jest.fn().mockImplementation(() => ({
    checkout: { sessions: { create: mockSessionsCreate, retrieve: mockSessionsRetrieve } },
    subscriptions: { search: mockSubsSearch, update: jest.fn(), retrieve: mockSubsRetrieve },
    customers: { retrieve: mockCustRetrieve },
    billingPortal: { sessions: { create: mockPortalCreate } },
    webhooks: { constructEventAsync: mockConstructEvent },
  }));
  Stripe.createSubtleCryptoProvider = jest.fn(() => ({ subtle: true }));
  return { __esModule: true, default: Stripe };
});

jest.mock("../paymentCanister", () => ({
  activateInCanister: jest.fn().mockResolvedValue(undefined),
  activateSubscriptionUntil: jest.fn().mockResolvedValue(undefined),
  activateTrialUntil: jest.fn().mockResolvedValue(undefined),
  stripeDowngradeInCanister: jest.fn().mockResolvedValue(true),
  consumeAgentCredit: jest.fn().mockRejectedValue(new Error("none")),
  grantAgentCreditsOnce: jest.fn().mockResolvedValue(undefined),
  recordGift: jest.fn().mockResolvedValue(undefined),
  AlreadyConsumedError: class AlreadyConsumedError extends Error {},
  PAID_TIERS: new Set(["Pro", "ContractorPro"]),
  PRINCIPAL_RE: /^(?=.{1,63}$)[a-z0-9]+(?:-[a-z0-9]+)*$/,
  fetchSubscriptionTier: jest.fn().mockResolvedValue("Free"),
  getAgent: jest.fn(),
}));
jest.mock("../monitoringCanister", () => ({
  recordServiceError: jest.fn().mockResolvedValue(undefined),
  getCriticalCycleAlerts: jest.fn().mockResolvedValue([]),
  checkCycleLevels: jest.fn().mockResolvedValue([]),
  recordFrontendError: jest.fn().mockResolvedValue(undefined),
}));
jest.mock("../authCanister", () => ({ resolveAgentSessionOwner: jest.fn() }));
const mockResolveTier = jest.fn();
jest.mock("../src/tier", () => ({ resolveTier: (...a: unknown[]) => mockResolveTier(...a) }));
jest.mock("../src/session", () => ({
  SESSION_HEADER: "x-agent-session",
  resolveSessionPrincipal: jest.fn(async (token: string | null) =>
    token === "hgs_good" ? "user-aaa" : token === "hgs_other" ? "user-bbb" : null,
  ),
}));

import { describe, it, expect, beforeEach } from "@jest/globals";
import worker from "../src/index";
import { activateSubscriptionUntil, activateTrialUntil } from "../paymentCanister";
import { makeTrialInvite } from "../../../packages/shared/src/trialInvite";
import { RateLimiterDO, type CounterNamespace, type CounterStorage } from "../src/rateLimiterDO";

const SECRET = "worker-test-secret-at-least-32-chars";

function fakeKV() {
  const store = new Map<string, string>();
  return {
    get: async (k: string) => store.get(k) ?? null,
    put: async (k: string, v: string) => {
      store.set(k, v);
    },
    delete: async (k: string) => {
      store.delete(k);
    },
  } as unknown as KVNamespace;
}

/** DO storage whose ops yield, so a non-atomic read-then-write would interleave. */
function fakeNamespace(): CounterNamespace {
  const objects = new Map<string, RateLimiterDO>();
  const tick = () => new Promise((r) => setImmediate(r));
  const storage = (): CounterStorage => {
    const data = new Map<string, unknown>();
    return {
      async get<T>(k: string) {
        await tick();
        return data.get(k) as T | undefined;
      },
      async put<T>(k: string, v: T) {
        await tick();
        data.set(k, v);
      },
      async deleteAll() {
        data.clear();
      },
      async setAlarm() {},
    };
  };
  return {
    idFromName: (name: string) => name,
    get: (id: string) => {
      if (!objects.has(id)) objects.set(id, new RateLimiterDO({ storage: storage() }));
      const obj = objects.get(id)!;
      return { fetch: (_u: string, init?: RequestInit) => obj.fetch(new Request("https://do/", init)) };
    },
  };
}

/** KV whose reads and writes yield, like the real one. */
function slowKV() {
  const store = new Map<string, string>();
  const tick = () => new Promise((r) => setImmediate(r));
  return {
    get: async (k: string) => {
      await tick();
      return store.get(k) ?? null;
    },
    put: async (k: string, v: string) => {
      await tick();
      store.set(k, v);
    },
    delete: async (k: string) => {
      store.delete(k);
    },
  } as unknown as KVNamespace;
}

function makeEnv(over: Record<string, unknown> = {}): any {
  return {
    ANTHROPIC_API_KEY: "sk-ant",
    VOICE_AGENT_API_KEY: "pubkey",
    FRONTEND_ORIGIN: "https://app.test",
    NODE_ENV: "production",
    CANISTER_ID_AUTH: "auth-id",
    STRIPE_SECRET_KEY: "sk_test_x",
    STRIPE_WEBHOOK_SECRET: "whsec_x",
    STRIPE_PRICE_PRO_YEARLY: "price_pro_y",
    STRIPE_PRICE_CONTRACTOR_PRO_MONTHLY: "price_cp_m",
    TRIAL_INVITE_SECRET: SECRET,
    RATE_LIMIT: fakeKV(),
    RATE_LIMITER: fakeNamespace(),
    ...over,
  };
}

const ctx: any = { waitUntil: () => {} };
const SESSION = { "x-agent-session": "hgs_good" };
const OTHER = { "x-agent-session": "hgs_other" };
const URLS = {
  successUrl: "https://app.test/payment-success?session_id={CHECKOUT_SESSION_ID}",
  cancelUrl: "https://app.test/trial",
};

function req(path: string, body: unknown, headers: Record<string, string> = {}): Request {
  return new Request(`https://worker.test${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-api-key": "pubkey", ...headers },
    body: JSON.stringify(body),
  });
}

function checkout(body: Record<string, unknown>, env: any, headers = SESSION) {
  return worker.fetch(req("/api/stripe/create-checkout", { ...URLS, ...body }, headers), env, ctx);
}

function hook(event: object, env = makeEnv()) {
  mockConstructEvent.mockResolvedValueOnce(event);
  return worker.fetch(
    new Request("https://worker.test/api/stripe/webhook", {
      method: "POST",
      headers: { "stripe-signature": "t=1,v1=x" },
      body: "{}",
    }),
    env,
    ctx,
  );
}

beforeEach(() => {
  jest.clearAllMocks();
  mockResolveTier.mockResolvedValue("Free");
  mockSessionsCreate.mockResolvedValue({ id: "cs_test_t", url: "https://checkout.stripe.test/t" });
});

describe("WTRIAL.1 — no trial without an invite", () => {
  it("a plain subscription checkout has no trial and collects a card", async () => {
    const res = await checkout({ tier: "Pro", billing: "Yearly" }, makeEnv());
    expect(res.status).toBe(200);
    const args = mockSessionsCreate.mock.calls[0][0];
    expect(args.subscription_data.trial_period_days).toBeUndefined();
    expect(args.payment_method_collection).toBeUndefined();
  });
});

describe("WTRIAL.2 — an invite starts a 90-day trial", () => {
  it("Pro: yearly price, 90 days, no card needed, cancelled at the end without one", async () => {
    const code = await makeTrialInvite("Pro", "jane2026", SECRET);
    const res = await checkout({ tier: "Pro", billing: "Monthly", trialInvite: code }, makeEnv());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ url: "https://checkout.stripe.test/t" });
    const args = mockSessionsCreate.mock.calls[0][0];
    expect(args.mode).toBe("subscription");
    expect(args.line_items).toEqual([{ price: "price_pro_y", quantity: 1 }]); // Pro is annual only
    expect(args.payment_method_collection).toBe("if_required");
    expect(args.subscription_data.trial_period_days).toBe(90);
    expect(args.subscription_data.trial_settings).toEqual({ end_behavior: { missing_payment_method: "cancel" } });
    expect(args.subscription_data.metadata).toEqual({
      icp_principal: "user-aaa",
      tier: "Pro",
      billing: "Yearly",
      trial_invite: "jane2026",
    });
    expect(args.metadata.trial_invite).toBe("jane2026");
  });

  it("ContractorPro: the monthly price", async () => {
    const code = await makeTrialInvite("ContractorPro", "bobroof1", SECRET);
    const res = await checkout({ tier: "ContractorPro", billing: "Monthly", trialInvite: code }, makeEnv());
    expect(res.status).toBe(200);
    expect(mockSessionsCreate.mock.calls[0][0].line_items).toEqual([{ price: "price_cp_m", quantity: 1 }]);
  });
});

describe("WTRIAL.3 — bad invites start nothing", () => {
  it("a forged code, a code for another plan, a gift, or no secret configured", async () => {
    const pro = await makeTrialInvite("Pro", "jane2026", SECRET);
    const forged = await makeTrialInvite("Pro", "jane2026", "some-other-secret-of-32-characters!!");
    const cases: Array<[Record<string, unknown>, any]> = [
      [{ tier: "Pro", billing: "Yearly", trialInvite: forged }, makeEnv()],
      [{ tier: "ContractorPro", billing: "Monthly", trialInvite: pro }, makeEnv()],
      [{ tier: "Pro", billing: "Yearly", trialInvite: pro, gift: { recipientEmail: "a@b.c" } }, makeEnv()],
      [{ tier: "Pro", billing: "Yearly", trialInvite: pro }, makeEnv({ TRIAL_INVITE_SECRET: undefined })],
    ];
    for (const [body, env] of cases) {
      const res = await checkout(body, env);
      expect(res.status).toBe(400);
    }
    expect(mockSessionsCreate).not.toHaveBeenCalled();
  });
});

describe("WTRIAL.4 — one trial per invite and per account", () => {
  it("the same account can retry its code; another account can't use it", async () => {
    const env = makeEnv();
    const code = await makeTrialInvite("Pro", "jane2026", SECRET);
    expect((await checkout({ tier: "Pro", billing: "Yearly", trialInvite: code }, env)).status).toBe(200);
    expect((await checkout({ tier: "Pro", billing: "Yearly", trialInvite: code }, env)).status).toBe(200);
    const res = await checkout({ tier: "Pro", billing: "Yearly", trialInvite: code }, env, OTHER);
    expect(res.status).toBe(409);
    expect(mockSessionsCreate).toHaveBeenCalledTimes(2);
  });

  it("an account that used one invite can't use a second", async () => {
    const env = makeEnv();
    const a = await makeTrialInvite("Pro", "jane2026", SECRET);
    const b = await makeTrialInvite("Pro", "jane2027", SECRET);
    expect((await checkout({ tier: "Pro", billing: "Yearly", trialInvite: a }, env)).status).toBe(200);
    expect((await checkout({ tier: "Pro", billing: "Yearly", trialInvite: b }, env)).status).toBe(409);
  });

  it("someone already on a paid plan gets no trial", async () => {
    mockResolveTier.mockResolvedValue("Pro");
    const code = await makeTrialInvite("Pro", "jane2026", SECRET);
    expect((await checkout({ tier: "Pro", billing: "Yearly", trialInvite: code }, makeEnv())).status).toBe(409);
    expect(mockSessionsCreate).not.toHaveBeenCalled();
  });
});

const TRIAL_END = 1_900_000_000;
const trialingSub = (over: Record<string, unknown> = {}) => ({
  id: "sub_T",
  status: "trialing",
  trial_end: TRIAL_END,
  current_period_end: TRIAL_END,
  customer: "cus_1",
  default_payment_method: null,
  items: { data: [{ price: { id: "price_pro_y" } }] },
  metadata: { icp_principal: "user-aaa", tier: "Pro", billing: "Yearly", trial_invite: "jane2026" },
  ...over,
});

describe("WTRIAL.5 — verify-session on a trial checkout", () => {
  it("nothing paid yet (no_payment_required) activates the plan as a trial until the trial ends", async () => {
    mockSessionsRetrieve.mockResolvedValueOnce({
      id: "cs_test_t",
      mode: "subscription",
      status: "complete",
      payment_status: "no_payment_required",
      subscription: "sub_T",
      metadata: { icp_principal: "user-aaa", tier: "Pro", billing: "Yearly", is_gift: "false" },
    });
    mockSubsRetrieve.mockResolvedValueOnce(trialingSub());
    const res = await worker.fetch(
      req("/api/stripe/verify-session", { sessionId: "cs_test_t" }, SESSION),
      makeEnv(),
      ctx,
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      type: "subscription",
      tier: "Pro",
      billing: "Yearly",
      trialEnd: TRIAL_END * 1000,
    });
    expect(activateTrialUntil).toHaveBeenCalledWith("user-aaa", "Pro", TRIAL_END, `sub:sub_T:${TRIAL_END}`);
    expect(activateSubscriptionUntil).not.toHaveBeenCalled();
  });

  it("an unpaid one-time (gift) session is still refused", async () => {
    mockSessionsRetrieve.mockResolvedValueOnce({
      id: "cs_test_g",
      mode: "payment",
      status: "complete",
      payment_status: "no_payment_required",
      metadata: { icp_principal: "user-aaa", tier: "Pro", billing: "Yearly", is_gift: "true" },
    });
    const res = await worker.fetch(
      req("/api/stripe/verify-session", { sessionId: "cs_test_g" }, SESSION),
      makeEnv(),
      ctx,
    );
    expect(res.status).toBe(400);
  });
});

describe("WTRIAL.6 — Stripe events", () => {
  it("a trialing subscription is recorded as a trial", async () => {
    await hook({ id: "evt_t1", type: "customer.subscription.updated", data: { object: trialingSub() } });
    expect(activateTrialUntil).toHaveBeenCalledWith("user-aaa", "Pro", TRIAL_END, `sub:sub_T:${TRIAL_END}`);
  });

  it("the first paid invoice after the trial records a paid plan", async () => {
    const end = TRIAL_END + 365 * 86_400;
    mockSubsRetrieve.mockResolvedValueOnce(
      trialingSub({ status: "active", trial_end: TRIAL_END, current_period_end: end }),
    );
    await hook({ id: "evt_t2", type: "invoice.paid", data: { object: { subscription: "sub_T", metadata: {} } } });
    expect(activateSubscriptionUntil).toHaveBeenCalledWith("user-aaa", "Pro", end, `sub:sub_T:${end}`);
    expect(activateTrialUntil).not.toHaveBeenCalled();
  });
});

describe("WTRIAL.7 — trial-status", () => {
  it("needs a session", async () => {
    expect((await worker.fetch(req("/api/stripe/trial-status", {}), makeEnv(), ctx)).status).toBe(401);
  });

  it("says when the caller's trial ends and whether a card is on file", async () => {
    mockSubsSearch.mockResolvedValueOnce({ data: [trialingSub()] });
    mockCustRetrieve.mockResolvedValueOnce({ id: "cus_1", invoice_settings: { default_payment_method: null } });
    let res = await worker.fetch(req("/api/stripe/trial-status", {}, SESSION), makeEnv(), ctx);
    expect(await res.json()).toEqual({ trialing: true, trialEnd: TRIAL_END * 1000, hasCard: false });
    expect(mockSubsSearch.mock.calls[0][0].query).toContain("metadata['icp_principal']:'user-aaa'");

    mockSubsSearch.mockResolvedValueOnce({ data: [trialingSub()] });
    mockCustRetrieve.mockResolvedValueOnce({ id: "cus_1", invoice_settings: { default_payment_method: "pm_1" } });
    res = await worker.fetch(req("/api/stripe/trial-status", {}, SESSION), makeEnv(), ctx);
    expect((await res.json()).hasCard).toBe(true);
  });

  it("someone else's or a finished subscription isn't a trial", async () => {
    mockSubsSearch.mockResolvedValueOnce({
      data: [trialingSub({ metadata: { icp_principal: "user-bbb", tier: "Pro" } }), trialingSub({ status: "active" })],
    });
    const res = await worker.fetch(req("/api/stripe/trial-status", {}, SESSION), makeEnv(), ctx);
    expect(await res.json()).toEqual({ trialing: false });
  });
});

describe("WTRIAL.8 — trial-card", () => {
  it("opens Stripe's add-a-card page for the trial's customer, returning to the app", async () => {
    mockSubsSearch.mockResolvedValueOnce({ data: [trialingSub()] });
    mockPortalCreate.mockResolvedValueOnce({ url: "https://billing.stripe.test/p" });
    const res = await worker.fetch(
      req("/api/stripe/trial-card", { returnUrl: "https://app.test/settings" }, SESSION),
      makeEnv(),
      ctx,
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ url: "https://billing.stripe.test/p" });
    expect(mockPortalCreate).toHaveBeenCalledWith({
      customer: "cus_1",
      return_url: "https://app.test/settings",
      flow_data: { type: "payment_method_update" },
    });
  });

  it("refuses a return URL off the app, and says when there is no trial", async () => {
    let res = await worker.fetch(
      req("/api/stripe/trial-card", { returnUrl: "https://evil.test/" }, SESSION),
      makeEnv(),
      ctx,
    );
    expect(res.status).toBe(400);
    mockSubsSearch.mockResolvedValueOnce({ data: [] });
    res = await worker.fetch(
      req("/api/stripe/trial-card", { returnUrl: "https://app.test/settings" }, SESSION),
      makeEnv(),
      ctx,
    );
    expect(res.status).toBe(404);
    expect(mockPortalCreate).not.toHaveBeenCalled();
  });
});

describe("WTRIAL.9 — expired and revoked invites", () => {
  it("a code past its last day starts nothing, and says it expired", async () => {
    const code = await makeTrialInvite("Pro", "jane2026", SECRET, undefined, Date.now() - 40 * 86_400_000);
    const res = await checkout({ tier: "Pro", billing: "Yearly", trialInvite: code }, makeEnv());
    expect(res.status).toBe(400);
    expect(((await res.json()) as any).error).toMatch(/expired/i);
    expect(mockSessionsCreate).not.toHaveBeenCalled();
  });

  it("an id listed in TRIAL_REVOKED_IDS starts nothing", async () => {
    const code = await makeTrialInvite("Pro", "jane2026", SECRET);
    const env = makeEnv({ TRIAL_REVOKED_IDS: "bob00001, jane2026" });
    const res = await checkout({ tier: "Pro", billing: "Yearly", trialInvite: code }, env);
    expect(res.status).toBe(400);
    expect(((await res.json()) as any).error).toMatch(/no longer valid/i);
    const other = await makeTrialInvite("Pro", "jane2027", SECRET);
    expect((await checkout({ tier: "Pro", billing: "Yearly", trialInvite: other }, env)).status).toBe(200);
  });
});

describe("WTRIAL.10 — claims hold under parallel requests", () => {
  it("two accounts using one code at the same moment: one trial", async () => {
    const env = makeEnv({ RATE_LIMIT: slowKV() });
    const code = await makeTrialInvite("Pro", "jane2026", SECRET);
    const body = { tier: "Pro", billing: "Yearly", trialInvite: code };
    const results = await Promise.all([checkout(body, env, SESSION), checkout(body, env, OTHER)]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(mockSessionsCreate).toHaveBeenCalledTimes(1);
  });

  it("one account using two codes at the same moment: one trial, and the other code stays unused", async () => {
    const env = makeEnv({ RATE_LIMIT: slowKV() });
    const a = await makeTrialInvite("Pro", "jane2026", SECRET);
    const b = await makeTrialInvite("Pro", "jane2027", SECRET);
    const results = await Promise.all([
      checkout({ tier: "Pro", billing: "Yearly", trialInvite: a }, env),
      checkout({ tier: "Pro", billing: "Yearly", trialInvite: b }, env),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    const winner = results[0].status === 200 ? b : a; // the loser's code
    expect((await checkout({ tier: "Pro", billing: "Yearly", trialInvite: winner }, env, OTHER)).status).toBe(200);
  });
});
