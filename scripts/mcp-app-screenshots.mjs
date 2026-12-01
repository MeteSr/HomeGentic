/**
 * Screenshots of the in-chat screens (agents/voice/src/mcp/apps.ts) for the Claude and ChatGPT directory
 * listings (docs/MCP_DIRECTORY_SUBMISSION.md). Each screen runs in a frame the way a chat client runs it: a
 * small host answers ui/initialize and hands it a sample tool result. Claude wants PNGs at least 1000px wide,
 * cropped to the screen with no prompt in the picture.
 *
 *   node --experimental-strip-types scripts/mcp-app-screenshots.mjs [outDir]
 *
 * Not part of the build; needs Playwright's Chromium. The sample data is made up.
 */
import { mkdirSync } from "fs";
import { resolve } from "path";
import { chromium } from "@playwright/test";
import { MCP_APPS, HOME_SUMMARY_URI, QUOTE_REQUEST_URI } from "../agents/voice/src/mcp/apps.ts";

const out = resolve(process.argv[2] ?? "mcp-app-screenshots");
mkdirSync(out, { recursive: true });

const SAMPLES = {
  [HOME_SUMMARY_URI]: {
    home: { id: "P1", address: "12 Palm Way", city: "Orlando", state: "FL", zipCode: "32801", yearBuilt: 1998 },
    jobs: { count: 14, verified: 11, spentCents: 2_874_000 },
    recentJobs: [
      {
        title: "AC tune-up",
        serviceType: "HVAC",
        completedDate: "2026-10-02",
        amountCents: 18_900,
        verified: true,
        contractorName: "Cool Air Services",
      },
      {
        title: "Replace kitchen faucet",
        serviceType: "Plumbing",
        completedDate: "2026-08-14",
        amountCents: 42_000,
        verified: true,
        contractorName: "Palm Plumbing",
      },
      {
        title: "Repaint front door",
        serviceType: "Painting",
        completedDate: "2026-06-21",
        amountCents: 9_500,
        verified: false,
        contractorName: null,
      },
    ],
    plannedTasks: [
      { task: "Clean gutters", systemName: "Gutters", plannedPeriod: "2026-12", estimatedCostCents: 15_000 },
      { task: "Flush water heater", systemName: "Plumbing", plannedPeriod: "2027-01", estimatedCostCents: null },
    ],
    openUrl: "https://homegentic.app/properties/P1",
  },
  [QUOTE_REQUEST_URI]: {
    requestId: "QR-2041",
    propertyId: "P1",
    address: "12 Palm Way",
    serviceType: "Roofing",
    description: "Roof inspection before storm season; a few shingles lifted after the last storm.",
    urgency: "High",
    zipCode: "32801",
    openUrl: "https://homegentic.app/quotes/QR-2041",
  },
};

const browser = await chromium.launch();
for (const app of MCP_APPS) {
  for (const theme of ["light", "dark"]) {
    const page = await browser.newPage({ viewport: { width: 560, height: 900 }, deviceScaleFactor: 2 });
    await page.setContent(`<body style="margin:0;padding:24px;background:${theme === "dark" ? "#262624" : "#FAF9F5"}">
<iframe id="f" style="display:block;width:512px;height:200px;border:1px solid ${theme === "dark" ? "#3E3E38" : "#E5E3DA"};border-radius:12px;background:${theme === "dark" ? "#1F1E1D" : "#fff"}"></iframe>
<script>
  const f = document.getElementById("f");
  f.srcdoc = ${JSON.stringify(app.html).replace(/<\//g, "<\\/")};
  addEventListener("message", (e) => {
    const m = e.data, post = (x) => f.contentWindow.postMessage({ jsonrpc: "2.0", ...x }, "*");
    if (m.method === "ui/initialize")
      post({ id: m.id, result: { protocolVersion: "2026-01-26", hostInfo: { name: "shot", version: "1" }, hostCapabilities: {}, hostContext: { theme: "${theme}" } } });
    if (m.method === "ui/notifications/initialized")
      post({ method: "ui/notifications/tool-result", params: { content: [], structuredContent: ${JSON.stringify(SAMPLES[app.uri])} } });
    if (m.method === "ui/notifications/size-changed") { f.style.height = m.params.height + "px"; window.__sized = true; }
  });
</script></body>`);
    await page.waitForFunction(() => window.__sized === true);
    await page.waitForTimeout(200);
    const file = `${out}/${app.name}-${theme}.png`;
    await page.locator("#f").screenshot({ path: file });
    console.log(file);
    await page.close();
  }
}
await browser.close();
