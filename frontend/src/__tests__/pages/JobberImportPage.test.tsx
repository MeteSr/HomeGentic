/**
 * /contractor/jobber: a contractor's completed Jobber jobs, each sent to the homeowner as a job proposal.
 *
 * JIP.1 says so when Jobber import isn't switched on yet
 * JIP.2 not connected: Connect Jobber goes to Jobber's sign-in
 * JIP.3 back from Jobber: finishes connecting with the code and state, then lists jobs
 * JIP.4 Jobber's error is shown
 * JIP.5 each job goes to the homeowner with the trade chosen; sent, duplicate and failure are shown
 * JIP.6 disconnect
 */
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const m = vi.hoisted(() => ({
  getJobberJobs: vi.fn(),
  startJobberConnect: vi.fn(),
  finishJobberConnect: vi.fn(),
  disconnectJobber: vi.fn(),
  proposeJob: vi.fn(),
  getMyProfile: vi.fn(),
}));

vi.mock("@/services/jobber", async (orig) => ({
  ...(await orig<typeof import("@/services/jobber")>()),
  getJobberJobs: m.getJobberJobs,
  startJobberConnect: m.startJobberConnect,
  finishJobberConnect: m.finishJobberConnect,
  disconnectJobber: m.disconnectJobber,
}));
vi.mock("@/services/contractorJobProposal", () => ({ proposeJob: m.proposeJob }));
vi.mock("@/services/contractor", () => ({ contractorService: { getMyProfile: m.getMyProfile } }));
vi.mock("@/components/Layout", () => ({ Layout: ({ children }: any) => <>{children}</> }));
vi.mock("@/components/PageHead", () => ({ PageHead: () => null }));

import JobberImportPage from "@/pages/JobberImportPage";

const JOB = {
  id: "j1",
  jobNumber: 42,
  title: "Water heater swap",
  completedAt: "2026-11-02T15:00:00Z",
  totalCents: 145050,
  address: "1 Main St, Tampa, FL 33601",
};

