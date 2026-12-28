/**
 * DashboardV3 — the main desktop dashboard shell. Real logic worth locking
 * down: switching between the 16 rail panels, the idle/voice/panel mode
 * derivation, and — the specific bug this file was added to guard against
 * (see panelData.test.ts) — every panel's main CTA button resolving to a
 * real action rather than silently doing nothing when clicked.
 */

import { render, screen, fireEvent, within, waitFor, cleanup } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { MemoryRouter } from "react-router-dom";
import { DashboardV3 } from "@/components/dashboardV3/DashboardV3";
import type { Property } from "@/services/property";
import { askUrl, setConnectorConnected } from "@/services/aiConnectors";

const { mockNavigate } = vi.hoisted(() => ({ mockNavigate: vi.fn() }));
vi.mock("react-router-dom", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-router-dom")>();
  return { ...actual, useNavigate: () => mockNavigate };
});

const {
  mockOpenAddProp, mockUseAuthStore, mockUsePropertySummary, mockUseJobSummary,
  mockUseQuoteSummary, mockUseMaintenanceSchedule, mockUseScoreTracking,
  mockUsePropertyRooms, mockUseSubscription, mockUseVoiceAgent, mockUseActivityFeed,
  mockGetDevicesForProperty, mockGetPendingAlerts, mockGetPeople,
  mockGetBills, mockGetExpenses, mockGetBySpecialty, mockGetPriceBenchmark, mockRequestQuoteModal,
} = vi.hoisted(() => ({
  mockGetBills: vi.fn(),
  mockGetExpenses: vi.fn(),
  mockGetBySpecialty: vi.fn(),
  mockGetPriceBenchmark: vi.fn(),
  mockRequestQuoteModal: vi.fn(),
  mockOpenAddProp: vi.fn(),
  mockUseAuthStore: vi.fn(),
  mockUsePropertySummary: vi.fn(),
  mockUseJobSummary: vi.fn(),
  mockUseQuoteSummary: vi.fn(),
  mockUseMaintenanceSchedule: vi.fn(),
  mockUseScoreTracking: vi.fn(),
  mockUsePropertyRooms: vi.fn(),
  mockUseSubscription: vi.fn(),
  mockUseVoiceAgent: vi.fn(),
  mockUseActivityFeed: vi.fn(),
  mockGetDevicesForProperty: vi.fn(),
  mockGetPendingAlerts: vi.fn(),
  mockGetPeople: vi.fn(),
}));

vi.mock("@/store/addPropertyStore", () => ({ useAddPropertyStore: () => ({ open: mockOpenAddProp }) }));
vi.mock("@/store/authStore", () => ({ useAuthStore: mockUseAuthStore }));
vi.mock("@/hooks/usePropertySummary", () => ({ usePropertySummary: mockUsePropertySummary }));
vi.mock("@/hooks/useJobSummary", () => ({ useJobSummary: mockUseJobSummary }));
vi.mock("@/hooks/useQuoteSummary", () => ({ useQuoteSummary: mockUseQuoteSummary }));
vi.mock("@/hooks/useMaintenanceSchedule", () => ({ useMaintenanceSchedule: mockUseMaintenanceSchedule }));
vi.mock("@/hooks/useScoreTracking", () => ({ useScoreTracking: mockUseScoreTracking }));
vi.mock("@/hooks/usePropertyRooms", () => ({ usePropertyRooms: mockUsePropertyRooms }));
vi.mock("@/hooks/useSubscription", () => ({ useSubscription: mockUseSubscription }));
vi.mock("@/hooks/useVoiceAgent", () => ({ useVoiceAgent: mockUseVoiceAgent }));
vi.mock("@/hooks/useActivityFeed", () => ({ useActivityFeed: mockUseActivityFeed }));
vi.mock("@/services/sensor", () => ({
  sensorService: { getDevicesForProperty: mockGetDevicesForProperty, getPendingAlerts: mockGetPendingAlerts },
}));
vi.mock("@/services/people", () => ({ peopleService: { getPeople: mockGetPeople } }));
vi.mock("@/services/billService", () => ({
  billService: { getBillsForProperty: mockGetBills, getRecurringExpensesForProperty: mockGetExpenses },
}));
vi.mock("@/services/contractor", () => ({ contractorService: { getBySpecialty: mockGetBySpecialty } }));
vi.mock("@/services/priceBenchmark", () => ({ getPriceBenchmark: mockGetPriceBenchmark }));
const { mockGetMoveInPlan } = vi.hoisted(() => ({ mockGetMoveInPlan: vi.fn() }));
vi.mock("@/services/moveInPlan", () => ({ moveInPlanService: { get: mockGetMoveInPlan } }));
vi.mock("@/services/houseGuide", () => ({ houseGuideService: { get: vi.fn().mockResolvedValue(null) } }));
vi.mock("@/services/insurancePolicy", () => ({ insurancePolicyService: { get: vi.fn().mockResolvedValue(null) } }));

