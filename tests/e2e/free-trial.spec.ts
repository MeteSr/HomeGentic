/**
 * The pilot's 90-day free trial (no card up front).
 *
 * FT.1 /trial?code=… — names the plan and the 90 days; signed out, asks to sign in
 * FT.2 /trial?code=… — signed in, offers to start the trial
 * FT.3 /trial with a broken code says the link is incomplete; an expired one says so
 * FT.4 /payment-success after a trial checkout says when it ends, nothing charged
 * FT.5 /settings — a trial says when it ends (never "Renews") and offers to add a card
 *
 * window.__e2e_* injection only: no canister, Worker or Stripe.
 */
import { test, expect } from "@playwright/test";
import { injectTestAuth } from "./helpers/auth";
import { injectTestProperties } from "./helpers/testData";

const PRO_CODE = "hgt2-p-jane2026-29991231-" + "a".repeat(32);

test.describe("FT.1–3 — the invite link", () => {
  test("signed out: names the plan and asks to sign in", async ({ page }) => {
    await page.goto(`/trial?code=${PRO_CODE}`);
    await expect(page.getByRole("heading", { name: /90 days of pro, free/i })).toBeVisible();
    await expect(page.getByText(/no card needed/i)).toBeVisible();
    await expect(page.getByRole("button", { name: /sign in to start/i })).toBeVisible();
  });

  test("signed in: offers to start the trial", async ({ page }) => {
    await injectTestAuth(page);
    await page.goto(`/trial?code=${PRO_CODE}`);
    await expect(page.getByRole("button", { name: /start my free trial/i })).toBeVisible();
  });

  test("a broken code says the link is incomplete", async ({ page }) => {
    await page.goto("/trial?code=broken");
    await expect(page.getByRole("heading", { name: /invite link incomplete/i })).toBeVisible();
  });

  test("an expired code says so and offers no trial", async ({ page }) => {
    await page.goto("/trial?code=hgt2-p-jane2026-20200101-" + "a".repeat(32));
    await expect(page.getByRole("heading", { name: /this invite has expired/i })).toBeVisible();
    await expect(page.getByRole("button", { name: /start/i })).toHaveCount(0);
  });
});

test("FT.4 — after the trial checkout, says when it ends and that nothing was charged", async ({ page }) => {
  await page.addInitScript(() => {
    (window as any).__e2e_verifySession = { type: "subscription", tier: "Pro", trialEnd: Date.now() + 90 * 86_400_000 };
  });
  await page.goto("/payment-success?session_id=cs_test_trial");
  await expect(page.getByRole("heading", { name: /your free trial has started/i })).toBeVisible();
  await expect(page.getByText(/nothing has been charged/i)).toBeVisible();
});

test("FT.5 — Settings: a trial says when it ends and offers to add a card", async ({ page }) => {
  await injectTestAuth(page);
  await injectTestProperties(page);
  await page.addInitScript(() => {
    const w = window as any;
    const end = Date.now() + 60 * 86_400_000;
    w.__e2e_subscription = { tier: "Pro", expiresAt: end };
    w.__e2e_free_plan = "Trial";
    w.__e2e_trial_status = { trialing: true, trialEnd: end, hasCard: false };
  });
  await page.goto("/settings?tab=subscription");
  await expect(page.getByText(/free trial, ends/i)).toBeVisible();
  await expect(page.getByText(/^renews/i)).toHaveCount(0);
  await expect(page.getByRole("button", { name: /add a card/i })).toBeVisible();
});
