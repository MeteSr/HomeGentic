/**
 * What an AI assistant can find in HomeGentic and what it may do there, one
 * entry per capability (part of a home's record), so agents discover it from
 * one place and the permission rules can't drift apart.
 *
 * Two kinds of assistant read this:
 *  - Outside assistants (ChatGPT, Claude) through ICP MCP: they find each
 *    capability through the canister's line in the ic-architecture manifest
 *    (frontend/scripts/icArchitecture.mjs, which must name every
 *    `manifestTerms` entry, tested), then its getApiDoc() and OQL schema().
 *    What they may do is set by the canister's own access checks and the
 *    consent mode the user picked: "Questions only" allows queries,
 *    "Actions & questions" allows changes too.
 *  - The in-app assistant: every tool it has gets one scope below, and the
 *    browser enforces it (READ_ONLY_TOOLS in useVoiceAgent.ts, PLAN_STEP_TOOLS
 *    in assistantPlan.ts are both derived from it). `appOnly` lists what it
 *    has no tool for, so it can point the user to the right page instead.
 *
 * Every OQL entity a canister serves belongs to exactly one capability
 * (tested against the backend's *Oql.mo catalogues), so a new entity can't
 * ship without someone deciding where it belongs.
 */

/**
 * read: runs without asking (it can't change anything).
 * ask:  asks the user before each call.
 * plan: asks before each call, and may also be a step of a reviewed
 *       multi-step plan (one card, the user ticks what runs).
 */
export type AssistantScope = "read" | "ask" | "plan";

export const ASSISTANT_TOOL_SCOPES: Readonly<Record<string, AssistantScope>> = {
  // Reads
  query_home_records: "read",
  get_home_checkup: "read",
  prepare_home_task: "read",
  classify_home_issue: "read",
  draft_work_order: "read",
  search_contractors: "read",
  list_bids: "read",
  list_leads: "read",
  get_earnings_summary: "read",
  get_maintenance_forecast: "read",
  // Runs the home simulator in the browser on the record it already has; changes nothing.
  compare_options: "read",
  get_price_benchmark: "read",
  get_score: "read",
  // Returns a button to the page where the user does an app-only action.
  open_app_page: "read",
  // Returns a link the user taps; it uploads nothing itself.
  upload_photos: "read",
  // The house guide's shutoffs, panel, pickup days and contacts; never Wi-Fi, alarm codes or notes.
  get_home_safety_info: "read",
  get_selling_status: "read",
  // Writes that may be steps of a reviewed plan
  schedule_maintenance_task: "plan",
  create_quote_request: "plan",
  create_insurance_claim: "plan",
  share_report: "plan",
  // Everything else asks first, every time
  propose_plan: "ask",
  // Shares the approved details with a contractor's own agent (another business)
  ask_contractor_agent_availability: "ask",
  ask_contractor_agent_estimate: "ask",
  request_visit_through_agent: "ask",
  create_maintenance_job: "ask",
  propose_job: "ask",
  confirm_job_proposal: "ask",
  sign_job_verification: "ask",
  update_job_status: "ask",
  accept_bid: "ask",
  decline_quote: "ask",
  submit_bid: "ask",
  submit_contractor_review: "ask",
  revoke_report_link: "ask",
  add_property: "ask",
  add_room: "ask",
  add_recurring_service: "ask",
  add_bill: "ask",
  save_insurance_policy: "ask",
  add_appliance: "ask",
  complete_maintenance_task: "ask",
  complete_move_in_task: "ask",
  log_service_visit: "ask",
};

/**
 * Changes the user may approve by saying or typing "yes" while the approval
 * card is up (ease-of-use 2026-12-16). Everything else that asks first needs
 * a tap on Approve: money, bids, signatures, sharing with people or other
 * businesses, anything that removes or closes something, and anything that
 * replaces what is on file (save_insurance_policy). A tool added
 * later is tap-only until it is listed here.
 */
export const VOICE_APPROVABLE_TOOLS: ReadonlySet<string> = new Set([
  "create_maintenance_job",
  "update_job_status",
  "schedule_maintenance_task",
  "create_quote_request",
  "create_insurance_claim",
  "add_property",
  "add_room",
  "add_recurring_service",
  "add_bill",
  "add_appliance",
  "complete_maintenance_task",
  "complete_move_in_task",
  "log_service_visit",
]);

