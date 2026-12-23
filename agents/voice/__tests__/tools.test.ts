/**
 * HOMEGENTIC_TOOLS schema tests.
 *
 * AI.5 — HOMEGENTIC_TOOLS now uses the normalized ToolDefinition type
 *         (parameters instead of input_schema). AnthropicProvider.toAnthropicTools()
 *         is responsible for converting to Anthropic wire format.
 *
 * Pre-existing regression guards are retained; only the accessor helpers
 * have been updated from .input_schema → .parameters.
 */

import { HOMEGENTIC_TOOLS, toolsFor } from "../tools";
import { SERVICE_SUBTYPES } from "../../../packages/shared/src/serviceTypes";
import { ASSISTANT_TOOL_SCOPES, MOBILE_ASSISTANT_TOOLS, appOnlyActions } from "../../../packages/shared/src/capabilities";
import type { ToolDefinition } from "../provider";

function getTool(name: string): ToolDefinition {
  const t = HOMEGENTIC_TOOLS.find((t) => t.name === name);
  if (!t) throw new Error(`Tool "${name}" not found in HOMEGENTIC_TOOLS`);
  return t;
}

function getRequired(name: string): string[] {
  return getTool(name).parameters.required ?? [];
}

function getProperties(name: string): Record<string, any> {
  return getTool(name).parameters.properties ?? {};
}

// ── AI.5: HOMEGENTIC_TOOLS uses normalized ToolDefinition ────────────────────────

describe("AI.5 — HOMEGENTIC_TOOLS normalized schema", () => {
  it("every tool has parameters (not input_schema)", () => {
    for (const tool of HOMEGENTIC_TOOLS) {
      expect(tool).toHaveProperty("parameters");
      expect(tool).not.toHaveProperty("input_schema");
    }
  });

  it("every tool's parameters.type is 'object'", () => {
    for (const tool of HOMEGENTIC_TOOLS) {
      expect(tool.parameters.type).toBe("object");
    }
  });

  it("every tool has a non-empty name and description", () => {
    for (const tool of HOMEGENTIC_TOOLS) {
      expect(typeof tool.name).toBe("string");
      expect(tool.name.length).toBeGreaterThan(0);
      expect(typeof tool.description).toBe("string");
      expect(tool.description.length).toBeGreaterThan(0);
    }
  });
});

// ── Existing tools — regression guard ────────────────────────────────────────

describe("existing tools — schema regression", () => {
  it("create_maintenance_job requires property_id, service_type, is_diy, amount_cents, completed_date", () => {
    const req = getRequired("create_maintenance_job");
    expect(req).toContain("property_id");
    expect(req).toContain("service_type");
    expect(req).toContain("is_diy");
    expect(req).toContain("amount_cents");
    expect(req).toContain("completed_date");
  });

  it("create_quote_request requires property_id, service_type, description, urgency", () => {
    const req = getRequired("create_quote_request");
    expect(req).toContain("property_id");
    expect(req).toContain("service_type");
    expect(req).toContain("urgency");
  });

  it("submit_bid requires request_id, amount_dollars, timeline_days", () => {
    const req = getRequired("submit_bid");
    expect(req).toContain("request_id");
    expect(req).toContain("amount_dollars");
    expect(req).toContain("timeline_days");
  });

  it("sign_job_verification requires job_id", () => {
    expect(getRequired("sign_job_verification")).toContain("job_id");
  });

  it("search_contractors requires service_type", () => {
    expect(getRequired("search_contractors")).toContain("service_type");
  });

  it("list_leads has no required fields", () => {
    expect(getRequired("list_leads")).toHaveLength(0);
  });
});

// ── 15.7.6 get_score ─────────────────────────────────────────────────────────

describe("get_score tool (15.7.6)", () => {
  it("exists in HOMEGENTIC_TOOLS", () => {
    expect(() => getTool("get_score")).not.toThrow();
  });

  it("has a description mentioning score and factors", () => {
    const desc = getTool("get_score").description.toLowerCase();
    expect(desc).toMatch(/score/);
    expect(desc).toMatch(/factor/);
  });

  it("accepts an optional property_id", () => {
    const props = getProperties("get_score");
    expect(props).toHaveProperty("property_id");
  });

  it("property_id is not required (defaults to first property)", () => {
    expect(getRequired("get_score")).not.toContain("property_id");
  });
});

// ── 15.7.9 upload_photos ─────────────────────────────────────────────────────

