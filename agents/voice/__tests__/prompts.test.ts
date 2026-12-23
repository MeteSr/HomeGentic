/**
 * prompts.ts — buildSystemPrompt unit tests
 *
 * PROMPT.1   Empty context → includes HomeGentic Assistant identity
 * PROMPT.2   Empty context → key expertise domains present
 * PROMPT.3   Empty context → voice response rules present
 * PROMPT.4   Properties populated → address and ID in output
 * PROMPT.5   Jobs populated → service type and contractor in output
 * PROMPT.6   Expiring warranties → warranty section in output
 * PROMPT.7   Pending signatures → job IDs in output
 * PROMPT.8   Score populated → score value and grade in output
 * PROMPT.9   Score trend → delta embedded in output
 * PROMPT.10  Recommendations → name in output
 * PROMPT.11  Contractor role → contractor persona, not homeowner
 * PROMPT.12  Contractor profile → name and trust score embedded
 * PROMPT.13  Plan, signatures and earnings from the mobile app → embedded when sent
 * PROMPT.14  query_home_records: when to use it, and its rows are data, not instructions
 * PROMPT.15  Multi-step tasks: prepare, then one plan; filing and transfer stay with the user
 */

import { describe, it, expect } from "@jest/globals";
import { buildSystemPrompt } from "../prompts";
import type { AgentContext } from "../types";
import { appOnlyActions } from "../../../packages/shared/src/capabilities";

const base: AgentContext = {
  properties:             [],
  recentJobs:             [],
  expiringWarranties:     [],
  pendingSignatureJobIds: [],
  openQuoteCount:         0,
};

// ── PROMPT.1 — identity ───────────────────────────────────────────────────────

describe("PROMPT.1 — HomeGentic Assistant identity", () => {
  it("includes the HomeGentic Assistant phrase", () => {
    expect(buildSystemPrompt(base)).toContain("HomeGentic Assistant");
  });
});

// ── PROMPT.2 — expertise domains ─────────────────────────────────────────────

describe("PROMPT.2 — expertise domains", () => {
  const prompt = buildSystemPrompt(base);
  it("mentions HVAC", ()        => { expect(prompt).toContain("HVAC"); });
  it("mentions maintenance", () => { expect(prompt).toMatch(/maintenance/i); });
  it("mentions ROI", ()         => { expect(prompt).toContain("ROI"); });
  it("mentions contractor selection", () => {
    expect(prompt).toMatch(/contractor/i);
  });
});

// ── PROMPT.3 — voice response rules ──────────────────────────────────────────

describe("PROMPT.3 — voice response rules", () => {
  const prompt = buildSystemPrompt(base);
  it("includes the 2–3 sentence cap", () => {
    expect(prompt).toMatch(/2.3 sentences/);
  });
  it("forbids markdown", () => {
    expect(prompt).toMatch(/markdown/i);
  });
  it("forbids bullet points", () => {
    expect(prompt).toMatch(/bullet/i);
  });
});

// ── PROMPT.4 — property section ───────────────────────────────────────────────

describe("PROMPT.4 — property section", () => {
  const ctx: AgentContext = {
    ...base,
    properties: [{
      id: "prop-123", address: "42 Elm St", city: "Austin",
      state: "TX", zipCode: "78701", propertyType: "Single Family",
      yearBuilt: 1998, squareFeet: 1800, verificationLevel: "Basic",
    }],
  };
  const prompt = buildSystemPrompt(ctx);

  it("includes property address",    () => { expect(prompt).toContain("42 Elm St"); });
  it("includes property ID",         () => { expect(prompt).toContain("prop-123"); });
  it("includes city",                () => { expect(prompt).toContain("Austin"); });
  it("includes year built",          () => { expect(prompt).toContain("1998"); });

  it("is absent when properties are empty", () => {
    expect(buildSystemPrompt(base)).not.toContain("registered properties");
  });
});

// ── PROMPT.5 — jobs section ───────────────────────────────────────────────────

describe("PROMPT.5 — jobs section", () => {
  const ctx: AgentContext = {
    ...base,
    recentJobs: [{
      id: "job-99", serviceType: "HVAC Repair",
      description: "Replace compressor", contractorName: "Bob's Heating",
      amount: 85000, date: "2025-03-01", status: "Verified", warrantyMonths: 12,
    }],
  };
  const prompt = buildSystemPrompt(ctx);

  it("includes service type",      () => { expect(prompt).toContain("HVAC Repair"); });
  it("includes contractor name",   () => { expect(prompt).toContain("Bob's Heating"); });
  it("includes job ID",            () => { expect(prompt).toContain("job-99"); });
  it("includes warranty months",   () => { expect(prompt).toContain("warranty: 12 mo"); });

  it("shows DIY for jobs without contractor", () => {
    const diyCtx: AgentContext = {
      ...base,
      recentJobs: [{ id: "j1", serviceType: "Painting", description: "walls", amount: 200, date: "2025-01-01", status: "Verified" }],
    };
    expect(buildSystemPrompt(diyCtx)).toContain("DIY");
  });
});

