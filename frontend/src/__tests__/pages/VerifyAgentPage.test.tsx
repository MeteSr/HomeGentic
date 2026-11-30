/**
 * /verify-agent: anyone checks which business an AI agent's key acts for
 * (contractor.getAgentRegistration). No sign-in.
 */
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/services/contractorAgents", async (orig) => {
  const actual = await orig<typeof import("@/services/contractorAgents")>();
  return { ...actual, checkAgent: vi.fn() };
});
vi.mock("@/components/RouteHead", () => ({ RouteHead: () => null }));
vi.mock("@/components/PublicNav", () => ({ PublicNav: () => null }));
vi.mock("@/components/PublicFooter", () => ({ PublicFooter: () => null }));

import VerifyAgentPage from "@/pages/VerifyAgentPage";
import { CanisterError } from "@/services/candid";
import { checkAgent as checkAgentFn, type AgentCheck } from "@/services/contractorAgents";

const checkAgent = vi.mocked(checkAgentFn);

const AGENT_PRINCIPAL = "us466-uw5wk-jq6ob-mnvqz-mwdfl-3d6ru-ktmdr-seaeq-iluja-655mc-aqe";
const REG: AgentCheck = {
  agent: AGENT_PRINCIPAL,
  contractor: "aaaaa-aa",
  businessName: "Acme Plumbing",
  name: "Front desk",
  scopes: ["readLeads", "offerVisitTimes", "submitQuote"],
  maxQuoteCents: null,
  expiresAt: Date.UTC(2027, 0, 15),
  verifiedBy: { kind: "license", licenseNumber: "CGC1234567" },
  endpoint: null,
};

const renderAt = (url = "/verify-agent") =>
  render(
    <MemoryRouter initialEntries={[url]}>
      <VerifyAgentPage />
    </MemoryRouter>,
  );

beforeEach(() => {
  checkAgent.mockReset();
});

describe("VerifyAgentPage", () => {
  it("shows the business a live key acts for and how it was verified", async () => {
    checkAgent.mockResolvedValue(REG);
    renderAt();
    fireEvent.change(screen.getByLabelText("Agent key"), { target: { value: AGENT_PRINCIPAL } });
    fireEvent.click(screen.getByRole("button", { name: "Check agent" }));
    const result = await screen.findByTestId("agent-check-result");
    expect(checkAgent).toHaveBeenCalledWith(AGENT_PRINCIPAL);
    expect(result.textContent).toMatch(/Front desk acts for Acme Plumbing/);
    expect(result.textContent).toMatch(/Florida licence CGC1234567/);
    expect(result.textContent).toMatch(/Offer visit times/);
    expect(result.textContent).toMatch(/Send quotes/);
    expect(result.textContent).toMatch(/2027/);
    // Not an endorsement.
    expect(result.textContent).toMatch(/isn't a review/i);
  });

  it("shows the agent's checked web address", async () => {
    checkAgent.mockResolvedValue({
      ...REG,
      endpoint: {
        cardUrl: "https://acme.example/card.json",
        serviceUrl: "https://a2a.acme.example/v1",
        domain: "acme.example",
        cardName: "Acme front desk",
        checkedAt: Date.UTC(2026, 10, 30),
      },
    });
    renderAt(`/verify-agent?key=${AGENT_PRINCIPAL}`);
    const result = await screen.findByTestId("agent-check-result");
    expect(result.textContent).toMatch(/Web address/);
    expect(result.textContent).toMatch(/acme\.example/);
    expect(screen.getByRole("link", { name: "acme.example" }).getAttribute("href")).toBe(
      "https://acme.example/card.json",
    );
  });

  it("names admin verification", async () => {
    checkAgent.mockResolvedValue({ ...REG, verifiedBy: { kind: "admin" } });
    renderAt(`/verify-agent?key=${AGENT_PRINCIPAL}`);
    const result = await screen.findByTestId("agent-check-result");
    expect(result.textContent).toMatch(/Verified by HomeGentic staff/);
  });

  it("checks the key in the link straight away", async () => {
    checkAgent.mockResolvedValue(REG);
    renderAt(`/verify-agent?key=${AGENT_PRINCIPAL}`);
    await waitFor(() => expect(checkAgent).toHaveBeenCalledWith(AGENT_PRINCIPAL));
    expect((screen.getByLabelText("Agent key") as HTMLInputElement).value).toBe(AGENT_PRINCIPAL);
  });

  it("warns when the key isn't a live HomeGentic agent", async () => {
    checkAgent.mockResolvedValue(null);
    renderAt(`/verify-agent?key=${AGENT_PRINCIPAL}`);
    const result = await screen.findByTestId("agent-check-result");
    expect(result.textContent).toMatch(/Not a live HomeGentic agent/);
    expect(result.textContent).toMatch(/expired|revoked/);
  });

  it("shows why a check failed", async () => {
    checkAgent.mockImplementation(async () => {
      throw new CanisterError("InvalidInput", "That isn't a valid agent key.");
    });
    renderAt();
    fireEvent.change(screen.getByLabelText("Agent key"), { target: { value: "nope" } });
    fireEvent.click(screen.getByRole("button", { name: "Check agent" }));
    const result = await screen.findByTestId("agent-check-result");
    expect(result.textContent).toMatch(/isn't a valid agent key/);
  });

  it("explains how to check without HomeGentic's website", () => {
    renderAt();
    expect(screen.getByText(/getAgentRegistration/, { selector: "pre" })).toBeTruthy();
    expect(screen.getByText(/update call/i)).toBeTruthy();
  });
});