/**
 * What the mobile app's assistant runs (ease-of-use step 5). The voice Worker
 * offers the model only these when the question comes from the phone, so it
 * doesn't offer what the app can't do. Changes still go through the app's
 * approval card. Money, bids, signatures, sharing, contractor agents and
 * multi-step plans stay on the website.
 */
export const MOBILE_ASSISTANT_TOOLS: ReadonlySet<string> = new Set([
  // Reads
  "query_home_records",
  "get_home_checkup",
  "get_price_benchmark",
  "get_home_safety_info",
  "get_selling_status",
  "open_app_page",
  // Changes, each after the approval card
  "create_maintenance_job",
  "create_quote_request",
  "schedule_maintenance_task",
  "add_room",
  "add_recurring_service",
  "add_bill",
  "add_appliance",
  "complete_maintenance_task",
  "complete_move_in_task",
  "log_service_visit",
  "save_insurance_policy",
]);

/**
 * Something only the user can do, and the page where they do it. `path` may
 * name `{home}` (a property id) or `{quote}` (a quote request id); when that
 * id isn't known, `fallback` is used, or there's no link.
 */
export interface AppOnlyAction {
  action: string;
  path: string;
  fallback?: string;
}

export interface Capability {
  id: string;
  label: string;
  /** What it holds, in a sentence. */
  about: string;
  /** The canister that stores it and checks who may see it. */
  canister: string;
  /** Words its canister's ICP MCP manifest description must contain. Empty when the canister isn't exposed. */
  manifestTerms: string[];
  /** OQL entities on `canister` that read it (schema/execute; query_home_records in the app). */
  oql: string[];
  /** The in-app assistant's tools that touch it. */
  tools: string[];
  /** What the in-app assistant has no tool for: the user does it in the app. Written for people. */
  appOnly: AppOnlyAction[];
  /** One to three things a user might type or say, shown in "What can I ask?" and the ask bar's hints. */
  examples: string[];
  /** Who it's for; homeowners when not set. */
  audience?: "contractor";
}

