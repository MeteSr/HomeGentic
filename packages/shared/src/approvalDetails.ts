/**
 * What the approval card says about a change the assistant wants to make
 * (ease-of-use audit 2026-12-16, E3), on the web and in the mobile app. It
 * replaces the browser pop-up, which showed the raw tool input, with a title,
 * a note on what will happen, and labelled fields in plain words.
 */
import { VOICE_APPROVABLE_TOOLS } from "./capabilities";
import { formatCentsExact, formatDollars, formatIsoDate } from "./format";

interface ApprovalField {
  label: string;
  value: string;
}

export interface ApprovalDetails {
  title: string;
  note: string;
  fields: ApprovalField[];
  /** True when a spoken or typed "yes" isn't enough: the user must tap Approve. */
  tapOnly: boolean;
  /** Something the user should look at before approving. */
  warning?: string;
}

export interface ApprovalHome {
  id: string;
  address: string;
}

const MAX_VALUE = 240;

const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

/**
 * `hide`: record ids the card leaves out because the tool also carries the
 * record's name, which the tool checks against the id before it changes anything.
 */
const TOOLS: Record<string, { title: string; note: string; labels?: Record<string, string>; hide?: string[] }> = {
  create_maintenance_job: {
    title: "Log a job on your home's record",
    note: "Adds the job to your home's record. You can edit or remove it later from the job's page.",
    labels: { description: "What was done" },
  },
  update_job_status: {
    title: "Change a job's status",
    note: "Updates the job on your home's record.",
  },
  schedule_maintenance_task: {
    title: "Schedule a maintenance task",
    note: "Adds it to your maintenance schedule.",
  },
  create_quote_request: {
    title: "Open a quote request",
    note: "Contractors who do this work can see it and send bids. It counts toward your open quote requests.",
    labels: { description: "What you need" },
  },
  create_insurance_claim: {
    title: "Start a claim record in your claim kit",
    note: "Your own record of the claim. Nothing is sent to your insurer; you file the claim with them yourself.",
  },
  add_property: {
    title: "Add a home",
    note: "Adds the home to your account. It counts toward your plan's home limit.",
  },
  add_room: {
    title: "Add a room",
    note: "Adds the room to your home's record.",
  },
  add_recurring_service: {
    title: "Add a recurring service",
    note: "Adds the service contract to your home's record.",
  },
  add_bill: {
    title: "Save a bill",
    note: "Adds the bill to your home's bills. You can remove it later from the Bills tab.",
  },
  save_insurance_policy: {
    title: "Update the insurance policy on file",
    note: "Replaces these details of the policy on file with what's shown here. It's your own record; nothing is sent to your insurer.",
  },
  add_appliance: {
    title: "Add an appliance",
    note: "Adds it to that room on your home's record (creating the room if it isn't there yet) and checks it for recalls.",
  },
  complete_maintenance_task: {
    title: "Mark a maintenance task done",
    note: "Marks it done on your maintenance plan. It doesn't add a job to your home's record.",
    hide: ["task_id"],
  },
  complete_move_in_task: {
    title: "Tick off a move-in task",
    note: "Ticks it off on your move-in plan. You can untick it from the plan.",
    hide: ["task_id"],
  },
  log_service_visit: {
    title: "Log a service visit",
    note: "Adds the visit to that service's log.",
    hide: ["service_id"],
  },
  share_report: {
    title: "Create a buyer report link",
    note: "Saves a snapshot of your home's report as it is now and makes a link anyone you send it to can open.",
  },
  revoke_report_link: {
    title: "Turn off a report link",
    note: "Anyone with the link can no longer open the report. This can't be undone.",
  },
  accept_bid: {
    title: "Accept a contractor's bid",
    note: "The contractor is told they won the job, and the other bids are closed.",
  },
  decline_quote: {
    title: "Close a quote request",
    note: "Contractors can no longer bid on it.",
  },
  submit_bid: {
    title: "Send a bid",
    note: "The homeowner sees your price and timeline.",
  },
  sign_job_verification: {
    title: "Sign a job as done",
    note: "Your signature verifies the job on the home's record. It can't be taken back.",
  },
  submit_contractor_review: {
    title: "Post a contractor review",
    note: "Your review is shown on the contractor's profile.",
  },
  propose_job: {
    title: "Send a job to the homeowner",
    note: "The homeowner reviews it before it goes on their home's record.",
  },
  confirm_job_proposal: {
    title: "Add a contractor's job to your record",
    note: "Adds the job the contractor sent to your home's record.",
  },
  ask_contractor_agent_availability: {
    title: "Ask a contractor's assistant for open times",
    note: "Sends your request to the contractor's own assistant, outside HomeGentic.",
  },
  ask_contractor_agent_estimate: {
    title: "Ask a contractor's assistant for an estimate",
    note: "Sends your request to the contractor's own assistant, outside HomeGentic.",
  },
  request_visit_through_agent: {
    title: "Ask the contractor to offer visit times",
    note: "Sends your times to the contractor's own assistant, outside HomeGentic.",
  },
};