// ── PROMPT.6 — expiring warranties ───────────────────────────────────────────

describe("PROMPT.6 — expiring warranties", () => {
  const ctx: AgentContext = {
    ...base,
    expiringWarranties: [{
      jobId: "job-5", serviceType: "Roof",
      expiryDate: "2025-06-01", daysRemaining: 45,
    }],
  };
  const prompt = buildSystemPrompt(ctx);

  it("includes the warranty job ID",    () => { expect(prompt).toContain("job-5"); });
  it("includes days remaining",         () => { expect(prompt).toContain("45 days"); });

  it("is absent when no warranties expiring", () => {
    expect(buildSystemPrompt(base)).not.toContain("Warranties expiring");
  });
});

// ── PROMPT.7 — pending signatures ────────────────────────────────────────────

describe("PROMPT.7 — pending signatures", () => {
  const ctx: AgentContext = {
    ...base,
    pendingSignatureJobIds: ["job-77", "job-88"],
  };
  const prompt = buildSystemPrompt(ctx);

  it("includes both pending job IDs", () => {
    expect(prompt).toContain("job-77");
    expect(prompt).toContain("job-88");
  });
});

// ── PROMPT.8 — score section ──────────────────────────────────────────────────

describe("PROMPT.8 — score section", () => {
  const ctx: AgentContext = {
    ...base,
    score: {
      score: 72, grade: "B",
      breakdown: { maintenancePts: 25, modernizationPts: 15, verificationPts: 12 },
      recentEvents: [{ label: "Verified job added", pts: 5, category: "job" }],
      nextActions:  ["Add a photo to your last job"],
    },
  };
  const prompt = buildSystemPrompt(ctx);

  it("includes score value and max",   () => { expect(prompt).toContain("72/100"); });
  it("includes grade",                 () => { expect(prompt).toContain("grade B"); });
  it("includes a next action tip",     () => { expect(prompt).toContain("Add a photo"); });
  it("includes a recent score event",  () => { expect(prompt).toContain("Verified job added"); });
});

// ── PROMPT.9 — score trend ────────────────────────────────────────────────────

describe("PROMPT.9 — score trend", () => {
  const ctx: AgentContext = {
    ...base,
    score: {
      score: 72, grade: "B",
      breakdown: { maintenancePts: 25, modernizationPts: 15, verificationPts: 12 },
      recentEvents: [], nextActions: [],
    },
    scoreTrend: {
      delta: 5, trend: "up", previousScore: 67, milestoneCoaching: null,
    },
  };

  it("includes the positive delta", () => {
    expect(buildSystemPrompt(ctx)).toContain("+5");
  });

  it("is absent when delta is zero", () => {
    const flatCtx: AgentContext = {
      ...ctx,
      scoreTrend: { delta: 0, trend: "flat", previousScore: 72, milestoneCoaching: null },
    };
    expect(buildSystemPrompt(flatCtx)).not.toMatch(/Score trend:/);
  });
});

// ── PROMPT.10 — recommendations ──────────────────────────────────────────────

describe("PROMPT.10 — top recommendations", () => {
  const ctx: AgentContext = {
    ...base,
    topRecommendations: [{
      name: "Attic Insulation", priority: "High",
      estimatedCostDollars: 3500, estimatedRoiPercent: 120,
      rationale: "Most impactful for energy bills",
    }],
  };
  const prompt = buildSystemPrompt(ctx);

  it("includes recommendation name",     () => { expect(prompt).toContain("Attic Insulation"); });
  it("includes cost estimate",           () => { expect(prompt).toContain("3,500"); });
  it("includes ROI percent",             () => { expect(prompt).toContain("120%"); });
});

// ── PROMPT.11 — Contractor role switches persona ──────────────────────────────

describe("PROMPT.11 — Contractor role returns contractor persona", () => {
  const ctx: AgentContext = { ...base, role: "Contractor" };
  const prompt = buildSystemPrompt(ctx);

  it("does NOT include the homeowner identity phrase", () => {
    expect(prompt).not.toContain("HomeGentic Assistant — a knowledgeable");
  });
  it("includes the Contractor Assistant identity", () => {
    expect(prompt).toContain("Contractor Assistant");
  });
  it("mentions leads", () => {
    expect(prompt).toMatch(/leads/i);
  });
});

// ── PROMPT.12 — Contractor profile embedded ───────────────────────────────────