describe("upload_photos tool (15.7.9)", () => {
  it("exists in HOMEGENTIC_TOOLS", () => {
    expect(() => getTool("upload_photos")).not.toThrow();
  });

  it("says it returns a link the user taps, not that it uploads anything", () => {
    const desc = getTool("upload_photos").description.toLowerCase();
    expect(desc).toMatch(/link/);
    expect(desc).toMatch(/cannot (take|upload|capture)/);
    // The web app opens the job's home page, not a native camera screen.
    expect(desc).not.toMatch(/native camera/);
  });

  it("requires job_id", () => {
    expect(getRequired("upload_photos")).toContain("job_id");
  });

  it("job_id property is a string type", () => {
    expect(getProperties("upload_photos").job_id.type).toBe("string");
  });
});

// ── Contractor job proposal tools ─────────────────────────────────────────────

describe("propose_job tool — contractor-initiated job proposals", () => {
  it("exists in HOMEGENTIC_TOOLS", () => {
    expect(() => getTool("propose_job")).not.toThrow();
  });

  it("has a description mentioning homeowner approval or proposal", () => {
    const desc = getTool("propose_job").description.toLowerCase();
    expect(desc).toMatch(/homeowner|proposal|pending.*approval|approval/);
  });

  it("requires property_address, service_type, description, amount_cents, completed_date", () => {
    const req = getRequired("propose_job");
    expect(req).toContain("property_address");
    expect(req).toContain("service_type");
    expect(req).toContain("description");
    expect(req).toContain("amount_cents");
    expect(req).toContain("completed_date");
  });

  it("property_address is a string", () => {
    expect(getProperties("propose_job").property_address.type).toBe("string");
  });

  it("service_type is an enum of known home service types", () => {
    const prop = getProperties("propose_job").service_type;
    expect(prop.type).toBe("string");
    expect(prop.enum).toContain("HVAC");
    expect(prop.enum).toContain("Roofing");
    expect(prop.enum).toContain("Plumbing");
  });

  it("amount_cents is a number", () => {
    expect(getProperties("propose_job").amount_cents.type).toBe("number");
  });

  it("completed_date is a string (YYYY-MM-DD)", () => {
    const prop = getProperties("propose_job").completed_date;
    expect(prop.type).toBe("string");
    expect(prop.description).toMatch(/YYYY-MM-DD/);
  });

  it("contractor_name is optional (not in required)", () => {
    const req = getRequired("propose_job");
    expect(req).not.toContain("contractor_name");
  });
});

describe("confirm_job_proposal tool — contractor confirms pending proposal", () => {
  it("exists in HOMEGENTIC_TOOLS", () => {
    expect(() => getTool("confirm_job_proposal")).not.toThrow();
  });

  it("has a description mentioning confirmation or submit", () => {
    const desc = getTool("confirm_job_proposal").description.toLowerCase();
    expect(desc).toMatch(/confirm|submit|send.*homeowner|notify/);
  });

  it("requires proposal_id", () => {
    expect(getRequired("confirm_job_proposal")).toContain("proposal_id");
  });

  it("proposal_id is a string", () => {
    expect(getProperties("confirm_job_proposal").proposal_id.type).toBe("string");
  });

  it("has no other required fields beyond proposal_id", () => {
    expect(getRequired("confirm_job_proposal")).toHaveLength(1);
  });
});

// ── query_home_records: one generic read tool over OQL ───────────────────────
// (audits/icp-aiware-2026-11-10.md) The browser runs it under the user's own
// identity against job, bills and property execute(); the canisters decide
// what comes back.

describe("query_home_records — generic OQL read tool", () => {
  it("exists and requires only source", () => {
    expect(getRequired("query_home_records")).toEqual(["source"]);
  });

  it("source is limited to the canisters with OQL", () => {
    expect(getProperties("query_home_records").source.enum).toEqual(["job", "bills", "property", "maintenance", "recurring", "sensor"]);
  });

  it("says what the schedule, recurring service and sensor sources hold, and how far to trust them", () => {
    const desc = getTool("query_home_records").description;
    expect(desc).toMatch(/maintenance: .*planned/i);
    expect(desc).toMatch(/recurring: .*(visit|provider)/i);
    expect(desc).toMatch(/sensor: .*(alert|device)/i);
    expect(desc).toMatch(/estimate, not an appointment/i);
  });

  it("takes an optional entity and an OQL query object", () => {
    const props = getProperties("query_home_records");
    expect(props.entity.type).toBe("string");
    expect(props.query.type).toBe("object");
  });

  it("describes discovery first, the row cap, and that it only reads", () => {
    const desc = getTool("query_home_records").description;
    expect(desc).toMatch(/read-only|only reads/i);
    expect(desc).toMatch(/50 rows/);
    expect(desc).toMatch(/without .*query.*entities|list.*entities/i);
    expect(desc).toMatch(/insurance|warranty|mortgage/i);
  });
});

