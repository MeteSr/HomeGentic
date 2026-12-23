import { describe, it, expect } from "vitest";
import { houseHistoryHtml, jobsCsv } from "@/services/houseHistory";
import type { Job } from "@/services/job";

const job = (over: Partial<Job>): Job => ({
  id: "JOB_1",
  propertyId: "7",
  homeowner: "owner-p",
  serviceType: "Roofing",
  amount: 1_250_000,
  date: "2024-03-02",
  description: "Full tear-off, new shingles",
  isDiy: false,
  status: "verified",
  verified: true,
  homeownerSigned: true,
  contractorSigned: true,
  photos: [],
  createdAt: 0,
  contractorName: "Sunshine Roofing",
  ...over,
});

const home = { address: "12 Elm St", city: "Tampa", state: "FL", zipCode: "33601", yearBuilt: 1998n };

describe("jobsCsv", () => {
  it("writes one row per job, oldest first, with dollars and who signed", () => {
    const csv = jobsCsv([
      job({
        id: "JOB_2",
        date: "2025-01-10",
        serviceType: "HVAC",
        amount: 45_000,
        isDiy: true,
        contractorName: undefined,
        contractorSigned: false,
        verified: false,
        status: "completed",
      }),
      job({}),
    ]);
    const lines = csv.trim().split("\n");
    expect(lines[0]).toBe(
      "Date,Service,Description,Done by,Cost (USD),Status,Homeowner signed,Contractor signed,Locked,Permit,Warranty (months),Job ID",
    );
    expect(lines[1]).toBe(
      '2024-03-02,Roofing,"Full tear-off, new shingles",Sunshine Roofing,12500.00,verified,yes,yes,yes,,,JOB_1',
    );
    expect(lines[2]).toBe('2025-01-10,HVAC,"Full tear-off, new shingles",DIY,450.00,completed,yes,no,no,,,JOB_2');
  });

  it("never lets a spreadsheet read a cell as a formula", () => {
    const csv = jobsCsv([job({ description: '=HYPERLINK("x")' })]);
    expect(csv).toContain('"\'=HYPERLINK(""x"")"');
  });
});

describe("houseHistoryHtml", () => {
  it("is a printable page listing the home's jobs and how to check the signed copies", () => {
    const html = houseHistoryHtml(
      home,
      [job({}), job({ id: "JOB_3", status: "rejected_by_homeowner", description: "Turned down" })],
      "2026-12-23T00:00:00.000Z",
    );
    expect(html.startsWith("<!DOCTYPE html>")).toBe(true);
    expect(html).toContain("12 Elm St, Tampa, FL 33601");
    expect(html).toContain("Built 1998");
    expect(html).toContain("Sunshine Roofing");
    expect(html).toContain("$12,500");
    expect(html).toContain("Signed by owner and contractor");
    // A job the owner turned down isn't part of the home's history.
    expect(html).not.toContain("Turned down");
    // The page says plainly that it is not the signed record itself.
    expect(html).toContain("This page is not signed");
    expect(html).toContain("signed-copies");
  });

  it("escapes anything a person typed", () => {
    const html = houseHistoryHtml(
      home,
      [job({ description: "<script>alert(1)</script>" })],
      "2026-12-23T00:00:00.000Z",
    );
    expect(html).not.toContain("<script>alert(1)</script>");
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
  });

  it("says so when no jobs are recorded yet", () => {
    expect(houseHistoryHtml(home, [], "2026-12-23T00:00:00.000Z")).toContain("No jobs recorded yet");
  });
});
