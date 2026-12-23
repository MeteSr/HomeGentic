/**
 * The capability catalogue (packages/shared/src/capabilities.ts): one place
 * that says what each part of a home's record is, where it lives, how an
 * assistant reads it, and what the in-app assistant may do with it.
 *
 *  CAP.1 the in-app assistant's permission sets come from the catalogue
 *        (read-only tools run without asking; plan steps are the reviewed writes)
 *  CAP.2 every OQL entity a canister serves belongs to exactly one capability
 *  CAP.3 the ICP MCP manifest names every capability its canisters hold, and
 *        says which consent mode reads and changes need
 *  CAP.4 the "only in the app" list is written for people
 *  CAP.5 each "only in the app" action names a real page (ease-of-use 2026-12-16)
 *  CAP.6 money, bids, signatures, sharing and deletions are approved by tap, never by a spoken "yes"
 *  CAP.7 each area lists example requests, for the "What can I ask?" sheet and the bar's hints
 */
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "fs";
import { resolve } from "path";
import {
  CAPABILITIES, ASSISTANT_TOOL_SCOPES, toolsWithScope, appOnlyActions, appOnlyPath, VOICE_APPROVABLE_TOOLS,
  assistantExamples, assistantHints, MOBILE_ASSISTANT_TOOLS,
} from "@homegentic/shared/capabilities";
import { HOME_RECORD_SOURCES } from "@homegentic/shared/homeRecords";
import { READ_ONLY_TOOLS } from "@/hooks/useVoiceAgent";
import { PLAN_STEP_TOOLS } from "@/services/assistantPlan";
// @ts-expect-error — plain .mjs build helper, no types
import { EXPOSED } from "../../../scripts/icArchitecture.mjs";

const BACKEND = resolve(__dirname, "../../../../backend");

/** The OQL entity names each canister's *Oql.mo catalogue declares. */
function oqlEntities(): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const dir of readdirSync(BACKEND)) {
    if (dir === "shared") continue;
    let files: string[];
    try {
      files = readdirSync(resolve(BACKEND, dir)).filter((f) => f.endsWith("Oql.mo"));
    } catch {
      continue;
    }
    for (const f of files) {
      const text = readFileSync(resolve(BACKEND, dir, f), "utf8");
      out[dir] = [...text.matchAll(/^\s*name = "([a-z_]+)";/gm)].map((m) => m[1]);
    }
  }
  return out;
}

describe("CAP.1 — the assistant's permission sets come from the catalogue", () => {
  it("runs without asking exactly the tools that only read", () => {
    expect([...READ_ONLY_TOOLS].sort()).toEqual(toolsWithScope("read").sort());
    // The set before the catalogue existed, plus get_score and upload_photos
    // and open_app_page (ease-of-use 2026-12-16: they read the score or return a link),
    // and step 4's house guide safety items and selling status, and the
    // home simulator's compare_options (world model step 1: it runs a
    // simulation in the browser and changes nothing).
    expect([...READ_ONLY_TOOLS].sort()).toEqual(
      [
        "classify_home_issue",
        "draft_work_order",
        "search_contractors",
        "list_bids",
        "list_leads",
        "get_earnings_summary",
        "get_maintenance_forecast",
        "get_price_benchmark",
        "query_home_records",
        "get_home_checkup",
        "prepare_home_task",
        "get_score",
        "upload_photos",
        "open_app_page",
        "get_home_safety_info",
        "get_selling_status",
        "compare_options",
      ].sort(),
    );
  });

  it("allows in a reviewed plan exactly the writes scoped 'plan'", () => {
    expect([...PLAN_STEP_TOOLS].sort()).toEqual(toolsWithScope("plan").sort());
  });

  it("never lets a bid, a signature or a payment-shaped write into a plan", () => {
    for (const t of ["accept_bid", "submit_bid", "sign_job_verification", "confirm_job_proposal", "propose_plan"]) {
      expect(ASSISTANT_TOOL_SCOPES[t], t).toBe("ask");
    }
  });

  it("names only tools that have a scope", () => {
    for (const c of CAPABILITIES) {
      for (const t of c.tools) expect(ASSISTANT_TOOL_SCOPES[t], `${c.id}: ${t}`).toBeDefined();
    }
  });

  it("gives every capability an id, a label, what it holds and where it lives", () => {
    const ids = CAPABILITIES.map((c) => c.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const c of CAPABILITIES) {
      expect(c.label, c.id).toBeTruthy();
      expect(c.about.length, c.id).toBeGreaterThan(20);
      expect(c.canister, c.id).toMatch(/^[a-z_]+$/);
    }
  });
});

