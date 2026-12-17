/**
 * What the approval card shows for a change the assistant wants to make
 * (ease-of-use audit 2026-12-16, E3): plain words instead of the raw tool
 * input the browser pop-up used to show.
 *
 * AD.1 a known tool gets a title, a note on what happens, and labelled fields
 * AD.2 the home is shown by its address; a home that isn't the user's is flagged
 * AD.3 money, dates, months, yes/no, ratings and lists read naturally
 * AD.4 an unknown key still shows, with a readable label; empty values are left out
 * AD.5 tap-only follows the catalogue (money, bids, signatures and sharing need a tap)
 * AD.6 spoken replies: yes and no in everyday words, anything else is neither
 * AD.7 step 4 changes read plainly: bill, policy, appliance, done tasks, visits; record ids stay off the card
 */
import { describe, it, expect } from "vitest";
import { describeApproval, approvalReply } from "@homegentic/shared/approvalDetails";

const homes = [{ id: "1", address: "12 Oak St" }];

describe("describeApproval", () => {
  it("AD.1 a known tool gets a title, a note and labelled fields", () => {
    const a = describeApproval(
      "create_maintenance_job",
      {
        property_id: "1",
        service_type: "Plumbing",
        description: "Fixed the kitchen leak",
        is_diy: false,
        contractor_name: "Pipe Pros",
        amount_cents: 30_000,
        completed_date: "2026-12-15",
      },
      homes,
    );
    expect(a.title).toBe("Log a job on your home's record");
    expect(a.note).toMatch(/record/);
    expect(a.fields).toEqual([
      { label: "Home", value: "12 Oak St" },
      { label: "Type of work", value: "Plumbing" },
      { label: "What was done", value: "Fixed the kitchen leak" },
      { label: "Done yourself", value: "No" },
      { label: "Contractor", value: "Pipe Pros" },
      { label: "Amount", value: "$300.00" },
      { label: "Date", value: "Dec 15, 2026" },
    ]);
  });

  it("AD.2 a home that isn't one of the user's is flagged", () => {
    const a = describeApproval("add_room", { property_id: "99", room_name: "Office" }, homes);
    expect(a.fields[0]).toEqual({ label: "Home", value: "Not one of your homes (99)" });
    expect(a.warning).toMatch(/isn't one of your homes/);
  });

  it("AD.3 values read naturally", () => {
    const sched = describeApproval(
      "schedule_maintenance_task",
      {
        property_id: "1",
        system_name: "Gutters",
        task_description: "Clean",
        planned_year: 2027,
        planned_month: 3,
        estimated_cost_dollars: 150,
      },
      homes,
    );
    expect(sched.fields).toContainEqual({ label: "When", value: "March 2027" });
    expect(sched.fields).toContainEqual({ label: "Estimated cost", value: "$150" });
    expect(sched.fields.find((f) => f.label === "Year")).toBeUndefined();
    const review = describeApproval(
      "submit_contractor_review",
      { contractor_principal: "abc", job_id: "j1", rating: 4, comment: "Tidy work" },
      homes,
    );
    expect(review.fields).toContainEqual({ label: "Rating", value: "4 out of 5" });
    const visit = describeApproval(
      "request_visit_through_agent",
      { request_id: "r1", quote_id: "q1", preferred_windows: ["Mon am", "Tue pm"] },
      homes,
    );
    expect(visit.fields).toContainEqual({ label: "Times that suit you", value: "Mon am, Tue pm" });
    const share = describeApproval(
      "share_report",
      { property_id: "1", visibility: "BuyerOnly", expiry_days: 90 },
      homes,
    );
    expect(share.fields).toContainEqual({ label: "Link expires", value: "in 90 days" });
    const bid = describeApproval("submit_bid", { request_id: "r1", amount_dollars: 1250, timeline_days: 3 }, homes);
    expect(bid.fields).toContainEqual({ label: "Your price", value: "$1,250" });
  });

  it("AD.4 unknown keys get readable labels; empty values are left out", () => {
    const a = describeApproval("some_future_tool", { paint_brand: "Behr", notes: "", extra: null }, homes);
    expect(a.title).toBe("Some future tool");
    expect(a.fields).toEqual([{ label: "Paint brand", value: "Behr" }]);
  });

  it("AD.4 long text is cut so the card stays readable", () => {
    const a = describeApproval("add_room", { property_id: "1", room_name: "x".repeat(500) }, homes);
    expect(a.fields[1].value.length).toBeLessThanOrEqual(241);
  });

  it("AD.5 tap-only follows the catalogue", () => {
    expect(describeApproval("add_room", { property_id: "1", room_name: "Office" }, homes).tapOnly).toBe(false);
    expect(describeApproval("accept_bid", { quote_id: "q1" }, homes).tapOnly).toBe(true);
    expect(describeApproval("sign_job_verification", { job_id: "j1" }, homes).tapOnly).toBe(true);
    expect(describeApproval("some_future_tool", {}, homes).tapOnly).toBe(true);
  });
});

describe("describeApproval — step 4 tools", () => {
  it("AD.7 a bill shows its amount, period and usage", () => {
    const a = describeApproval(
      "add_bill",
      {
        property_id: "1",
        bill_type: "Electric",
        provider: "FPL",
        period_start: "2026-11-01",
        period_end: "2026-11-30",
        amount_cents: 14_250,
        usage_amount: 980,
        usage_unit: "kWh",
      },
      homes,
    );
    expect(a.title).toBe("Save a bill");
    expect(a.tapOnly).toBe(false);
    expect(a.fields).toEqual([
      { label: "Home", value: "12 Oak St" },
      { label: "Bill", value: "Electric" },
      { label: "Provider", value: "FPL" },
      { label: "From", value: "Nov 1, 2026" },
      { label: "To", value: "Nov 30, 2026" },
      { label: "Amount", value: "$142.50" },
      { label: "Usage", value: "980" },
      { label: "Usage unit", value: "kWh" },
    ]);
  });

  it("AD.7 a policy change says it replaces what's on file, and needs a tap", () => {
    const a = describeApproval(
      "save_insurance_policy",
      { property_id: "1", renewal_date: "2027-06-30", coverage_a_dollars: 425_000, hurricane_deductible_percent: 2 },
      homes,
    );
    expect(a.title).toBe("Update the insurance policy on file");
    expect(a.note).toMatch(/replaces/i);
    expect(a.note).toMatch(/insurer/i);
    expect(a.tapOnly).toBe(true);
    expect(a.fields).toEqual([
      { label: "Home", value: "12 Oak St" },
      { label: "Renews", value: "Jun 30, 2027" },
      { label: "Dwelling coverage", value: "$425,000" },
      { label: "Hurricane deductible", value: "2% of dwelling coverage" },
    ]);
  });

  it("AD.7 marking things done and logging a visit show names, not record ids", () => {
    const t = describeApproval("complete_maintenance_task", { property_id: "1", task_id: "T1", task: "Clean gutters" }, homes);
    expect(t.fields).toEqual([
      { label: "Home", value: "12 Oak St" },
      { label: "Task", value: "Clean gutters" },
    ]);
    const v = describeApproval(
      "log_service_visit",
      { property_id: "1", service_id: "S1", provider_name: "Bug Busters", visit_date: "2026-12-15" },
      homes,
    );
    expect(v.fields.map((f) => f.label)).toEqual(["Home", "Provider", "Visit date"]);
    expect(v.fields[2].value).toBe("Dec 15, 2026");
    const m = describeApproval("complete_move_in_task", { property_id: "1", task_id: "MT1", task: "Change the locks" }, homes);
    expect(m.title).toBe("Tick off a move-in task");
    expect(m.fields.map((f) => f.value)).not.toContain("MT1");
  });

  it("AD.7 an appliance shows its room and dates", () => {
    const a = describeApproval(
      "add_appliance",
      { property_id: "1", room_name: "Kitchen", appliance: "Dishwasher", brand: "Bosch", installed_date: "2026-12-01" },
      homes,
    );
    expect(a.title).toBe("Add an appliance");
    expect(a.fields).toContainEqual({ label: "Installed", value: "Dec 1, 2026" });
    expect(a.fields).toContainEqual({ label: "Room", value: "Kitchen" });
  });
});

describe("approvalReply", () => {
  it.each(["yes", "Yes.", "yeah", "yep", "sure", "ok", "okay go ahead", "go ahead", "do it", "approve", "confirm"])(
    "AD.6 %s is a yes",
    (t) => expect(approvalReply(t)).toBe("yes"),
  );
  it.each(["no", "No!", "nope", "cancel", "stop", "don't", "do not", "never mind", "nevermind"])(
    "AD.6 %s is a no",
    (t) => expect(approvalReply(t)).toBe("no"),
  );
  it.each(["what will it cost?", "yes but change the date to Friday", "not sure", ""])("AD.6 %s is neither", (t) =>
    expect(approvalReply(t)).toBeNull(),
  );
});
