/**
 * Jobber import for contractors (/contractor/jobber). The contractor connects their Jobber account through
 * the voice Worker (agents/voice/src/jobber.ts), which reads the jobs they've completed there. Each one they
 * pick goes to the homeowner as a job proposal (contractorJobProposal.ts), sent from this browser with the
 * contractor's own identity, and joins the home's record only once the homeowner approves it.
 */
import type { JobProposalArgs } from "./contractorJobProposal";
import { voiceAgentFetch } from "./voiceAgentHeaders";

const VOICE_URL = (import.meta as any).env?.VITE_VOICE_AGENT_URL ?? "http://localhost:8787";

export interface JobberJob {
  id: string;
  jobNumber: number;
  title: string;
  /** ISO time Jobber marked it complete. */
  completedAt: string;
  totalCents: number;
  /** The job's property address in Jobber, one line. */
  address: string;
}

export interface JobberJobs {
  /** False until HomeGentic's Jobber app is set up on the Worker. */
  available: boolean;
  connected: boolean;
  jobs: JobberJob[];
}

async function call(path: string, init: RequestInit = {}): Promise<any> {
  const res = await voiceAgentFetch(`${VOICE_URL}${path}`, init);
  if (!res.ok) throw new Error(`Jobber request failed (${res.status})`);
  return res.json();
}

/** Whether Jobber is connected, and the completed jobs there, newest first. */
export async function getJobberJobs(): Promise<JobberJobs> {
  const body = await call("/api/jobber/jobs");
  return { available: !!body.available, connected: !!body.connected, jobs: body.jobs ?? [] };
}

/** Jobber's sign-in page for this contractor. Jobber sends them back to /contractor/jobber. */
export async function startJobberConnect(): Promise<string> {
  const body = await call("/api/jobber/connect", { method: "POST" });
  return String(body.url);
}

/** Finishes connecting with the code and state Jobber returned. */
export async function finishJobberConnect(code: string, state: string): Promise<void> {
  await call("/api/jobber/finish", { method: "POST", body: JSON.stringify({ code, state }) });
}

export async function disconnectJobber(): Promise<void> {
  await call("/api/jobber", { method: "DELETE" });
}

/** The job proposal a Jobber job becomes. */
export function jobberProposal(job: JobberJob, serviceType: string, contractorName: string): JobProposalArgs {
  const ref = `Jobber job #${job.jobNumber}`;
  return {
    propertyAddress: job.address,
    serviceType,
    description: job.title.trim() ? `${job.title.trim()} (${ref})` : ref,
    amountCents: job.totalCents,
    completedDate: job.completedAt.slice(0, 10),
    contractorName,
  };
}
