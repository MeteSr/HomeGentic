/**
 * Jobber import from the app's side (services/jobber.ts; the Worker side is agents/voice/src/jobber.ts).
 *
 * JI.1 getJobberJobs reads availability, connection and the completed jobs; throws on a failure
 * JI.2 startJobberConnect returns Jobber's sign-in URL; finishJobberConnect posts the code and state
 * JI.3 disconnectJobber deletes
 * JI.4 jobberProposal turns a Jobber job into a job proposal for the homeowner
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/services/voiceAgentHeaders", () => ({ voiceAgentFetch: vi.fn() }));

import { voiceAgentFetch } from "@/services/voiceAgentHeaders";
import {
  getJobberJobs,
  startJobberConnect,
  finishJobberConnect,
  disconnectJobber,
  jobberProposal,
} from "@/services/jobber";

const fetchMock = voiceAgentFetch as unknown as ReturnType<typeof vi.fn>;
beforeEach(() => fetchMock.mockReset());
const ok = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

const JOB = {
  id: "j1",
  jobNumber: 42,
  title: "Water heater swap",
  completedAt: "2026-11-02T15:00:00Z",
  totalCents: 145050,
  address: "1 Main St, Tampa, FL 33601",
};

describe("JI.1 jobs", () => {
  it("reads the Worker's answer", async () => {
    fetchMock.mockResolvedValue(ok({ available: true, connected: true, jobs: [JOB] }));
    expect(await getJobberJobs()).toEqual({ available: true, connected: true, jobs: [JOB] });
    expect(String(fetchMock.mock.calls[0][0])).toMatch(/\/api\/jobber\/jobs$/);
  });

  it("throws on a failure", async () => {
    fetchMock.mockResolvedValue(ok({}, 502));
    await expect(getJobberJobs()).rejects.toThrow();
  });
});

describe("JI.2 connect", () => {
  it("gets Jobber's sign-in URL", async () => {
    fetchMock.mockResolvedValue(ok({ url: "https://api.getjobber.com/api/oauth/authorize?x=1" }));
    expect(await startJobberConnect()).toBe("https://api.getjobber.com/api/oauth/authorize?x=1");
    expect(fetchMock.mock.calls[0][1]).toMatchObject({ method: "POST" });
  });

  it("throws when it isn't switched on", async () => {
    fetchMock.mockResolvedValue(ok({ error: "jobber_not_configured" }, 503));
    await expect(startJobberConnect()).rejects.toThrow();
  });

  it("posts the code and state back", async () => {
    fetchMock.mockResolvedValue(ok({ connected: true }));
    await finishJobberConnect("c1", "s1");
    expect(String(fetchMock.mock.calls[0][0])).toMatch(/\/api\/jobber\/finish$/);
    expect(fetchMock.mock.calls[0][1]).toMatchObject({
      method: "POST",
      body: JSON.stringify({ code: "c1", state: "s1" }),
    });
  });

  it("throws when the Worker refuses", async () => {
    fetchMock.mockResolvedValue(ok({ error: "start_again" }, 400));
    await expect(finishJobberConnect("c1", "s1")).rejects.toThrow();
  });
});

describe("JI.3 disconnect", () => {
  it("deletes", async () => {
    fetchMock.mockResolvedValue(ok({ ok: true }));
    await disconnectJobber();
    expect(String(fetchMock.mock.calls[0][0])).toMatch(/\/api\/jobber$/);
    expect(fetchMock.mock.calls[0][1]).toMatchObject({ method: "DELETE" });
  });

  it("throws on a failure", async () => {
    fetchMock.mockResolvedValue(ok({}, 500));
    await expect(disconnectJobber()).rejects.toThrow();
  });
});

describe("JI.4 proposal", () => {
  it("carries the address, trade, total, completion day and Jobber job number", () => {
    expect(jobberProposal(JOB, "Plumbing", "Acme Plumbing")).toEqual({
      propertyAddress: "1 Main St, Tampa, FL 33601",
      serviceType: "Plumbing",
      description: "Water heater swap (Jobber job #42)",
      amountCents: 145050,
      completedDate: "2026-11-02",
      contractorName: "Acme Plumbing",
    });
  });

  it("names the job when Jobber has no title", () => {
    expect(jobberProposal({ ...JOB, title: "" }, "HVAC", "A").description).toBe("Jobber job #42");
  });
});