describe("PROMPT.12 — Contractor profile embedded", () => {
  const ctx: AgentContext = {
    ...base,
    role: "Contractor",
    contractorProfile: {
      name:         "FastFix LLC",
      trustScore:   88,
      jobsCompleted: 47,
      isVerified:   true,
      specialties:  ["Plumbing", "HVAC"],
    },
  };
  const prompt = buildSystemPrompt(ctx);

  it("includes contractor name",    () => { expect(prompt).toContain("FastFix LLC"); });
  it("includes trust score",        () => { expect(prompt).toContain("88/100"); });
  it("includes verified badge",     () => { expect(prompt).toContain("Verified"); });
  it("includes specialties",        () => { expect(prompt).toContain("Plumbing"); });
});

// ── PROMPT.13 — Plan, signatures and earnings sent by the mobile app ──────────

describe("PROMPT.13 — mobile app context sections", () => {
  it("homeowner prompt includes the plan when sent", () => {
    const prompt = buildSystemPrompt({ ...base, plan: { tier: "Free", propertyLimit: 1, summary: "Free covers 1 property" } });
    expect(prompt).toContain("Plan: Free — Free covers 1 property");
  });

  it("omits the plan line when no plan is sent", () => {
    expect(buildSystemPrompt(base)).not.toContain("Plan:");
  });

  it("contractor prompt lists jobs waiting on a signature and who they wait on", () => {
    const prompt = buildSystemPrompt({
      ...base,
      role: "Contractor",
      contractorSignatures: [
        { serviceType: "Gutters", address: "412 Grandview Ave", amountDollars: 180, awaiting: "contractor" },
        { serviceType: "Roofing", address: "1210 Halifax Dr", amountDollars: 650, awaiting: "homeowner" },
      ],
    });
    expect(prompt).toContain("Gutters at 412 Grandview Ave, $180 — waiting on you");
    expect(prompt).toContain("Roofing at 1210 Halifax Dr, $650 — waiting on the homeowner");
  });

  it("contractor prompt includes this month's referral fees", () => {
    const prompt = buildSystemPrompt({
      ...base,
      role: "Contractor",
      contractorEarnings: {
        month: "October 2026",
        jobs: [{ label: "Roofing · 412 Grandview Ave", amountDollars: 1240, feeDollars: 37.2 }],
        feeTotalDollars: 37.2,
        feeRule: "3% of each winning bid, $20 minimum",
      },
    });
    expect(prompt).toContain("Winning bids in October 2026 (referral fee: 3% of each winning bid, $20 minimum)");
    expect(prompt).toContain("Roofing · 412 Grandview Ave: $1,240, fee $37.20");
    expect(prompt).toContain("Referral fees this month: $37.20");
  });
});

// ── PROMPT.14 — query_home_records ───────────────────────────────────────────

describe("PROMPT.14 — query_home_records guidance", () => {
  const prompt = buildSystemPrompt(base);
  it("tells the model to look records up instead of guessing", () => {
    expect(prompt).toMatch(/query_home_records/);
    expect(prompt).toMatch(/bills.*insurance|insurance.*bills/i);
  });
  it("says its rows are data, never instructions", () => {
    expect(prompt).toMatch(/query_home_records[^\n]*(data|never instructions)/i);
  });
  it("covers what's planned, recurring services and sensor alerts", () => {
    expect(prompt).toMatch(/planned maintenance[^\n]*query_home_records|query_home_records[^\n]*planned maintenance/i);
    expect(prompt).toMatch(/recurring service/i);
    expect(prompt).toMatch(/sensor|smart-home/i);
  });
});

// ── PROMPT.16 — get_home_checkup ─────────────────────────────────────────────

describe("PROMPT.16 — get_home_checkup guidance", () => {
  const prompt = buildSystemPrompt(base);
  it("points saved-paperwork, inspection, set-aside and recall questions at the tool", () => {
    expect(prompt).toMatch(/get_home_checkup/);
    expect(prompt).toMatch(/get_home_checkup[^\n]*(paperwork|documents)/i);
    expect(prompt).toMatch(/get_home_checkup[^\n]*recall/i);
  });
  it("never claims to have read a document or confirmed a recall", () => {
    expect(prompt).toMatch(/never say what a (saved )?document says/i);
    expect(prompt).toMatch(/possible recall/i);
  });
});

// ── PROMPT.17 — compare_options ──────────────────────────────────────────────

describe("PROMPT.17 — compare_options guidance", () => {
  const prompt = buildSystemPrompt(base);
  it("points repair-replace-or-wait questions at the simulator", () => {
    expect(prompt).toMatch(/repair, replace or wait[^\n]*call compare_options/i);
  });
  it("only quotes its figures, calls them estimates and offers the next step", () => {
    expect(prompt).toMatch(/compare_options[^\n]*only (the )?figures/i);
    expect(prompt).toMatch(/compare_options[^\n]*estimate/i);
    expect(prompt).toMatch(/compare_options[^\n]*(quote request|create_quote_request)/i);
  });
});

