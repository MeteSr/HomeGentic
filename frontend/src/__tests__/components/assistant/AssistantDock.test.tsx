/**
 * The assistant on every signed-in page (ease-of-use audit 2026-12-16, step 3):
 * a button in the header and Ctrl/⌘+K open a panel with the same assistant as
 * the dashboard's ask bar, told which page the user is on.
 *
 *  AS.1 the button opens the panel; Close and Escape reset and close it
 *  AS.2 Ctrl+K or ⌘+K opens it from anywhere, and closes it again
 *  AS.3 a typed question goes to the assistant with the current page
 *  AS.4 the answer is announced; a tool's link opens the page and closes the panel
 *  AS.5 the approval card and the plan card show in the panel
 *  AS.6 "What can I ask?" lists examples for the user's role; picking one fills the box
 *  AS.7 another page can open it with a draft question
 */
import { render, screen, fireEvent, act } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { MemoryRouter } from "react-router-dom";

const { mockUseVoiceAgent, mockNavigate } = vi.hoisted(() => ({
  mockUseVoiceAgent: vi.fn(),
  mockNavigate: vi.fn(),
}));
let mockRole = "Homeowner";

vi.mock("@/hooks/useVoiceAgent", () => ({ useVoiceAgent: mockUseVoiceAgent }));
vi.mock("@/store/authStore", () => ({
  useAuthStore: () => ({ profile: { role: mockRole } }),
}));
vi.mock("@/store/propertyStore", () => ({
  usePropertyStore: () => ({ properties: [{ id: 7, address: "12 Oak St", city: "Austin", state: "TX" }] }),
}));
vi.mock("react-router-dom", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-router-dom")>();
  return { ...actual, useNavigate: () => mockNavigate };
});

import { AssistantButton, AssistantDock } from "@/components/assistant/AssistantDock";
import { useAssistantStore } from "@/store/assistantStore";

function voice(overrides: Record<string, unknown> = {}) {
  return {
    state: "idle",
    transcript: "",
    response: "",
    error: null,
    isSupported: false,
    pendingProposal: null,
    pendingPlan: null,
    pendingApproval: null,
    actionLink: null,
    comparison: null,
    fallbackNotice: false,
    reset: vi.fn(),
    ask: vi.fn(),
    startListening: vi.fn(),
    stopListening: vi.fn(),
    approveAction: vi.fn(),
    declineAction: vi.fn(),
    approvePlan: vi.fn(),
    dismissPlan: vi.fn(),
    confirmProposal: vi.fn(),
    dismissProposal: vi.fn(),
    ...overrides,
  };
}

const COMPARISON = {
  propertyId: "prop-1", system: "Water Heater", horizonYears: 5, best: "Replace now", bestAction: "replace",
  why: "Replace now has the lowest likely cost over 5 years.", ageAssumed: false, assumptions: [],
  options: [
    { label: "Replace now", action: "replace", likelyDollars: 1055, lowDollars: 900, highDollars: 900, cashDollars: 1977, breakdownChancePct: 4, lifeLeftYears: 7.1, scorePoints: 0, best: true },
    { label: "Wait", action: "wait", likelyDollars: 2485, lowDollars: 150, highDollars: 4868, cashDollars: 3250, breakdownChancePct: 66, lifeLeftYears: 6.1, scorePoints: 0, best: false },
  ],
} as const;

function renderDock(path = "/properties/7?tab=bills", label = "Property") {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <AssistantButton />
      <AssistantDock pageLabel={label} />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  mockRole = "Homeowner";
  mockUseVoiceAgent.mockReturnValue(voice());
  act(() => useAssistantStore.getState().close());
});