const LABELS: Record<string, string> = {
  property_id: "Home",
  property_address: "Home",
  service_type: "Type of work",
  description: "Details",
  is_diy: "Done yourself",
  contractor_name: "Contractor",
  amount_cents: "Amount",
  completed_date: "Date",
  permit_number: "Permit number",
  warranty_months: "Warranty",
  system_name: "System",
  task_description: "Task",
  planned_year: "When",
  estimated_cost_dollars: "Estimated cost",
  rating: "Rating",
  comment: "Comment",
  preferred_windows: "Times that suit you",
  expiry_days: "Link expires",
  visibility: "Who can see it",
  amount_dollars: "Your price",
  timeline_days: "Takes",
  date_of_loss: "Date of loss",
  zip_code: "ZIP code",
  year_built: "Year built",
  square_feet: "Square feet",
  room_name: "Room",
  provider_name: "Provider",
  bill_type: "Bill",
  provider: "Provider",
  period_start: "From",
  period_end: "To",
  usage_amount: "Usage",
  usage_unit: "Usage unit",
  carrier: "Insurance company",
  policy_number: "Policy number",
  renewal_date: "Renews",
  coverage_a_dollars: "Dwelling coverage",
  hurricane_deductible_percent: "Hurricane deductible",
  hurricane_deductible_dollars: "Hurricane deductible",
  installed_date: "Installed",
  warranty_expiry: "Warranty ends",
  serial_number: "Serial number",
  visit_date: "Visit date",
  task: "Task",
};

function humanize(key: string): string {
  const words = key.replace(/_/g, " ").trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function clip(s: string): string {
  return s.length > MAX_VALUE ? `${s.slice(0, MAX_VALUE)}…` : s;
}

function readableDate(s: string): string {
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? formatIsoDate(s) : s;
}

function plain(v: unknown): string {
  if (Array.isArray(v)) return v.map(plain).filter(Boolean).join(", ");
  if (typeof v === "boolean") return v ? "Yes" : "No";
  if (typeof v === "object" && v !== null) return JSON.stringify(v);
  return String(v);
}

function valueFor(key: string, v: unknown, input: Record<string, unknown>): string {
  const n = Number(v);
  switch (key) {
    case "amount_cents":
      return Number.isFinite(n) ? formatCentsExact(n) : plain(v);
    case "estimated_cost_dollars":
    case "amount_dollars":
    case "coverage_a_dollars":
    case "hurricane_deductible_dollars":
      return Number.isFinite(n) ? formatDollars(n) : plain(v);
    case "completed_date":
    case "date_of_loss":
    case "start_date":
    case "contract_end_date":
    case "period_start":
    case "period_end":
    case "renewal_date":
    case "installed_date":
    case "warranty_expiry":
    case "visit_date":
      return readableDate(plain(v));
    case "hurricane_deductible_percent":
      return `${plain(v)}% of dwelling coverage`;
    case "planned_year": {
      const month = Number(input.planned_month);
      return month >= 1 && month <= 12 ? `${MONTHS[month - 1]} ${plain(v)}` : plain(v);
    }
    case "rating":
      return `${plain(v)} out of 5`;
    case "expiry_days":
      return n > 0 ? `in ${n} days` : "never";
    case "timeline_days":
      return n === 1 ? "1 day" : `${plain(v)} days`;
    case "warranty_months":
      return n === 1 ? "1 month" : `${plain(v)} months`;
    default:
      return plain(v);
  }
}

/** The card's contents for one proposed change. */
export function describeApproval(
  tool: string,
  input: Record<string, unknown>,
  homes: readonly ApprovalHome[],
): ApprovalDetails {
  const known = TOOLS[tool];
  const fields: ApprovalField[] = [];
  let warning: string | undefined;

  for (const [key, v] of Object.entries(input)) {
    if (v === null || v === undefined || v === "") continue;
    if (Array.isArray(v) && v.length === 0) continue;
    if (key === "planned_month" && input.planned_year !== undefined) continue;
    if (known?.hide?.includes(key)) continue;
    const label = known?.labels?.[key] ?? LABELS[key] ?? humanize(key);
    let value: string;
    if (key === "property_id") {
      const home = homes.find((h) => h.id === String(v));
      if (home) {
        value = home.address;
      } else {
        value = `Not one of your homes (${plain(v)})`;
        warning = "This change names a home that isn't one of your homes. Check it before you approve.";
      }
    } else {
      value = valueFor(key, v, input);
    }
    if (value.trim() === "") continue;
    fields.push({ label, value: clip(value) });
  }

  return {
    title: known?.title ?? humanize(tool),
    note: known?.note ?? "Check the details before you approve.",
    fields,
    tapOnly: !VOICE_APPROVABLE_TOOLS.has(tool),
    ...(warning ? { warning } : {}),
  };
}

const YES = new Set([
  "yes",
  "yeah",
  "yep",
  "yup",
  "sure",
  "ok",
  "okay",
  "go ahead",
  "okay go ahead",
  "ok go ahead",
  "yes please",
  "do it",
  "approve",
  "approved",
  "confirm",
  "sounds good",
]);
const NO = new Set([
  "no",
  "nope",
  "nah",
  "cancel",
  "stop",
  "don't",
  "dont",
  "do not",
  "never mind",
  "nevermind",
  "no thanks",
]);

/** A spoken or typed answer to the card: "yes", "no", or null when it's neither. */
export function approvalReply(text: string): "yes" | "no" | null {
  const t = text
    .toLowerCase()
    .replace(/[’]/g, "'")
    .replace(/[^a-z' ]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (YES.has(t)) return "yes";
  if (NO.has(t)) return "no";
  return null;
}
