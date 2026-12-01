/**
 * GenerateReportModal: generating a share link, refusing a partial report,
 * and homes that aren't verified yet.
 */

import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { MemoryRouter } from "react-router-dom";

// ─── Hoisted mock data (available before vi.mock factories run) ───────────────

const { mockShareLink } = vi.hoisted(() => ({
  mockShareLink: {
    token: "tok-123", snapshotId: "snap-1", propertyId: "42",
    createdBy: "owner", expiresAt: Date.now() + 7 * 86_400_000,
    visibility: "Public" as const, viewCount: 0, isActive: true, createdAt: Date.now(),
  },
}));

// ─── Mock data ────────────────────────────────────────────────────────────────

const mockProperty = {
  id: "42", address: "123 Maple St", city: "Austin", state: "TX",
  zipCode: "78701", propertyType: "SingleFamily" as const,
  yearBuilt: BigInt(1998), squareFeet: BigInt(2100),
  verificationLevel: "Basic" as const, tier: "Pro" as const,
  owner: "owner", isActive: true, createdAt: BigInt(0), updatedAt: BigInt(0),
};

// ─── Service mocks ────────────────────────────────────────────────────────────

vi.mock("@/services/report", () => ({
  reportService: {
    listShareLinks:  vi.fn().mockResolvedValue([]),
    getAllowPublicReports: vi.fn().mockResolvedValue(true),
    generateReport:  vi.fn().mockResolvedValue(mockShareLink),
    shareUrl:        vi.fn().mockReturnValue("https://example.com/report/tok-123"),
    revokeShareLink: vi.fn().mockResolvedValue(undefined),
    expiryLabel:     vi.fn().mockReturnValue("Expires in 7 days"),
  },
  propertyToInput: vi.fn().mockReturnValue({}),
  jobToInput:      vi.fn().mockReturnValue({}),
  roomToInput:     vi.fn().mockReturnValue({}),
}));

vi.mock("@/services/job", () => ({
  jobService: { getByProperty: vi.fn().mockResolvedValue([]) },
}));

vi.mock("@/services/recurringService", () => ({
  recurringService: {
    getByProperty: vi.fn().mockResolvedValue([]),
    getVisitLogs:  vi.fn().mockResolvedValue([]),
    toSummary:     vi.fn().mockReturnValue({}),
  },
}));

vi.mock("@/services/room", () => ({
  roomService: { getRoomsByProperty: vi.fn().mockResolvedValue([]) },
}));

vi.mock("@/services/scoreService", () => ({
  computeScore:  vi.fn().mockReturnValue(72),
  getScoreGrade: vi.fn().mockReturnValue("B"),
}));

vi.mock("@/services/agentProfile", () => ({
  agentProfileService: { load: vi.fn().mockReturnValue(null) },
}));

vi.mock("react-hot-toast", () => ({
  default: { success: vi.fn(), error: vi.fn() },
}));

// paymentService mock is set per-test
let mockTier: "Free" | "Pro" | "ContractorPro" = "Free";
vi.mock("@/services/payment", () => ({
  paymentService: {
    getMyAgentCredits: vi.fn(() => Promise.resolve(0)),
    getMySubscription: vi.fn().mockImplementation(() =>
      Promise.resolve({ tier: mockTier, expiresAt: null, cancelledAt: null })
    ),
  },
}));

import { GenerateReportModal } from "@/components/GenerateReportModal";
import { paymentService } from "@/services/payment";

// ─── Helper ───────────────────────────────────────────────────────────────────

function renderModal() {
  return render(
    <MemoryRouter>
      <GenerateReportModal property={mockProperty} onClose={vi.fn()} />
    </MemoryRouter>
  );
}

async function clickGenerate() {
  await waitFor(() =>
    expect(screen.getByRole("button", { name: /generate report link/i })).not.toBeDisabled()
  );
  fireEvent.click(screen.getByRole("button", { name: /generate report link/i }));
}

// ─── Tests ────────────────────────────────────────────────────────────────────

describe("GenerateReportModal — generating a report", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockTier = "Free";
    vi.mocked(paymentService.getMySubscription).mockImplementation(() =>
      Promise.resolve({ tier: mockTier, expiresAt: null, cancelledAt: null })
    );
  });



  it("does not create a report when the recurring-services fetch fails", async () => {
    // Snapshots are immutable, so a partial report must not be created.
    const { reportService } = await import("@/services/report");
    const { recurringService } = await import("@/services/recurringService");
    const toast = (await import("react-hot-toast")).default;
    vi.mocked(reportService.generateReport).mockClear();
    vi.mocked(recurringService.getByProperty).mockRejectedValueOnce(new Error("recurring unreachable"));
    renderModal();
    await clickGenerate();
    await waitFor(() => expect(vi.mocked(toast.error)).toHaveBeenCalledWith("recurring unreachable"));
    expect(vi.mocked(reportService.generateReport)).not.toHaveBeenCalled();
  });

});

// The report canister refuses a share link for a home that isn't Basic or
// Premium verified (#UnverifiedProperty), so the modal must not offer one.
describe("GenerateReportModal — homes that aren't verified yet", () => {
  beforeEach(() => vi.clearAllMocks());

  it("an unverified home can't generate a link and is pointed to verification", async () => {
    render(
      <MemoryRouter>
        <GenerateReportModal property={{ ...mockProperty, verificationLevel: "Unverified" }} onClose={vi.fn()} />
      </MemoryRouter>,
    );
    const button = await screen.findByRole("button", { name: /generate report link/i });
    await waitFor(() => expect(button).toBeDisabled());
    expect(screen.getByText(/verify you own this home before you share a report/i)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /verify ownership/i })).toHaveAttribute("href", "/properties/42/verify");
    expect(screen.queryByText(/marked as self-reported/i)).not.toBeInTheDocument();
  });

  it("a home waiting for review can't generate a link yet", async () => {
    render(
      <MemoryRouter>
        <GenerateReportModal property={{ ...mockProperty, verificationLevel: "PendingReview" }} onClose={vi.fn()} />
      </MemoryRouter>,
    );
    const button = await screen.findByRole("button", { name: /generate report link/i });
    await waitFor(() => expect(button).toBeDisabled());
    expect(screen.getByText(/you can share a report once homegentic approves your ownership document/i)).toBeInTheDocument();
  });

  it("a verified home can generate a link", async () => {
    renderModal();
    await clickGenerate();
    await waitFor(() => expect(screen.getByText(/link ready to share/i)).toBeInTheDocument());
  });
});
