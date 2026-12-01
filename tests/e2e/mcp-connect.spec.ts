import { test, expect } from "@playwright/test";

// /connect is where an AI assistant's sign-in to HomeGentic lands (frontend/src/services/mcpConnect.ts).
// A valid Ed25519 DER public key (hex) is 88 characters with this prefix.
const PUBKEY = "302a300506032b6570032100" + "ab".repeat(32);

test.describe("McpConnectPage — /connect", () => {
  test("explains a broken link instead of offering sign-in", async ({ page }) => {
    await page.goto("/connect");
    await expect(page.getByRole("heading", { name: /this link doesn't work/i })).toBeVisible();
    await expect(page.getByRole("button", { name: /internet identity/i })).toHaveCount(0);
  });

  test("names the assistant and offers sign-in or cancel", async ({ page }) => {
    await page.goto(`/connect?state=s1&pubkey=${PUBKEY}&client=Claude`);
    await expect(page.getByRole("heading", { name: "Connect Claude to HomeGentic" })).toBeVisible();
    await expect(page.getByText(/up to 30 days/)).toBeVisible();
    await expect(page.getByRole("button", { name: /continue with internet identity/i })).toBeEnabled();
    await expect(page.getByRole("button", { name: "Cancel" })).toBeEnabled();
  });
});
