/**
 * paymentService: the pilot's free trial and other free plans.
 *
 *  - getMyFreePlan: why the caller's running plan is free (payment canister)
 *  - startTrialCheckout: Stripe checkout for a 90-day trial with an invite code
 *  - getTrialStatus / openTrialCard: when the trial ends, whether a card is on
 *    file, and Stripe's page for adding one (voice Worker)
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

const mockGetMyFreePlan = vi.fn();

vi.mock("@/services/actor", () => ({
  getAgent: vi.fn().mockResolvedValue({}),
  getPrincipal: vi.fn().mockResolvedValue("2vxsx-fae"),
  resetAgent: vi.fn(),
}));
vi.mock("@/services/voiceAgentHeaders", () => ({
  voiceAgentFetch: (url: string, init?: RequestInit) => (global.fetch as any)(url, init),
  voiceAgentHeaders: () => ({ "Content-Type": "application/json" }),
}));
vi.mock("@icp-sdk/core/agent", () => ({
  Actor: { createActor: vi.fn(() => ({ getMyFreePlan: mockGetMyFreePlan })) },
  HttpAgent: { create: vi.fn().mockResolvedValue({}) },
}));

import { paymentService } from "@/services/payment";

const okJson = (body: unknown, ok = true) => ({ ok, json: async () => body }) as Response;

beforeEach(() => {
  vi.clearAllMocks();
  paymentService.reset();
  delete (window as any).__e2e_free_plan;
  Object.defineProperty(window, "location", {
    value: { href: "", origin: "http://localhost:3000" },
    writable: true,
    configurable: true,
  });
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe("paymentService.getMyFreePlan", () => {
  it("returns Trial, Grant or Handoff from the canister, and null for a paid plan", async () => {
    mockGetMyFreePlan.mockResolvedValueOnce([{ Trial: null }]);
    expect(await paymentService.getMyFreePlan()).toBe("Trial");
    mockGetMyFreePlan.mockResolvedValueOnce([{ Handoff: null }]);
    expect(await paymentService.getMyFreePlan()).toBe("Handoff");
    mockGetMyFreePlan.mockResolvedValueOnce([]);
    expect(await paymentService.getMyFreePlan()).toBeNull();
  });

  it("uses the E2E mock when one is set", async () => {
    (window as any).__e2e_free_plan = "Grant";
    expect(await paymentService.getMyFreePlan()).toBe("Grant");
    expect(mockGetMyFreePlan).not.toHaveBeenCalled();
  });
});

describe("paymentService.startTrialCheckout", () => {
  it("sends the invite code and goes to Stripe", async () => {
    const fetchSpy = vi.spyOn(global, "fetch").mockResolvedValueOnce(okJson({ url: "https://checkout.stripe.test/t" }));
    await paymentService.startTrialCheckout("ContractorPro", "hgt2-c-bobroof1-29991231-" + "0".repeat(32));
    const [url, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(url).toMatch(/\/api\/stripe\/create-checkout$/);
    expect(JSON.parse(init.body as string)).toEqual({
      tier: "ContractorPro",
      billing: "Monthly",
      trialInvite: "hgt2-c-bobroof1-29991231-" + "0".repeat(32),
      successUrl: "http://localhost:3000/payment-success?session_id={CHECKOUT_SESSION_ID}",
      cancelUrl: "http://localhost:3000/trial?code=hgt2-c-bobroof1-29991231-" + "0".repeat(32),
    });
    expect(window.location.href).toBe("https://checkout.stripe.test/t");
  });

  it("Pro trials use the yearly price", async () => {
    const fetchSpy = vi.spyOn(global, "fetch").mockResolvedValueOnce(okJson({ url: "u" }));
    await paymentService.startTrialCheckout("Pro", "hgt2-p-jane2026-29991231-" + "0".repeat(32));
    expect(JSON.parse((fetchSpy.mock.calls[0][1] as RequestInit).body as string).billing).toBe("Yearly");
  });

  it("throws the Worker's reason when it refuses", async () => {
    vi.spyOn(global, "fetch").mockResolvedValueOnce(okJson({ error: "That invite has already been used" }, false));
    await expect(paymentService.startTrialCheckout("Pro", "x")).rejects.toThrow("That invite has already been used");
  });
});

describe("paymentService.getTrialStatus / openTrialCard", () => {
  it("reads the trial's end and card from the Worker", async () => {
    vi.spyOn(global, "fetch").mockResolvedValueOnce(
      okJson({ trialing: true, trialEnd: 1_900_000_000_000, hasCard: false }),
    );
    expect(await paymentService.getTrialStatus()).toEqual({
      trialing: true,
      trialEnd: 1_900_000_000_000,
      hasCard: false,
    });
  });

  it("uses the E2E mock when one is set", async () => {
    (window as any).__e2e_trial_status = { trialing: true, trialEnd: 5, hasCard: true };
    const fetchSpy = vi.spyOn(global, "fetch");
    expect(await paymentService.getTrialStatus()).toEqual({ trialing: true, trialEnd: 5, hasCard: true });
    expect(fetchSpy).not.toHaveBeenCalled();
    delete (window as any).__e2e_trial_status;
  });

  it("opens Stripe's add-a-card page, coming back to Settings", async () => {
    const fetchSpy = vi.spyOn(global, "fetch").mockResolvedValueOnce(okJson({ url: "https://billing.stripe.test/p" }));
    await paymentService.openTrialCard();
    const [url, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(url).toMatch(/\/api\/stripe\/trial-card$/);
    expect(JSON.parse(init.body as string)).toEqual({ returnUrl: "http://localhost:3000/settings?tab=subscription" });
    expect(window.location.href).toBe("https://billing.stripe.test/p");
  });

  it("openTrialCard throws the Worker's reason", async () => {
    vi.spyOn(global, "fetch").mockResolvedValueOnce(okJson({ error: "No free trial on this account" }, false));
    await expect(paymentService.openTrialCard()).rejects.toThrow("No free trial on this account");
  });
});
