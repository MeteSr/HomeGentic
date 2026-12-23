import { test, expect } from "@playwright/test";
import { injectTestAuth } from "./helpers/auth";
import { injectTestProperties } from "./helpers/testData";
import { assertNoA11yViolations } from "./helpers/a11y";

// v3 left-rail dashboard (#dashboard-v3-left-nav). Most tests below seed 2
// properties so the property-switcher popover has something to switch
// between — the dashboard itself renders regardless of property count.
async function setup(page: Parameters<typeof injectTestAuth>[0]) {
  await injectTestAuth(page);
  await page.addInitScript(() => {
    // Pro tier so 2 properties don't hit the property limit
    (window as any).__e2e_subscription = { tier: "Pro", expiresAt: null };
    (window as any).__e2e_agent_credits = 10;
    (window as any).__e2e_properties = [
      {
        id: 1, owner: "test-e2e-principal",
        address: "123 Maple Street", city: "Austin", state: "TX", zipCode: "78701",
        propertyType: "SingleFamily", yearBuilt: 2001, squareFeet: 2400,
        verificationLevel: "Unverified", tier: "Free",
        createdAt: 0, updatedAt: 0, isActive: true,
      },
      {
        id: 2, owner: "test-e2e-principal",
        address: "456 Oak Ave", city: "Austin", state: "TX", zipCode: "78702",
        propertyType: "SingleFamily", yearBuilt: 1995, squareFeet: 1800,
        verificationLevel: "Unverified", tier: "Free",
        createdAt: 0, updatedAt: 0, isActive: true,
      },
    ];
    (window as any).__e2e_jobs = [
      {
        id: "1", propertyId: "1", homeowner: "test-e2e-principal",
        serviceType: "HVAC", contractorName: "Cool Air Services",
        amount: 240_000, date: "2023-03-15",
        description: "Full HVAC system replacement.",
        isDiy: false, status: "verified", verified: true,
        homeownerSigned: true, contractorSigned: true,
        photos: [], createdAt: Date.now() - 86_400_000 * 30,
      },
      {
        id: "2", propertyId: "1", homeowner: "test-e2e-principal",
        serviceType: "Roofing", contractorName: "Top Roof Co",
        amount: 850_000, date: "2023-07-22",
        description: "Full roof replacement after storm damage.",
        isDiy: false, status: "completed", verified: false,
        homeownerSigned: false, contractorSigned: false,
        photos: [], createdAt: Date.now() - 86_400_000 * 15,
      },
      {
        id: "3", propertyId: "1", homeowner: "test-e2e-principal",
        serviceType: "Plumbing", contractorName: "Flow Masters",
        amount: 65_000, date: "2023-09-10",
        description: "Fixed leaking pipes under kitchen sink.",
        isDiy: false, status: "verified", verified: true,
        homeownerSigned: true, contractorSigned: true,
        photos: [], createdAt: Date.now() - 86_400_000 * 10,
      },
      {
        id: "4", propertyId: "1", homeowner: "test-e2e-principal",
        serviceType: "Painting", isDiy: true,
        amount: 28_000, date: "2023-11-05",
        description: "Painted living room and hallway.",
        status: "verified", verified: true,
        homeownerSigned: true, contractorSigned: true,
        photos: [], createdAt: Date.now() - 86_400_000 * 5,
      },
    ];
  });
}