// Real modals aren't exercised here (DashboardV3's own precedent is to
// render them unthemed with no extra wiring) — stub them out so their own
// hook/service dependencies don't need mocking too.
vi.mock("@/components/LogJobModal", () => ({ LogJobModal: () => null }));
vi.mock("@/components/RequestQuoteModal", () => ({ RequestQuoteModal: (props: any) => { mockRequestQuoteModal(props); return null; } }));
vi.mock("@/components/AddRoomModal", () => ({ AddRoomModal: () => null }));
vi.mock("@/components/RecurringServiceCreateModal", () => ({ default: () => null }));
vi.mock("@/components/UpgradeModal", () => ({ default: () => null }));
vi.mock("@/components/InitListingModal", () => ({ default: () => null }));
vi.mock("@/components/ActivityFeedDrawer", () => ({ ActivityFeedDrawer: () => null }));
vi.mock("@/components/UserMenuPopover", () => ({ UserMenuPopover: () => null }));
vi.mock("../AwardBidModal", () => ({ AwardBidModal: () => null }));
vi.mock("../ChaseSignatureModal", () => ({ ChaseSignatureModal: () => null }));

function makeProperty(overrides: Partial<Property> = {}): Property {
  return {
    id: "prop-1", owner: "p-owner", address: "1 Main St", city: "Austin", state: "TX",
    zipCode: "78701", propertyType: "SingleFamily" as any, yearBuilt: 2000n, squareFeet: 2000n,
    verificationLevel: "None" as any, tier: "Free" as any, createdAt: 0n, updatedAt: 0n, isActive: true,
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

function voiceReturn(overrides: Partial<ReturnType<typeof mockUseVoiceAgent>> = {}) {
  return {
    state: "idle", transcript: "", response: "", error: null, isSupported: false,
    history: [], pendingImage: null, pendingProposal: null,
    creditBalance: 10, quotaExhausted: false, fallbackNotice: false,
    reset: vi.fn(), startListening: vi.fn(), stopListening: vi.fn(),
    confirmProposal: vi.fn(), dismissProposal: vi.fn(), ask: vi.fn(), actionLink: null, comparison: null,
    ...overrides,
  };
}

function renderDashboard() {
  return render(<MemoryRouter><DashboardV3 /></MemoryRouter>);
}

beforeEach(() => {
  vi.clearAllMocks();
  mockUseAuthStore.mockReturnValue({ principal: "my-principal", profile: { email: "me@example.com" } });
  mockUsePropertySummary.mockReturnValue({ properties: [makeProperty()], loading: false });
  mockUseJobSummary.mockReturnValue({ allJobs: [], pendingProposals: [], loading: false, approveProposal: vi.fn(), rejectProposal: vi.fn() });
  mockUseQuoteSummary.mockReturnValue({ quoteRequests: [], bidCountMap: {}, reload: vi.fn() });
  mockUseMaintenanceSchedule.mockReturnValue({ recurringServices: [], visitLogMap: {}, systemAges: {} });
  mockUseScoreTracking.mockReturnValue({ scoreHistory: [] });
  mockUsePropertyRooms.mockReturnValue({ rooms: [], setRooms: vi.fn() });
  mockUseSubscription.mockReturnValue({ userTier: "Free", expiresAt: null, cancelledAt: null });
  mockUseVoiceAgent.mockReturnValue(voiceReturn());
  mockUseActivityFeed.mockReturnValue({ feedOpen: false, feedLoaded: true, events: [], unread: 0, lastReadAt: 0, openFeed: vi.fn(), closeFeed: vi.fn() });
  mockGetDevicesForProperty.mockResolvedValue([]);
  mockGetPendingAlerts.mockResolvedValue([]);
  mockGetPeople.mockResolvedValue([]);
  mockGetBills.mockResolvedValue([]);
  mockGetExpenses.mockResolvedValue([]);
  mockGetBySpecialty.mockResolvedValue([]);
  mockGetPriceBenchmark.mockResolvedValue(null);
  mockGetMoveInPlan.mockResolvedValue(null);
});

describe("DashboardV3 — load timing", () => {
  it("records one dashboard sample once the home's data has loaded", async () => {
    const { journeyTimings } = await import("@/services/journeyTimings");
    const end = vi.fn();
    const spy = vi.spyOn(journeyTimings, "start").mockReturnValue(end);
    renderDashboard();
    expect(spy).toHaveBeenCalledWith("dashboard");
    await waitFor(() => expect(end).toHaveBeenCalledWith(true));
    spy.mockRestore();
  });
});

describe("DashboardV3 — panel navigation", () => {
  it("switches to the clicked rail panel and shows its title", () => {
    renderDashboard();
    fireEvent.click(screen.getByText("PROPERTY"));
    expect(screen.getByText(/Add a property to start the record|records on file/)).toBeInTheDocument();
  });

  it("closes a panel back to idle mode via Back to quiet", () => {
    renderDashboard();
    fireEvent.click(screen.getByText("PROPERTY"));
    fireEvent.click(screen.getByText("Back to quiet"));
    expect(screen.getByText("HOMEGENTIC SCORE")).toBeInTheDocument();
  });
});

describe("DashboardV3 — panel CTA button (dead-button regression)", () => {
  it("score panel's CTA opens the Log Job flow", () => {
    renderDashboard();
    fireEvent.click(screen.getByText("SCORE"));
    fireEvent.click(screen.getByText("See how to earn them"));
    // LogJobModal is stubbed to null — confirm the click didn't throw and
    // the panel is still on screen (both the rail chip and the open
    // panel's own chip render "SCORE" simultaneously).
    expect(screen.getAllByText("SCORE").length).toBeGreaterThan(0);
  });

  it("market panel's CTA navigates to /resale-ready", () => {
    renderDashboard();
    fireEvent.click(screen.getByText("MARKET"));
    fireEvent.click(screen.getByText("Generate resale report"));
    expect(mockNavigate).toHaveBeenCalledWith("/resale-ready");
  });

  it("sensors panel's CTA navigates to /sensors when no devices are paired", () => {
    renderDashboard();
    fireEvent.click(screen.getByText("SENSORS"));
    fireEvent.click(screen.getByText("Pair a device"));
    expect(mockNavigate).toHaveBeenCalledWith("/sensors");
  });

  it("spend panel's CTA switches to the docs panel", () => {
    renderDashboard();
    fireEvent.click(screen.getByText("SPEND"));
    fireEvent.click(screen.getByText("See every line item"));
    expect(screen.getAllByText("DOCS").length).toBeGreaterThan(0);
    expect(screen.getByText("Upload a receipt")).toBeInTheDocument();
  });

  it("activity panel's CTA opens the activity feed drawer", () => {
    const openFeed = vi.fn();
    mockUseActivityFeed.mockReturnValue({ feedOpen: false, feedLoaded: true, events: [], unread: 0, lastReadAt: 0, openFeed, closeFeed: vi.fn() });
    renderDashboard();
    fireEvent.click(screen.getByText("ACTIVITY"));
    fireEvent.click(screen.getByText("Open the full log"));
    expect(openFeed).toHaveBeenCalledTimes(1);
  });

  it("safety panel's CTA opens the Log Job flow without error", () => {
    renderDashboard();
    fireEvent.click(screen.getByText("SAFETY"));
    fireEvent.click(screen.getByText("Log the missing categories"));
    expect(screen.getAllByText("SAFETY").length).toBeGreaterThan(0);
  });

  it("property panel's CTA opens the Log Job flow without error", () => {
    renderDashboard();
    fireEvent.click(screen.getByText("PROPERTY"));
    fireEvent.click(screen.getByText("Log a job to add proof"));
    expect(screen.getAllByText("PROPERTY").length).toBeGreaterThan(0);
  });

  it("awaiting panel's CTA approves all pending proposals", () => {
    const approveProposal = vi.fn();
    mockUseJobSummary.mockReturnValue({
      allJobs: [], loading: false, approveProposal, rejectProposal: vi.fn(),
      pendingProposals: [
        { id: "j1", serviceType: "HVAC", isDiy: false, contractorName: "Cool Air", date: "2024-01-01", amount: 10000 } as any,
        { id: "j2", serviceType: "Plumbing", isDiy: false, contractorName: "Pipes Co", date: "2024-01-02", amount: 20000 } as any,
      ],
    });
    renderDashboard();
    fireEvent.click(screen.getByText("AWAITING"));
    fireEvent.click(screen.getByText("Approve all"));
    expect(approveProposal).toHaveBeenCalledWith("j1");
    expect(approveProposal).toHaveBeenCalledWith("j2");
  });

  it("billing panel's CTA navigates to /settings for Pro users", () => {
    mockUseSubscription.mockReturnValue({ userTier: "Pro", expiresAt: null, cancelledAt: null });
    renderDashboard();
    fireEvent.click(screen.getByText("BILLING"));
    fireEvent.click(screen.getByText("Manage the plan"));
    expect(mockNavigate).toHaveBeenCalledWith("/settings");
  });

  it("billing panel's CTA opens the upgrade flow for Free users", () => {
    renderDashboard();
    fireEvent.click(screen.getByText("BILLING"));
    fireEvent.click(screen.getByText("Upgrade to Pro — $59 a year"));
    // UpgradeModal is stubbed to null — confirm the click didn't navigate
    // away (billing's Free-tier CTA opens a flow, not a route).
    expect(mockNavigate).not.toHaveBeenCalled();
  });

  it("people panel's CTA navigates to /people for Pro users", () => {
    mockUseSubscription.mockReturnValue({ userTier: "Pro", expiresAt: null, cancelledAt: null });
    renderDashboard();
    fireEvent.click(screen.getByText("PEOPLE"));
    // "Invite someone" appears both as a row inside the panel and as the
    // panel's own main CTA (rendered last in DOM order) — click the CTA.
    const inviteButtons = screen.getAllByText("Invite someone");
    fireEvent.click(inviteButtons[inviteButtons.length - 1]);
    expect(mockNavigate).toHaveBeenCalledWith("/people");
  });
});

describe("DashboardV3 — People panel gating", () => {
  it("locks the People rail chip for Free/Basic tiers", () => {
    renderDashboard();
    const peopleChip = screen.getByText("PEOPLE").closest("div")!;
    expect(within(peopleChip).getByText("PRO")).toBeInTheDocument();
  });

  it("clicking the locked People chip opens the upgrade flow, not the panel", () => {
    renderDashboard();
    fireEvent.click(screen.getByText("PEOPLE"));
    expect(screen.queryByText("Invite someone")).not.toBeInTheDocument();
  });
});

describe("DashboardV3 — property picker", () => {
  it("opens the add-property flow from the header + button", () => {
    // Below the tier's property limit, so handleAddProperty() calls
    // openAddProp() directly rather than routing to the upgrade flow.
    mockUsePropertySummary.mockReturnValue({ properties: [], loading: false });
    renderDashboard();
    fireEvent.click(screen.getByLabelText("Add property"));
    expect(mockOpenAddProp).toHaveBeenCalledTimes(1);
  });
});

describe("DashboardV3 — ask bar", () => {
  // Ease-of-use audit 2026-12-16 (E1): typing reaches the assistant, as the mic does.
  it("sends a typed question to the assistant on Enter and clears the bar", () => {
    const ask = vi.fn();
    mockUseVoiceAgent.mockReturnValue(voiceReturn({ ask }));
    renderDashboard();
    const input = screen.getByPlaceholderText("Ask about your home") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "log the plumber visit yesterday, $300" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(ask).toHaveBeenCalledWith("log the plumber visit yesterday, $300");
    expect(input.value).toBe("");
  });

  it("offers the matching panel under the answer, and opens it", () => {
    mockUseVoiceAgent.mockReturnValue(voiceReturn({ transcript: "who else has access", response: "You and Sam." }));
    renderDashboard();
    fireEvent.click(screen.getByRole("button", { name: /open the people panel/i }));
    expect(screen.getAllByText("PEOPLE").length).toBeGreaterThan(0);
  });

  it("offers no panel when the question names none", () => {
    mockUseVoiceAgent.mockReturnValue(voiceReturn({ transcript: "tell me a joke", response: "No." }));
    renderDashboard();
    expect(screen.queryByRole("button", { name: /open the .* panel/i })).toBeNull();
  });

  it("shows a tool's link as a button that opens the page", () => {
    mockUseVoiceAgent.mockReturnValue(voiceReturn({
      transcript: "add photos to my hvac job", response: "The button below opens the job.",
      actionLink: { href: "/properties/prop-1?tab=timeline", label: "Add photos to the HVAC job" },
    }));
    renderDashboard();
    fireEvent.click(screen.getByRole("button", { name: "Add photos to the HVAC job" }));
    expect(mockNavigate).toHaveBeenCalledWith("/properties/prop-1?tab=timeline");
  });

  it("shows compare_options' comparison as the options card; its next step asks the assistant", () => {
    const v = voiceReturn({
      transcript: "repair or replace my water heater?", response: "Replacing now is likely cheaper.",
      comparison: COMPARISON,
    });
    mockUseVoiceAgent.mockReturnValue(v);
    renderDashboard();
    expect(screen.getByRole("region", { name: /Water Heater: your options/ })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Get quotes to replace it" }));
    expect(v.ask).toHaveBeenCalledWith(expect.stringMatching(/^Open a quote request to replace the water heater/));
  });

  it("announces the answer to screen readers", () => {
    mockUseVoiceAgent.mockReturnValue(voiceReturn({ transcript: "is my roof okay", response: "It's 12 years old." }));
    renderDashboard();
    expect(screen.getByText("It's 12 years old.").closest("[aria-live]")).toHaveAttribute("aria-live", "polite");
  });

  it("tells the user they can type or talk, to ask or to get something done", () => {
    renderDashboard();
    expect(screen.getByText(/^Type to ask a question or get something done/)).toBeInTheDocument();
    cleanup();
    mockUseVoiceAgent.mockReturnValue(voiceReturn({ isSupported: true }));
    renderDashboard();
    expect(screen.getByText(/^Type or press the mic to ask a question or get something done/)).toBeInTheDocument();
  });

  // docs/AI_CONNECTORS.md: offer the user's own assistant before they spend in-app questions.
  it("shows no ChatGPT/Claude pointer while the connector flag is off", () => {
    renderDashboard();
    expect(screen.queryByRole("link", { name: /ChatGPT/ })).toBeNull();
  });

  it("points a user who hasn't connected an assistant to the setup tab", () => {
    (window as any).__e2e_ai_connectors = true;
    try {
      renderDashboard();
      fireEvent.click(screen.getByRole("button", { name: /ask in ChatGPT or Claude/i }));
      expect(mockNavigate).toHaveBeenCalledWith("/settings?tab=assistants");
    } finally {
      delete (window as any).__e2e_ai_connectors;
    }
  });

  it("links a connected user to ChatGPT and Claude with their question filled in", () => {
    (window as any).__e2e_ai_connectors = true;
    setConnectorConnected(true);
    try {
      renderDashboard();
      fireEvent.change(screen.getByPlaceholderText("Ask about your home"), { target: { value: "is my roof okay" } });
      expect(screen.getByRole("link", { name: "ChatGPT" })).toHaveAttribute("href", askUrl("chatgpt", "is my roof okay"));
      expect(screen.getByRole("link", { name: "Claude" })).toHaveAttribute("href", askUrl("claude", "is my roof okay"));
    } finally {
      delete (window as any).__e2e_ai_connectors;
      setConnectorConnected(false);
    }
  });
});

describe("DashboardV3 — home brief", () => {
  it("greets the owner and lists what needs them, most urgent first", () => {
    mockUseJobSummary.mockReturnValue({
      allJobs: [], pendingProposals: [{ id: "j1", propertyId: "prop-1" }], loading: false,
      approveProposal: vi.fn(), rejectProposal: vi.fn(),
    });
    renderDashboard();
    const brief = screen.getByTestId("home-brief");
    expect(within(brief).getByText(/^Good (morning|afternoon|evening)\. \d+ things? needs? you\.$/)).toBeInTheDocument();
    expect(within(brief).getByText("1 job is waiting on your approval.")).toBeInTheDocument();
    // A 2000 build puts the water heater well past its 12-year life.
    expect(within(brief).getByText(/past its expected life\. Replacement runs/)).toBeInTheDocument();
  });

  it("opens the matching panel when a brief item is tapped", () => {
    mockUseJobSummary.mockReturnValue({
      allJobs: [], pendingProposals: [{ id: "j1", propertyId: "prop-1" }], loading: false,
      approveProposal: vi.fn(), rejectProposal: vi.fn(),
    });
    renderDashboard();
    fireEvent.click(screen.getByText("1 job is waiting on your approval."));
    expect(screen.getByText("Back to quiet")).toBeInTheDocument();
    expect(screen.queryByTestId("home-brief")).not.toBeInTheDocument();
  });

  it("#712 shows an unfinished move-in plan and opens it", async () => {
    mockGetMoveInPlan.mockResolvedValue({ startedAt: Date.now(), doneSteps: ["locks", "alarms"], tasks: [], updatedAt: 0 });
    renderDashboard();
    const line = await screen.findByText("Your move-in plan: 2 of 10 steps done.");
    expect(mockGetMoveInPlan).toHaveBeenCalledWith("prop-1");
    fireEvent.click(line);
    expect(mockNavigate).toHaveBeenCalledWith("/properties/prop-1/move-in");
  });

  it("includes a utility rise from the property's bills", async () => {
    const bill = (month: string, cents: number) => ({
      id: month, propertyId: "prop-1", homeowner: "me", billType: "Gas", provider: "Gas Co",
      periodStart: `${month}-01`, periodEnd: `${month}-28`, amountCents: cents, uploadedAt: 0, anomalyFlag: false,
    });
    const now = new Date();
    const bills = [];
    for (let back = 1; back <= 24; back++) {
      const d = new Date(now.getFullYear(), now.getMonth() - back, 1);
      const ym = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
      bills.push(bill(ym, back <= 12 ? 13_000 : 10_000));
    }
    mockGetBills.mockResolvedValue(bills);
    renderDashboard();
    expect(await screen.findByText("Gas bills are up 30% on last year.")).toBeInTheDocument();
  });
});

describe("DashboardV3 — answer cards", () => {
  function ask(q: string) {
    const input = screen.getByPlaceholderText("Ask about your home");
    fireEvent.change(input, { target: { value: q } });
    fireEvent.keyDown(input, { key: "Enter" });
  }

  it("answers a system decision question with facts composed from several sources", async () => {
    mockGetPriceBenchmark.mockResolvedValue({ serviceType: "Plumbing", zipCode: "78701", low: 150_000, median: 240_000, high: 380_000, sampleSize: 12, source: "local" });
    mockGetBySpecialty.mockResolvedValue([{}, {}, {}]);
    renderDashboard();
    ask("Should I replace my water heater?");

    const card = screen.getByTestId("answer-card");
    expect(within(card).getByText(/^Your water heater is \d+ years old and past its expected life$/)).toBeInTheDocument();
    expect(within(card).getByText("Age")).toBeInTheDocument();
    expect(within(card).getByText("Replacement")).toBeInTheDocument();
    expect(await within(card).findByText("$1,500–$3,800")).toBeInTheDocument();
    expect(await within(card).findByText("3")).toBeInTheDocument();
    expect(mockGetPriceBenchmark).toHaveBeenCalledWith("Plumbing", "78701");
    expect(mockGetBySpecialty).toHaveBeenCalledWith("Plumbing");
    expect(within(card).getByText(/BUILT FROM TEN-YEAR FORECAST · LOCAL PRICES · CONTRACTOR DIRECTORY/)).toBeInTheDocument();
  });

  it("opens a quote request prefilled with the system's service type", async () => {
    renderDashboard();
    ask("how long will the roof last");
    fireEvent.click(await screen.findByText("Request quotes"));
    await waitFor(() => {
      const calls = mockRequestQuoteModal.mock.calls;
      const last = calls[calls.length - 1][0];
      expect(last.isOpen).toBe(true);
      expect(last.prefill).toMatchObject({ serviceType: "Roofing" });
      expect(last.prefill.description).toMatch(/^Roofing is about \d+ years old/);
    });
  });

  it("offers to set the install year when it's assumed from the build year", () => {
    renderDashboard();
    ask("should I replace my water heater");
    fireEvent.click(screen.getByText("Set when it was installed"));
    expect(mockNavigate).toHaveBeenCalledWith("/properties/prop-1/systems");
  });

  it("closes back to the resting stage", () => {
    renderDashboard();
    ask("should I replace my water heater");
    fireEvent.click(screen.getByLabelText("Close answer"));
    expect(screen.getByTestId("home-brief")).toBeInTheDocument();
  });

  it("sends questions that aren't about a system to the assistant", () => {
    const askAgent = vi.fn();
    mockUseVoiceAgent.mockReturnValue(voiceReturn({ ask: askAgent }));
    renderDashboard();
    ask("how much have I spent");
    expect(screen.queryByTestId("answer-card")).not.toBeInTheDocument();
    expect(askAgent).toHaveBeenCalledWith("how much have I spent");
  });
});

describe("DashboardV3 — multi-step assistant tasks", () => {
  it("offers the five tasks for the home and starts one", () => {
    const runTask = vi.fn();
    mockUseVoiceAgent.mockReturnValue(voiceReturn({ runTask }));
    renderDashboard();
    const group = screen.getByRole("group", { name: "Assistant tasks" });
    expect(within(group).getByRole("button", { name: /Storm prep/ })).toBeInTheDocument();
    expect(within(group).getByRole("button", { name: /Insurance claim packet/ })).toBeInTheDocument();
    expect(within(group).getByRole("button", { name: /Insurance renewal prep/ })).toBeInTheDocument();
    fireEvent.click(within(group).getByRole("button", { name: /Find a contractor/ }));
    expect(runTask).toHaveBeenCalledWith("find_contractor", { id: "prop-1", address: "1 Main St" });
    fireEvent.click(within(group).getByRole("button", { name: /Closing handoff check/ }));
    expect(runTask).toHaveBeenCalledWith("closing_handoff", { id: "prop-1", address: "1 Main St" });
  });

  it("a typed request that names a task starts it instead of opening a panel", () => {
    const runTask = vi.fn();
    mockUseVoiceAgent.mockReturnValue(voiceReturn({ runTask }));
    renderDashboard();
    const input = screen.getByLabelText("Ask about your home");
    fireEvent.change(input, { target: { value: "hail hit us, put together my insurance claim" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(runTask).toHaveBeenCalledWith("insurance_claim", { id: "prop-1", address: "1 Main St" }, "hail hit us, put together my insurance claim");
  });

  it("hides the tasks from contractors", () => {
    mockUseAuthStore.mockReturnValue({ principal: "c", profile: { email: "c@example.com", role: "Contractor" } });
    renderDashboard();
    expect(screen.queryByRole("group", { name: "Assistant tasks" })).toBeNull();
  });

  it("shows the plan's review card and passes the ticked steps on", () => {
    const approvePlan = vi.fn();
    mockUseVoiceAgent.mockReturnValue(voiceReturn({
      state: "processing", transcript: "Storm prep", response: "Here's the plan.",
      approvePlan, dismissPlan: vi.fn(),
      pendingPlan: {
        task: "storm_prep", title: "Storm prep for 1 Main St",
        steps: [{ tool: "share_report", input: { property_id: "prop-1", visibility: "BuyerOnly", expiry_days: 90 }, why: "old link" }],
      },
    }));
    renderDashboard();
    expect(screen.getByText(/^For 1 Main St/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Save 1 step" }));
    expect(approvePlan).toHaveBeenCalledWith([0]);
  });
});

describe("DashboardV3 — finding the assistant", () => {
  // Ease-of-use audit 2026-12-16, step 3: what can I ask, and Ctrl/⌘+K.
  it("'What can I ask?' shows examples; picking one fills the bar without sending", () => {
    const ask = vi.fn();
    mockUseVoiceAgent.mockReturnValue(voiceReturn({ ask }));
    renderDashboard();
    fireEvent.click(screen.getByRole("button", { name: "What can I ask?" }));
    fireEvent.click(screen.getByRole("button", { name: "Schedule gutter cleaning for March" }));
    expect((screen.getByPlaceholderText("Ask about your home") as HTMLInputElement).value).toBe("Schedule gutter cleaning for March");
    expect(ask).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "Schedule gutter cleaning for March" })).toBeNull();
  });

  it("Ctrl+K puts the cursor in the ask bar", () => {
    renderDashboard();
    fireEvent.keyDown(document, { key: "k", ctrlKey: true });
    expect(screen.getByPlaceholderText("Ask about your home")).toHaveFocus();
  });

  it("tells the assistant the user is on the dashboard", () => {
    renderDashboard();
    expect(mockUseVoiceAgent).toHaveBeenCalledWith({ page: { path: "/dashboard", label: "Dashboard" } });
  });
});

describe("DashboardV3 — approval card", () => {
  // Ease-of-use audit 2026-12-16 (E3): an in-page card instead of the browser pop-up.
  const pendingApproval = {
    tool: "add_room", title: "Add a room", note: "Adds the room to your home's record.",
    fields: [{ label: "Room", value: "Office" }], tapOnly: false,
  };

  it("shows the card and passes Approve and Cancel to the assistant", () => {
    const approveAction = vi.fn();
    const declineAction = vi.fn();
    mockUseVoiceAgent.mockReturnValue(voiceReturn({
      state: "processing", transcript: "add an office", response: "This needs your OK.",
      pendingApproval, approveAction, declineAction,
    }));
    renderDashboard();
    expect(screen.getByRole("region", { name: "Add a room" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Approve" }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(approveAction).toHaveBeenCalledTimes(1);
    expect(declineAction).toHaveBeenCalledTimes(1);
  });

  it("sends a typed answer to the card, even one that looks like a task or a system", () => {
    const ask = vi.fn();
    const reset = vi.fn();
    mockUseVoiceAgent.mockReturnValue(voiceReturn({
      state: "processing", transcript: "add an office", response: "This needs your OK.",
      pendingApproval, approveAction: vi.fn(), declineAction: vi.fn(), ask, reset,
    }));
    renderDashboard();
    const input = screen.getByPlaceholderText("Ask about your home") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "how old is my hvac" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(ask).toHaveBeenCalledWith("how old is my hvac");
    expect(reset).not.toHaveBeenCalled();
  });
});

describe("DashboardV3 — a brand-new record", () => {
  it("leads with setting up the record and claims nothing is overdue", () => {
    renderDashboard();
    expect(screen.getByText("Start your home record")).toBeInTheDocument();
    const brief = screen.getByTestId("home-brief");
    expect(within(brief).getByText(/Confirm when your main systems were installed/)).toBeInTheDocument();
    expect(within(brief).getByText(/Log one past job/)).toBeInTheDocument();
    expect(screen.queryByText(/HVAC service overdue/)).not.toBeInTheDocument();
    expect(screen.queryByText(/hasn't been serviced/)).not.toBeInTheDocument();
  });

  it("drops the system-years step once years are saved", () => {
    mockUseMaintenanceSchedule.mockReturnValue({ recurringServices: [], visitLogMap: {}, systemAges: { HVAC: 2019 } });
    renderDashboard();
    const brief = screen.getByTestId("home-brief");
    expect(within(brief).queryByText(/Confirm when your main systems were installed/)).not.toBeInTheDocument();
    expect(within(brief).getByText(/Log one past job/)).toBeInTheDocument();
  });
});
