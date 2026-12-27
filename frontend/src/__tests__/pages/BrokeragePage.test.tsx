/**
 * BrokeragePage (/brokerage) — Bid to List referral fees are paid broker to broker:
 *   BP.1 someone with no brokerage can join theirs by licence number, or sign one up as its broker
 *        (accepting the referral agreement)
 *   BP.2 an agent sees whether their broker approved them, and can leave
 *   BP.3 the broker approves or removes agents and pays the fees the brokerage owes
 */

import { render, screen, waitFor, fireEvent } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { MemoryRouter } from "react-router-dom";
import BrokeragePage from "@/pages/BrokeragePage";

const m = vi.hoisted(() => ({
  getMyBrokerage: vi.fn(),
  getMyMembership: vi.fn(),
  getBrokerage: vi.fn(),
  joinBrokerage: vi.fn(),
  leaveBrokerage: vi.fn(),
  registerBrokerage: vi.fn(),
  getBrokerageAgents: vi.fn(),
  approveAgent: vi.fn(),
  removeBrokerageAgent: vi.fn(),
  getBrokerageFees: vi.fn(),
  startFeeCheckout: vi.fn(),
  assign: vi.fn(),
}));

vi.mock("@/services/brokerage", () => ({
  brokerageService: {
    getMyBrokerage: m.getMyBrokerage,
    getMyMembership: m.getMyMembership,
    getBrokerage: m.getBrokerage,
    joinBrokerage: m.joinBrokerage,
    leaveBrokerage: m.leaveBrokerage,
    registerBrokerage: m.registerBrokerage,
    getBrokerageAgents: m.getBrokerageAgents,
    approveAgent: m.approveAgent,
    removeBrokerageAgent: m.removeBrokerageAgent,
    getBrokerageFees: m.getBrokerageFees,
  },
}));
vi.mock("@/services/listing", () => ({ listingService: { startFeeCheckout: m.startFeeCheckout } }));
vi.mock("@/components/Layout", () => ({ Layout: ({ children }: any) => <div>{children}</div> }));
vi.mock("react-hot-toast", () => ({ default: { success: vi.fn(), error: vi.fn() } }));

const BROKERAGE = {
  licenseNumber: "CQ1000001",
  name: "Sunshine Realty",
  brokerName: "Pat Broker",
  brokerLicenseNumber: "BK1",
  billingEmail: "billing@sunshine.test",
  broker: "broker-1",
  agreementVersion: "2026-12-25",
  agreementAcceptedAt: 1,
  verified: true,
};

function renderPage(path = "/brokerage") {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <BrokeragePage />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  m.getMyBrokerage.mockResolvedValue(null);
  m.getMyMembership.mockResolvedValue(null);
  m.getBrokerageAgents.mockResolvedValue([]);
  m.getBrokerageFees.mockResolvedValue([]);
  Object.defineProperty(window, "location", { value: { ...window.location, assign: m.assign }, writable: true });
});