test.describe("DashboardPage — /dashboard (v3 left nav)", () => {
  test.beforeEach(async ({ page }) => {
    await setup(page);
    await page.goto("/dashboard");
    // The score readout is always in the resting stage — reliable ready signal
    await expect(page.getByText("HOMEGENTIC SCORE")).toBeVisible();
  });

  test.afterEach(async ({ page }) => {
    await assertNoA11yViolations(page);
  });

  // ── Header ──────────────────────────────────────────────────────────────

  test("shows the property address in the header", async ({ page }) => {
    await expect(page.getByText(/123 maple street/i).first()).toBeVisible();
  });

  test("clicking the address reveals the property switcher popover", async ({ page }) => {
    await page.getByText(/123 maple street/i).first().click();
    await expect(page.getByText("456 Oak Ave")).toBeVisible();
  });

  test("switching properties updates the header address", async ({ page }) => {
    await page.getByText(/123 maple street/i).first().click();
    await page.getByText("456 Oak Ave").click();
    await expect(page.getByText(/456 oak ave/i).first()).toBeVisible();
  });

  test("shows a theme toggle and switches to dark mode", async ({ page }) => {
    // Light is the default theme — the toggle label shows what clicking
    // switches TO, so it reads "DARK" until clicked.
    const toggle = page.getByText("DARK", { exact: true });
    await expect(toggle).toBeVisible();
    await toggle.click();
    await expect(page.getByText("LIGHT", { exact: true })).toBeVisible();
  });

  // ── Left rail ───────────────────────────────────────────────────────────

  test("shows the left rail with SCORE, PROPERTY and MARKET chips", async ({ page }) => {
    await expect(page.getByText("SCORE", { exact: true })).toBeVisible();
    await expect(page.getByText("PROPERTY", { exact: true })).toBeVisible();
    await expect(page.getByText("MARKET", { exact: true })).toBeVisible();
  });

  test("clicking a rail chip opens that panel", async ({ page }) => {
    await page.getByText("DOCS", { exact: true }).click();
    await expect(page.getByText("Most recent first.")).toBeVisible();
  });

  test("rail chips are reachable and usable from the keyboard", async ({ page }) => {
    const docs = page.getByRole("button", { name: /^DOCS\b/ });
    for (let i = 0; i < 40; i++) {
      if (await docs.evaluate((el) => el === document.activeElement)) break;
      await page.keyboard.press("Tab");
    }
    await expect(docs).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.getByText("Most recent first.")).toBeVisible();
  });

  test("clicking a panel's close control returns to the resting stage", async ({ page }) => {
    await page.getByText("SPEND", { exact: true }).click();
    await expect(page.getByText("All logged jobs, by trade.")).toBeVisible();
    await page.getByText("Back to quiet").click();
    await expect(page.getByText("HOMEGENTIC SCORE")).toBeVisible();
  });

  // ── Ask bar ─────────────────────────────────────────────────────────────

  test("shows the ask bar with its placeholder", async ({ page }) => {
    await expect(page.getByPlaceholder(/ask about your home/i)).toBeVisible();
  });

  // Ease-of-use audit 2026-12-16: typing reaches the assistant, as the mic does,
  // and the panel the question is about is offered under the answer.
  test("a typed question goes to the assistant, which can then open the matching panel", async ({ page }) => {
    const bodies: any[] = [];
    await page.route("**/api/agent", async (route) => {
      bodies.push(route.request().postDataJSON());
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ type: "answer", text: "You've spent $4,200 on logged jobs." }),
      });
    });
    await page.getByPlaceholder(/ask about your home/i).fill("how much have I spent");
    await page.keyboard.press("Enter");
    await expect(page.getByText("You've spent $4,200 on logged jobs.")).toBeVisible();
    expect(bodies[0].messages.at(-1)).toEqual({ role: "user", content: "how much have I spent" });
    expect(bodies[0].questionId).toMatch(/^[A-Za-z0-9-]{16,64}$/);
    await page.getByRole("button", { name: "Open the Spend panel" }).click();
    await expect(page.getByText("All logged jobs, by trade.")).toBeVisible();
  });

  test("the '+' button opens the Add panel", async ({ page }) => {
    await page.getByTitle("Add to the record").click();
    await expect(page.getByText("Add to the record")).toBeVisible();
  });

  // ── Panel CTAs open real modals ─────────────────────────────────────────

  test("Docs panel's CTA opens the Log Job modal", async ({ page }) => {
    await page.getByText("DOCS", { exact: true }).click();
    await page.getByText(/upload a receipt/i).click();
    await expect(page.getByRole("heading", { name: /what was done/i })).toBeVisible();
  });

  test("Rooms panel's CTA opens the Add Room modal", async ({ page }) => {
    await page.getByText("ROOMS", { exact: true }).click();
    await page.getByText(/^add a room$/i).click();
    await expect(page.getByRole("heading", { name: /add room/i })).toBeVisible();
  });
});

test.describe("DashboardPage — /dashboard (single property)", () => {
  test("stays on /dashboard and shows dashboard content — no redirect to the property page", async ({ page }) => {
    await injectTestAuth(page);
    await injectTestProperties(page); // seeds exactly 1 property
    await page.goto("/dashboard");
    await expect(page.getByText("HOMEGENTIC SCORE")).toBeVisible();
    await expect(page).toHaveURL("/dashboard");
  });
});

// ── Multi-step assistant tasks ────────────────────────────────────────────────
// The Worker is stubbed with page.route: the first /api/agent call proposes a
// plan, so the review card shows every step before anything is saved.

