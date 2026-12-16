/**
 * get_score and upload_photos were sent to the model but had no executor, so
 * they failed with "Unknown tool" after asking the user to allow them
 * (ease-of-use audit 2026-12-16, E4). Both only read now.
 *
 * SP.1 get_score returns the home's score, grade, its three parts and next steps
 * SP.2 get_score with no property_id uses the first home
 * SP.3 get_score for a home the user doesn't have fails plainly
 * SP.4 upload_photos returns a link to the job's home page, where photos are added
 * SP.5 upload_photos for an unknown job fails plainly
 * SP.6 both are reads: they run without asking
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const { mockGetMyProperties, mockGetAll } = vi.hoisted(() => ({
  mockGetMyProperties: vi.fn(),
  mockGetAll: vi.fn(),
}));
vi.mock("@/services/property", () => ({ propertyService: { getMyProperties: mockGetMyProperties } }));
vi.mock("@/services/job", () => ({ jobService: { getAll: mockGetAll } }));

import { executeTool, toolActionLabel } from "@/services/agentTools";
import { toolNeedsConfirmation } from "@/hooks/useVoiceAgent";

const home = (id: string, address: string) => ({
  id: BigInt(id),
  address,
  city: "Austin",
  state: "TX",
  zipCode: "78701",
  propertyType: "SingleFamily",
  yearBuilt: BigInt(1995),
  squareFeet: BigInt(1800),
  verificationLevel: "Basic",
  tier: "Free",
  owner: "me",
  isActive: true,
  createdAt: BigInt(0),
  updatedAt: BigInt(0),
});
const job = (id: string, propertyId: string, serviceType: string, verified = true) => ({
  id,
  propertyId,
  serviceType,
  description: `${serviceType} work`,
  amount: 50_000,
  date: "2025-04-01",
  status: verified ? "verified" : "completed",
  verified,
  homeownerSigned: true,
  contractorSigned: verified,
  isDiy: false,
  contractorName: "Pro Co",
  photos: [],
  homeowner: "me",
  createdAt: 0,
});

beforeEach(() => {
  vi.clearAllMocks();
  mockGetMyProperties.mockResolvedValue([home("1", "1 Main St"), home("2", "9 Elm St")]);
  mockGetAll.mockResolvedValue([job("j1", "1", "HVAC"), job("j2", "1", "Roofing", false), job("j3", "2", "Plumbing")]);
});

describe("get_score", () => {
  it("SP.1 returns the home's score, grade, parts and next steps", async () => {
    const r = await executeTool("get_score", { property_id: "1" });
    expect(r.success).toBe(true);
    expect(r.data).toMatchObject({ propertyId: "1", address: "1 Main St" });
    expect(typeof r.data!.score).toBe("number");
    expect(r.data!.score as number).toBeGreaterThan(0);
    expect(typeof r.data!.grade).toBe("string");
    expect(r.data!.factors).toEqual([
      expect.objectContaining({ name: "Maintenance", outOf: 40 }),
      expect.objectContaining({ name: "Upgrades", outOf: 35 }),
      expect.objectContaining({ name: "Verification", outOf: 25 }),
    ]);
    expect(Array.isArray(r.data!.nextSteps)).toBe(true);
    expect(r.data!.summary).toMatch(/1 Main St/);
  });

  it("SP.2 uses the first home when none is named", async () => {
    const r = await executeTool("get_score", {});
    expect(r.data).toMatchObject({ propertyId: "1" });
  });

  it("SP.3 a home the user doesn't have fails plainly", async () => {
    const r = await executeTool("get_score", { property_id: "99" });
    expect(r).toMatchObject({ success: false, error: expect.stringMatching(/home/i) });
  });
});

describe("upload_photos", () => {
  it("SP.4 links to the job's home page, where photos are added", async () => {
    const r = await executeTool("upload_photos", { job_id: "j3" });
    expect(r.success).toBe(true);
    expect(r.data).toMatchObject({
      link: { href: "/properties/2?tab=timeline", label: expect.stringMatching(/photos/i) },
    });
  });

  it("SP.5 an unknown job fails plainly", async () => {
    const r = await executeTool("upload_photos", { job_id: "nope" });
    expect(r).toMatchObject({ success: false, error: expect.stringMatching(/job/i) });
  });
});

describe("scopes", () => {
  it("SP.6 both run without asking and have a label", () => {
    expect(toolNeedsConfirmation("get_score")).toBe(false);
    expect(toolNeedsConfirmation("upload_photos")).toBe(false);
    expect(toolActionLabel("get_score")).toMatch(/score/);
    expect(toolActionLabel("upload_photos")).toMatch(/photo/);
  });
});