export const CAPABILITIES: readonly Capability[] = [
  {
    id: "homes",
    label: "Homes",
    about: "The user's homes, rooms and fixtures, who may act on each home, and the move-in plan.",
    canister: "property",
    manifestTerms: ["homes", "rooms", "fixtures", "move-in"],
    oql: ["homes", "rooms", "fixtures", "move_in_tasks"],
    tools: [
      "query_home_records",
      "add_property",
      "add_room",
      "add_appliance",
      "complete_move_in_task",
      "get_home_safety_info",
      "get_home_checkup",
    ],
    appOnly: [
      { action: "Transfer a home to a buyer", path: "/properties/{home}?tab=settings" },
      { action: "Verify ownership of a home", path: "/properties/{home}/verify" },
      { action: "Invite or remove co-owners and managers", path: "/people" },
      { action: "Edit the house guide, or see its Wi-Fi and alarm codes", path: "/properties/{home}?tab=guide" },
    ],
    examples: ["Add a room called Office", "Where's my water shutoff?", "Add my new Bosch dishwasher to the kitchen"],
  },
  {
    id: "insurance",
    label: "Insurance",
    about: "The home insurance policy on file, the household's own claim records and the contents inventory.",
    canister: "property",
    manifestTerms: ["insurance policies", "claims", "inventory"],
    oql: ["insurance_policies", "insurance_claims", "inventory_items"],
    tools: ["query_home_records", "get_home_checkup", "prepare_home_task", "create_insurance_claim", "save_insurance_policy"],
    appOnly: [{ action: "File a claim with the insurer", path: "/properties/{home}?tab=insurance" }],
    examples: [
      "Start a claim record for yesterday's leak",
      "Help me prep for my insurance renewal",
      "My Citizens policy now renews June 30",
    ],
  },
  {
    id: "home-finance",
    label: "Warranty, mortgage, tax, HOA and flood",
    about:
      "Home warranty plans and claims, mortgages and property tax (owner and co-owners only), HOA fees and reviews, and FEMA flood zones.",
    canister: "property",
    manifestTerms: ["warranty", "mortgage", "property tax", "HOA", "flood"],
    oql: [
      "warranty_plans",
      "warranty_claims",
      "mortgages",
      "tax_years",
      "hoa_assessments",
      "hoa_reviews",
      "flood_zones",
    ],
    tools: ["query_home_records"],
    appOnly: [
      { action: "Change home warranty records", path: "/properties/{home}?tab=homeWarranty" },
      { action: "Change mortgage or property tax records", path: "/properties/{home}?tab=bills" },
      { action: "Change HOA records", path: "/properties/{home}?tab=hoa" },
      { action: "Check the flood zone", path: "/properties/{home}?tab=insurance" },
    ],
    examples: ["When does my home warranty run out?", "How much is my HOA fee?"],
  },
  {
    id: "jobs",
    label: "Maintenance record",
    about:
      "Work done on a home (repairs, servicing, upgrades), signed by the homeowner and the contractor, with permits, lien waivers and improvement marks.",
    canister: "job",
    manifestTerms: ["jobs", "permits", "lien waivers", "improvements"],
    oql: ["jobs"],
    tools: [
      "query_home_records",
      "classify_home_issue",
      "draft_work_order",
      "create_maintenance_job",
      "propose_job",
      "confirm_job_proposal",
      "sign_job_verification",
      "update_job_status",
      "upload_photos",
    ],
    appOnly: [{ action: "Record permit close-outs and lien waivers", path: "/properties/{home}/closeout" }],
    examples: ["Log a plumber visit yesterday for $300", "When was the HVAC last serviced?"],
  },
  {
    id: "maintenance",
    label: "Maintenance plan",
    about: "How long each major system is likely to last, and the tasks the household planned for each month.",
    canister: "maintenance",
    manifestTerms: ["lifespan", "schedule"],
    oql: ["planned_tasks"],
    tools: [
      "query_home_records",
      "get_maintenance_forecast",
      "compare_options",
      "schedule_maintenance_task",
      "complete_maintenance_task",
      "prepare_home_task",
    ],
    appOnly: [],
    examples: ["What needs attention at my house?", "Repair or replace my water heater? It's a $350 fix", "Schedule gutter cleaning for March"],
  },
  {
    id: "recurring",
    label: "Service contracts",
    about: "Recurring services such as HVAC servicing, pest control and lawn care, and the log of each visit.",
    canister: "recurring",
    manifestTerms: ["service contracts", "visit"],
    oql: ["services", "visits"],
    tools: ["query_home_records", "add_recurring_service", "log_service_visit"],
    appOnly: [],
    examples: ["Add my monthly pest control service", "The pest control company came today"],
  },
  {
    id: "bills",
    label: "Bills",
    about:
      "Utility bills with usage and the jump flag, and fixed home costs such as the mortgage payment, tax, HOA and insurance.",
    canister: "bills",
    manifestTerms: ["utility bills", "recurring home expenses"],
    oql: ["bills", "recurring_expenses"],
    tools: ["query_home_records", "add_bill"],
    appOnly: [{ action: "Upload a bill photo or PDF", path: "/properties/{home}?tab=bills" }],
    examples: ["Was my electric bill higher than usual?", "Add my $142 FPL electric bill for November"],
  },
  {
    id: "sensors",
    label: "Smart-home devices",
    about: "Devices linked to a home and the readings and alerts they reported (leaks, HVAC faults, humidity, solar).",
    canister: "sensor",
    manifestTerms: ["devices", "alerts"],
    oql: ["devices", "events"],
    tools: ["query_home_records"],
    appOnly: [{ action: "Link or remove smart-home devices", path: "/sensors" }],
    examples: ["Did any of my sensors report a leak?"],
  },
  {
    id: "quotes",
    label: "Quotes",
    about:
      "Quote requests the homeowner opens, contractors' bids on them, visit bookings, and price ranges for the work.",
    canister: "quote",
    manifestTerms: ["quote requests", "bids", "referral fee"],
    oql: [],
    tools: [
      "create_quote_request",
      "list_bids",
      "accept_bid",
      "decline_quote",
      "get_price_benchmark",
      "prepare_home_task",
    ],
    appOnly: [
      { action: "Pay a contractor", path: "/quotes/{quote}", fallback: "/jobs" },
      { action: "Book a visit time", path: "/quotes/{quote}", fallback: "/jobs" },
    ],
    examples: ["Get quotes for a roof inspection", "Which bid on my quote is cheapest?"],
  },
  {
    id: "contractors",
    label: "Contractor directory",
    about: "Contractor profiles, trust scores and reviews.",
    canister: "contractor",
    manifestTerms: ["contractor profiles", "trust scores", "reviews"],
    oql: [],
    tools: [
      "search_contractors",
      "submit_contractor_review",
      "prepare_home_task",
      "ask_contractor_agent_availability",
      "ask_contractor_agent_estimate",
      "request_visit_through_agent",
    ],
    appOnly: [],
    examples: ["Find a licensed electrician near me"],
  },
  {
    id: "leads",
    label: "Contractor leads",
    about: "For contractors: open quote requests that match their trades, their bids and earnings.",
    canister: "quote",
    manifestTerms: ["bids from contractors"],
    oql: [],
    tools: ["list_leads", "submit_bid", "get_earnings_summary"],
    appOnly: [],
    examples: ["What new leads match my work?", "Bid $1,200 with a 3-day timeline on the roofing lead", "How much did I earn this month?"],
    audience: "contractor",
  },
  {
    id: "reports",
    label: "Reports",
    about: "The home's HomeGentic score and report snapshots shared by link.",
    canister: "report",
    manifestTerms: [],
    oql: [],
    tools: ["get_score", "share_report", "revoke_report_link"],
    appOnly: [],
    examples: ["What's my HomeGentic score?", "Make a report link for my buyer"],
  },
  {
    id: "documents",
    label: "Documents",
    about:
      "Papers saved in the home's document vault; the assistant sees their names, kinds and dates, never their contents.",
    canister: "photo",
    manifestTerms: [],
    oql: [],
    tools: ["get_home_checkup", "upload_photos"],
    appOnly: [{ action: "Open or read a saved document", path: "/properties/{home}?tab=documents" }],
    examples: ["Which documents have I saved?", "Add photos to my last job"],
  },
  {
    id: "account",
    label: "Account and subscription",
    about: "The user's plan, payments to HomeGentic and account settings.",
    canister: "payment",
    manifestTerms: [],
    oql: [],
    tools: [],
    appOnly: [
      { action: "Change or cancel the subscription", path: "/settings?tab=subscription" },
      { action: "Delete the account", path: "/settings?tab=privacy" },
    ],
    examples: ["How do I cancel my subscription?"],
  },
  {
    id: "selling",
    label: "Selling",
    about: "For-sale-by-owner listings and Bid to List, where agents compete to list the home.",
    canister: "listing",
    manifestTerms: [],
    oql: [],
    tools: ["get_selling_status"],
    appOnly: [{ action: "List the home for sale or run Bid to List", path: "/my-listing/{home}" }],
    examples: ["How is my Bid to List going?", "How do I list my home for sale?"],
  },
];

