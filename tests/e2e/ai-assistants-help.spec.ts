import { test, expect } from "@playwright/test";

// /ai-assistants is the public help page the Claude and ChatGPT directory
// listings link to: it must open without signing in.

test("the AI assistants help page opens signed out and links support", async ({ page }) => {
  await page.goto("/ai-assistants");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(/HomeGentic in Claude and ChatGPT/);
  await expect(page.getByRole("heading", { level: 2, name: /disconnect/i })).toBeVisible();
  await expect(page.locator('a[href^="mailto:"]').first()).toBeVisible();
});

test("the support page links the AI assistants help page", async ({ page }) => {
  await page.goto("/support");
  await page.getByRole("link", { name: /AI assistants/ }).click();
  await expect(page).toHaveURL(/\/ai-assistants$/);
});
