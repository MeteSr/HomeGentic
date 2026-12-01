/**
 * Contractor agent keys (docs/CONTRACTOR_AGENTS.md), in mock mode via
 * window.__e2e_agents:
 *  - a contractor's Settings has an "AI agents" tab where they add an agent
 *    key with a quote limit, see it listed and revoke it
 *  - a homeowner's Settings → Privacy has the switch for offers from
 *    contractors' assistants, and no "AI agents" tab
 *  - anyone, signed out, can check an agent key at /verify-agent
 */
import { test, expect, type Page } from "@playwright/test";
import { injectTestAuth } from "./helpers/auth";
import { injectSubscription } from "./helpers/testData";

const AGENT_PRINCIPAL = "us466-uw5wk-jq6ob-mnvqz-mwdfl-3d6ru-ktmdr-seaeq-iluja-655mc-aqe";

async function asRole(page: Page, role: "Contractor" | "Homeowner") {
  await injectTestAuth(page);
  await injectSubscription(page, "Free");
  await page.addInitScript((role) => {
    const w = window as any;
    w.__e2e_properties = [];
    w.__e2e_jobs = [];
    w.__e2e_agents = { links: [], activity: {}, offersAllowed: true };
    w.__e2e_profile = {
      principal: "test-e2e-principal",
      role,
      email: "pro@example.com",
      phone: "",
      createdAt: BigInt(0),
      updatedAt: BigInt(0),
      isActive: true,
      lastLoggedIn: null,
    };
  }, role);
}

test.describe("Contractor AI agents", () => {
  test("a contractor adds an agent with a quote limit and revokes it", async ({ page }) => {
    await asRole(page, "Contractor");
    await page.goto("/settings?tab=agents");
    await expect(page.getByRole("heading", { name: "AI agents" })).toBeVisible();
    await expect(page.getByText("No agents yet.")).toBeVisible();

    await page.getByLabel("Agent key (principal)").fill(AGENT_PRINCIPAL);
    await page.getByLabel("Name").fill("Front desk");
    await page.getByLabel("Send quotes, up to a limit").check();
    await page.getByLabel("Largest quote it may send ($)").fill("2500");
    await page.getByRole("button", { name: "Add agent" }).click();

    const row = page.getByTestId(`agent-${AGENT_PRINCIPAL}`);
    await expect(row).toContainText("Front desk");
    await expect(row).toContainText("Send quotes up to $2,500");
    await expect(row).toContainText("Expires in 30 days");
    // S-3: a new link waits for the agent's key to accept it.
    await expect(row).toContainText("Waiting for the agent to accept");

    await page.getByRole("button", { name: "Revoke Front desk" }).click();
    await expect(page.getByText("No agents yet.")).toBeVisible();
  });

  test("a contractor connects an agent's web address", async ({ page }) => {
    await asRole(page, "Contractor");
    await page.goto("/settings?tab=agents");
    await page.getByLabel("Agent key (principal)").fill(AGENT_PRINCIPAL);
    await page.getByLabel("Name").fill("Front desk");
    await page.getByRole("button", { name: "Add agent" }).click();
    await page.getByRole("button", { name: "Connect web address for Front desk" }).click();
    await page.getByLabel("Agent Card address").fill("https://acme.example/.well-known/agent-card.json");
    await page.getByRole("button", { name: "Check and connect" }).click();
    await expect(page.getByTestId(`agent-${AGENT_PRINCIPAL}`)).toContainText("Web address: acme.example");
  });

  test("a bad key is refused with the reason", async ({ page }) => {
    await asRole(page, "Contractor");
    await page.goto("/settings?tab=agents");
    await page.getByLabel("Agent key (principal)").fill("not-a-key");
    await page.getByLabel("Name").fill("Bot");
    await page.getByRole("button", { name: "Add agent" }).click();
    await expect(page.getByRole("alert")).toContainText("valid agent key");
  });

  test("a homeowner can turn off offers from contractors' assistants", async ({ page }) => {
    await asRole(page, "Homeowner");
    await page.goto("/settings?tab=privacy");
    const sw = page.getByRole("switch", { name: "Offers from contractors' assistants" });
    await expect(sw).toHaveAttribute("aria-checked", "true");
    await sw.click();
    await expect(sw).toHaveAttribute("aria-checked", "false");
    await expect(page.getByRole("button", { name: "AI agents" })).toHaveCount(0);
  });
});

test.describe("Public agent check (/verify-agent)", () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript((key) => {
      (window as any).__e2e_agents = {
        links: [],
        activity: {},
        offersAllowed: true,
        registrations: {
          [key]: {
            agent: key,
            contractor: "aaaaa-aa",
            businessName: "Acme Plumbing",
            name: "Front desk",
            scopes: ["readLeads", "offerVisitTimes"],
            maxQuoteCents: null,
            expiresAt: Date.UTC(2030, 0, 15),
            verifiedBy: { kind: "license", licenseNumber: "CGC1234567" },
          },
        },
      };
    }, AGENT_PRINCIPAL);
  });

  test("a signed-out visitor sees which business a key acts for", async ({ page }) => {
    await page.goto(`/verify-agent?key=${AGENT_PRINCIPAL}`);
    await expect(page.getByRole("heading", { name: "Check an AI agent" })).toBeVisible();
    const result = page.getByTestId("agent-check-result");
    await expect(result).toContainText("Front desk acts for Acme Plumbing");
    await expect(result).toContainText("Florida licence CGC1234567");
    await expect(result).toContainText("Offer visit times");
  });

  test("an unknown key is flagged", async ({ page }) => {
    await page.goto("/verify-agent");
    await page.getByLabel("Agent key").fill("2vxsx-fae");
    await page.getByRole("button", { name: "Check agent" }).click();
    await expect(page.getByTestId("agent-check-result")).toContainText("Not a live HomeGentic agent");
  });
});
