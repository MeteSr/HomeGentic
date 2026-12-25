/**
 * PaymentSuccessPage — was completely untested despite real branching logic
 * tied to the payment-security fixes in this PR (verify-session/verify-subscription).
 *
 * Covers:
 *   - legacy session_id flow: subscription success, gift result, verification error
 *   - no session_id / no subscription_id -> error state
 *   - subscriptionId present + not authenticated -> "awaiting-login" state,
 *     stamps sessionStorage.pendingVerification so AuthContext can return here
 *   - subscriptionId present + authenticated -> calls verify-subscription and
 *     renders the welcome state with the resolved tier
 */

import { render, screen, waitFor } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { MemoryRouter } from "react-router-dom";
import PaymentSuccessPage from "@/pages/PaymentSuccessPage";

const { mockVerifyStripeSession, mockGetPrincipal, mockIsAuthenticated } = vi.hoisted(() => ({
  mockVerifyStripeSession: vi.fn(),
  mockGetPrincipal:        vi.fn().mockResolvedValue("test-principal"),
  mockIsAuthenticated:     { value: true },
}));

vi.mock("@/services/payment", () => ({
  paymentService: { verifyStripeSession: mockVerifyStripeSession },
}));

vi.mock("@/services/actor", () => ({
  getPrincipal: mockGetPrincipal,
}));

vi.mock("@/store/authStore", () => ({
  useAuthStore: vi.fn(() => ({ isAuthenticated: mockIsAuthenticated.value })),
}));

// voiceAgentFetch adds the x-agent-session header; here it's a plain fetch.
vi.mock("@/services/voiceAgentHeaders", () => ({
  voiceAgentFetch: (url: string, init?: RequestInit) => (global.fetch as any)(url, init),
  voiceAgentHeaders: () => ({ "Content-Type": "application/json" }),
}));
vi.mock("@/contexts/AuthContext", () => ({
  useAuth: vi.fn(() => ({ login: vi.fn(), devLogin: vi.fn() })),
}));

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <PaymentSuccessPage />
    </MemoryRouter>
  );
}

describe("PaymentSuccessPage — legacy session_id flow", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockIsAuthenticated.value = true;
    sessionStorage.clear();
  });

  it("shows an error when neither session_id nor subscription_id is present", async () => {
    renderAt("/payment-success");
    await waitFor(() => expect(screen.getByText(/something went wrong/i)).toBeInTheDocument());
    expect(screen.getByText(/no session id found/i)).toBeInTheDocument();
  });

  it("renders the welcome state with the resolved tier on subscription success", async () => {
    mockVerifyStripeSession.mockResolvedValue({ type: "subscription", tier: "Pro" });
    renderAt("/payment-success?session_id=cs_test_123");
    await waitFor(() => expect(mockVerifyStripeSession).toHaveBeenCalledWith("cs_test_123"));
    await waitFor(() => expect(screen.getByText(/welcome to pro/i)).toBeInTheDocument());
  });

  it("a free trial says when it ends and that nothing has been charged", async () => {
    const trialEnd = new Date(2027, 2, 25).getTime();
    mockVerifyStripeSession.mockResolvedValue({ type: "subscription", tier: "Pro", trialEnd });
    renderAt("/payment-success?session_id=cs_test_trial");
    await waitFor(() => expect(screen.getByRole("heading", { name: /your free trial has started/i })).toBeInTheDocument());
    expect(screen.getByText(new RegExp(new Date(trialEnd).toLocaleDateString(undefined, { month: "long", day: "numeric", year: "numeric" })))).toBeInTheDocument();
    expect(screen.getByText(/nothing has been charged/i)).toBeInTheDocument();
    expect(screen.queryByText(/your subscription is active/i)).not.toBeInTheDocument();
  });

  it("renders the gift state with the token when the session is a gift", async () => {
    mockVerifyStripeSession.mockResolvedValue({ type: "gift", giftToken: "GIFT-XYZ" });
    renderAt("/payment-success?session_id=cs_test_gift");
    await waitFor(() => expect(screen.getByText(/gift is on its way/i)).toBeInTheDocument());
    expect(screen.getByText(/emailed your recipient/i)).toBeInTheDocument();
    expect(screen.getByText(`${window.location.origin}/gift/redeem?token=GIFT-XYZ`)).toBeInTheDocument();
  });

  it("renders an error state with the failure message when verification rejects", async () => {
    mockVerifyStripeSession.mockRejectedValue(new Error("Payment not complete"));
    renderAt("/payment-success?session_id=cs_test_bad");
    await waitFor(() => expect(screen.getByText(/something went wrong/i)).toBeInTheDocument());
    expect(screen.getByText("Payment not complete")).toBeInTheDocument();
  });
});

describe("PaymentSuccessPage — PaymentElement flow (subscription_id)", () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    vi.clearAllMocks();
    mockIsAuthenticated.value = true;
    sessionStorage.clear();
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it("stamps pendingVerification and shows the awaiting-login state when not authenticated", async () => {
    mockIsAuthenticated.value = false;
    // The component reads the real window.location (not MemoryRouter's
    // virtual path) to build the return URL, so put the browser there too.
    // (setup.ts stubs window.location with origin and href only.)
    const realLocation = window.location;
    (window as any).location = { ...realLocation, pathname: "/payment-success", search: "?subscription_id=sub_123&tier=Pro&billing=Yearly" };
    renderAt("/payment-success?subscription_id=sub_123&tier=Pro&billing=Yearly");

    await waitFor(() => expect(screen.getByText(/payment confirmed/i)).toBeInTheDocument());
    expect(screen.getByRole("button", { name: /set up my account/i })).toBeInTheDocument();
    expect(sessionStorage.getItem("pendingVerification")).toBe("/payment-success?subscription_id=sub_123&tier=Pro&billing=Yearly");
    (window as any).location = realLocation;
  });

  it("verifies the subscription server-side and renders the welcome state when authenticated", async () => {
    global.fetch = vi.fn().mockResolvedValue({
      json: () => Promise.resolve({ tier: "Pro" }),
    }) as any;

    renderAt("/payment-success?subscription_id=sub_123&tier=Basic");

    await waitFor(() => expect(global.fetch).toHaveBeenCalledWith(
      expect.stringContaining("/api/stripe/verify-subscription"),
      expect.objectContaining({ method: "POST" }),
    ));
    await waitFor(() => expect(screen.getByText(/welcome to pro/i)).toBeInTheDocument());
  });

  it("renders an error state when the server reports a verification failure", async () => {
    global.fetch = vi.fn().mockResolvedValue({
      json: () => Promise.resolve({ error: "PaymentIntent not succeeded" }),
    }) as any;

    renderAt("/payment-success?subscription_id=sub_bad");

    await waitFor(() => expect(screen.getByText(/something went wrong/i)).toBeInTheDocument());
    expect(screen.getByText("PaymentIntent not succeeded")).toBeInTheDocument();
  });
});
