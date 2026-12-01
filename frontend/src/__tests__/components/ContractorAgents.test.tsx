/**
 * Contractor agent keys in the UI:
 *  - ContractorAgentsSettings (Settings → AI agents, contractors): lists the
 *    contractor's agents, adds one with scopes, a quote limit and a length,
 *    renews and revokes, and shows the canister's refusal as written.
 *  - AgentOffersSetting (Settings → Privacy, homeowners): the switch for
 *    offers from contractors' assistants, saved as it changes.
 *  - AgentSentNote: the label on a quote or visit offer an agent sent.
 */
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach } from "vitest";

const { svc, mockToastError, mockToastSuccess } = vi.hoisted(() => ({
  svc: {
    getMyAgents: vi.fn(),
    linkAgent: vi.fn(),
    revokeAgent: vi.fn(),
    getAgentOffersAllowed: vi.fn(),
    setAgentOffersAllowed: vi.fn(),
    getAgentEndpoint: vi.fn(),
    connectAgentEndpoint: vi.fn(),
    removeAgentEndpoint: vi.fn(),
  },
  mockToastError: vi.fn(),
  mockToastSuccess: vi.fn(),
}));
vi.mock("@/services/contractorAgents", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/contractorAgents")>()),
  ...svc,
}));
vi.mock("react-hot-toast", () => ({ default: { success: mockToastSuccess, error: mockToastError } }));

import { ContractorAgentsSettings, AgentOffersSetting, AgentSentNote } from "@/components/ContractorAgents";

const DAY = 86_400_000;
const KEY = "2vxsx-fae";
const LINK = {
  agent: "abcde-key",
  name: "Front desk",
  scopes: ["readLeads", "submitQuote"],
  maxQuoteCents: 250_000,
  createdAt: Date.now() - DAY,
  expiresAt: Date.now() + 29 * DAY,
  pending: false,
};

beforeEach(() => {
  vi.clearAllMocks();
  svc.getMyAgents.mockResolvedValue([]);
  svc.getAgentEndpoint.mockResolvedValue(null);
});