const realLocation = window.location;
let assigned: string[] = [];
const replaced: string[] = [];
function at(search: string) {
  Object.defineProperty(window, "location", {
    configurable: true,
    value: {
      ...realLocation,
      search,
      pathname: "/contractor/jobber",
      set href(v: string) {
        assigned.push(v);
      },
    },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  assigned = [];
  replaced.length = 0;
  at("");
  vi.spyOn(window.history, "replaceState").mockImplementation((_s, _t, u) => void replaced.push(String(u)));
  m.getMyProfile.mockResolvedValue({ name: "Acme Plumbing", specialties: ["Plumbing"] });
});
afterEach(() => {
  Object.defineProperty(window, "location", { configurable: true, value: realLocation });
});

describe("JobberImportPage", () => {
  it("JIP.1 says when it isn't switched on yet", async () => {
    m.getJobberJobs.mockResolvedValue({ available: false, connected: false, jobs: [] });
    render(<JobberImportPage />);
    expect(await screen.findByText(/isn't switched on yet/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Connect Jobber" })).toBeNull();
  });

  it("JIP.2 Connect Jobber goes to Jobber's sign-in", async () => {
    m.getJobberJobs.mockResolvedValue({ available: true, connected: false, jobs: [] });
    m.startJobberConnect.mockResolvedValue("https://api.getjobber.com/api/oauth/authorize?x=1");
    render(<JobberImportPage />);
    fireEvent.click(await screen.findByRole("button", { name: "Connect Jobber" }));
    await waitFor(() => expect(assigned).toEqual(["https://api.getjobber.com/api/oauth/authorize?x=1"]));
  });

  it("JIP.3 finishes connecting on the way back, then lists jobs", async () => {
    at("?code=c1&state=s1");
    m.finishJobberConnect.mockResolvedValue(undefined);
    m.getJobberJobs.mockResolvedValue({ available: true, connected: true, jobs: [JOB] });
    render(<JobberImportPage />);
    expect(await screen.findByText("Water heater swap")).toBeInTheDocument();
    expect(m.finishJobberConnect).toHaveBeenCalledWith("c1", "s1");
    expect(replaced).toEqual(["/contractor/jobber"]);
    expect(m.finishJobberConnect.mock.invocationCallOrder[0]).toBeLessThan(m.getJobberJobs.mock.invocationCallOrder[0]);
  });

  it("JIP.4 shows Jobber's error", async () => {
    at("?error=access_denied");
    m.getJobberJobs.mockResolvedValue({ available: true, connected: false, jobs: [] });
    render(<JobberImportPage />);
    expect(await screen.findByRole("alert")).toHaveTextContent("Jobber didn't connect");
    expect(m.finishJobberConnect).not.toHaveBeenCalled();
  });

  it("JIP.4b a refused finish is shown", async () => {
    at("?code=c1&state=s1");
    m.finishJobberConnect.mockRejectedValue(new Error("400"));
    m.getJobberJobs.mockResolvedValue({ available: true, connected: false, jobs: [] });
    render(<JobberImportPage />);
    expect(await screen.findByRole("alert")).toHaveTextContent("Jobber didn't connect");
  });

  describe("JIP.5 sending a job", () => {
    beforeEach(() => {
      m.getJobberJobs.mockResolvedValue({ available: true, connected: true, jobs: [JOB] });
    });

    it("sends it with the trade chosen and says it's waiting for the homeowner", async () => {
      m.proposeJob.mockResolvedValue({ success: true, proposalId: "p1" });
      render(<JobberImportPage />);
      expect(await screen.findByText(/1 Main St, Tampa/)).toBeInTheDocument();
      expect(screen.getByText("$1,450.50")).toBeInTheDocument();
      const trade = screen.getByLabelText("Trade for Water heater swap") as HTMLSelectElement;
      await waitFor(() => expect(trade.value).toBe("Plumbing"));
      fireEvent.change(trade, { target: { value: "HVAC" } });
      fireEvent.click(screen.getByRole("button", { name: "Send Water heater swap to the homeowner" }));
      expect(
        await screen.findByText(/Sent\. It joins the home's record once the homeowner approves/),
      ).toBeInTheDocument();
      expect(m.proposeJob).toHaveBeenCalledWith({
        propertyAddress: JOB.address,
        serviceType: "HVAC",
        description: "Water heater swap (Jobber job #42)",
        amountCents: 145050,
        completedDate: "2026-11-02",
        contractorName: "Acme Plumbing",
      });
      expect(screen.queryByRole("button", { name: "Send Water heater swap to the homeowner" })).toBeNull();
    });

    it("says when the home already has it", async () => {
      m.proposeJob.mockResolvedValue({ success: false, duplicate: { jobId: "x", reason: "same day" } });
      render(<JobberImportPage />);
      fireEvent.click(await screen.findByRole("button", { name: "Send Water heater swap to the homeowner" }));
      expect(await screen.findByText(/already has this job/)).toBeInTheDocument();
    });

    it("shows why it couldn't be sent, and allows another try", async () => {
      m.proposeJob.mockResolvedValue({ success: false, error: 'No property found matching address "1 Main St".' });
      render(<JobberImportPage />);
      fireEvent.click(await screen.findByRole("button", { name: "Send Water heater swap to the homeowner" }));
      expect(await screen.findByText(/No property found matching address/)).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Send Water heater swap to the homeowner" })).toBeEnabled();
    });
  });

  it("JIP.5b says when there are no completed jobs", async () => {
    m.getJobberJobs.mockResolvedValue({ available: true, connected: true, jobs: [] });
    render(<JobberImportPage />);
    expect(await screen.findByText(/No completed jobs in Jobber yet/)).toBeInTheDocument();
  });

  it("JIP.6 disconnects", async () => {
    m.getJobberJobs.mockResolvedValueOnce({ available: true, connected: true, jobs: [JOB] });
    m.disconnectJobber.mockResolvedValue(undefined);
    render(<JobberImportPage />);
    fireEvent.click(await screen.findByRole("button", { name: "Disconnect Jobber" }));
    expect(await screen.findByRole("button", { name: "Connect Jobber" })).toBeInTheDocument();
    expect(m.disconnectJobber).toHaveBeenCalled();
  });

  it("JIP.7 says when the jobs can't load", async () => {
    m.getJobberJobs.mockRejectedValue(new Error("502"));
    render(<JobberImportPage />);
    expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't reach Jobber");
  });
});