describe("AssistantDock", () => {
  it("AS.1 the button opens the panel; Close resets and closes it", () => {
    const v = voice();
    mockUseVoiceAgent.mockReturnValue(v);
    renderDock();
    expect(screen.queryByRole("dialog", { name: "Assistant" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /^ask the assistant/i }));
    expect(screen.getByRole("dialog", { name: "Assistant" })).toBeInTheDocument();
    expect(screen.getByLabelText("Ask the assistant")).toHaveFocus();
    fireEvent.click(screen.getByRole("button", { name: "Close the assistant" }));
    expect(v.reset).toHaveBeenCalled();
    expect(screen.queryByRole("dialog", { name: "Assistant" })).toBeNull();
  });

  it("AS.1 Escape closes it", () => {
    renderDock();
    fireEvent.click(screen.getByRole("button", { name: /^ask the assistant/i }));
    fireEvent.keyDown(screen.getByLabelText("Ask the assistant"), { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "Assistant" })).toBeNull();
  });

  it("AS.2 Ctrl+K and ⌘+K open and close it from anywhere", () => {
    renderDock();
    fireEvent.keyDown(document, { key: "k", ctrlKey: true });
    expect(screen.getByRole("dialog", { name: "Assistant" })).toBeInTheDocument();
    fireEvent.keyDown(document, { key: "k", metaKey: true });
    expect(screen.queryByRole("dialog", { name: "Assistant" })).toBeNull();
  });

  it("AS.3 a typed question goes to the assistant with the page it was asked from", () => {
    const v = voice();
    mockUseVoiceAgent.mockReturnValue(v);
    renderDock("/properties/7?tab=bills", "Property");
    fireEvent.click(screen.getByRole("button", { name: /^ask the assistant/i }));
    const input = screen.getByLabelText("Ask the assistant") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "is this bill high?" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(v.ask).toHaveBeenCalledWith("is this bill high?");
    expect(input.value).toBe("");
    expect(mockUseVoiceAgent).toHaveBeenLastCalledWith({
      page: { path: "/properties/7?tab=bills", label: "Property, bills tab" },
    });
  });

  it("AS.4 the answer is announced; a tool's link opens the page and closes the panel", () => {
    mockUseVoiceAgent.mockReturnValue(
      voice({
        transcript: "how do I transfer my home?",
        response: "The button below opens it.",
        actionLink: { href: "/properties/7?tab=settings", label: "Transfer a home to a buyer" },
      }),
    );
    renderDock();
    fireEvent.click(screen.getByRole("button", { name: /^ask the assistant/i }));
    expect(screen.getByText("The button below opens it.").closest("[aria-live]")).toHaveAttribute(
      "aria-live",
      "polite",
    );
    fireEvent.click(screen.getByRole("button", { name: "Transfer a home to a buyer" }));
    expect(mockNavigate).toHaveBeenCalledWith("/properties/7?tab=settings");
    expect(screen.queryByRole("dialog", { name: "Assistant" })).toBeNull();
  });

  it("AS.4b the options card shows in the panel; its next step asks the assistant", () => {
    const v = voice({ transcript: "repair or replace?", response: "Replacing is likely cheaper.", comparison: COMPARISON });
    mockUseVoiceAgent.mockReturnValue(v);
    renderDock();
    fireEvent.click(screen.getByRole("button", { name: /^ask the assistant/i }));
    expect(screen.getByRole("region", { name: /Water Heater: your options/ })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Get quotes to replace it" }));
    expect(v.ask).toHaveBeenCalledWith(expect.stringMatching(/^Open a quote request to replace the water heater/));
  });

  it("AS.5 the approval card and the plan card show in the panel", () => {
    const v = voice({
      transcript: "add an office",
      response: "This needs your OK.",
      pendingApproval: { tool: "add_room", title: "Add a room", note: "Adds it.", fields: [], tapOnly: false },
      pendingPlan: {
        task: "storm_prep",
        title: "Storm prep for 12 Oak St",
        steps: [{ tool: "share_report", input: { property_id: "7", expiry_days: 90 }, why: "x" }],
      },
    });
    mockUseVoiceAgent.mockReturnValue(v);
    renderDock();
    fireEvent.click(screen.getByRole("button", { name: /^ask the assistant/i }));
    fireEvent.click(screen.getByRole("button", { name: "Approve" }));
    expect(v.approveAction).toHaveBeenCalled();
    expect(screen.getByText(/^For 12 Oak St/)).toBeInTheDocument();
  });

  it("AS.6 'What can I ask?' lists the homeowner's areas; an example fills the box without sending", () => {
    const v = voice();
    mockUseVoiceAgent.mockReturnValue(v);
    renderDock();
    fireEvent.click(screen.getByRole("button", { name: /^ask the assistant/i }));
    fireEvent.click(screen.getByRole("button", { name: "What can I ask?" }));
    expect(screen.getByText("Maintenance plan")).toBeInTheDocument();
    expect(screen.queryByText("Contractor leads")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Log a plumber visit yesterday for $300" }));
    expect((screen.getByLabelText("Ask the assistant") as HTMLInputElement).value).toBe(
      "Log a plumber visit yesterday for $300",
    );
    expect(v.ask).not.toHaveBeenCalled();
  });

  it("AS.6 contractors see their own examples", () => {
    mockRole = "Contractor";
    renderDock("/contractor-dashboard", "Dashboard");
    fireEvent.click(screen.getByRole("button", { name: /^ask the assistant/i }));
    fireEvent.click(screen.getByRole("button", { name: "What can I ask?" }));
    expect(screen.getByRole("button", { name: "What new leads match my work?" })).toBeInTheDocument();
    expect(screen.queryByText("Maintenance plan")).toBeNull();
  });

  it("AS.7 another page can open it with a draft question", () => {
    renderDock();
    act(() => useAssistantStore.getState().openAssistant("What needs attention at my house?"));
    expect((screen.getByLabelText("Ask the assistant") as HTMLInputElement).value).toBe(
      "What needs attention at my house?",
    );
  });
});