describe("ContractorAgentsSettings", () => {
  it("explains what an agent can and can't do, and that its quotes are real bids", async () => {
    render(<ContractorAgentsSettings />);
    expect(await screen.findByRole("heading", { name: "AI agents" })).toBeInTheDocument();
    const intro = screen.getByText(/acts for your business/);
    expect(intro).toHaveTextContent(/labelled/);
    expect(intro).toHaveTextContent(/can't accept work, sign jobs, take payments or change your profile/);
    expect(screen.getByText(/real bids from you/)).toBeInTheDocument();
    expect(await screen.findByText("No agents yet.")).toBeInTheDocument();
  });

  it("lists agents with what they may do, their limit and expiry", async () => {
    svc.getMyAgents.mockResolvedValue([
      LINK,
      { ...LINK, agent: "old-key", name: "Old bot", expiresAt: Date.now() - DAY },
    ]);
    render(<ContractorAgentsSettings />);
    const row = await screen.findByTestId("agent-abcde-key");
    expect(row).toHaveTextContent("Front desk");
    expect(row).toHaveTextContent("See new leads and my quotes");
    expect(row).toHaveTextContent("Send quotes up to $2,500");
    expect(row).toHaveTextContent(/Expires in 29 days/);
    expect(screen.getByTestId("agent-old-key")).toHaveTextContent("Expired");
  });

  it("S-3: says a pending agent can't act until its key accepts the link", async () => {
    svc.getMyAgents.mockResolvedValue([{ ...LINK, pending: true }]);
    render(<ContractorAgentsSettings />);
    const row = await screen.findByTestId("agent-abcde-key");
    expect(row).toHaveTextContent(/Waiting for the agent to accept/);
    expect(row).toHaveTextContent(/acceptAgentLink/);
  });

  it("says anyone can check an agent, and links each one to its public check", async () => {
    svc.getMyAgents.mockResolvedValue([LINK]);
    render(<ContractorAgentsSettings />);
    const row = await screen.findByTestId("agent-abcde-key");
    expect(screen.getByText(/Anyone can check/)).toHaveTextContent(/business name/);
    expect(screen.getByText(/Anyone can check/)).toHaveTextContent(/not your quote limit/);
    const check = screen.getByRole("link", { name: "Public check for Front desk" });
    expect(row).toContainElement(check);
    expect(check.getAttribute("href")).toBe(`${window.location.origin}/verify-agent?key=abcde-key`);
  });

  it("connects an agent's web address, and shows why a check failed", async () => {
    svc.getMyAgents.mockResolvedValue([LINK]);
    render(<ContractorAgentsSettings />);
    const row = await screen.findByTestId("agent-abcde-key");
    fireEvent.click(screen.getByRole("button", { name: "Connect web address for Front desk" }));
    const field = screen.getByLabelText("Agent Card address");
    expect(row).toHaveTextContent("homegentic-agents.json");

    svc.connectAgentEndpoint.mockRejectedValueOnce(new Error("Publish the file first."));
    fireEvent.change(field, { target: { value: "https://acme.example/card.json" } });
    fireEvent.click(screen.getByRole("button", { name: "Check and connect" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Publish the file first.");

    svc.connectAgentEndpoint.mockResolvedValueOnce({
      domain: "acme.example",
      cardName: "Acme",
      serviceUrl: "https://acme.example/a2a",
    });
    svc.getAgentEndpoint.mockResolvedValue({
      cardUrl: "https://acme.example/card.json",
      serviceUrl: "https://acme.example/a2a",
      domain: "acme.example",
      cardName: "Acme",
      checkedAt: Date.now(),
    });
    fireEvent.click(screen.getByRole("button", { name: "Check and connect" }));
    await waitFor(() =>
      expect(svc.connectAgentEndpoint).toHaveBeenLastCalledWith("abcde-key", "https://acme.example/card.json"),
    );
    expect(await screen.findByText(/Web address: acme.example/)).toBeInTheDocument();
    expect(mockToastSuccess).toHaveBeenCalled();
  });

  it("removes an agent's web address", async () => {
    svc.getMyAgents.mockResolvedValue([LINK]);
    svc.getAgentEndpoint.mockResolvedValue({
      cardUrl: "https://acme.example/card.json",
      serviceUrl: "https://acme.example/a2a",
      domain: "acme.example",
      cardName: "Acme",
      checkedAt: Date.now(),
    });
    svc.removeAgentEndpoint.mockResolvedValue(undefined);
    render(<ContractorAgentsSettings />);
    expect(await screen.findByText(/Web address: acme.example/)).toBeInTheDocument();
    svc.getAgentEndpoint.mockResolvedValue(null);
    fireEvent.click(screen.getByRole("button", { name: "Remove web address for Front desk" }));
    await waitFor(() => expect(svc.removeAgentEndpoint).toHaveBeenCalledWith("abcde-key"));
    await waitFor(() => expect(screen.queryByText(/Web address: acme.example/)).toBeNull());
  });

  it("adds an agent with the chosen scopes, limit and length", async () => {
    svc.linkAgent.mockResolvedValue(LINK);
    render(<ContractorAgentsSettings />);
    await screen.findByText("No agents yet.");
    fireEvent.change(screen.getByLabelText("Agent key (principal)"), { target: { value: " abcde-key " } });
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Front desk" } });
    fireEvent.click(screen.getByLabelText("Send quotes, up to a limit"));
    fireEvent.change(screen.getByLabelText("Largest quote it may send ($)"), { target: { value: "2500" } });
    fireEvent.change(screen.getByLabelText("Days until the key expires"), { target: { value: "60" } });
    svc.getMyAgents.mockResolvedValue([LINK]);
    fireEvent.click(screen.getByRole("button", { name: "Add agent" }));
    await waitFor(() =>
      expect(svc.linkAgent).toHaveBeenCalledWith({
        agent: "abcde-key",
        name: "Front desk",
        scopes: ["readLeads", "submitQuote"],
        maxQuoteCents: 250_000,
        days: 60,
      }),
    );
    expect(await screen.findByTestId("agent-abcde-key")).toBeInTheDocument();
    expect(mockToastSuccess).toHaveBeenCalled();
  });

  it("shows the refusal as written", async () => {
    svc.linkAgent.mockRejectedValue(new Error("Only verified businesses can add agents."));
    render(<ContractorAgentsSettings />);
    await screen.findByText("No agents yet.");
    fireEvent.change(screen.getByLabelText("Agent key (principal)"), { target: { value: KEY } });
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Bot" } });
    fireEvent.click(screen.getByRole("button", { name: "Add agent" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Only verified businesses can add agents.");
  });

  it("renews and revokes", async () => {
    svc.getMyAgents.mockResolvedValue([LINK]);
    svc.linkAgent.mockResolvedValue(LINK);
    svc.revokeAgent.mockResolvedValue(undefined);
    render(<ContractorAgentsSettings />);
    await screen.findByTestId("agent-abcde-key");
    fireEvent.click(screen.getByRole("button", { name: "Renew Front desk for 90 days" }));
    await waitFor(() =>
      expect(svc.linkAgent).toHaveBeenCalledWith({
        agent: "abcde-key",
        name: "Front desk",
        scopes: ["readLeads", "submitQuote"],
        maxQuoteCents: 250_000,
        days: 90,
      }),
    );
    svc.getMyAgents.mockResolvedValue([]);
    fireEvent.click(screen.getByRole("button", { name: "Revoke Front desk" }));
    await waitFor(() => expect(svc.revokeAgent).toHaveBeenCalledWith("abcde-key"));
    expect(await screen.findByText("No agents yet.")).toBeInTheDocument();
  });
});

describe("AgentOffersSetting", () => {
  it("loads, saves straight away and rolls back on failure", async () => {
    svc.getAgentOffersAllowed.mockResolvedValue(true);
    svc.setAgentOffersAllowed.mockResolvedValue(undefined);
    render(<AgentOffersSetting />);
    const sw = await screen.findByRole("switch", { name: "Offers from contractors' assistants" });
    await waitFor(() => expect(sw).toBeEnabled());
    expect(sw).toHaveAttribute("aria-checked", "true");
    expect(screen.getByText(/always labelled/)).toBeInTheDocument();
    fireEvent.click(sw);
    await waitFor(() => expect(svc.setAgentOffersAllowed).toHaveBeenCalledWith(false));
    expect(sw).toHaveAttribute("aria-checked", "false");

    svc.setAgentOffersAllowed.mockRejectedValue(new Error("nope"));
    fireEvent.click(sw);
    await waitFor(() => expect(mockToastError).toHaveBeenCalled());
    expect(sw).toHaveAttribute("aria-checked", "false");
  });
});

describe("AgentSentNote", () => {
  it("names the business and agent", () => {
    render(<AgentSentNote businessName="Acme Plumbing" stamp={{ agent: "k", name: "Front desk", at: 0 }} />);
    expect(screen.getByText("Sent by Acme Plumbing's assistant (Front desk)")).toBeInTheDocument();
  });
});