describe("CAP.2 — every OQL entity belongs to one capability", () => {
  const served = oqlEntities();

  it("covers every entity each canister serves, once", () => {
    for (const [canister, entities] of Object.entries(served)) {
      for (const e of entities) {
        const owners = CAPABILITIES.filter((c) => c.canister === canister && c.oql.includes(e));
        expect(
          owners.map((c) => c.id),
          `${canister}.${e}`,
        ).toHaveLength(1);
      }
    }
  });

  it("lists no entity a canister doesn't serve", () => {
    for (const c of CAPABILITIES) {
      for (const e of c.oql) expect(served[c.canister] ?? [], `${c.id}: ${e}`).toContain(e);
    }
  });

  it("reaches every OQL source through the in-app read tool", () => {
    expect([...HOME_RECORD_SOURCES].sort()).toEqual(Object.keys(served).sort());
    for (const c of CAPABILITIES.filter((c) => c.oql.length)) {
      expect(c.tools, c.id).toContain("query_home_records");
    }
  });
});

describe("CAP.3 — the ICP MCP manifest names each capability and its consent mode", () => {
  const byName = new Map<string, { description: string }>(
    EXPOSED.map((c: { name: string; description: string }) => [c.name, c]),
  );

  it("names every capability held by an exposed canister in that canister's description", () => {
    for (const c of CAPABILITIES) {
      const entry = byName.get(c.canister);
      if (!entry) continue;
      for (const term of c.manifestTerms) {
        expect(entry.description.toLowerCase(), `${c.canister}: ${term}`).toContain(term.toLowerCase());
      }
    }
  });

  it("gives each capability on an exposed canister at least one manifest term", () => {
    for (const c of CAPABILITIES.filter((c) => byName.has(c.canister))) {
      expect(c.manifestTerms.length, c.id).toBeGreaterThan(0);
    }
  });

  it("says which reads work in a Questions only session and what changes need", () => {
    for (const [name, entry] of byName) {
      expect(entry.description, name).toMatch(/Questions only/);
      expect(entry.description, name).toMatch(/Actions & questions/);
    }
  });
});

