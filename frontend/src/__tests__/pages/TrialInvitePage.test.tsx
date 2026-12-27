/**
 * /trial?code=… — the link in a pilot invite: 90 days of Pro or ContractorPro
 * free, no card needed. Signed-out visitors sign in first and come back here.
 */
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, it, expect, vi, beforeEach } from "vitest";

const m = vi.hoisted(() => ({
  startTrialCheckout: vi.fn(),
  login: vi.fn(),
  devLogin: vi.fn(),
  setReturnPath: vi.fn(),
  auth: { isAuthenticated: true },
}));
vi.mock("@/components/PageHead", () => ({ PageHead: () => null }));
vi.mock("@/services/payment", () => ({ paymentService: { startTrialCheckout: m.startTrialCheckout } }));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ login: m.login, devLogin: m.devLogin }) }));
vi.mock("@/store/authStore", () => ({ useAuthStore: () => m.auth }));
vi.mock("@/utils/returnPath", () => ({ setReturnPath: m.setReturnPath }));

import TrialInvitePage from "@/pages/TrialInvitePage";

const PRO = "hgt2-p-jane2026-29991231-" + "a".repeat(32);
const CON = "hgt2-c-bobroof1-29991231-" + "b".repeat(32);
const OLD = "hgt2-p-jane2026-20200101-" + "a".repeat(32);

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <TrialInvitePage />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  m.auth = { isAuthenticated: true };
});

describe("TrialInvitePage", () => {
  it("a missing or broken code says the link is incomplete", () => {
    renderAt("/trial?code=nope");
    expect(screen.getByRole("heading", { name: /invite link incomplete/i })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /start/i })).not.toBeInTheDocument();
  });

  it("an expired code says so, and offers no trial", () => {
    renderAt(`/trial?code=${OLD}`);
    expect(screen.getByRole("heading", { name: /this invite has expired/i })).toBeInTheDocument();
    expect(screen.getByText(/ask the person who invited you for a new link/i)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /start/i })).not.toBeInTheDocument();
  });

  it("names the plan, the 90 days, and that no card is needed", () => {
    renderAt(`/trial?code=${CON}`);
    expect(screen.getByRole("heading", { name: /90 days of contractor pro, free/i })).toBeInTheDocument();
    expect(screen.getByText(/no card needed/i)).toBeInTheDocument();
    expect(screen.getByText(/\$40 a month/)).toBeInTheDocument();
  });

  it("signed in: starts the trial checkout with the code", async () => {
    m.startTrialCheckout.mockResolvedValue(undefined);
    renderAt(`/trial?code=${PRO}`);
    fireEvent.click(screen.getByRole("button", { name: /start my free trial/i }));
    await waitFor(() => expect(m.startTrialCheckout).toHaveBeenCalledWith("Pro", PRO));
  });

  it("shows the reason when the trial can't start", async () => {
    m.startTrialCheckout.mockRejectedValue(new Error("That invite has already been used"));
    renderAt(`/trial?code=${PRO}`);
    fireEvent.click(screen.getByRole("button", { name: /start my free trial/i }));
    expect(await screen.findByRole("alert")).toHaveTextContent("That invite has already been used");
  });

  it("signed out: signs in first and comes back to this link", () => {
    m.auth = { isAuthenticated: false };
    renderAt(`/trial?code=${PRO}`);
    fireEvent.click(screen.getByRole("button", { name: /sign in to start/i }));
    expect(m.setReturnPath).toHaveBeenCalled();
    expect(m.devLogin.mock.calls.length + m.login.mock.calls.length).toBe(1);
    expect(m.startTrialCheckout).not.toHaveBeenCalled();
  });
});
