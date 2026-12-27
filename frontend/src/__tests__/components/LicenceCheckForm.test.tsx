/**
 * The agent's half of the licence check (PT-2, security review 2026-12-27):
 * HomeGentic sends a one-time code to the contact Florida's DBPR lists for
 * the licence, and the agent enters it here before HomeGentic can verify them.
 *   LCF.1 explains where the code comes from, and sends what the agent types
 *   LCF.2 shows the canister's message when the code is wrong
 *   LCF.3 says the code is confirmed once it is
 */

import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, it, expect, vi, beforeEach } from "vitest";

const { mockGet, mockConfirm, mockToast } = vi.hoisted(() => ({
  mockGet: vi.fn(),
  mockConfirm: vi.fn(),
  mockToast: { success: vi.fn(), error: vi.fn() },
}));
vi.mock("@/services/agent", () => ({
  agentService: { getMyLicenceCheck: mockGet, confirmLicenceCheck: mockConfirm },
}));
vi.mock("react-hot-toast", () => ({ default: mockToast }));

import { LicenceCheckForm } from "@/components/bidToList/LicenceCheckForm";
import { canisterError } from "@/services/candid";

beforeEach(() => vi.clearAllMocks());

describe("LicenceCheckForm", () => {
  it("LCF.1 explains where the code comes from and sends what the agent types", async () => {
    mockGet.mockResolvedValueOnce(null).mockResolvedValue({ licenseNumber: "SL100", expiresAt: 0, confirmed: true });
    mockConfirm.mockResolvedValue(undefined);
    render(<LicenceCheckForm />);
    expect(
      await screen.findByText(
        /to the email or phone Florida's DBPR lists for your licence, not the contact you typed here/i,
      ),
    ).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText(/code from homegentic/i), "abcd2345");
    await userEvent.click(screen.getByRole("button", { name: /confirm code/i }));
    expect(mockConfirm).toHaveBeenCalledWith("abcd2345");
    expect(await screen.findByText(/code confirmed/i)).toBeInTheDocument();
  });

  it("LCF.2 shows the canister's message when the code is wrong", async () => {
    mockGet.mockResolvedValue({ licenseNumber: "SL100", expiresAt: 0, confirmed: false });
    mockConfirm.mockRejectedValue(canisterError({ InvalidInput: "That code doesn't match." }));
    render(<LicenceCheckForm />);
    await userEvent.type(await screen.findByLabelText(/code from homegentic/i), "WRONG");
    await userEvent.click(screen.getByRole("button", { name: /confirm code/i }));
    await waitFor(() => expect(mockToast.error).toHaveBeenCalledWith("That code doesn't match."));
    expect(screen.queryByText(/code confirmed/i)).toBeNull();
  });

  it("LCF.3 says the code is confirmed once it is, with no form", async () => {
    mockGet.mockResolvedValue({ licenseNumber: "SL100", expiresAt: 0, confirmed: true });
    render(<LicenceCheckForm />);
    expect(await screen.findByText(/code confirmed/i)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /confirm code/i })).toBeNull();
  });
});