test.describe("DashboardPage — assistant tasks", () => {
  test.beforeEach(async ({ page }) => {
    await setup(page);
  });

  test("offers storm prep, a claim packet, a closing check, renewal prep and contractor sourcing above the ask bar", async ({ page }) => {
    await page.goto("/dashboard");
    const tasks = page.getByRole("group", { name: "Assistant tasks" });
    await expect(tasks.getByRole("button", { name: "Storm prep" })).toBeVisible();
    await expect(tasks.getByRole("button", { name: "Insurance claim packet" })).toBeVisible();
    await expect(tasks.getByRole("button", { name: "Closing handoff check" })).toBeVisible();
    await expect(tasks.getByRole("button", { name: "Insurance renewal prep" })).toBeVisible();
    await expect(tasks.getByRole("button", { name: "Find a contractor" })).toBeVisible();
  });

  test("a task shows one review card, and cancelling saves nothing", async ({ page }) => {
    const bodies: any[] = [];
    await page.route("**/api/agent", async (route) => {
      const body = route.request().postDataJSON();
      bodies.push(body);
      const reply = bodies.length === 1
        ? {
            type: "tool_calls",
            assistantMessage: { role: "assistant", content: [{ type: "tool_use", id: "p1", name: "propose_plan", input: {} }] },
            toolCalls: [{
              id: "p1", name: "propose_plan",
              input: {
                task: "closing_handoff", title: "Closing check for 123 Maple Street",
                steps: [{ tool: "share_report", input: { property_id: "1", visibility: "BuyerOnly", expiry_days: 90 }, why: "The last report link predates two jobs" }],
              },
            }],
          }
        : { type: "answer", text: "No problem, nothing was saved." };
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(reply) });
    });

    await page.goto("/dashboard");
    await page.getByRole("group", { name: "Assistant tasks" }).getByRole("button", { name: "Closing handoff check" }).click();

    await expect(page.getByText("Closing check for 123 Maple Street")).toBeVisible();
    await expect(page.getByText("Create a buyer report link")).toBeVisible();
    await expect(page.getByText(/expires in 90 days/)).toBeVisible();
    await expect(page.getByText(/Nothing is saved until you approve/)).toBeVisible();
    expect(bodies[0].messages[0].content).toMatch(/closing handoff check.*123 Maple Street/i);

    await page.getByRole("button", { name: "Cancel" }).click();
    await expect(page.getByText("No problem, nothing was saved.")).toBeVisible();
    const declined = JSON.parse(bodies[1].messages.at(-1).content[0].content);
    expect(declined).toMatchObject({ success: false });
    await assertNoA11yViolations(page);
  });
});

// ── Approval card and app-only links (ease-of-use audit 2026-12-16) ──────────
// A single change waits on an in-page card (no browser pop-up), which a typed
// "no" or "yes" answers; what only the user can do gets a button to its page.