describe("BP.1 no brokerage yet", () => {
  it("joins a brokerage by its licence number", async () => {
    m.getBrokerage.mockResolvedValue({ licenseNumber: "CQ1000001", name: "Sunshine Realty", verified: true });
    m.joinBrokerage.mockResolvedValue({ brokerage: "CQ1000001", approved: false, requestedAt: 1 });
    renderPage();
    await waitFor(() => expect(screen.getByRole("heading", { name: /join your brokerage/i })).toBeInTheDocument());
    fireEvent.change(screen.getByLabelText(/brokerage licence number/i), { target: { value: " CQ1000001 " } });
    fireEvent.click(screen.getByRole("button", { name: /ask to join/i }));
    await waitFor(() => expect(m.joinBrokerage).toHaveBeenCalledWith("CQ1000001"));
    await waitFor(() => expect(screen.getByText(/waiting for your broker to approve you/i)).toBeInTheDocument());
  });

  it("says when no brokerage has that licence number", async () => {
    m.getBrokerage.mockResolvedValue(null);
    renderPage();
    await waitFor(() => screen.getByLabelText(/brokerage licence number/i));
    fireEvent.change(screen.getByLabelText(/brokerage licence number/i), { target: { value: "CQ0" } });
    fireEvent.click(screen.getByRole("button", { name: /ask to join/i }));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent(/no brokerage with that licence/i));
    expect(m.joinBrokerage).not.toHaveBeenCalled();
  });

  it("signs a brokerage up only once the broker accepts the referral agreement", async () => {
    m.registerBrokerage.mockResolvedValue({ ...BROKERAGE, verified: false });
    renderPage();
    await waitFor(() => screen.getByRole("heading", { name: /sign up your brokerage/i }));
    // PT-6: a broker signs up as a verified agent under their own broker licence.
    expect(screen.getByRole("link", { name: /get verified as an agent/i })).toHaveAttribute("href", "/agents/verify");
    fireEvent.change(screen.getByLabelText(/^brokerage name/i), { target: { value: "Sunshine Realty" } });
    fireEvent.change(screen.getByLabelText(/^brokerage licence \(CQ/i), { target: { value: "CQ1000001" } });
    fireEvent.change(screen.getByLabelText(/^broker's name/i), { target: { value: "Pat Broker" } });
    fireEvent.change(screen.getByLabelText(/^broker's licence/i), { target: { value: "BK1" } });
    fireEvent.change(screen.getByLabelText(/^billing email/i), { target: { value: "billing@sunshine.test" } });
    const submit = screen.getByRole("button", { name: /sign up brokerage/i });
    expect(submit).toBeDisabled();
    fireEvent.click(screen.getByRole("checkbox", { name: /i'm the broker/i }));
    fireEvent.click(submit);
    await waitFor(() =>
      expect(m.registerBrokerage).toHaveBeenCalledWith({
        name: "Sunshine Realty",
        licenseNumber: "CQ1000001",
        brokerName: "Pat Broker",
        brokerLicenseNumber: "BK1",
        billingEmail: "billing@sunshine.test",
      }),
    );
    m.getMyBrokerage.mockResolvedValue({ ...BROKERAGE, verified: false });
    await waitFor(() => expect(screen.getByText(/HomeGentic is checking the licence/i)).toBeInTheDocument());
  });
});

describe("BP.2 an agent of a brokerage", () => {
  it("shows the approval and lets the agent leave", async () => {
    m.getMyMembership.mockResolvedValueOnce({ brokerage: "CQ1000001", approved: true, requestedAt: 1 });
    m.getBrokerage.mockResolvedValue({ licenseNumber: "CQ1000001", name: "Sunshine Realty", verified: true });
    m.leaveBrokerage.mockResolvedValue(undefined);
    renderPage();
    await waitFor(() => expect(screen.getByText(/your broker approved you/i)).toBeInTheDocument());
    expect(screen.getByText(/Sunshine Realty/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /leave this brokerage/i }));
    await waitFor(() => expect(m.leaveBrokerage).toHaveBeenCalled());
    await waitFor(() => expect(screen.getByRole("heading", { name: /join your brokerage/i })).toBeInTheDocument());
  });
});

describe("BP.3 the broker", () => {
  beforeEach(() => {
    m.getMyBrokerage.mockResolvedValue(BROKERAGE);
  });

  it("approves and removes agents", async () => {
    m.getBrokerageAgents.mockResolvedValue([
      { agentId: "a-1", name: "Ann Agent", licenseNumber: "SL1", approved: false, requestedAt: 1 },
      { agentId: "a-2", name: "Bo Agent", licenseNumber: "SL2", approved: true, requestedAt: 1 },
    ]);
    m.approveAgent.mockResolvedValue(undefined);
    m.removeBrokerageAgent.mockResolvedValue(undefined);
    renderPage();
    await waitFor(() => expect(screen.getByText("Ann Agent")).toBeInTheDocument());
    fireEvent.click(screen.getByRole("button", { name: /approve ann agent/i }));
    await waitFor(() => expect(m.approveAgent).toHaveBeenCalledWith("a-1"));
    fireEvent.click(screen.getByRole("button", { name: /remove bo agent/i }));
    await waitFor(() => expect(m.removeBrokerageAgent).toHaveBeenCalledWith("a-2"));
  });

  it("pays a fee the brokerage owes through Stripe and shows the settled ones", async () => {
    m.getBrokerageFees.mockResolvedValue([
      {
        id: "FEE_1",
        requestId: "BID_1",
        proposalId: "PROP_1",
        agentId: "a-1",
        homeownerId: "h",
        amountCents: 39_900,
        status: "Owed",
        createdAt: 1,
        updatedAt: 1,
      },
      {
        id: "FEE_2",
        requestId: "BID_2",
        proposalId: "PROP_2",
        agentId: "a-1",
        homeownerId: "h",
        amountCents: 39_900,
        status: "Paid",
        createdAt: 1,
        updatedAt: 1,
      },
    ]);
    m.getBrokerageAgents.mockResolvedValue([
      { agentId: "a-1", name: "Ann Agent", licenseNumber: "SL1", approved: true, requestedAt: 1 },
    ]);
    m.startFeeCheckout.mockResolvedValue("https://checkout.stripe.test/s");
    renderPage();
    await waitFor(() => expect(screen.getByRole("button", { name: /pay \$399/i })).toBeInTheDocument());
    expect(screen.getAllByText(/Ann Agent/).length).toBeGreaterThan(0);
    expect(screen.getByText(/^paid$/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /pay \$399/i }));
    await waitFor(() => expect(m.startFeeCheckout).toHaveBeenCalledWith("PROP_1"));
    expect(m.assign).toHaveBeenCalledWith("https://checkout.stripe.test/s");
  });

  it("says when card payments aren't set up, and when the payment page can't open", async () => {
    m.getBrokerageFees.mockResolvedValue([
      {
        id: "FEE_1",
        requestId: "BID_1",
        proposalId: "PROP_1",
        agentId: "a-1",
        homeownerId: "h",
        amountCents: 39_900,
        status: "Owed",
        createdAt: 1,
        updatedAt: 1,
      },
    ]);
    m.startFeeCheckout.mockResolvedValueOnce(null).mockRejectedValueOnce(new Error("nope"));
    renderPage();
    await waitFor(() => screen.getByRole("button", { name: /pay \$399/i }));
    fireEvent.click(screen.getByRole("button", { name: /pay \$399/i }));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent(/aren't set up yet/i));
    fireEvent.click(screen.getByRole("button", { name: /pay \$399/i }));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent(/nope|couldn't open/i));
  });

  it("thanks the broker back from Stripe", async () => {
    renderPage("/brokerage?fee_paid=1");
    await waitFor(() => expect(screen.getByText(/payment received/i)).toBeInTheDocument());
  });
});
