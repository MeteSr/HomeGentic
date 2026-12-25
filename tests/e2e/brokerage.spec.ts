/**
 * Bid to List through licensed brokerages (mock mode, no canister). The flows
 * against real canisters are in tests/upgrade/bidtolist-brokerage.canister.test.ts
 * and the live browser suites.
 *
 * BK.1 /brokerage, for an agent with no brokerage, offers to join one and to sign one up
 * BK.2 /brokerage, for a broker, lists the agents and the referral fees to pay
 * BK.3 while Bid to List is closed, sellers and agents are told it opens soon
 * BK.4 sellers see who holds the licence, and the affiliated brokerage
 * BK.5 an agent with no brokerage is asked to join theirs before bidding
 */

import { test, expect, type Page } from "@playwright/test";
import { injectTestAuth } from "./helpers/auth";
import { injectTestProperties, injectSubscription } from "./helpers/testData";
import { assertNoA11yViolations } from "./helpers/a11y";

async function asRealtor(page: Page, extra: Record<string, unknown> = {}) {
  await injectTestAuth(page);
  await page.addInitScript((mocks) => {
    (window as any).__e2e_profile = { role: "Realtor", onboardingComplete: true };
    (window as any).__e2e_properties = [];
    (window as any).__e2e_jobs = [];
    for (const [k, v] of Object.entries(mocks)) (window as any)[`__e2e_${k}`] = v;
  }, extra);
}

const LICENSED = {
  open: true,
  brokerageName: "HomeGentic, Inc.",
  brokerageLicense: "CQ1234567",
  brokerOfRecord: "Pat Broker",
  affiliatedBrokerages: [{ licenseNumber: "CQ7654321", name: "Lake Homes Realty" }],
};

test("BK.1 — /brokerage offers to join a brokerage or sign one up", async ({ page }) => {
  await asRealtor(page);
  await page.goto("/brokerage");
  await expect(page.getByRole("heading", { name: "Your brokerage", level: 1 })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Join your brokerage" })).toBeVisible();
  await expect(page.getByLabel("Brokerage licence number")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Sign up your brokerage" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Sign up brokerage" })).toBeDisabled();
  await page.getByRole("checkbox", { name: /i'm the broker/i }).check();
  await expect(page.getByRole("button", { name: "Sign up brokerage" })).toBeEnabled();
  await assertNoA11yViolations(page);
});

test("BK.2 — a broker sees their agents and pays the referral fees owed", async ({ page }) => {
  await asRealtor(page, {
    my_brokerage: {
      licenseNumber: "CQ1000001",
      name: "Sunshine Realty",
      brokerName: "Sam Broker",
      brokerLicenseNumber: "BK1",
      billingEmail: "billing@sunshine.test",
      broker: "broker",
      agreementVersion: "2026-12-25",
      agreementAcceptedAt: 1,
      verified: true,
    },
    brokerage_agents: [{ agentId: "a-1", name: "Ann Agent", licenseNumber: "SL1", approved: false, requestedAt: 1 }],
    brokerage_fees: [
      {
        id: "F1",
        requestId: "B1",
        proposalId: "P1",
        agentId: "a-1",
        homeownerId: "h",
        amountCents: 39900,
        status: "Owed",
        createdAt: 1,
        updatedAt: 1,
      },
    ],
  });
  await page.goto("/brokerage");
  await expect(page.getByRole("heading", { name: "Sunshine Realty" })).toBeVisible();
  await expect(page.getByText(/licence checked by HomeGentic/i)).toBeVisible();
  await expect(page.getByRole("button", { name: "Approve Ann Agent" })).toBeVisible();
  await expect(page.getByRole("button", { name: /^Pay \$399/ })).toBeVisible();
  await assertNoA11yViolations(page);
});

test("BK.3 — while Bid to List is closed, sellers and agents are told it opens soon", async ({ page }) => {
  await injectTestAuth(page);
  await injectTestProperties(page);
  await injectSubscription(page, "Pro");
  await page.addInitScript(() => {
    (window as any).__e2e_bidtolist_info = { open: false };
  });
  await page.goto("/listing/new");
  await expect(page.getByRole("heading", { name: "Bid to List opens soon" })).toBeVisible();
  await expect(page.getByRole("button", { name: /publish to licensed agents/i })).toHaveCount(0);

  const agentPage = await page.context().newPage();
  await asRealtor(agentPage, { bidtolist_info: { open: false } });
  await agentPage.goto("/agents/browse");
  await expect(agentPage.getByRole("heading", { name: "Bid to List opens soon" })).toBeVisible();
  await expect(agentPage.getByRole("link", { name: "set up your brokerage" })).toHaveAttribute("href", "/brokerage");
});

test("BK.4 — sellers see who holds the licence, and the affiliated brokerage", async ({ page }) => {
  await injectTestAuth(page);
  await injectTestProperties(page);
  await injectSubscription(page, "Pro");
  await page.addInitScript((info) => {
    (window as any).__e2e_bidtolist_info = info;
  }, LICENSED);
  await page.goto("/listing/new");
  await expect(
    page.getByText(/HomeGentic, Inc\. is a licensed Florida real estate broker \(licence CQ1234567\)/),
  ).toBeVisible();
  await expect(page.getByText(/also owns Lake Homes Realty, which may bid on listings here/)).toBeVisible();
});

test("BK.5 — an agent with no brokerage is asked to join theirs", async ({ page }) => {
  await asRealtor(page, { bidtolist_info: LICENSED });
  await page.goto("/agents/browse");
  await expect(page.getByText(/to bid, join your brokerage on HomeGentic/i)).toBeVisible();
  await page.getByRole("link", { name: "Your brokerage" }).click();
  await expect(page).toHaveURL(/\/brokerage$/);
});