test.describe("DashboardPage — approval card and links", () => {
  test.beforeEach(async ({ page }) => {
    await setup(page);
  });

  const toolCall = (name: string, input: Record<string, unknown>) => ({
    type: "tool_calls",
    assistantMessage: { role: "assistant", content: [{ type: "tool_use", id: "t1", name, input }] },
    toolCalls: [{ id: "t1", name, input }],
  });

  test("a change shows the approval card in plain words, and a typed no saves nothing", async ({ page }) => {
    let dialogs = 0;
    page.on("dialog", (d) => { dialogs++; void d.dismiss(); });
    const bodies: any[] = [];
    await page.route("**/api/agent", async (route) => {
      bodies.push(route.request().postDataJSON());
      const reply = bodies.length === 1
        ? toolCall("add_room", { property_id: "1", room_name: "Office" })
        : { type: "answer", text: "Okay, I didn't add it." };
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(reply) });
    });

    await page.goto("/dashboard");
    await page.getByPlaceholder(/ask about your home/i).fill("add a room called Office");
    await page.keyboard.press("Enter");

    const card = page.getByRole("region", { name: "Add a room" });
    await expect(card).toBeVisible();
    await expect(card.getByText("123 Maple Street")).toBeVisible();
    await expect(card.getByText("Office")).toBeVisible();
    await expect(card.getByText(/type yes or no/i)).toBeVisible();
    await assertNoA11yViolations(page);

    await page.getByPlaceholder(/ask about your home/i).fill("no");
    await page.keyboard.press("Enter");
    await expect(page.getByText("Okay, I didn't add it.")).toBeVisible();
    await expect(card).toBeHidden();
    expect(bodies).toHaveLength(2);
    expect(JSON.parse(bodies[1].messages.at(-1).content[0].content).error).toMatch(/declined/);
    expect(dialogs).toBe(0);
  });

  test("a change to the insurance policy needs a tap on Approve and keeps the rest of the policy", async ({ page }) => {
    await page.addInitScript(() => {
      (window as any).__e2e_insurance_policies = {
        "1": { carrier: "Citizens", policyNumber: "CIT-1", renewalDate: "2027-03-01", coverageA: 300000, hurricaneDeductible: null },
      };
    });
    const bodies: any[] = [];
    await page.route("**/api/agent", async (route) => {
      bodies.push(route.request().postDataJSON());
      const reply = bodies.length === 1
        ? toolCall("save_insurance_policy", { property_id: "1", renewal_date: "2027-06-30" })
        : { type: "answer", text: "Saved: your Citizens policy now renews June 30." };
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(reply) });
    });

    await page.goto("/dashboard");
    await page.getByPlaceholder(/ask about your home/i).fill("my policy renews June 30 now");
    await page.keyboard.press("Enter");

    const card = page.getByRole("region", { name: "Update the insurance policy on file" });
    await expect(card).toBeVisible();
    await expect(card.getByText("Jun 30, 2027")).toBeVisible();
    await expect(card.getByText(/needs a tap on Approve/)).toBeVisible();
    await assertNoA11yViolations(page);

    await card.getByRole("button", { name: /approve/i }).click();
    await expect(page.getByText(/now renews June 30/)).toBeVisible();
    const result = JSON.parse(bodies[1].messages.at(-1).content[0].content);
    expect(result.success).toBe(true);
    expect(await page.evaluate(() => (window as any).__e2e_insurance_policies["1"])).toMatchObject({
      carrier: "Citizens",
      policyNumber: "CIT-1",
      renewalDate: "2027-06-30",
    });
  });

  test("repair or replace runs the home simulator without a card and shows the options", async ({ page }) => {
    const bodies: any[] = [];
    await page.route("**/api/agent", async (route) => {
      bodies.push(route.request().postDataJSON());
      const reply = bodies.length === 1
        ? toolCall("compare_options", {
            property_id: "1",
            system_name: "Water Heater",
            options: [
              { label: "Repair for $350", action: "repair", cost_dollars: 350 },
              { label: "Replace now", action: "replace", cost_dollars: 1800 },
              { label: "Wait", action: "wait" },
            ],
          })
        : { type: "answer", text: "Replacing it now is likely cheaper over five years." };
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(reply) });
    });

    await page.goto("/dashboard");
    await page.getByPlaceholder(/ask about your home/i).fill("should I repair or replace my water heater? the plumber quoted $350");
    await page.keyboard.press("Enter");

    const card = page.getByRole("region", { name: /Water Heater: your options over 5 years/ });
    await expect(card).toBeVisible();
    await expect(card.getByRole("listitem")).toHaveCount(3);
    await expect(card.getByText("Best")).toBeVisible();
    await expect(page.getByText("Replacing it now is likely cheaper over five years.")).toBeVisible();
    const result = JSON.parse(bodies[1].messages.at(-1).content[0].content);
    expect(result.success).toBe(true);
    expect(result.data.comparison.options).toHaveLength(3);
    await assertNoA11yViolations(page);
  });

  test("where the water shutoff is comes from the house guide without a card, and never the Wi-Fi password", async ({ page }) => {
    await page.addInitScript(() => {
      (window as any).__e2e_house_guides = {
        "1": {
          wifiName: "MapleNet", wifiPassword: "hunter2-secret", alarm: "Code 4321", trashDay: "Tuesday", recyclingDay: "",
          waterShutoff: "Front yard, blue lid", gasShutoff: "", electricPanel: "Garage", contacts: [], notes: "", photoIds: [],
        },
      };
    });
    const bodies: any[] = [];
    await page.route("**/api/agent", async (route) => {
      bodies.push(route.request().postDataJSON());
      const reply = bodies.length === 1
        ? toolCall("get_home_safety_info", { property_id: "1" })
        : { type: "answer", text: "Your water shutoff is in the front yard, under the blue lid." };
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(reply) });
    });

    await page.goto("/dashboard");
    await page.getByPlaceholder(/ask about your home/i).fill("where's my water shutoff?");
    await page.keyboard.press("Enter");
    await expect(page.getByText(/under the blue lid/)).toBeVisible();
    await expect(page.getByRole("region", { name: /./ }).filter({ hasText: "NEEDS YOUR OK" })).toHaveCount(0);
    const sent = bodies[1].messages.at(-1).content[0].content as string;
    expect(sent).toContain("blue lid");
    expect(sent).not.toContain("hunter2");
    expect(sent).not.toContain("4321");
  });

  test("something only the user can do gets a button to the right page", async ({ page }) => {
    const bodies: any[] = [];
    await page.route("**/api/agent", async (route) => {
      bodies.push(route.request().postDataJSON());
      const reply = bodies.length === 1
        ? toolCall("open_app_page", { action: "Transfer a home to a buyer", property_id: "1" })
        : { type: "answer", text: "You transfer the home from its Settings tab. The button below opens it." };
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(reply) });
    });

    await page.goto("/dashboard");
    await page.getByPlaceholder(/ask about your home/i).fill("how do I transfer my home to the buyer?");
    await page.keyboard.press("Enter");
    await expect(page.getByText(/button below opens it/)).toBeVisible();
    await expect(page.getByRole("region", { name: /./ }).filter({ hasText: "NEEDS YOUR OK" })).toHaveCount(0);
    await page.getByRole("button", { name: "Transfer a home to a buyer" }).click();
    await expect(page).toHaveURL(/\/properties\/1\?tab=settings$/);
  });
});
