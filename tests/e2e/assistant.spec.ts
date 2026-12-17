import { test, expect } from "@playwright/test";
import { injectTestAuth } from "./helpers/auth";
import { assertNoA11yViolations } from "./helpers/a11y";

// The assistant on every signed-in page (ease-of-use audit 2026-12-16, step 3):
// the header's Ask button and Ctrl+K open a panel that knows which page the
// user is on. The Worker is stubbed with page.route.

async function setup(page: Parameters<typeof injectTestAuth>[0]) {
  await injectTestAuth(page);
  await page.addInitScript(() => {
    (window as any).__e2e_subscription = { tier: "Pro", expiresAt: null };
    (window as any).__e2e_agent_credits = 10;
    (window as any).__e2e_properties = [
      {
        id: 1,
        owner: "test-e2e-principal",
        address: "123 Maple Street",
        city: "Austin",
        state: "TX",
        zipCode: "78701",
        propertyType: "SingleFamily",
        yearBuilt: 2001,
        squareFeet: 2400,
        verificationLevel: "Unverified",
        tier: "Free",
        createdAt: 0,
        updatedAt: 0,
        isActive: true,
      },
    ];
    (window as any).__e2e_jobs = [];
  });
}

test.describe("Assistant on every page", () => {
  test.beforeEach(async ({ page }) => {
    await setup(page);
  });

  test("the Ask button opens the assistant, which answers with the page it was asked from", async ({ page }) => {
    const bodies: any[] = [];
    await page.route("**/api/agent", async (route) => {
      bodies.push(route.request().postDataJSON());
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ type: "answer", text: "You have no jobs logged yet." }),
      });
    });

    await page.goto("/jobs");
    await page
      .locator(".hf-shell-header")
      .getByRole("button", { name: /^ask the assistant/i })
      .click();
    const panel = page.getByRole("dialog", { name: "Assistant" });
    await expect(panel).toBeVisible();
    await panel.getByLabel("Ask the assistant").fill("what have I logged?");
    await page.keyboard.press("Enter");
    await expect(panel.getByText("You have no jobs logged yet.")).toBeVisible();
    expect(bodies[0].context.page).toEqual({ path: "/jobs", label: "Jobs" });
    await assertNoA11yViolations(page);

    await panel.getByRole("button", { name: "Close the assistant" }).click();
    await expect(panel).toBeHidden();
  });

  test("Ctrl+K opens it on any page, and 'What can I ask?' fills the box", async ({ page }) => {
    await page.goto("/maintenance");
    await expect(page.locator(".hf-shell-header").getByRole("button", { name: /^ask the assistant/i })).toBeVisible();
    await page.keyboard.press("Control+k");
    const panel = page.getByRole("dialog", { name: "Assistant" });
    await expect(panel).toBeVisible();
    await panel.getByRole("button", { name: "What can I ask?" }).click();
    await panel.getByRole("button", { name: "Add my monthly pest control service" }).click();
    await expect(panel.getByLabel("Ask the assistant")).toHaveValue("Add my monthly pest control service");
    await page.keyboard.press("Escape");
    await expect(panel).toBeHidden();
  });

  test("the Maintenance page hands questions to the assistant", async ({ page }) => {
    await page.goto("/maintenance");
    await page.getByRole("button", { name: "Ask the assistant about your systems" }).click();
    await expect(page.getByRole("dialog", { name: "Assistant" }).getByLabel("Ask the assistant")).toHaveValue(
      "What needs attention at my house?",
    );
  });
});