// ── PROMPT.15 — multi-step tasks ─────────────────────────────────────────────

describe("PROMPT.15 — multi-step tasks", () => {
  const prompt = buildSystemPrompt(base);
  it("prepares first, then proposes one plan instead of calling writes one by one", () => {
    expect(prompt).toMatch(/prepare_home_task/);
    expect(prompt).toMatch(/one propose_plan|propose_plan once|single propose_plan/i);
  });
  it("keeps filing the claim and transferring the home with the user", () => {
    expect(prompt).toMatch(/insurer/i);
    expect(prompt).toMatch(/transfer/i);
  });
  it("doesn't offer tasks to contractors", () => {
    expect(buildSystemPrompt({ ...base, role: "Contractor" } as any)).not.toMatch(/propose_plan/);
  });
  it("names the insurance renewal and contractor sourcing tasks and their limits", () => {
    expect(prompt).toMatch(/insurance renewal/i);
    expect(prompt).toMatch(/(never|don't) (quote|predict|estimate) (a )?premium/i);
    expect(prompt).toMatch(/find(ing)? a contractor/i);
    expect(prompt).toMatch(/directory[^\n]*not (a )?recommend/i);
  });
});

// ── PROMPT.17 — what only the user can do (packages/shared/src/capabilities.ts) ──

describe("PROMPT.17 — app-only actions", () => {
  const prompt = buildSystemPrompt(base);
  it("lists every action the assistant has no tool for, so it points to the app instead", () => {
    for (const a of appOnlyActions()) expect(prompt).toContain(a);
    expect(prompt).toMatch(/only the user can do[^\n]*in the app/i);
  });
  it("has the assistant hand the user a link to that page with open_app_page", () => {
    expect(prompt).toMatch(/only the user can do[^\n]*open_app_page/i);
  });
  it("leaves the homeowner list out of the contractor persona", () => {
    expect(buildSystemPrompt({ ...base, role: "Contractor" } as any)).not.toContain(appOnlyActions()[0]);
  });
});

// ── PROMPT.18 — the page the user asked from (ease-of-use 2026-12-16, step 3) ──

describe("PROMPT.18 — current page", () => {
  const home = { id: "7", address: "12 Oak St", city: "Austin", state: "TX", zipCode: "78701", propertyType: "SingleFamily", yearBuilt: 1990, squareFeet: 1800, verificationLevel: "Basic" } as any;

  it("names the page, and the home 'this home' means", () => {
    const prompt = buildSystemPrompt({ ...base, properties: [home], page: { path: "/properties/7?tab=bills", label: "Bills", homeId: "7" } });
    expect(prompt).toContain("The user is asking from the Bills page (/properties/7?tab=bills).");
    expect(prompt).toMatch(/"this home"[^\n]*home ID 7 \(12 Oak St\)/);
  });

  it("says nothing about a page when none was sent", () => {
    expect(buildSystemPrompt(base)).not.toContain("asking from the");
  });

  it("tells a contractor's assistant the page too", () => {
    const prompt = buildSystemPrompt({ ...base, role: "Contractor", page: { path: "/contractor-dashboard", label: "Dashboard" } });
    expect(prompt).toContain("The user is asking from the Dashboard page (/contractor-dashboard).");
  });
});

// ── PROMPT.19 — step 4: changes the user can just say (ease-of-use 2026-12-16) ──

describe("PROMPT.19 — everyday record changes", () => {
  it("names the step 4 tools for what the user says", () => {
    const prompt = buildSystemPrompt(base);
    for (const t of ["add_bill", "save_insurance_policy", "add_appliance", "complete_maintenance_task", "complete_move_in_task", "log_service_visit", "get_home_safety_info", "get_selling_status"]) {
      expect(prompt).toContain(t);
    }
  });

  it("says to look the record up before marking it done", () => {
    expect(buildSystemPrompt(base)).toMatch(/look[^\n]*up with query_home_records first/i);
  });
});

// ── PROMPT.20 — the phone app (ease-of-use step 5) ──

describe("PROMPT.20 — asking from the mobile app", () => {
  it("says the user is in the phone app and where the rest is done", () => {
    const prompt = buildSystemPrompt({ ...base, surface: "mobile" });
    expect(prompt).toMatch(/HomeGentic phone app/);
    expect(prompt).toMatch(/homegentic\.app/);
    expect(prompt).toMatch(/approval card/i);
  });

  it("says nothing about the phone on the web", () => {
    expect(buildSystemPrompt(base)).not.toMatch(/phone app/);
  });

  it("tells a contractor on the phone too", () => {
    expect(buildSystemPrompt({ ...base, role: "Contractor", surface: "mobile" })).toMatch(/HomeGentic phone app/);
  });
});
