import { test, expect } from "@playwright/test";
import { injectTestAuth } from "./helpers/auth";

// /contractor/jobber: a contractor's completed Jobber jobs, sent to homeowners as job proposals.
// The page explains itself whether or not the voice Worker answers.
test.describe("JobberImportPage — /contractor/jobber", () => {
  test.beforeEach(async ({ page }) => {
    await injectTestAuth(page);
  });

  test("explains what the import does", async ({ page }) => {
    await page.goto("/contractor/jobber");
    await expect(page.getByRole("heading", { name: "Import jobs from Jobber" })).toBeVisible();
    await expect(page.getByText(/joins the home's record once the homeowner approves it/)).toBeVisible();
  });
});
