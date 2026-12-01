/**
 * Add Property: once the home is saved, public permits for its address are
 * fetched, and the owner picks which to add to the home's history (the
 * address step promises "We'll check for public permits automatically").
 * The call was dropped in the May 2026 move to a single modal.
 */
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { MemoryRouter } from "react-router-dom";

vi.mock("@/services/property", () => ({
  propertyService: { registerProperty: vi.fn(), submitVerification: vi.fn() },
}));
vi.mock("@/services/photo", () => ({
  photoService: { upload: vi.fn(), getQuota: vi.fn().mockResolvedValue({ used: 0, limit: 10, tier: "Free" }) },
}));
vi.mock("@/services/auth", () => ({ authService: { completeOnboarding: vi.fn().mockResolvedValue(undefined) } }));
vi.mock("@/store/propertyStore", () => ({ usePropertyStore: () => ({ addProperty: vi.fn() }) }));
vi.mock("@/hooks/useBreakpoint", () => ({
  useBreakpoint: () => ({ isMobile: false, isTablet: false, isDesktop: true }),
}));
vi.mock("@/components/AddressAutocomplete", () => ({
  AddressAutocomplete: ({ onChange, value, id }: any) => (
    <input data-testid="address-autocomplete" id={id} value={value} onChange={(e) => onChange(e.target.value)} />
  ),
}));
vi.mock("@/components/ConstructionPhotoUpload", () => ({ ConstructionPhotoUpload: () => <div /> }));
vi.mock("@/components/PermitCoverageIndicator", () => ({ default: () => <div /> }));
vi.mock("react-hot-toast", () => ({ default: { success: vi.fn(), error: vi.fn() } }));

const { mockStart, mockSave, mockAddress, mockDomain } = vi.hoisted(() => ({
  mockStart: vi.fn(),
  mockSave: vi.fn(),
  mockAddress: vi.fn(),
  mockDomain: vi.fn(),
}));
vi.mock("@/services/moveInPlan", () => ({ moveInPlanService: { start: mockStart } }));
vi.mock("@/services/systemAges", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/services/systemAges")>();
  return { ...actual, systemAgesService: { ...actual.systemAgesService, save: mockSave } };
});
vi.mock("@/services/jobInbox", () => ({ jobInboxService: { getAddress: mockAddress, domain: mockDomain } }));

const { mockTrigger, mockCreate } = vi.hoisted(() => ({ mockTrigger: vi.fn(), mockCreate: vi.fn() }));
vi.mock("@/services/permitImport", () => ({ triggerPermitImport: mockTrigger, createJobsFromPermits: mockCreate }));

import AddPropertyModal from "@/components/AddPropertyModal";
import { propertyService } from "@/services/property";

function permit(n: string, type: string, desc: string) {
  return {
    permit: {
      permitNumber: n,
      permitType: type,
      description: desc,
      issuedDate: "2019-04-02",
      status: "Finaled" as const,
    },
    serviceType: type.split(" ")[0],
    jobInput: {
      propertyId: "p1",
      serviceType: type.split(" ")[0],
      amount: 0,
      date: "2019-04-02",
      description: desc,
      isDiy: false,
      status: "verified",
    },
  };
}

async function saveHome() {
  (propertyService.registerProperty as any).mockResolvedValueOnce({
    id: "p1",
    address: "123 Main St",
    city: "Orlando",
    state: "FL",
    zipCode: "32801",
  });
  render(
    <MemoryRouter>
      <AddPropertyModal open onClose={vi.fn()} />
    </MemoryRouter>,
  );
  fireEvent.change(screen.getByTestId("address-autocomplete"), { target: { value: "123 Main St" } });
  fireEvent.change(screen.getByLabelText(/city/i), { target: { value: "Orlando" } });
  fireEvent.change(screen.getByLabelText(/state/i), { target: { value: "FL" } });
  fireEvent.change(screen.getByLabelText(/zip/i), { target: { value: "32801" } });
  fireEvent.click(screen.getByRole("button", { name: /Continue/i }));
  fireEvent.change(screen.getByLabelText(/year built/i), { target: { value: "1990" } });
  fireEvent.change(screen.getByLabelText(/square feet/i), { target: { value: "2000" } });
  fireEvent.click(screen.getByRole("button", { name: /Save property/i }));
  await screen.findByText(/Your property is saved/i);
}

beforeEach(() => {
  vi.clearAllMocks();
  mockDomain.mockReturnValue("in.homegentic.app");
  mockCreate.mockImplementation(async (_pid: string, ps: unknown[]) => ps);
});

describe("permit import after saving a home", () => {
  it("looks up permits for the saved home", async () => {
    mockTrigger.mockResolvedValue({ citySupported: true, imported: 0, permits: [] });
    await saveHome();
    await waitFor(() =>
      expect(mockTrigger).toHaveBeenCalledWith(expect.objectContaining({ id: "p1", city: "Orlando" })),
    );
  });

  it("lists the permits found, all ticked, and adds the ticked ones", async () => {
    mockTrigger.mockResolvedValue({
      citySupported: true,
      imported: 2,
      permits: [permit("R-1", "Roofing Permit", "Reroof"), permit("E-2", "Electrical Permit", "Panel upgrade")],
    });
    await saveHome();
    const card = await screen.findByRole("region", { name: /public permits found/i });
    const boxes = within(card).getAllByRole("checkbox");
    expect(boxes).toHaveLength(2);
    expect(boxes.every((b) => (b as HTMLInputElement).checked)).toBe(true);
    fireEvent.click(within(card).getByRole("checkbox", { name: /panel upgrade/i }));
    fireEvent.click(within(card).getByRole("button", { name: /add 1 permit/i }));
    await waitFor(() =>
      expect(mockCreate).toHaveBeenCalledWith("p1", [
        expect.objectContaining({ permit: expect.objectContaining({ permitNumber: "R-1" }) }),
      ]),
    );
    await waitFor(() =>
      expect(screen.queryByRole("region", { name: /public permits found/i })).not.toBeInTheDocument(),
    );
  });

  it("can be dismissed without adding anything", async () => {
    mockTrigger.mockResolvedValue({
      citySupported: true,
      imported: 1,
      permits: [permit("R-1", "Roofing Permit", "Reroof")],
    });
    await saveHome();
    const card = await screen.findByRole("region", { name: /public permits found/i });
    fireEvent.click(within(card).getByRole("button", { name: /not now/i }));
    expect(mockCreate).not.toHaveBeenCalled();
    expect(screen.queryByRole("region", { name: /public permits found/i })).not.toBeInTheDocument();
  });

  it("shows nothing when no permits are found or the lookup fails", async () => {
    mockTrigger.mockRejectedValue(new Error("worker down"));
    await saveHome();
    await waitFor(() => expect(mockTrigger).toHaveBeenCalled());
    expect(screen.queryByRole("region", { name: /public permits found/i })).not.toBeInTheDocument();
  });
});