// ── Multi-step tasks: prepare_home_task → propose_plan → one review card ─────
// (audits/icp-aiware-2026-11-10.md, opportunity 3) The browser runs
// prepare_home_task without asking (it only reads), checks propose_plan's steps
// against the same four tools (frontend/src/services/assistantPlan.ts), and
// runs only the steps the user ticks on the card.

describe("multi-step task tools", () => {
  const TASKS = ["storm_prep", "insurance_claim", "closing_handoff", "insurance_renewal", "find_contractor"];

  it("prepare_home_task takes a task and a home, plus claim details", () => {
    expect(getRequired("prepare_home_task")).toEqual(["task", "property_id"]);
    const props = getProperties("prepare_home_task");
    expect(props.task.enum).toEqual(TASKS);
    expect(Object.keys(props)).toEqual(expect.arrayContaining(["cause", "date_of_loss", "damage_description"]));
    expect(getTool("prepare_home_task").description).toMatch(/read-only|only reads/i);
  });

  it("prepare_home_task takes the work to source a contractor for", () => {
    const props = getProperties("prepare_home_task");
    expect(props.service_type.enum).toEqual(getProperties("create_quote_request").service_type.enum);
    expect(props.urgency.enum).toEqual(["Low", "Medium", "High", "Emergency"]);
    expect(props.work_description.type).toBe("string");
    const desc = getTool("prepare_home_task").description;
    expect(desc).toMatch(/insurance_renewal:[^\n]*(never|doesn't|does not) (contact|quote)/i);
    expect(desc).toMatch(/find_contractor:[^\n]*directory/i);
  });

  it("propose_plan's steps can only be the four curated writes", () => {
    expect(getRequired("propose_plan")).toEqual(["task", "title", "steps"]);
    const props = getProperties("propose_plan");
    expect(props.task.enum).toEqual(TASKS);
    expect(props.steps.type).toBe("array");
    expect(props.steps.maxItems).toBe(8);
    expect(props.steps.items.properties.tool.enum).toEqual(
      ["schedule_maintenance_task", "create_quote_request", "create_insurance_claim", "share_report"],
    );
    expect(props.steps.items.required).toEqual(["tool", "input", "why"]);
  });

  it("propose_plan says nothing is saved until the user approves", () => {
    const desc = getTool("propose_plan").description;
    expect(desc).toMatch(/one review card|review card/i);
    expect(desc).toMatch(/nothing is saved|until the user approves/i);
    expect(desc).toMatch(/BuyerOnly/);
  });

  it("create_insurance_claim starts the household's own record and files nothing", () => {
    expect(getRequired("create_insurance_claim")).toEqual(["property_id", "title", "date_of_loss"]);
    expect(getTool("create_insurance_claim").description).toMatch(/not filed|doesn't file|never files|nothing is sent/i);
  });
});

// ── open_app_page: a link to where the user does what only they can do ───────
// (ease-of-use audit 2026-12-16)

describe("open_app_page", () => {
  it("offers exactly the app-only actions from the catalogue", () => {
    expect(getProperties("open_app_page").action.enum).toEqual(appOnlyActions());
    expect(getRequired("open_app_page")).toEqual(["action"]);
  });

  it("takes the home and quote as optional ids", () => {
    expect(getProperties("open_app_page").property_id.type).toBe("string");
    expect(getProperties("open_app_page").quote_id.type).toBe("string");
  });

  it("says it only links and does nothing itself", () => {
    const d = getTool("open_app_page").description;
    expect(d).toMatch(/button/i);
    expect(d).toMatch(/doesn't do|does not do|nothing/i);
  });

  it("is a read: it changes nothing", () => {
    expect(ASSISTANT_TOOL_SCOPES.open_app_page).toBe("read");
  });
});

// ── Every tool has a permission scope (packages/shared/src/capabilities.ts) ──

describe("tool scopes", () => {
  it("gives every tool sent to Claude a scope, and scopes no tool that doesn't exist", () => {
    expect(HOMEGENTIC_TOOLS.map((t) => t.name).sort()).toEqual(Object.keys(ASSISTANT_TOOL_SCOPES).sort());
  });

  it("describes every plan-scoped write as something a plan can hold", () => {
    const planned = getProperties("propose_plan").steps.items.properties.tool.enum;
    const scoped = Object.entries(ASSISTANT_TOOL_SCOPES).filter(([, s]) => s === "plan").map(([t]) => t);
    expect([...planned].sort()).toEqual(scoped.sort());
  });
});

// ── get_price_benchmark covers every service type ────────────────────────────

describe("get_price_benchmark — service types", () => {
  it("offers every service type and every subtype of Other the app has, not a subset", () => {
    const priced = getProperties("get_price_benchmark").service_type.enum;
    const all = getProperties("create_maintenance_job").service_type.enum;
    expect(all).toHaveLength(21);
    expect(priced).toEqual(expect.arrayContaining(all));
    expect(priced).toEqual(expect.arrayContaining(SERVICE_SUBTYPES.map((s) => s.label)));
    expect(priced).toHaveLength(all.length + SERVICE_SUBTYPES.length);
  });
});

// ── get_home_checkup: what the app's own pages already work out ──────────────

describe("get_home_checkup — read-only checks for one home", () => {
  it("needs the check and the home", () => {
    expect(getRequired("get_home_checkup")).toEqual(["check", "property_id"]);
  });

  it("offers documents, inspection readiness, reserve and recalls", () => {
    expect(getProperties("get_home_checkup").check.enum).toEqual(["documents", "inspection_readiness", "reserve", "recalls"]);
  });

  it("can narrow documents to one kind of paper", () => {
    const kinds = getProperties("get_home_checkup").doc_type.enum;
    expect(kinds).toContain("Warranty");
    expect(kinds).toContain("Permit");
    expect(kinds).toHaveLength(16);
  });

  it("says it is read-only, lists names not contents, and keeps the pages' caveats", () => {
    const desc = getTool("get_home_checkup").description;
    expect(desc).toMatch(/read-only/i);
    expect(desc).toMatch(/names.*not (their|the) contents/i);
    expect(desc).toMatch(/possible recall/i);
    expect(desc).toMatch(/Florida/);
  });
});

// ── compare_options: the home simulator (world model step 1) ────────────────

describe("compare_options — simulate and compare options for one system", () => {
  it("needs the home, the system and the options", () => {
    expect(getRequired("compare_options")).toEqual(["property_id", "system_name", "options"]);
  });

  it("names the forecast's systems and a 1-10 year horizon", () => {
    const props = getProperties("compare_options");
    expect(props.system_name.enum).toEqual(getProperties("get_maintenance_forecast").system_name.enum);
    expect(props.horizon_years.minimum).toBe(1);
    expect(props.horizon_years.maximum).toBe(10);
  });

  it("takes 2 to 4 options, each repair, replace or wait", () => {
    const options = getProperties("compare_options").options;
    expect(options.minItems).toBe(2);
    expect(options.maxItems).toBe(4);
    expect(options.items.properties.action.enum).toEqual(["repair", "replace", "wait"]);
    expect(options.items.required).toEqual(["label", "action"]);
  });

  it("says it is read-only, quotes only its figures and isn't a quote", () => {
    const desc = getTool("compare_options").description;
    expect(desc).toMatch(/read-only/i);
    expect(desc).toMatch(/only the figures/i);
    expect(desc).toMatch(/not a quote/i);
    expect(desc).toMatch(/repair needs/i);
  });
});

// ── Asking a contractor's agent (Phase 2, piece 3) ──────────────────────────

describe("ask_contractor_agent_* tools", () => {
  const ASK_TOOLS = ["ask_contractor_agent_availability", "ask_contractor_agent_estimate"];

  it("asks the user every time, since they share details with another business", () => {
    for (const t of ASK_TOOLS) expect(ASSISTANT_TOOL_SCOPES[t]).toBe("ask");
  });

  it("take only what the homeowner approves sending: service, ZIP, description, windows", () => {
    for (const t of ASK_TOOLS) {
      expect(getRequired(t).sort()).toEqual(["contractor_id", "description", "service_type", "zip_code"]);
      const props = Object.keys(getProperties(t));
      expect(props.some((p) => /address|name|email|phone/.test(p))).toBe(false);
    }
    expect(Object.keys(getProperties("ask_contractor_agent_estimate"))).not.toContain("preferred_windows");
    const w = getProperties("ask_contractor_agent_availability").preferred_windows;
    expect(w.maxItems).toBe(5);
    expect(w.items.required).toEqual(["start", "end"]);
  });

  it("say an estimate isn't a quote, and that only contractors with a connected agent can be asked", () => {
    expect(getTool("ask_contractor_agent_estimate").description).toMatch(/not a quote/i);
    for (const t of ASK_TOOLS) expect(getTool(t).description).toMatch(/search_contractors/);
  });
});

describe("request_visit_through_agent", () => {
  it("asks first, and works on an accepted quote rather than sending home details", () => {
    expect(ASSISTANT_TOOL_SCOPES.request_visit_through_agent).toBe("ask");
    expect(getRequired("request_visit_through_agent").sort()).toEqual(["quote_id", "request_id"]);
    const props = Object.keys(getProperties("request_visit_through_agent"));
    expect(props.some((p) => /address|zip|name|email|phone/.test(p))).toBe(false);
    expect(getTool("request_visit_through_agent").description).toMatch(/accepted/i);
  });
});

// ── Step 4 (ease-of-use 2026-12-16): more things the user can just say ───────

describe("step 4 record tools", () => {
  it("add_bill takes the numbers on the bill, with its type from the bills canister's list", () => {
    expect(getRequired("add_bill").sort()).toEqual(
      ["amount_cents", "bill_type", "period_end", "period_start", "property_id", "provider"],
    );
    expect(getProperties("add_bill").bill_type.enum).toEqual(["Electric", "Gas", "Water", "Internet", "Telecom", "Other"]);
    expect(getProperties("add_bill").amount_cents.type).toBe("integer");
    expect(getTool("add_bill").description).toMatch(/photo|upload/i);
  });

  it("save_insurance_policy changes only what the user said, and sends nothing to the insurer", () => {
    expect(getRequired("save_insurance_policy")).toEqual(["property_id"]);
    const d = getTool("save_insurance_policy").description;
    expect(d).toMatch(/only the fields|leave out/i);
    expect(d).toMatch(/insurer/i);
    expect(d).toMatch(/tap/i);
  });

  it("add_appliance names the room, the appliance and its brand", () => {
    expect(getRequired("add_appliance").sort()).toEqual(["appliance", "brand", "property_id", "room_name"]);
  });

  it("the done and visit tools carry the record's name for the card next to its id", () => {
    expect(getRequired("complete_maintenance_task").sort()).toEqual(["property_id", "task", "task_id"]);
    expect(getRequired("complete_move_in_task").sort()).toEqual(["property_id", "task", "task_id"]);
    expect(getRequired("log_service_visit").sort()).toEqual(["property_id", "provider_name", "service_id", "visit_date"]);
    for (const t of ["complete_maintenance_task", "complete_move_in_task", "log_service_visit"]) {
      expect(getTool(t).description).toMatch(/query_home_records/);
    }
  });

  it("get_home_safety_info says it never gives Wi-Fi passwords or alarm codes", () => {
    expect(getRequired("get_home_safety_info")).toEqual(["property_id"]);
    const d = getTool("get_home_safety_info").description;
    expect(d).toMatch(/shutoff/i);
    expect(d).toMatch(/Wi-Fi/);
    expect(d).toMatch(/alarm/i);
  });

  it("get_selling_status only reads, and starting a listing stays in the app", () => {
    expect(getRequired("get_selling_status")).toEqual(["property_id"]);
    expect(getTool("get_selling_status").description).toMatch(/open_app_page/);
    expect(ASSISTANT_TOOL_SCOPES.get_selling_status).toBe("read");
  });
});

// ── Step 5: the phone app gets only the tools it runs ─────────────────────────

describe("toolsFor", () => {
  it("offers every tool on the web", () => {
    expect(toolsFor(undefined)).toBe(HOMEGENTIC_TOOLS);
  });

  it("offers only the mobile app's tools on the phone", () => {
    const names = toolsFor("mobile").map((t) => t.name).sort();
    expect(names).toEqual([...MOBILE_ASSISTANT_TOOLS].sort());
    expect(names).not.toContain("accept_bid");
  });
});