/** The tools with this scope. */
export function toolsWithScope(scope: AssistantScope): string[] {
  return Object.entries(ASSISTANT_TOOL_SCOPES)
    .filter(([, s]) => s === scope)
    .map(([t]) => t);
}

/**
 * What a user in this role can ask, by area, with what only they can do
 * there: the "What can I ask?" sheet. Contractors get their own area only.
 */
export function assistantExamples(role?: string): { label: string; examples: string[]; appOnly: string[] }[] {
  const contractor = role === "Contractor";
  return CAPABILITIES.filter((c) => (c.audience === "contractor") === contractor).map((c) => ({
    label: c.label,
    examples: c.examples,
    appOnly: c.appOnly.map((a) => a.action),
  }));
}

/** A short rotation of example requests for the ask bar's placeholder. */
export function assistantHints(role?: string): string[] {
  if (role === "Contractor") return assistantExamples(role).flatMap((g) => g.examples);
  return ["maintenance", "jobs", "homes", "quotes", "insurance", "reports"]
    .map((id) => CAPABILITIES.find((c) => c.id === id)?.examples[0])
    .filter((e): e is string => !!e);
}

/** Every action only the user can do in the app, in catalogue order, each once. */
export function appOnlyActions(): string[] {
  return [...new Set(CAPABILITIES.flatMap((c) => c.appOnly.map((a) => a.action)))];
}

/**
 * The in-app path where the user does `action`, with the home and quote ids
 * filled in (URL-encoded). Null for an unknown action, or when the page needs
 * an id that isn't known and there's no fallback.
 */
export function appOnlyPath(action: string, ids: { home?: string; quote?: string }): string | null {
  const entry = CAPABILITIES.flatMap((c) => c.appOnly).find((a) => a.action === action);
  if (!entry) return null;
  let missing = false;
  const path = entry.path.replace(/\{(home|quote)\}/g, (_m, key: "home" | "quote") => {
    const id = ids[key];
    if (!id) {
      missing = true;
      return "";
    }
    return encodeURIComponent(id);
  });
  if (!missing) return path;
  return entry.fallback ?? null;
}
