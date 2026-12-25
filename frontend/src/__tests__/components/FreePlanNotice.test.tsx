/**
 * Settings → Subscription for plans nobody is paying for yet.
 *
 * FPN.1 the plan line never says "Renews" for a free trial, a grant or a
 *       handoff year
 * FPN.2 a trial with no card says when it ends, what happens then, and offers
 *       to add a card
 * FPN.3 a trial with a card says the plan carries on at its price
 * FPN.4 a grant or handoff year says it doesn't renew and nothing is charged
 */
import { render, screen, waitFor, fireEvent } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach } from "vitest";

const { mockGetTrialStatus, mockOpenTrialCard } = vi.hoisted(() => ({
  mockGetTrialStatus: vi.fn(),
  mockOpenTrialCard: vi.fn(),
}));
vi.mock("@/services/payment", () => ({
  paymentService: { getTrialStatus: mockGetTrialStatus, openTrialCard: mockOpenTrialCard },
}));

import FreePlanNotice, { planStatusLine } from "@/components/FreePlanNotice";

const DAY = 86_400_000;
const NOW = new Date(2027, 0, 10).getTime();
const END = NOW + 30 * DAY;
const long = (ms: number) =>
  new Date(ms).toLocaleDateString(undefined, { month: "long", day: "numeric", year: "numeric" });
const short = (ms: number) => new Date(ms).toLocaleDateString();

beforeEach(() => vi.clearAllMocks());

describe("FPN.1 — planStatusLine", () => {
  it("free plans say when they end, never 'Renews'", () => {
    expect(planStatusLine({ expiresAt: END, cancelledAt: null, freePlan: "Trial" }, NOW)).toBe(
      `Free trial, ends ${short(END)}`,
    );
    expect(planStatusLine({ expiresAt: END, cancelledAt: null, freePlan: "Grant" }, NOW)).toBe(
      `Free until ${short(END)}, doesn't renew`,
    );
    expect(planStatusLine({ expiresAt: END, cancelledAt: null, freePlan: "Handoff" }, NOW)).toBe(
      `Free until ${short(END)}, doesn't renew`,
    );
  });

  it("paid plans keep their wording", () => {
    expect(planStatusLine({ expiresAt: END, cancelledAt: null, freePlan: null }, NOW)).toBe(`Renews ${short(END)}`);
    expect(planStatusLine({ expiresAt: END, cancelledAt: NOW, freePlan: null }, NOW)).toBe(
      `Cancelled — access ends ${short(END)}`,
    );
    expect(planStatusLine({ expiresAt: NOW - DAY, cancelledAt: null, freePlan: "Trial" }, NOW)).toBe("Expired");
    expect(planStatusLine({ expiresAt: null, cancelledAt: null, freePlan: null }, NOW)).toBe("Active subscription");
  });
});

describe("FPN.2 — trial with no card", () => {
  it("says when it ends and what happens, and the button opens Stripe's card page", async () => {
    mockGetTrialStatus.mockResolvedValue({ trialing: true, trialEnd: END, hasCard: false });
    render(<FreePlanNotice kind="Trial" tier="Pro" expiresAt={END} />);
    await waitFor(() => expect(screen.getByText(new RegExp(`Add a card before ${long(END)}`))).toBeInTheDocument());
    expect(screen.getByText(/\$59 a year/)).toBeInTheDocument();
    expect(screen.getByText(/goes back to the Free plan/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /add a card/i }));
    expect(mockOpenTrialCard).toHaveBeenCalled();
  });

  it("still says when it ends when the trial details can't be read", async () => {
    mockGetTrialStatus.mockRejectedValue(new Error("down"));
    render(<FreePlanNotice kind="Trial" tier="ContractorPro" expiresAt={END} />);
    await waitFor(() => expect(screen.getByText(new RegExp(`Your free trial ends ${long(END)}`))).toBeInTheDocument());
  });
});

describe("FPN.3 — trial with a card", () => {
  it("says the plan carries on at its price, and offers to change the card", async () => {
    mockGetTrialStatus.mockResolvedValue({ trialing: true, trialEnd: END, hasCard: true });
    render(<FreePlanNotice kind="Trial" tier="ContractorPro" expiresAt={END} />);
    await waitFor(() => expect(screen.getByText(/card is on file/i)).toBeInTheDocument());
    expect(screen.getByText(/\$40 a month/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /change card/i })).toBeInTheDocument();
  });
});

describe("FPN.4 — grants and handoff years", () => {
  it("say the plan doesn't renew and nothing is charged, with no card button", () => {
    const { unmount } = render(<FreePlanNotice kind="Grant" tier="Pro" expiresAt={END} />);
    expect(screen.getByText(new RegExp(`ends on ${long(END)} and doesn't renew`))).toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
    unmount();
    render(<FreePlanNotice kind="Handoff" tier="Pro" expiresAt={END} />);
    expect(screen.getByText(/came with your home's record/)).toBeInTheDocument();
    expect(mockGetTrialStatus).not.toHaveBeenCalled();
  });
});