describe("CAP.4 — what only the user can do", () => {
  it("lists each action once, in plain words", () => {
    const actions = appOnlyActions();
    expect(actions.length).toBeGreaterThan(3);
    expect(new Set(actions).size).toBe(actions.length);
    for (const a of actions) {
      expect(a).toMatch(/^[A-Z]/);
      expect(a).not.toMatch(/[`_]/);
    }
  });

  it("keeps transfers, payments, filing claims and account deletion with the user", () => {
    const all = appOnlyActions().join("\n");
    expect(all).toMatch(/transfer/i);
    expect(all).toMatch(/pay/i);
    expect(all).toMatch(/insurer/i);
    expect(all).toMatch(/delete/i);
  });
});

describe("CAP.5 — each app-only action opens a real page", () => {
  const app = readFileSync(resolve(__dirname, "../../App.tsx"), "utf8");
  const routes = [...app.matchAll(/path="(\/[^"]*)"/g)].map((m) => m[1]);
  const detail = readFileSync(resolve(__dirname, "../../pages/PropertyDetailPage.tsx"), "utf8");
  const homeTabs = [...detail.matchAll(/\{ key: "([a-zA-Z]+)",\s+label:/g)].map((m) => m[1]);
  const settings = readFileSync(resolve(__dirname, "../../pages/SettingsPage.tsx"), "utf8");
  const settingsTabs = [...settings.matchAll(/\{ key: "([a-z]+)",\s+label:/g)].map((m) => m[1]);
  const matches = (path: string) =>
    routes.some((r) => new RegExp(`^${r.replace(/:[a-zA-Z]+/g, "[^/]+")}$`).test(path));

  it("gives every action a path inside the app that a route serves", () => {
    for (const a of appOnlyActions()) {
      const path = appOnlyPath(a, { home: "7", quote: "q-1" });
      expect(path, a).toMatch(/^\/[^/]/);
      expect(matches(path!.split("?")[0]), `${a}: ${path}`).toBe(true);
    }
  });

  it("names only tabs the page has", () => {
    expect(homeTabs).toContain("insurance");
    expect(settingsTabs).toContain("subscription");
    for (const a of appOnlyActions()) {
      const path = appOnlyPath(a, { home: "7", quote: "q-1" })!;
      const tab = new URL(path, "https://x").searchParams.get("tab");
      if (!tab) continue;
      expect(path.startsWith("/settings") ? settingsTabs : homeTabs, `${a}: ${tab}`).toContain(tab);
    }
  });

  it("falls back to a page without the home or quote when none is known", () => {
    expect(appOnlyPath("Pay a contractor", {})).toBe("/jobs");
    expect(appOnlyPath("Pay a contractor", { quote: "q-9" })).toBe("/quotes/q-9");
    expect(appOnlyPath("Edit the house guide, or see its Wi-Fi and alarm codes", {})).toBeNull();
    expect(appOnlyPath("Delete the account", {})).toBe("/settings?tab=privacy");
    expect(appOnlyPath("Not an action", { home: "1" })).toBeNull();
  });

  it("encodes ids so they can't change the path", () => {
    expect(appOnlyPath("Edit the house guide, or see its Wi-Fi and alarm codes", { home: "../admin?x" })).toBe(
      "/properties/..%2Fadmin%3Fx?tab=guide",
    );
  });

  it("has an assistant tool that opens them", () => {
    expect(ASSISTANT_TOOL_SCOPES.open_app_page).toBe("read");
  });
});

describe("CAP.6 — what a spoken yes may approve", () => {
  it("lets voice approve only changes that ask first, never reads", () => {
    for (const t of VOICE_APPROVABLE_TOOLS) expect(["ask", "plan"], t).toContain(ASSISTANT_TOOL_SCOPES[t]);
  });

  it("keeps money, bids, signatures, sharing with others, and removals to a tap", () => {
    for (const t of [
      "accept_bid", "submit_bid", "decline_quote", "sign_job_verification", "confirm_job_proposal", "propose_job",
      "share_report", "revoke_report_link", "submit_contractor_review", "ask_contractor_agent_availability",
      "ask_contractor_agent_estimate", "request_visit_through_agent", "propose_plan",
    ]) {
      expect(VOICE_APPROVABLE_TOOLS.has(t), t).toBe(false);
    }
  });

  it("lets voice approve the everyday record changes", () => {
    for (const t of ["create_maintenance_job", "add_room", "add_recurring_service", "schedule_maintenance_task"]) {
      expect(VOICE_APPROVABLE_TOOLS.has(t), t).toBe(true);
    }
  });
});

// ── CAP.7 — what the user can ask, for the "What can I ask?" sheet and the bar's hints ──

describe("CAP.7 — example requests come from the catalogue", () => {
  it("every capability has one to three short, different examples", () => {
    const all: string[] = [];
    for (const c of CAPABILITIES) {
      expect(c.examples.length, c.id).toBeGreaterThanOrEqual(1);
      expect(c.examples.length, c.id).toBeLessThanOrEqual(3);
      for (const e of c.examples) {
        expect(e.length, e).toBeLessThanOrEqual(60);
        expect(e, e).not.toMatch(/\.$/);
        all.push(e);
      }
    }
    expect(new Set(all).size).toBe(all.length);
  });

  it("homeowners see every homeowner area with what only they can do; contractors see their own", () => {
    const home = assistantExamples("Homeowner");
    expect(home.map((g) => g.label)).not.toContain("Contractor leads");
    expect(home.find((g) => g.label === "Selling")?.appOnly).toEqual(["List the home for sale or run Bid to List"]);
    expect(home.length).toBe(CAPABILITIES.filter((c) => c.audience !== "contractor").length);
    const pro = assistantExamples("Contractor");
    expect(pro.map((g) => g.label)).toEqual(["Contractor leads"]);
    expect(pro[0].examples.length).toBeGreaterThan(0);
  });

  it("the first homeowner examples make a short rotation for the ask bar", () => {
    const hints = assistantHints("Homeowner");
    expect(hints.length).toBeGreaterThanOrEqual(4);
    expect(hints.every((h) => CAPABILITIES.some((c) => c.examples[0] === h))).toBe(true);
    expect(assistantHints("Contractor")).toEqual(CAPABILITIES.find((c) => c.id === "leads")!.examples);
  });
});

// ── CAP.8 — step 4: things the assistant can now do instead of sending the user to a page ──

describe("CAP.8 — the step 4 tools sit in their areas", () => {
  const where: Record<string, string> = {
    add_bill: "bills",
    save_insurance_policy: "insurance",
    add_appliance: "homes",
    complete_move_in_task: "homes",
    get_home_safety_info: "homes",
    complete_maintenance_task: "maintenance",
    log_service_visit: "recurring",
    get_selling_status: "selling",
  };

  it("lists each tool under the area it changes or reads", () => {
    for (const [tool, area] of Object.entries(where)) {
      expect(CAPABILITIES.find((c) => c.id === area)?.tools, tool).toContain(tool);
    }
  });

  it("stops sending the user to the app for what the assistant now does", () => {
    const actions = appOnlyActions().join("\n");
    expect(actions).not.toMatch(/insurance policy on file/i);
    expect(actions).not.toMatch(/add or upload utility bills/i);
    expect(actions).toMatch(/upload a bill/i);
    expect(actions).toMatch(/Wi-Fi/);
  });

  it("gives an example for the new things to say", () => {
    const all = CAPABILITIES.flatMap((c) => c.examples).join("\n");
    expect(all).toMatch(/shutoff/i);
    expect(all).toMatch(/bill for/i);
    expect(all).toMatch(/Bid to List/);
  });
});

// ── CAP.9 — step 5: what the mobile app's assistant runs ──

describe("CAP.9 — the mobile app's tools", () => {
  it("names only scoped tools, and includes the everyday changes", () => {
    for (const t of MOBILE_ASSISTANT_TOOLS) expect(ASSISTANT_TOOL_SCOPES[t], t).toBeDefined();
    for (const t of ["create_maintenance_job", "add_bill", "log_service_visit", "complete_maintenance_task", "get_home_safety_info"]) {
      expect(MOBILE_ASSISTANT_TOOLS.has(t), t).toBe(true);
    }
  });

  it("leaves money, bids, signatures, sharing and plans to the website", () => {
    for (const t of ["accept_bid", "submit_bid", "sign_job_verification", "share_report", "revoke_report_link", "propose_plan", "ask_contractor_agent_estimate"]) {
      expect(MOBILE_ASSISTANT_TOOLS.has(t), t).toBe(false);
    }
  });

  it("asks first on the phone for every change it runs there", () => {
    const writes = [...MOBILE_ASSISTANT_TOOLS].filter((t) => ASSISTANT_TOOL_SCOPES[t] !== "read");
    expect(writes.length).toBeGreaterThan(5);
    for (const t of writes) expect(["ask", "plan"], t).toContain(ASSISTANT_TOOL_SCOPES[t]);
  });
});
